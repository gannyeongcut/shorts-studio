// 나레이션 만들기 (ElevenLabs 글→목소리) — 프로젝트 칸·나레이션 클립 칸에서 문장을 쳐서 목소리를 뽑고 소리+자막을 바로 넣음.
// 목소리·키는 저장소에 넣지 않음: 사용자가 「목소리 추가」로 넣고, 이 컴퓨터 userData 에만 저장 (tts-voices.json · tts-key.json).
// 키가 없으면 환경변수 ELEVENLABS_API_KEY 를 씀. 「뽑기」를 누를 때만 요금(크레딧)이 들고, 듣기·넣기·최근 목록은 공짜.
'use strict';

const TTS_MODELS = ['eleven_multilingual_v2', 'eleven_v4', 'eleven_v3', 'eleven_turbo_v2_5', 'eleven_flash_v2_5'];
const TTS_VOICE_DEF = { name: '', voiceId: '', model: 'eleven_multilingual_v2', lang: 'ko', speed: 1, stability: 0.5, similarity: 0.75, style: 0, boost: true, tempo: 1, squeeze: false, over: 0.3, keep: 0.15, db: -40 };
const ttsFile = (n) => path.join(PATHS.userData, n);
const ttsReadJson = (n, d) => { try { return JSON.parse(fs.readFileSync(ttsFile(n), 'utf8')); } catch { return d; } };
const ttsWriteJson = (n, v) => { fs.mkdirSync(PATHS.userData, { recursive: true }); fs.writeFileSync(ttsFile(n), JSON.stringify(v, null, 1)); };
const ttsVoices = () => ttsReadJson('tts-voices.json', []);
const ttsKey = () => (ttsReadJson('tts-key.json', {}).key || process.env.ELEVENLABS_API_KEY || '').trim();
const ttsRecent = () => ttsReadJson('tts-recent.json', []).filter(r => fs.existsSync(r.file));
const TTS = { text: '', res: null, busy: false, pieces: null, preset: localStorage.getItem('ttsPreset') || '나레이션 · 심리', subs: true, replaceSubs: true };
let ttsAudio = null;

