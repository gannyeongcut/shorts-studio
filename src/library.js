'use strict';
/* 강냉컷 — 내 보관함: 효과음 · BGM (app.js · control.js · keys.js 다음에 불러옴)
   자주 쓰는 소리를 모아 두고 필요할 때 타임라인으로 꺼내 씀.
   파일은 userData/library/<sfx|bgm>/ 에 복사해 둠 → 원래 파일을 옮기거나 지워도 보관함에는 남음.
   목록·이름은 userData/library.json */

const LIB_KINDS = { sfx: { label: '효과음', track: '효과음' }, bgm: { label: 'BGM', track: 'BGM' } };
const libJson = () => path.join(PATHS.userData, 'library.json');
const libDir = (kind) => path.join(PATHS.userData, 'library', kind);
function loadLib() { try { const d = JSON.parse(fs.readFileSync(libJson(), 'utf8')); return { sfx: d.sfx || [], bgm: d.bgm || [] }; } catch { return { sfx: [], bgm: [] }; } }
function saveLib(d) { const f = libJson(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, f); }
const libPath = (kind, it) => path.join(libDir(kind), it.file);
// 쓸 구간 (2026-12-29 사용자): it.cut = [시작, 끝] 초. 파일은 그대로 두고 구간만 기억 → 언제든 다시 조절
const libIn = (it) => it.cut ? it.cut[0] : 0;
const libDur = (it) => it.cut ? it.cut[1] - it.cut[0] : it.dur || 0;
const libClipOpts = (it) => ({ volume: libItemVol(it), ...(it.cut ? { in: libIn(it), dur: libDur(it) } : {}) });

async function addToLib(kind, paths, extra) {
  const d = loadLib(); fs.mkdirSync(libDir(kind), { recursive: true });
  let n = 0; const bad = [];
  for (const p of paths) {
    if (!AUD_EXT.test(p) && !/\.(mp4|mov|mkv|webm|m4v)$/i.test(p)) { bad.push(path.basename(p)); continue; }
    const pr = await probe(p);
    if (!pr.ok || !pr.hasAudio) { bad.push(path.basename(p)); continue; }
    const ext = path.extname(p), base = path.basename(p, ext).replace(/[\\/:*?"<>|]/g, ' ');
    let file = base + ext; for (let i = 2; fs.existsSync(path.join(libDir(kind), file)); i++) file = `${base} (${i})${ext}`;
    fs.copyFileSync(p, path.join(libDir(kind), file));
    d[kind].push({ file, name: base, dur: pr.duration, added: Date.now(), ...extra }); n++;
  }
  saveLib(d); renderLib(kind);
  if (n) toast(`${LIB_KINDS[kind].label} ${n}개를 보관함에 넣었어요`, 2500);
  if (bad.length) toast(`소리가 없거나 못 읽는 파일: ${bad.slice(0, 3).join(', ')}`, 4000);
}
// 타임라인에서 자른 소리를 새 BGM 으로 (2026-12-28 사용자) — 자른 자리·속도·페이드·조각 사이 빈틈까지 들리는 그대로. 무손실(flac)이라 음질 그대로, 원래 곡은 남음
async function clipsToBgm(list) {
  const cs = JSON.parse(JSON.stringify(list)), t0 = Math.min(...cs.map(c => c.start)), total = Math.max(...cs.map(c => c.start + c.dur)) - t0;
  // 음량이 모두 같으면 소리는 원래 크기로 굽고 그 음량은 보관함 음량으로 → 다시 넣어도 같은 크기, 나중에 키워도 깨끗함
  const vol = cs.every(c => !(c.kfs && c.kfs.volume) && (c.volume ?? 1) === (cs[0].volume ?? 1)) ? cs[0].volume || 1 : 1;
  if (vol !== 1) for (const c of cs) c.volume = 1;
  const inputs = [], parts = [`anullsrc=r=48000:cl=stereo,atrim=end=${total.toFixed(4)}[s]`]; let from = '';   // 무음을 첫 소리로 — 까닭은 exportVideo
  for (const c of R.leafClips({ ...project, clips: cs })) {
    if ((c.type !== 'audio' && c.type !== 'video') || c.muted || c.noAudio || c._muted) continue;
    const m = mediaById(c.mediaId), p = m && m.hasAudio && resolveMediaPath(m); if (!p || !fs.existsSync(p)) continue;
    if (!from) { const it = loadLib().bgm.find(x => libPath('bgm', x) === p); from = it ? it.name : path.basename(m.name || p).replace(/\.[^.]+$/, ''); }
    const sp = c.speed || 1, ms = Math.round((c.start - t0) * 1000), f = [`atrim=start=${c.in.toFixed(4)}:end=${(c.in + c.dur * sp).toFixed(4)}`, 'asetpts=PTS-STARTPTS', ...atempoChain(sp), volumeFilter(c)];
    if (c.fadeIn) f.push(`afade=t=in:st=0:d=${c.fadeIn}`);
    if (c.fadeOut) f.push(`afade=t=out:st=${Math.max(0, c.dur - c.fadeOut).toFixed(3)}:d=${c.fadeOut}`);
    f.push('aformat=sample_rates=48000:channel_layouts=stereo'); if (ms > 0) f.push(`adelay=${ms}|${ms}`);
    parts.push(`[${inputs.length}:a]${f.join(',')}[a${inputs.length}]`); inputs.push(p);
  }
  if (!inputs.length) { toast('고른 클립에 저장할 소리가 없어요'); return; }
  const name = await prompt2('BGM 보관함에 저장할 이름', escapeHtml(from + ' (자름)')); if (!name) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gangnaeng-bgm-'));
  try {
    const out = path.join(dir, name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 70) + '.flac');
    const r = await run(['-hide_banner', '-loglevel', 'error', '-y', ...inputs.flatMap(p => ['-i', p]), '-filter_complex', parts.join(';') + `;[s]${inputs.map((_, i) => `[a${i}]`).join('')}amix=inputs=${inputs.length + 1}:normalize=0:dropout_transition=0,atrim=end=${total.toFixed(4)}[out]`, '-map', '[out]', '-map_metadata', '-1', '-ar', '48000', '-ac', '2', '-sample_fmt', 's16', out]);
    if (r.code !== 0) throw new Error(r.stderr.slice(-200));
    await addToLib('bgm', [out], { hi: 0, ...(vol !== 1 ? { vol } : {}) });   // hi 0 = 직접 자른 소리라 미리 듣기도 처음부터
  } catch (e) { toast('BGM으로 저장하지 못했어요: ' + e.message, 6000); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// BGM 검색 칸에 유튜브 주소를 넣으면 소리만 받아 보관함에 (2026-12-23 사용자) — yt-dlp 로 받고, 다시 인코딩하지 않고 원본 그대로
const ytId = (s) => (/^\s*(?:https?:\/\/)?(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])\S*\s*$/i.exec(s) || [])[1];
// yt-dlp 로 dir 에 받기 → 받은 파일 목록. BGM 과 미디어가 같이 씀. onProc: 멈출 수 있게 프로세스를 넘겨줌
async function ytFetch(url, args, dir, onPct, onProc) {
  const mac = process.platform === 'darwin', bins = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), '.deno/bin')];
  const exe = (mac && bins.map(b => path.join(b, 'yt-dlp')).find(f => fs.existsSync(f))) || 'yt-dlp';
  const all = ['--ignore-config', '--no-playlist', '--no-mtime', '--newline', ...args];
  if (path.isAbsolute(FFMPEG)) all.push('--ffmpeg-location', FFMPEG);
  let err = '';
  const code = await new Promise((res, rej) => {
    const pr = spawn(exe, [...all, '--', url], { windowsHide: true, env: mac ? { ...process.env, PATH: [...bins, process.env.PATH].join(':') } : process.env });   // 앱으로 켜면 PATH 에 homebrew 가 없음
    if (onProc) onProc(pr);
    pr.stdout.on('data', (b) => { const m = /(\d+)(?:\.\d+)?%/.exec(String(b)); if (m) onPct(m[1]); });
    pr.stderr.on('data', (b) => { err = (err + b).slice(-3000); });
    pr.on('error', (e) => rej(e.code === 'ENOENT' ? new Error(`yt-dlp가 있어야 해요 — 터미널에서 ${process.platform === 'win32' ? 'winget install yt-dlp' : 'brew install yt-dlp'}`) : e)); pr.on('close', res);
  });
  const files = fs.readdirSync(dir).filter(f => !/\.(part|ytdl)$/i.test(f)).map(f => path.join(dir, f));
  if (code !== 0 || !files.length) throw new Error((err.match(/ERROR:.*/) || ['받은 파일이 없어요'])[0].slice(0, 160));
  return files;
}
let ytBusy = false;
// 효과음 칸은 유튜브 말고도 틱톡·인스타·소리 파일 주소까지 (2026-12-27 사용자) — 영상이면 소리만 떼어 냄(-x, 되도록 다시 인코딩 안 함)
async function urlToLib(kind, url) {
  const label = kind === 'bgm' ? '브금' : '효과음';
  if (ytBusy) { toast('앞의 소리를 아직 받는 중이에요'); return; }
  ytBusy = true;
  const inp = $('#libSearch-' + kind), ph = inp.placeholder, say = (n) => { inp.placeholder = `${label} 받는 중…${n ? ' ' + n + '%' : ''}`; };
  inp.value = ''; inp.disabled = true; say(''); renderLib(kind);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gangnaeng-lib-'));
  try {
    const direct = AUD_EXT.test(url.split(/[?#]/)[0]);   // 소리 파일 주소는 받은 그대로
    await addToLib(kind, await ytFetch(url, ['-f', 'ba[ext=m4a]/ba/b', ...(direct ? [] : ['-x']), '-o', path.join(dir, '%(title).70s.%(ext)s')], dir, say));
  } catch (e) { toast(`${label}을 못 받았어요: ` + e.message, 6000); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); inp.disabled = false; inp.placeholder = ph; ytBusy = false; }
}
const isUrl = (v) => /^https?:\/\/[^\s/]+\.[^\s/]+\/\S+$/i.test(v);
// 미디어 검색 칸에 주소를 넣으면 그 영상을 받아 이 프로젝트 미디어에 (2026-12-23 사용자) — 가장 높은 화질(4K까지), 다시 인코딩 안 함
const urlSaveDir = () => { const own = path.join(os.homedir(), '다운받은 영상'); return fs.existsSync(own) ? own : path.join(PATHS.videos, '강냉컷 받은 영상'); };
let urlProc = null, urlStop = false;
async function urlToMedia(url) {
  const inp = $('#mediaSearch'), ph = inp.placeholder, at = root, save = urlSaveDir();
  let dir = null;
  inp.value = ''; inp.readOnly = true; urlStop = false; renderMediaList();
  const say = (n) => { inp.placeholder = `영상 받는 중…${n ? ' ' + n + '%' : ''} (Esc = 그만)`; }; say('');
  try {
    fs.mkdirSync(save, { recursive: true }); dir = fs.mkdtempSync(path.join(save, '.받는중-'));
    const got = await ytFetch(url, ['-S', 'res:2160,br', '--merge-output-format', 'mp4', '-o', path.join(dir, '%(title).70s [%(id)s].%(ext)s')], dir, say, (p) => { urlProc = p; });
    const files = got.map(f => { const to = path.join(save, path.basename(f)); if (!fs.existsSync(to)) fs.renameSync(f, to); return to; });   // 전에 받은 같은 영상이 있으면 그걸 씀
    if (root === at && !homeOpen) await importFiles(files);
    else toast('받는 사이 다른 프로젝트로 옮겨서 폴더에만 두었어요: ' + save, 6000);
  } catch (e) { toast(urlStop ? '영상 받기를 그만뒀어요' : '영상을 못 받았어요: ' + e.message, 6000); }
  finally { urlProc = null; if (dir) fs.rmSync(dir, { recursive: true, force: true }); inp.readOnly = false; inp.placeholder = ph; }
}
{ const inp = $('#mediaSearch'); let before = '';
  const go = () => { const v = inp.value.trim(); if (inp.readOnly || !isUrl(v)) return false; before = ''; urlToMedia(v); return true; };
  inp.addEventListener('input', () => { const jump = inp.value.length - before.length > 8; before = inp.value; if (jump) go(); });   // 붙여 넣으면 바로, 손으로 치면 엔터
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) go(); if (e.key === 'Escape' && urlProc) { urlStop = true; urlProc.kill(); } });
}
// 미리 듣기 (한 번에 하나)
let libAudio = null, libPlaying = null;
function stopLibPreview() { if (libAudio) { libAudio.pause(); libAudio = null; } libPlaying = null; document.querySelectorAll('.lib-row.playing').forEach(r => r.classList.remove('playing')); }
// 음량 (2026-12-20 사용자): 위 막대 = 미리 듣기 음량(칸마다 기억) · 줄마다 it.vol = 그 소리 자체 크기(0~2) — 미리 듣기에도, 타임라인에 넣을 때도 그 음량
const libMaster = (kind) => { const v = localStorage.getItem('libVol-' + kind); return v == null ? 1 : +v; };
const libItemVol = (it) => it.vol == null ? 1 : +it.vol;
let libPlayingKind = null, libPlayingIt = null;
let libCtx = null, libGain = null;
function applyLibVolume() {
  if (!libAudio || !libPlayingIt) return;
  const g = Math.max(0, libMaster(libPlayingKind) * libItemVol(libPlayingIt));
  if (libGain) libGain.gain.value = g; else libAudio.volume = Math.min(1, g);
}
// dB ↔ 배율: 보관함 음량은 −30~+30dB (2026-12-20 사용자)
const LIB_DB_MIN = -30, LIB_DB_MAX = 30;
const volToDb = (v) => v <= 0 ? LIB_DB_MIN : Math.max(LIB_DB_MIN, Math.min(LIB_DB_MAX, 20 * Math.log10(v)));
const dbToVol = (d) => Math.pow(10, d / 20);
const fmtDb = (d) => (d > 0.04 ? '+' : '') + (Math.abs(d) < 0.05 ? '0' : d.toFixed(1).replace(/\.0$/, ''));
// BGM 하이라이트부터 미리 듣기 (2026-12-23 사용자): 가장 크게 울리는 15초(대개 후렴)를 찾아 거기부터. 찾은 자리는 it.hi 로 기억
const libHiOn = () => localStorage.getItem('libHi') !== '0';
async function libHighlight(it) {
  if (it.hi != null) return it.hi;
  if (!(it.dur > 40)) return 0;   // 짧은 소리는 처음부터
  const R = 4000, N = 15, sec = await new Promise((res) => {
    const pr = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', libPath('bgm', it), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(R), '-f', 's16le', 'pipe:1'], { windowsHide: true });
    const bufs = []; pr.stdout.on('data', (b) => bufs.push(b)); pr.on('error', () => res([]));
    pr.on('close', () => { const b = Buffer.concat(bufs), out = []; for (let i = 0; i + R * 2 <= b.length; i += R * 2) { let s = 0; for (let j = 0; j < R; j++) { const v = b.readInt16LE(i + j * 2); s += v * v; } out.push(s / R); } res(out); });
  });
  if (sec.length < N * 2) return 0;
  const win = []; for (let i = 0; i + N <= sec.length; i++) { let s = 0; for (let j = 0; j < N; j++) s += sec[i + j]; win.push(s); }
  const at = win.findIndex(v => v >= Math.max(...win) * 0.9);   // 비슷하게 크면 앞쪽(첫 후렴)
  it.hi = Math.max(0, at - 1);
  const d = loadLib(), x = d.bgm.find(y => y.file === it.file); if (x) { x.hi = it.hi; saveLib(d); }
  return it.hi;
}
function openLibAudio(kind, it) {
  stopLibPreview();
  libAudio = new Audio(fileUrl(libPath(kind, it))); libPlaying = kind + '/' + it.file; libPlayingKind = kind; libPlayingIt = it; libGain = null;
  try { libCtx = libCtx || new AudioContext(); if (libCtx.state === 'suspended') libCtx.resume(); const src = libCtx.createMediaElementSource(libAudio); libGain = libCtx.createGain(); src.connect(libGain).connect(LIMITER.out(libCtx)); } catch { libGain = null; }   // +dB 까지 실제로 커지게
  applyLibVolume(); libAudio.onended = stopLibPreview;
  return libAudio;
}
// at 초부터 end 초까지만 들려줌
function playLibRange(a, at, end) {
  a.currentTime = at; a.play().catch(() => { toast('미리 듣기를 못 했어요 — 타임라인에 넣으면 들을 수 있어요'); stopLibPreview(); });
  const iv = setInterval(() => { if (libAudio !== a) clearInterval(iv); else if (a.currentTime >= end) stopLibPreview(); }, 20);
}
async function toggleLibPreview(kind, it, row) {
  if (libPlaying === kind + '/' + it.file) { stopLibPreview(); return; }
  openLibAudio(kind, it); row.classList.add('playing');
  if (it.cut) { playLibRange(libAudio, ...it.cut); return; }
  if (kind === 'bgm' && libHiOn()) { const a = libAudio, hi = await libHighlight(it); if (libAudio !== a) return; if (hi) a.currentTime = hi; }   // 찾는 사이 끄거나 다른 곡을 눌렀으면 그만
  libAudio.play().catch(() => { toast('미리 듣기를 못 했어요 — 타임라인에 넣으면 들을 수 있어요'); stopLibPreview(); });
}
// 타임라인으로: 프로젝트 미디어에 없으면 가져온 뒤, 이름이 같은 트랙(효과음·BGM)의 재생 위치에 — 자리가 없으면 빈 소리 트랙에
async function libToTimeline(kind, it, trackId, start) {
  if (homeOpen) return;
  const p = libPath(kind, it); if (!fs.existsSync(p)) { toast('보관함 파일이 없어요: ' + it.name); return; }
  if (!root.media.some(m => m.path === p)) await importFiles([p]);
  const m = root.media.find(x => x.path === p); if (!m) return;
  if (!trackId) {
    const t0 = start ?? time, dur = libDur(it) || m.duration || 3, label = LIB_KINDS[kind].track;
    const free = (t) => !project.clips.some(c => c.track === t.id && c.start < t0 + dur && c.start + c.dur > t0);
    const named = project.tracks.find(t => t.name === label && free(t));
    if (named) trackId = named.id;
    else { const nt = { id: 'tr' + uid(), name: label }; project.tracks.push(nt); trackId = nt.id; }   // 이름 붙은 빈 트랙(효과음·BGM)을 새로
  }
  addMediaClip(m, trackId || null, start ?? null, libClipOpts(it));
}
// BGM 두 번 누르기 = 쓸 구간 정하기 (2026-12-29 사용자): 하이라이트만 잘라 저장해 두면 넣을 때마다 조절하지 않아도 됨. 처음 열면 가장 크게 울리는 곳부터 30초를 골라 둠
async function openBgmCut(it) {
  const p = libPath('bgm', it); if (!fs.existsSync(p)) { toast('보관함 파일이 없어요: ' + it.name); return; }
  stopLibPreview();
  const D = it.dur, MIN = Math.min(0.5, D), src = { path: p, type: 'audio', hasAudio: true };
  let a = 0, b = D, v0 = 0, v1 = D, edge = 'a', touched = !!it.cut, pk = null, at = null;   // a·b = 고른 구간, v0·v1 = 화면에 보이는 구간, at = 멈춘 재생선
  if (it.cut) [a, b] = it.cut;
  const m = document.createElement('div'); m.className = 'modal bgm-cut'; m.tabIndex = -1;
  m.innerHTML = `<div class="modal-box"><h2>쓸 구간 정하기 — ${escapeHtml(it.name)}</h2><canvas></canvas><div class="bc-info"><button class="p">${icon('play')}</button><span class="t"></span><button class="w">전체</button></div><div class="mini">양 끝을 끌어 길이 조절 · 가운데를 끌면 통째로 이동 · 누르면 거기부터 듣기 · 휠 = 확대 · ←→ = 0.1초(Shift 0.01초) · Space = 듣기</div><div class="btns"><button class="c">취소</button><button class="accent o">저장</button></div></div>`;
  document.body.appendChild(m); m.focus();
  const cv = m.querySelector('canvas'), W = cv.clientWidth, H = cv.clientHeight, dpr = devicePixelRatio || 1, g = cv.getContext('2d');
  cv.width = W * dpr; cv.height = H * dpr; g.scale(dpr, dpr);
  const px = (e) => e.clientX - cv.getBoundingClientRect().left;
  const X = (t) => (t - v0) / (v1 - v0) * W, T = (x) => v0 + x / W * (v1 - v0), clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const ts = (t) => { const n = Math.round(t * 100) / 100, s = n % 60; return `${Math.floor(n / 60)}:${s < 10 ? '0' : ''}${s.toFixed(2)}`; };
  const draw = () => {
    g.clearRect(0, 0, W, H); g.fillStyle = '#17181b'; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(34,211,223,.14)'; g.fillRect(X(a), 0, X(b) - X(a), H);
    if (pk) for (let x = 0; x < W; x += 2) {
      const i0 = Math.floor(T(x) * 100), i1 = Math.max(i0 + 1, Math.floor(T(x + 2) * 100)); let s = 0; for (let i = i0; i < i1; i++) s += ((pk[i] || 0) / 255) ** 2;   // 평균이라 조용한 곳·후렴이 구별됨
      const h = Math.max(1, s / (i1 - i0) * (H - 10)); g.fillStyle = T(x) >= a && T(x) < b ? '#22d3df' : '#55585f'; g.fillRect(x, (H - h) / 2, 1.4, h);
    } else { g.fillStyle = '#8a8c93'; g.font = '12px sans-serif'; g.fillText('소리를 읽는 중…', 12, 20); }
    g.fillStyle = '#fff'; g.fillRect(X(a) - 1.5, 0, 3, H); g.fillRect(X(b) - 1.5, 0, 3, H);
    const now = libAudio ? libAudio.currentTime : at; if (now != null) { g.fillStyle = '#ffd34d'; g.fillRect(X(now) - .75, 0, 1.5, H); }
    m.querySelector('.t').textContent = `${ts(a)} – ${ts(b)} · ${(b - a).toFixed(2)}초`; m.querySelector('.p').classList.toggle('on', !!libAudio);
  };
  const play = (t) => { openLibAudio('bgm', it); at = t; playLibRange(libAudio, t, b); const loop = () => { if (!m.isConnected) return; if (!libAudio) at = null; draw(); if (libAudio) requestAnimationFrame(loop); }; loop(); };
  const toggle = () => { if (libAudio) stopLibPreview(); else play(a); };
  const setEdge = (t) => { touched = true; if (edge === 'a') a = clamp(t, 0, b - MIN); else b = clamp(t, a + MIN, D); draw(); };
  const hit = (x) => Math.abs(x - X(a)) < 8 && Math.abs(x - X(a)) <= Math.abs(x - X(b)) ? 'a' : Math.abs(x - X(b)) < 8 ? 'b' : null;
  cv.onpointerdown = (e) => {
    if (e.button) return; cv.setPointerCapture(e.pointerId);
    const x0 = px(e), h = hit(x0), a0 = a, b0 = b, inside = T(x0) > a && T(x0) < b; let moved = false;
    if (h) { edge = h; stopLibPreview(); }
    cv.onpointermove = (ev) => {
      if (!moved && Math.abs(px(ev) - x0) < 3) return; moved = true;
      if (h) setEdge((h === 'a' ? a0 : b0) + T(px(ev)) - T(x0));
      else if (inside) { stopLibPreview(); touched = true; const d = clamp(T(px(ev)) - T(x0), -a0, D - b0); a = a0 + d; b = b0 + d; draw(); }
    };
    cv.onpointerup = () => { cv.onpointermove = hover; cv.onpointerup = null; if (!moved && !h && inside) play(T(x0)); };
  };
  const hover = (e) => { cv.style.cursor = hit(px(e)) ? 'ew-resize' : T(px(e)) > a && T(px(e)) < b ? 'grab' : 'default'; };
  cv.onpointermove = hover;
  cv.onwheel = (e) => {
    e.preventDefault(); const len = v1 - v0;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) v0 = clamp(v0 + e.deltaX / W * len, 0, D - len), v1 = v0 + len;
    else { const n = clamp(len * Math.exp(clamp(e.deltaY, -60, 60) * 0.004), Math.min(4, D), D), c = T(px(e)); v0 = clamp(c - px(e) / W * n, 0, D - n); v1 = v0 + n; }
    draw();
  };
  const close = () => { stopLibPreview(); m.remove(); };
  const save = () => {
    const d = loadLib(), x = d.bgm.find(y => y.file === it.file); close(); if (!x) return;
    if (b - a > D - 0.01) delete x.cut; else x.cut = [+a.toFixed(3), +b.toFixed(3)];
    saveLib(d); renderLib('bgm'); toast(x.cut ? `「${it.name}」은 이제 ${(b - a).toFixed(1)}초 구간만 들어가요` : `「${it.name}」 전체가 들어가요`, 2500);
  };
  m.querySelector('.p').onclick = () => { toggle(); m.focus(); }; m.querySelector('.w').onclick = () => { touched = true; a = 0; b = D; v0 = 0; v1 = D; draw(); m.focus(); };
  m.querySelector('.c').onclick = close; m.querySelector('.o').onclick = save;
  m.onkeydown = (e) => {
    e.stopPropagation(); const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.key === 'Escape') close(); else if (e.key === 'Enter') save(); else if (e.code === 'Space') toggle(); else if (k) { stopLibPreview(); setEdge((edge === 'a' ? a : b) + k * (e.shiftKey ? 0.01 : 0.1)); } else return;
    e.preventDefault();
  };
  draw();
  const hi = it.cut ? 0 : await libHighlight(it);
  if (!touched && D > 40) { a = hi; b = Math.min(D, hi + 30); }
  if (!(pk = peaksOf(src))) { await analyzeMedia(src); pk = peaksOf(src) || Buffer.alloc(0); }
  if (m.isConnected) draw();
}
function renderLib(kind) {
  const box = $('#libList-' + kind); if (!box) return;
  const q = ($('#libSearch-' + kind).value || '').trim().toLowerCase();
  const all = loadLib()[kind].filter(it => !q || it.name.toLowerCase().includes(q));
  const favOnly = localStorage.getItem('libFavOnly-' + kind) === '1';   // 즐겨찾기만 보기 (2026-12-19 사용자)
  $('#libFavOnly-' + kind).classList.toggle('on', favOnly);
  const items = [...all.filter(it => it.fav), ...(favOnly ? [] : all.filter(it => !it.fav))];   // 즐겨찾기 먼저 (각각 원래 순서)
  box.innerHTML = '';
  $('#libEmpty-' + kind).classList.toggle('hidden', loadLib()[kind].length > 0);
  for (const it of items) {
    const row = document.createElement('div'); row.className = 'lib-row'; row.draggable = true;
    row.title = '끌어서 타임라인에 놓기 · ▶ 미리 듣기 · ' + (kind === 'bgm' ? '두 번 누르면 쓸 구간 정하기 · 우클릭으로 이름 바꾸기' : '이름 더블클릭(또는 우클릭)으로 이름 바꾸기') + ' — 파일 이름은 그대로';
    row.innerHTML = `<button class="lib-play" title="미리 듣기">${icon('play')}</button><span class="lib-name">${escapeHtml(it.name)}</span><span class="lib-dur${it.cut ? ' cut' : ''}">${fmt(libDur(it), false)}</span><span class="lib-db" title="이 소리 음량(−30~+30dB) — 미리 듣기와 타임라인에 넣을 때. 휠 = 1dB(Shift 0.1dB) · 두 번 누르면 0dB"><input class="lib-ivol" draggable="false" value="${fmtDb(volToDb(libItemVol(it)))}"><span>dB</span></span><button class="lib-add" title="재생 위치에 넣기">＋</button><button class="lib-fav${it.fav ? ' on' : ''}" title="${it.fav ? '즐겨찾기 빼기' : '즐겨찾기 추가'}"><svg viewBox="0 0 24 24"><path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/></svg></button>`;
    { const iv = row.querySelector('.lib-ivol');
      const setDb = (d, save) => {
        d = Math.round(Math.max(LIB_DB_MIN, Math.min(LIB_DB_MAX, d)) * 10) / 10; const v = Math.abs(d) < 0.05 ? 1 : dbToVol(d);
        it.vol = v; iv.value = fmtDb(d);
        if (libPlayingIt && libPlayingIt.file === it.file) { libPlayingIt.vol = v; applyLibVolume(); }
        if (save) { const dd = loadLib(), x = dd[kind].find(y => y.file === it.file); if (x) { if (v === 1) delete x.vol; else x.vol = +v.toFixed(5); saveLib(dd); } }
      };
      const cur = () => volToDb(libItemVol(it));
      iv.addEventListener('mousedown', (e) => e.stopPropagation()); iv.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
      iv.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') iv.blur(); if (e.key === 'Escape') { iv.value = fmtDb(cur()); iv.blur(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setDb(cur() + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 1), true); } });
      iv.addEventListener('focus', () => iv.select());
      iv.addEventListener('change', () => { const n = parseFloat(String(iv.value).replace(/[^\d.+-]/g, '')); setDb(isFinite(n) ? n : cur(), true); });
      iv.addEventListener('wheel', (e) => { e.preventDefault(); e.stopPropagation(); setDb(cur() + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.1 : 1), true); }, { passive: false });
      iv.ondblclick = () => setDb(0, true);
      row.querySelector('.lib-add').onclick = (e) => { e.stopPropagation(); libToTimeline(kind, it, null, typeof time === 'number' ? time : undefined); }; }
    row.querySelector('.lib-play').onclick = (e) => { e.stopPropagation(); toggleLibPreview(kind, it, row); };
    // 이름 바꾸기: 보관함에 보이는 이름만 바뀌고 실제 파일 이름은 그대로 (2026-12-20 사용자)
    const rename = async () => { const n = await prompt2('이름 바꾸기 (강냉컷 안에서만 — 파일 이름은 그대로)', it.name); if (!n || n === it.name) return; const d = loadLib(); const x = d[kind].find(y => y.file === it.file); if (x) { x.name = n; saveLib(d); renderLib(kind); } };
    if (kind === 'bgm') row.addEventListener('click', (e) => { if (e.detail === 2 && !e.target.closest('button, .lib-db')) { e.stopPropagation(); openBgmCut(it); } });
    else row.querySelector('.lib-name').addEventListener('click', (e) => { if (e.detail === 2) { e.stopPropagation(); rename(); } });   // 끌기 되는 줄이라 dblclick 대신 두 번째 클릭
    row.querySelector('.lib-fav').onclick = (e) => { e.stopPropagation(); const d = loadLib(), x = d[kind].find(y => y.file === it.file); if (!x) return; x.fav = !x.fav; if (!x.fav) delete x.fav; saveLib(d); renderLib(kind); };
    row.addEventListener('contextmenu', (e) => {   // 오른쪽 클릭: 이름 바꾸기 · 보관함에서 빼기
      e.preventDefault(); e.stopPropagation();
      popMenu([...(kind === 'bgm' ? [['쓸 구간 정하기…', '', true, () => openBgmCut(it)]] : []), ['이름 바꾸기', '', true, rename], ['보관함에서 빼기…', '', true, remove]], e.clientX, e.clientY);
    });
    const remove = async () => {
      const r = await ipcRenderer.invoke('confirm', { type: 'question', buttons: ['빼기', '취소'], defaultId: 1, cancelId: 1, message: `「${it.name}」을(를) 보관함에서 뺄까요?`, detail: '이미 타임라인에 넣은 소리는 그대로 남아요.' });
      if (r !== 0) return;
      stopLibPreview();
      const d = loadLib(); d[kind] = d[kind].filter(y => y.file !== it.file); saveLib(d);
      // 프로젝트에서 쓰는 중이면 파일은 남겨 둠 (지우면 그 클립이 비어 버림)
      const usedSomewhere = root && root.media.some(m => m.path === libPath(kind, it));
      if (!usedSomewhere) { try { await ipcRenderer.invoke('trash', libPath(kind, it)); } catch { } }
      renderLib(kind);
    };
    // 끌어 놓기는 미디어 칸과 똑같이 (흐린 자리 표시·자석·맞는 줄 찾기) — 놓을 때 프로젝트 미디어로 가져옴 (2026-12-19 사용자)
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/media', 'lib:' + kind + ':' + it.file); e.dataTransfer.effectAllowed = 'copy';
      dragMediaItem = { id: 'lib:' + kind + ':' + it.file, type: 'audio', duration: libDur(it) || 3, name: it.name, _lib: { kind, it } }; dragMediaList = []; noDragImage(e);
    });
    row.addEventListener('dragend', () => { dragMediaItem = null; dragMediaList = []; hideDropPh(); });
    box.appendChild(row);
  }
}
// 중복 파일 정리 (2026-12-19 사용자): 내용(바이트)이 똑같은 파일끼리 묶어 하나만 남김 — 즐겨찾기 > 먼저 넣은 것 순으로 남김
async function dedupLib(kind) {
  const crypto = require('crypto'), d = loadLib(), groups = new Map();
  for (const it of d[kind]) {
    let h; try { h = crypto.createHash('sha1').update(fs.readFileSync(libPath(kind, it))).digest('hex') + (it.cut || ''); } catch { continue; }   // 같은 곡이라도 잘라 둔 구간이 다르면 중복 아님
    if (!groups.has(h)) groups.set(h, []); groups.get(h).push(it);
  }
  const drop = [];
  for (const g of groups.values()) if (g.length > 1) { g.sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || (a.added || 0) - (b.added || 0)); drop.push(...g.slice(1)); }
  if (!drop.length) { toast('중복 파일이 없어요'); return; }
  const r = await ipcRenderer.invoke('confirm', { type: 'question', buttons: ['정리', '취소'], defaultId: 0, cancelId: 1, message: `똑같은 파일 ${drop.length}개를 보관함에서 뺄까요?`, detail: drop.slice(0, 12).map(x => '· ' + x.name).join('\n') + (drop.length > 12 ? `\n… 외 ${drop.length - 12}개` : '') + '\n\n같은 내용 중 하나는 남아요. 파일은 휴지통으로 가요(프로젝트에서 쓰는 중이면 남겨 둠).' });
  if (r !== 0) return;
  stopLibPreview();
  const gone = new Set(drop.map(x => x.file));
  const d2 = loadLib(); d2[kind] = d2[kind].filter(y => !gone.has(y.file)); saveLib(d2);
  for (const it of drop) { const p = libPath(kind, it); if (!(root && root.media.some(m => m.path === p))) { try { await ipcRenderer.invoke('trash', p); } catch { } } }
  renderLib(kind); toast(`중복 ${drop.length}개를 정리했어요`, 2500);
}
{ const b = $('#libHi'), paint = () => b.classList.toggle('on', libHiOn()); paint(); b.onclick = () => { localStorage.setItem('libHi', libHiOn() ? '0' : '1'); paint(); }; }
for (const kind of Object.keys(LIB_KINDS)) {
  if ($('#libDedup-' + kind)) $('#libDedup-' + kind).onclick = () => dedupLib(kind);
  $('#libFavOnly-' + kind).onclick = () => { const on = localStorage.getItem('libFavOnly-' + kind) === '1'; localStorage.setItem('libFavOnly-' + kind, on ? '0' : '1'); renderLib(kind); };
  $('#libAdd-' + kind).onclick = async () => addToLib(kind, await ipcRenderer.invoke('open-files', { title: LIB_KINDS[kind].label + ' 보관함에 넣기', properties: ['openFile', 'multiSelections'], filters: [{ name: '소리', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'mp4', 'mov', 'mkv', 'webm'] }] }));
  { const inp = $('#libSearch-' + kind); let before = '';
    const go = (any) => { const v = inp.value.trim(), id = ytId(v); if (!id && !(any && kind === 'sfx' && isUrl(v))) return false; before = ''; urlToLib(kind, id ? 'https://www.youtube.com/watch?v=' + id : v); return true; };
    inp.addEventListener('input', () => { const jump = inp.value.length - before.length > 8; before = inp.value; if (!go(jump)) renderLib(kind); });   // 붙여 넣으면 바로, 손으로 치면 엔터
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) go(true); }); }
  { const vb = $('#libVol-' + kind), vv = $('#libVolV-' + kind);
    if (vb) { vb.value = Math.round(libMaster(kind) * 100); vv.textContent = vb.value + '%'; if (typeof paintRange === 'function') paintRange(vb);
      vb.oninput = () => { localStorage.setItem('libVol-' + kind, String(+vb.value / 100)); vv.textContent = vb.value + '%'; if (typeof paintRange === 'function') paintRange(vb); applyLibVolume(); }; } }
  $('#libSearch-' + kind).addEventListener('keydown', (e) => e.stopPropagation());
  // 이 보관함 화면에 파일을 끌어 놓으면 보관함으로 (프로젝트 미디어가 아니라)
  // 받는 칸 = 보관함 화면 전체(목록 아래 빈 곳 포함, .lib-view 가 창 높이를 채움). 안쪽 줄을 지날 때 깜박이지 않게 들어오고 나간 수를 셈
  const view = $('#view-lib-' + kind);
  view.dataset.dropMsg = `어디에 놓아도 내 ${LIB_KINDS[kind].label}에 추가`;
  let depth = 0;
  view.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { depth++; view.classList.add('drop'); } });
  view.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; view.classList.add('drop'); } });
  view.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; view.classList.remove('drop'); } });
  view.addEventListener('drop', (e) => {
    depth = 0; view.classList.remove('drop');
    if (!e.dataTransfer.files.length) return;
    e.preventDefault(); e.stopPropagation();
    addToLib(kind, [...e.dataTransfer.files].map(f => (webUtils && webUtils.getPathForFile) ? webUtils.getPathForFile(f) : f.path).filter(Boolean));
  });
}
document.querySelectorAll('.tabs [data-tab^="lib-"]').forEach(b => b.addEventListener('click', () => { stopLibPreview(); renderLib(b.dataset.tab.slice(4)); }));