// 자막 조각: 「/」가 있으면 거기서, 없으면 문장 부호·띄어쓰기에서 14자 안쪽으로
function ttsSplit(text) {
  if (text.includes('/')) return text.split('/').map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const sent of text.split(/(?<=[.!?…~])\s+/)) {
    let cur = '';
    for (const w of sent.trim().split(/\s+/).filter(Boolean)) {
      if (cur && (cur + ' ' + w).length > 14) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
      if (/[,，]$/.test(cur) && cur.length >= 6) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
  }
  return out;
}
const ttsSpoken = (text) => text.replace(/\//g, ' ').replace(/\s+/g, ' ').trim();

// ElevenLabs 부르기 (node https — 화면 쪽 fetch 는 막힐 수 있어서). 시험 때는 window.__ttsMock 으로 바꿔 끼움
function ttsRequest(v, text, key) {
  if (window.__ttsMock) return window.__ttsMock(v, text);
  const https = require('https');
  const body = JSON.stringify({ text, model_id: v.model, language_code: v.lang || undefined, voice_settings: { speed: +v.speed && +v.speed !== 1 ? +v.speed : undefined, stability: +v.stability, similarity_boost: +v.similarity, style: +v.style, use_speaker_boost: !!v.boost } });
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: 'api.elevenlabs.io', path: `/v1/text-to-speech/${encodeURIComponent(v.voiceId)}/with-timestamps?output_format=mp3_44100_128`, method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (r) => {
      const ch = []; r.on('data', d => ch.push(d)); r.on('end', () => {
        const s = Buffer.concat(ch).toString();
        if (r.statusCode !== 200) { let msg = s; try { const j = JSON.parse(s); msg = (j.detail && (j.detail.message || j.detail.status || JSON.stringify(j.detail))) || s; } catch { } reject(new Error(`ElevenLabs ${r.statusCode}: ${String(msg).slice(0, 200)}`)); return; }
        try { resolve(JSON.parse(s)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject); req.setTimeout(60000, () => req.destroy(new Error('응답이 없어요 (60초)')));
    req.write(body); req.end();
  });
}
// 말 사이 긴 빈 곳을 짧게 (앞뒤 끝은 그대로) — 잘라 낸 구간을 돌려줘 글자 시각을 옮김
async function ttsSqueeze(src, dst, over, keep, db) {
  const s = (await run(['-hide_banner', '-i', src, '-af', `silencedetect=noise=${db}dB:d=${over}`, '-f', 'null', '-'])).stderr;
  const st = [...s.matchAll(/silence_start: ([\d.]+)/g)].map(m => +m[1]), en = [...s.matchAll(/silence_end: ([\d.]+)/g)].map(m => +m[1]);
  const D = (await probe(src)).duration;
  const cuts = st.map((a, i) => [a, en[i]]).filter(([a, b]) => b != null && a > 0.02 && b < D - 0.02 && b - a > over).map(([a, b]) => [a + keep / 2, b - keep / 2]);
  if (!cuts.length) { fs.copyFileSync(src, dst); return []; }
  const keepr = []; let t0 = 0;
  for (const [a, b] of cuts) { keepr.push([t0, a]); t0 = b; }
  keepr.push([t0, D]);
  const f = keepr.map(([a, b], i) => `[0:a]atrim=${a.toFixed(4)}:${b.toFixed(4)},asetpts=PTS-STARTPTS[k${i}];`).join('') + keepr.map((_, i) => `[k${i}]`).join('') + `concat=n=${keepr.length}:v=0:a=1[o]`;
  await run(['-v', 'error', '-y', '-i', src, '-filter_complex', f, '-map', '[o]', '-b:a', '128k', dst]);
  return cuts;
}
const ttsMove = (t, cuts) => { let sh = 0; for (const [a, b] of cuts) { if (t >= b) sh += b - a; else if (t > a) return a - sh; } return t - sh; };

// 받은 원본 소리(raw)를 배속·빈 곳 줄이기 해서 file 로 — 원본은 남겨 두어 배속을 다시 바꿔도 크레딧이 안 듦
async function ttsProcess(raw, rs, re, tempo, sq, file) {
  let cur = raw, cs = rs.slice(), ce = re.slice(); const tmp = [];
  if (tempo && tempo !== 1) {   // 음 높이 그대로 빠르게·느리게
    const t2 = file.replace(/\.mp3$/, '.t.mp3'); tmp.push(t2);
    await run(['-v', 'error', '-y', '-i', cur, '-af', atempoChain(tempo), '-b:a', '128k', t2]);
    cs = cs.map(x => x / tempo); ce = ce.map(x => x / tempo); cur = t2;
  }
  if (sq) {
    const t3 = file.replace(/\.mp3$/, '.s.mp3'); tmp.push(t3);
    const cuts = await ttsSqueeze(cur, t3, sq.over, sq.keep, sq.db);
    cs = cs.map(x => ttsMove(x, cuts)); ce = ce.map(x => ttsMove(x, cuts)); cur = t3;
  }
  fs.copyFileSync(cur, file);
  for (const f of tmp) { try { fs.unlinkSync(f); } catch { } }
  return { starts: cs, ends: ce, dur: (await probe(file)).duration };
}
// 뽑은 나레이션의 배속만 바꿈 (새 파일로 — 이미 넣은 클립은 그대로)
let ttsTempoJob = 0;
async function ttsRespeed(tempo) {
  const r = TTS.res; if (!r || !r.raw || !fs.existsSync(r.raw)) return;
  tempo = Math.min(2, Math.max(0.5, Math.round(tempo * 100) / 100));
  if (Math.abs(tempo - (r.tempo || 1)) < 0.001) return;
  const job = ++ttsTempoJob;
  const file = r.raw.replace(/\.raw\.mp3$/, '') + '.x' + String(tempo).replace('.', '_') + '.mp3';
  try {
    const out = await ttsProcess(r.raw, r.rawStarts, r.rawEnds, tempo, r.sq, file);
    if (job !== ttsTempoJob || TTS.res !== r) return;
    TTS.res = { ...r, file, dur: out.dur, starts: out.starts, ends: out.ends, tempo };
    const rec = [TTS.res, ...ttsRecent().filter(x => x.file !== file && x.raw !== r.raw && x.file !== r.file)].slice(0, 20);
    ttsWriteJson('tts-recent.json', rec);
  } catch (e) { toast('배속을 못 바꿨어요 — ' + e.message, 6000); }
  if (job === ttsTempoJob) ttsRerender();
}
async function ttsGenerate() {
  const v = ttsVoices().find(x => x.id === localStorage.getItem('ttsVoice')) || ttsVoices()[0];
  if (!v) { toast('먼저 「목소리 추가」로 목소리를 넣어 주세요'); return; }
  const key = ttsKey(); if (!key && !window.__ttsMock) { toast('ElevenLabs 키가 없어요 — 목소리 설정에서 넣어 주세요'); ttsVoiceDialog(v); return; }
  const text = (TTS.text || '').trim(); if (!text) { toast('문장을 써 주세요'); return; }
  TTS.busy = true; ttsRerender();
  try {
    const spoken = ttsSpoken(text);
    const res = await ttsRequest(v, spoken, key);
    const dir = ttsFile('tts'); fs.mkdirSync(dir, { recursive: true });
    const id = Date.now().toString(36), file = path.join(dir, id + '.mp3'), raw = path.join(dir, id + '.raw.mp3');
    fs.writeFileSync(raw, Buffer.from(res.audio_base64, 'base64'));
    const al = res.alignment || res.normalized_alignment || {};
    let chars = al.characters || [], cs = al.character_start_times_seconds || [], ce = al.character_end_times_seconds || [];
    const sq = v.squeeze ? { over: +v.over, keep: +v.keep, db: +v.db } : null, tempo = +v.tempo || 1;
    const out = await ttsProcess(raw, cs, ce, tempo, sq, file);
    TTS.res = { file, text, spoken, voice: v.name, dur: out.dur, chars, starts: out.starts, ends: out.ends, raw, rawStarts: cs, rawEnds: ce, rawDur: (await probe(raw)).duration, sq, tempo };
    TTS.pieces = ttsSplit(text);
    const rec = [TTS.res, ...ttsRecent().filter(r => r.file !== file)].slice(0, 20);
    ttsWriteJson('tts-recent.json', rec);
    ttsPlay(file);
  } catch (e) { toast('목소리를 못 뽑았어요 — ' + e.message, 6000); }
  finally { TTS.busy = false; ttsRerender(); }
}
function ttsPlay(file) {
  if (ttsAudio) { ttsAudio.pause(); ttsAudio = null; }
  ttsAudio = new Audio(fileUrl(file)); ttsAudio.play().catch(() => { });
}
// 조각마다 시작 시각: 말한 문장 안에서 그 조각 첫 글자의 시각
function ttsPieceTimes(res, pieces) {
  const sp = res.spoken, out = []; let pos = 0;
  for (const p of pieces) {
    const q = ttsSpoken(p), i = sp.indexOf(q, pos);
    let k = i < 0 ? pos : i; while (k < sp.length && sp[k] === ' ') k++;
    out.push(res.starts[k] != null ? res.starts[k] : (out.length ? out[out.length - 1] : 0));
    pos = i < 0 ? pos : i + q.length;
  }
  return out;
}
async function ttsInsert(res, target) {
  const before = snapshot();
  let m = root.media.find(x => x.path === res.file);
  if (!m) { m = { id: 'm' + uid(), path: res.file, name: '나레이션 ' + res.text.slice(0, 12), type: 'audio', duration: res.dur, w: 0, h: 0, hasAudio: true, audioCodec: 'mp3' }; root.media.push(m); }
  const start = target ? target.start : time;
  if (target) {
    project.clips = project.clips.filter(x => x !== target);
    if (TTS.replaceSubs) { const ids = new Set(ttsOldSubs(target).map(x => x.id)); project.clips = project.clips.filter(x => !ids.has(x.id)); }
  }
  const a = { id: 'c' + uid(), type: 'audio', mediaId: m.id, start, dur: res.dur, in: 0, speed: 1, volume: 1, x: 0, y: 0, scale: 1, rot: 0, opacity: 1, ttsText: res.text, ttsGroup: 'g' + uid() };
  a.track = target && !overlaps(a, target.track, start, res.dur) ? target.track : freeTrackFor('audio', start, res.dur);
  project.clips.push(a);
  if (TTS.subs) {
    const pieces = (TTS.pieces && TTS.res === res ? TTS.pieces : ttsSplit(res.text)).filter(Boolean);
    const ts = ttsPieceTimes(res, pieces);
    const tp = TEXT_PRESETS.find(x => x.name === TTS.preset) || TEXT_PRESETS[0];
    let trk = null;
    pieces.forEach((txt, i) => {
      const s0 = start + ts[i], e0 = start + (i + 1 < ts.length ? ts[i + 1] : res.dur);
      const c = Object.assign(clone(TEXT_BASE), clone(tp.p || {}), { id: 'c' + uid(), text: txt, start: s0, dur: Math.max(frame() * 3, e0 - s0), ttsGroup: a.ttsGroup });
      if (!trk) trk = freeTrackFor('text', start, res.dur);
      c.track = trk; project.clips.push(c); ensureFont(c.font);
    });
  }
  selection = [a.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(target ? '나레이션을 바꿔 넣었어요 (Ctrl+Z로 되돌리기)' : '나레이션을 넣었어요');
}
// 바꿔 넣을 때 같이 지울 자막: 이 도구로 넣은 것(같은 묶음) 또는 그 소리 구간 안에 다 들어가는 자막
function ttsOldSubs(c) {
  const e = c.start + c.dur + 1e-3;
  return project.clips.filter(x => x.type === 'text' && (c.ttsGroup ? x.ttsGroup === c.ttsGroup : (x.start >= c.start - 1e-3 && x.start + x.dur <= e)));
}

// ── 화면 ──
let ttsTargetId = null;   // 나레이션 클립 칸에서 열었으면 그 클립
const ttsModelShort = (m) => String(m || '').replace(/^eleven_/, '').replace(/_/g, ' ').replace(/^multilingual /, 'multilingual ');
function ttsVoiceSummary(v) {
  if (!v) return '';
  const a = [`모델 ${ttsModelShort(v.model)}`, `속도 ${+(+v.speed).toFixed(2)}`];
  if (+v.tempo && +v.tempo !== 1) a.push(`만든 뒤 ${+v.tempo}배`);
  a.push(v.squeeze ? '빈 곳 줄이기 켬' : '빈 곳 줄이기 끔');
  return a.join(' · ');
}
function ttsEstimate(n, v) { const sp = v ? (+v.speed || 1) * (+v.tempo || 1) : 1; return n / 7.7 / sp; }   // 한국어 나레이션 실측 약 7.7자/초
const ttsCountText = (text, v) => { const n = ttsSpoken(text || '').length; return `${n}자 · 약 ${ttsEstimate(n, v).toFixed(1)}초 · 크레딧 약 ${n}`; };
const ttsCurVoice = () => { const vs = ttsVoices(); return vs.find(x => x.id === localStorage.getItem('ttsVoice')) || vs[0] || null; };
function ttsBlockHtml(target) {
  const vs = ttsVoices(), v = ttsCurVoice();
  if (target && ttsTargetId !== target.id) { ttsTargetId = target.id; TTS.text = target.ttsText || ttsOldSubs(target).sort((a, b) => a.start - b.start).map(x => x.text).join(' / '); TTS.res = null; TTS.pieces = null; }
  if (!target && ttsTargetId) { ttsTargetId = null; TTS.res = null; TTS.pieces = null; }
  const r = TTS.res, old = target ? ttsOldSubs(target) : [];
  const rec = ttsRecent();
  return `<div class="tts">
    <div class="tts-h"><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>나레이션 만들기</div>
    <div class="tts-row"><span class="tts-l">목소리</span><select id="ttsVoice">${vs.length ? vs.map(x => `<option value="${x.id}" ${v && x.id === v.id ? 'selected' : ''}>${escapeHtml(x.name || '이름 없음')}</option>`).join('') : '<option value="">아직 없어요 — 「+ 추가」로 넣어 주세요</option>'}</select></div>
    <div class="tts-sum">${v ? escapeHtml(ttsVoiceSummary(v)) + ' · ' : ''}${v ? '<a id="ttsEdit">설정</a> · ' : ''}<a id="ttsAdd">+ 추가</a></div>
    <textarea id="ttsText" rows="2" placeholder="문장을 쓰세요 — 「/」로 자막 조각을 나눌 수 있어요 (소리에는 안 들어가요)">${escapeHtml(TTS.text || '')}</textarea>
    <div class="tts-row"><span class="tts-cnt" id="ttsCount">${ttsCountText(TTS.text, v)}</span><span class="spacer"></span><button class="accent" id="ttsGo" ${TTS.busy ? 'disabled' : ''}>${TTS.busy ? '뽑는 중…' : '뽑기'}</button></div>
    ${r ? `<div class="tts-res">
      <div class="tts-row" style="margin-top:0"><button class="tts-play" id="ttsPlay">▶ 듣기</button><span class="tts-cnt" id="ttsDur">${r.dur.toFixed(2)}초</span>${r.raw ? `<span class="tts-spd"><span class="tts-cnt">배속</span><input type="range" id="ttsTempo" min="0.5" max="2" step="0.01" value="${r.tempo || 1}"><input type="number" id="ttsTempoN" min="0.5" max="2" step="0.01" value="${+(r.tempo || 1).toFixed(2)}"><span class="tts-cnt">×</span></span>` : '<span class="spacer"></span>'}<button id="ttsAgain" ${TTS.busy ? 'disabled' : ''}>다시 뽑기</button></div>
      <canvas class="tts-wave" id="ttsWave"></canvas>
      <div class="tts-cnt" style="margin-top:8px">자막 조각 (ElevenLabs 글자별 시각으로 나눔 · 눌러서 고치기)</div>
      <div class="tts-pieces">${(TTS.pieces || []).map((p, i) => `<input class="tts-pc" data-i="${i}" value="${escapeHtml(p)}">`).join('')}</div>
      <div class="tts-row"><button class="tts-sw ${TTS.subs ? 'on' : ''}" id="ttsSubs"><span class="ksw ${TTS.subs ? 'on' : ''}"></span>자막도 같이 넣기</button><select id="ttsPreset" class="tts-preset" title="자막 모양">${TEXT_PRESETS.map(t => `<option ${t.name === TTS.preset ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}</select></div>
      ${target ? `<label class="tts-sw2"><input type="checkbox" id="ttsRepSubs" ${TTS.replaceSubs ? 'checked' : ''}> 이 소리 구간의 자막 ${old.length}개도 지우고 바꾸기</label>` : ''}
      <div class="tts-row tts-acts">${target
        ? `<button class="accent" id="ttsRep">이 자리에 바꿔 넣기</button><button id="ttsPut">재생선 자리에 넣기</button>`
        : `<button class="accent" id="ttsPut">재생선 자리에 넣기</button><button disabled title="나레이션 클립을 고르면 오디오 칸 아래 「나레이션 고치기」에서 바꿔 넣을 수 있어요">고른 나레이션 바꿔 넣기</button>`}</div>
    </div>` : ''}
    ${rec.length ? `<div class="tts-rh"><b>최근 뽑은 것</b> <span class="tts-cnt">— 다시 넣어도 크레딧 안 듦</span></div>
      <div class="tts-recent">${rec.slice(0, 8).map((x, i) => `<div class="tts-it${r && r.file === x.file ? ' on' : ''}"><button class="tts-ib" data-ttsplay="${i}">▶</button><span class="t" data-ttsopen="${i}" title="${escapeHtml(x.text)} — 눌러서 위 칸에 열기(배속·자막 조각 고치기)">${escapeHtml(ttsSpoken(x.text))}</span><button class="tts-ib" data-ttsput="${i}">${target ? '바꿔 넣기' : '넣기'}</button></div>`).join('')}</div>` : ''}
  </div>`;
}
// 파형: 뽑은 소리를 읽어 막대로 (파일마다 한 번만 계산)
const ttsPeaks = new Map();
async function ttsDrawWave(cv, file) {
  if (!cv) return;
  let pk = ttsPeaks.get(file);
  if (!pk) {
    try {
      const ac = new (window.OfflineAudioContext || window.AudioContext)(1, 44100, 44100);
      const buf = await ac.decodeAudioData(fs.readFileSync(file).buffer.slice(0));
      const d = buf.getChannelData(0), N = 120, step = Math.max(1, Math.floor(d.length / N));
      pk = []; for (let i = 0; i < N; i++) { let m = 0; for (let j = i * step; j < Math.min(d.length, (i + 1) * step); j += 4) m = Math.max(m, Math.abs(d[j])); pk.push(m); }
      const mx = Math.max(0.01, ...pk); pk = pk.map(x => x / mx); ttsPeaks.set(file, pk);
    } catch { return; }
  }
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight; if (!w) return;
  cv.width = w * dpr; cv.height = h * dpr; const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const bw = w / pk.length; g.fillStyle = '#2f8f99';
  pk.forEach((p, i) => { const bh = Math.max(2, p * (h - 4)); g.fillRect(i * bw + 0.5, (h - bh) / 2, Math.max(1, bw - 1.5), bh); });
}
function ttsBind(target) {
  const q = (s) => insp.querySelector(s); if (!q('.tts')) return;
  const ta = q('#ttsText');
  ta.addEventListener('keydown', (e) => e.stopPropagation());
  ta.addEventListener('input', () => { TTS.text = ta.value; q('#ttsCount').textContent = ttsCountText(ta.value, ttsCurVoice()); });
  q('#ttsVoice').onchange = (e) => { localStorage.setItem('ttsVoice', e.target.value); renderInspector(); };
  q('#ttsAdd').onclick = () => ttsVoiceDialog(null);
  if (q('#ttsEdit')) q('#ttsEdit').onclick = () => ttsVoiceDialog(ttsCurVoice());
  q('#ttsGo').onclick = () => { TTS.text = ta.value; ttsGenerate(); };
  if (q('#ttsAgain')) q('#ttsAgain').onclick = () => { TTS.text = ta.value; ttsGenerate(); };
  if (q('#ttsPlay')) q('#ttsPlay').onclick = () => ttsPlay(TTS.res.file);
  if (q('#ttsWave')) ttsDrawWave(q('#ttsWave'), TTS.res.file);
  if (q('#ttsTempo')) {
    const rg = q('#ttsTempo'), nm = q('#ttsTempoN'), r = TTS.res;
    const show = (t) => { q('#ttsDur').textContent = (Math.abs(t - (r.tempo || 1)) < 0.001 ? r.dur.toFixed(2) : '약 ' + (r.dur * (r.tempo || 1) / t).toFixed(2)) + '초'; };
    rg.addEventListener('input', () => { nm.value = +(+rg.value).toFixed(2); show(+rg.value); });
    rg.addEventListener('change', () => ttsRespeed(+rg.value));
    nm.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') nm.blur(); });
    nm.addEventListener('change', () => { const t = +nm.value; if (!(t >= 0.5 && t <= 2)) { nm.value = +(r.tempo || 1).toFixed(2); return; } rg.value = t; show(t); ttsRespeed(t); });
  }
  insp.querySelectorAll('.tts-pc').forEach(inp => { inp.addEventListener('keydown', (e) => e.stopPropagation()); inp.addEventListener('input', () => { TTS.pieces[+inp.dataset.i] = inp.value; }); });
  if (q('#ttsSubs')) q('#ttsSubs').onclick = () => { TTS.subs = !TTS.subs; q('#ttsSubs .ksw').classList.toggle('on', TTS.subs); };
  if (q('#ttsPreset')) q('#ttsPreset').onchange = (e) => { TTS.preset = e.target.value; localStorage.setItem('ttsPreset', TTS.preset); };
  if (q('#ttsRepSubs')) q('#ttsRepSubs').onchange = (e) => { TTS.replaceSubs = e.target.checked; };
  if (q('#ttsPut')) q('#ttsPut').onclick = () => ttsInsert(TTS.res, null);
  if (q('#ttsRep')) q('#ttsRep').onclick = () => ttsInsert(TTS.res, target);
  const rec = ttsRecent();
  insp.querySelectorAll('[data-ttsplay]').forEach(b => b.onclick = () => ttsPlay(rec[+b.dataset.ttsplay].file));
  // 최근 뽑은 것 글자를 누르면 위 결과 칸에 다시 열기 — 다시 뽑지 않음(크레딧 안 듦) (2026-12-20 사용자)
  insp.querySelectorAll('[data-ttsopen]').forEach(el => el.onclick = () => { const r = rec[+el.dataset.ttsopen]; TTS.res = { ...r }; TTS.text = r.text; TTS.pieces = ttsSplit(r.text); ttsRerender(); });
  insp.querySelectorAll('[data-ttsput]').forEach(b => b.onclick = () => { const r = rec[+b.dataset.ttsput]; TTS.pieces = null; ttsInsert(r, target); });
}
function ttsRerender() { if (insp.querySelector('.tts')) renderInspector(); }

function ttsVoiceDialog(v) {
  const isNew = !v; v = { ...TTS_VOICE_DEF, ...(v || {}) };
  const m = document.createElement('div'); m.className = 'modal';
  const num = (k, lab, step, min, max, help = '') => `<div class="row"><label>${lab}</label><div><input type="number" data-k="${k}" step="${step}" min="${min}" max="${max}" value="${v[k]}"> <span class="mini">${help}</span></div></div>`;
  const hasKey = !!ttsReadJson('tts-key.json', {}).key, envKey = !!process.env.ELEVENLABS_API_KEY;
  m.innerHTML = `<div class="modal-box tts-box"><h2>${isNew ? '목소리 추가' : '목소리 설정'}</h2>
    <div class="row"><label>이름</label><input data-k="name" value="${escapeHtml(v.name)}" placeholder="예: 내 나레이션"></div>
    <div class="row"><label>Voice ID</label><input data-k="voiceId" value="${escapeHtml(v.voiceId)}" placeholder="ElevenLabs 목소리 ID"></div>
    <div class="row"><label>모델</label><input data-k="model" list="ttsModels" value="${escapeHtml(v.model)}"><datalist id="ttsModels">${TTS_MODELS.map(x => `<option value="${x}">`).join('')}</datalist></div>
    <div class="row"><label>언어</label><input data-k="lang" value="${escapeHtml(v.lang || '')}" placeholder="ko (비우면 자동)"></div>
    ${num('speed', '속도', 0.01, 0.7, 1.2, '0.7~1.2 (v3·v4 는 안 먹어요 → 아래 「만든 뒤 빠르게」)')}
    ${num('stability', '안정성', 0.05, 0, 1)}
    ${num('similarity', '유사도', 0.05, 0, 1)}
    ${num('style', '스타일 과장', 0.05, 0, 1)}
    <div class="row"><label>스피커 부스트</label><label class="chkrow" style="margin:0"><input type="checkbox" data-k="boost" ${v.boost ? 'checked' : ''}> 켜기</label></div>
    ${num('tempo', '만든 뒤 빠르게', 0.01, 0.5, 2, '배 (1 = 그대로, 음 높이 유지)')}
    <div class="row"><label>빈 곳 줄이기</label><label class="chkrow" style="margin:0"><input type="checkbox" data-k="squeeze" ${v.squeeze ? 'checked' : ''}> 말 사이 긴 쉼을 짧게</label></div>
    ${num('over', '　넘는 쉼', 0.05, 0.1, 2, '초 넘게 쉬면')}
    ${num('keep', '　남길 쉼', 0.01, 0, 1, '초만 남김')}
    ${num('db', '　조용함 기준', 1, -70, -10, 'dB')}
    <div class="row"><label>ElevenLabs 키</label><input type="password" data-key placeholder="${hasKey ? '저장돼 있음 (바꾸려면 새로 입력)' : envKey ? '환경변수 키를 쓰는 중 (따로 넣으려면 입력)' : 'xi-api-key — 이 컴퓨터에만 저장'}"></div>
    <p class="mini">목소리·키는 이 컴퓨터(${escapeHtml(PATHS.userData)})에만 저장돼요. 저장소·프로젝트 파일에는 안 들어가요.</p>
    <div class="btns">${isNew ? '' : '<button class="c del" style="margin-right:auto">이 목소리 지우기</button>'}<button class="c cancel">취소</button><button class="c accent ok">저장</button></div></div>`;
  document.body.appendChild(m);
  m.querySelectorAll('input').forEach(i => i.addEventListener('keydown', (e) => e.stopPropagation()));
  const close = () => m.remove();
  m.querySelector('.cancel').onclick = close;
  m.addEventListener('mousedown', (e) => { if (e.target === m) close(); });
  if (m.querySelector('.del')) m.querySelector('.del').onclick = () => { ttsWriteJson('tts-voices.json', ttsVoices().filter(x => x.id !== v.id)); close(); renderInspector(); };
  m.querySelector('.ok').onclick = () => {
    const o = { ...v };
    m.querySelectorAll('[data-k]').forEach(i => { const k = i.dataset.k; o[k] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? +i.value : i.value.trim(); });
    if (!o.voiceId) { toast('Voice ID 를 넣어 주세요'); return; }
    if (!o.name) o.name = o.voiceId.slice(0, 8);
    if (!o.id) o.id = 'v' + uid();
    const list = ttsVoices(), i = list.findIndex(x => x.id === o.id);
    if (i >= 0) list[i] = o; else list.push(o);
    ttsWriteJson('tts-voices.json', list); localStorage.setItem('ttsVoice', o.id);
    const k = m.querySelector('[data-key]').value.trim(); if (k) ttsWriteJson('tts-key.json', { key: k });
    close(); renderInspector(); toast('목소리를 저장했어요');
  };
}
