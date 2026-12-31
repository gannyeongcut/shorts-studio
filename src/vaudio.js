// 새 재생기(시험)의 소리 — Web Audio 로 컷마다 예약해서 틂 (2026-12-20 사용자 「소리도 새 재생기로 틀고 배속 문제를 따로 해결」)
// · 컷마다 쓰는 구간만 ffmpeg 로 미리 풀어 AudioBuffer 로 둠. 배속은 내보내기와 같은 atempo 로 미리 늘이고 줄여서
//   음높이가 그대로고, 미리보기 소리 = 내보낸 소리. 미리보기 배속(×1.5 등)도 같이 넣어 만듦.
// · 「이 시각에 시작」으로 예약해서 찾기(seek)가 없음. 재생 시계 = 소리 시계(AudioContext.currentTime).
// · 한 번 맞출 때 (소리 시계, 타임라인 시각) 한 쌍을 잡고 모든 컷을 그 기준으로 예약 (OpenReel 방식 — 줄끼리 안 어긋나게).
// · 아직 못 만든 컷은 기본 재생기가 <audio> 로 대신 틀고, 다 되면 20ms 겹치며 바꿔 끼움.
// · 음량·페이드·키프레임은 만들 때 안 넣고 GainNode 로 (바꿔도 다시 안 만듦).
'use strict';

const SR = 48000;
const AHEAD = 0.3;           // 몇 초 앞까지 예약해 둘지
const START_LEAD = 0.02;     // 지금 바로 시작하는 컷은 20ms 뒤에 (예약이 늦지 않게)
const SWAP_FADE = 0.02;      // 중간부터 틀 때 들어오는 겹치기
const PREFETCH = 20;         // 재생선에서 몇 초 안의 컷부터 먼저 만들지 (그 밖도 차례로 다 만듦)
const MAX_JOBS = 3;          // ffmpeg 동시 실행 수
const BUDGET = 400e6;        // 소리 보관 한도(바이트) — 1초 ≈ 0.38MB

function createVAudio(dep) {
  // dep: { ctx() → AudioContext, ffmpeg() → 경로, spawn, srcOf(clip) → 파일 경로|null, gainOf(clip, t) → 음량, out(ctx) → 소리를 내보낼 곳, requestDraw() }
  const bufs = new Map();      // 키 → { buf, bytes, used, state: 'wait'|'run'|'ok'|'fail', pri }
  const sched = new Map();     // 클립 id → { src, gain, sig, start(ctx 시각), rampUntil }
  let jobs = 0, bytes = 0;
  const clock = { on: false, ctx0: 0, tl0: 0, rate: 1 };
  const stat = { made: 0, failed: 0, makeMs: 0, scheduled: 0, swaps: 0 };

  const tempoOf = (c, rate) => (c.speed || 1) * rate;
  function keyOf(c, rate) {
    const p = dep.srcOf(c); if (!p) return null;
    const sp = c.speed || 1;
    return p + '|' + c.in.toFixed(4) + '|' + (c.dur * sp).toFixed(4) + '|' + tempoOf(c, rate).toFixed(5);
  }
  function atempo(s) {
    if (Math.abs(s - 1) < 1e-4) return [];
    const out = [];
    while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5; }
    while (s > 2) { out.push('atempo=2'); s /= 2; }
    out.push('atempo=' + s.toFixed(5));
    return out;
  }
  // 컷 소리 만들기 — 내보내기와 같은 순서: 자르기 → 시각 0부터 → atempo
  async function make(key, c, rate) {
    const e = bufs.get(key); e.state = 'run'; jobs++;
    const p = dep.srcOf(c), sp = c.speed || 1, len = c.dur * sp, t0 = performance.now();
    // 1초 앞에서 뛰어들어 풀고(-ss), 원래 시각을 살린 채(-copyts) 내보내기와 같은 atrim 으로 샘플 단위로 자름
    // — -ss 자리에서 바로 자르면 뛰어든 자리가 샘플 단위로 안 맞아 몇 ms 어긋났음 (시험: 1.167배 컷 163샘플)
    let st = 0; try { st = await dep.startOf(p); } catch { }   // 파일 시작 시각(mp3 는 보통 0.025초) — -copyts 라 더해 줘야 내보내기와 같은 자리
    const pre = Math.max(0, c.in + st - 1);
    const af = [`atrim=start=${(c.in + st).toFixed(4)}:end=${(c.in + st + len).toFixed(4)}`, 'asetpts=PTS-STARTPTS', ...atempo(tempoOf(c, rate)), `aformat=sample_fmts=flt:sample_rates=${SR}:channel_layouts=stereo`].join(',');
    const args = ['-hide_banner', '-loglevel', 'error', '-ss', pre.toFixed(4), '-copyts', '-i', p, '-vn', '-af', af, '-f', 'f32le', '-'];
    const pr = dep.spawn(dep.ffmpeg(), args, { windowsHide: true });
    const out = [];
    pr.stdout.on('data', d => out.push(d));
    pr.stderr.on('data', () => { });
    const done = (ok) => {
      jobs--;
      if (bufs.get(key) !== e) { pump(); return; }   // 그새 지워짐
      if (!ok) { e.state = 'fail'; stat.failed++; pump(); return; }
      const raw = Buffer.concat(out), n = Math.floor(raw.length / 8);
      if (!n) { e.state = 'fail'; stat.failed++; pump(); return; }
      const f = new Float32Array(raw.buffer, raw.byteOffset, n * 2);
      const buf = dep.ctx().createBuffer(2, n, SR), L = buf.getChannelData(0), Rc = buf.getChannelData(1);
      for (let i = 0, j = 0; i < n; i++, j += 2) { L[i] = f[j]; Rc[i] = f[j + 1]; }
      e.buf = buf; e.bytes = n * 8; bytes += e.bytes; e.state = 'ok'; e.used = performance.now();
      stat.made++; stat.makeMs += performance.now() - t0;
      trim(); pump(); dep.requestDraw();
    };
    pr.on('error', () => done(false));
    pr.on('close', code => done(code === 0));
  }
  const queue = [];   // [{ key, c, rate }]
  function pump() {
    while (jobs < MAX_JOBS && queue.length) {
      queue.sort((a, b) => bufs.get(a.key).pri - bufs.get(b.key).pri);
      const j = queue.shift(); const e = bufs.get(j.key);
      if (!e || e.state !== 'wait') continue;
      make(j.key, j.c, j.rate);
    }
  }
  function trim() {   // 한도를 넘으면 오래 안 쓴 것부터 (예약 중인 건 안 지움)
    if (bytes <= BUDGET) return;
    const live = new Set([...sched.values()].map(s => s.key));
    const list = [...bufs.entries()].filter(([k, e]) => e.state === 'ok' && !live.has(k)).sort((a, b) => a[1].used - b[1].used);
    for (const [k, e] of list) { if (bytes <= BUDGET) break; bytes -= e.bytes; bufs.delete(k); }
  }
  const audible = (c) => (c.type === 'audio' || c.type === 'video') && dep.srcOf(c);
  // 만들 컷 고르기 (매 화면 갱신마다 불림 — 가벼움)
  function prepare(clips, t, rate) {
    const seen = new Set();
    for (const c of clips) {
      if (!audible(c)) continue;
      const key = keyOf(c, rate); if (!key) continue;
      const end = c.start + c.dur, d = t < c.start ? c.start - t : t > end ? (t - end) * 2 : 0;
      const pri = d < PREFETCH ? d : PREFETCH + d;
      seen.add(key);
      let e = bufs.get(key);
      if (!e) { e = { state: 'wait', pri, used: 0, bytes: 0 }; bufs.set(key, e); queue.push({ key, c: { ...c }, rate }); }
      else e.pri = pri;
    }
    // 편집으로 안 쓰게 된 것 중 아직 안 만든 건 버림
    for (let i = queue.length - 1; i >= 0; i--) if (!seen.has(queue[i].key)) { const e = bufs.get(queue[i].key); if (e && e.state === 'wait') bufs.delete(queue[i].key); queue.splice(i, 1); }
    pump();
  }
  function ready(c, rate) { const k = keyOf(c, rate); const e = k && bufs.get(k); return !!(e && e.state === 'ok'); }

  // ── 시계 ──
  // 소리 장치가 멈추면(이어폰 뽑기·장치 바뀜 등) 소리 시계가 안 감 → 0.25초 넘게 그대로면 컴퓨터 시계로 이어 가고,
  // 소리 시계가 다시 가면 그 자리에서 이어 붙임 (거꾸로 안 감) — FreeCut 의 Clock 생각
  function play(t, rate) {
    stopAll(); const ac = dep.ctx();
    Object.assign(clock, { on: true, ctx0: ac.currentTime, tl0: t, rate, lastC: ac.currentTime, lastW: performance.now() / 1000, lastT: t, wall: false, w0: 0, wt0: 0 });
  }
  function now() {
    const c = dep.ctx().currentTime, w = performance.now() / 1000;
    if (c !== clock.lastC) {
      if (clock.wall) { clock.wall = false; clock.tl0 = clock.lastT; clock.ctx0 = c; stopAll(); stat.wallBack = (stat.wallBack || 0) + 1; }   // 소리 시계가 돌아옴 → 이어 붙이고 다시 예약
      clock.lastC = c; clock.lastW = w;
    } else if (!clock.wall && w - clock.lastW > 0.25) { clock.wall = true; clock.w0 = w; clock.wt0 = clock.lastT; stat.wallMode = (stat.wallMode || 0) + 1; }
    const t = clock.wall ? clock.wt0 + (w - clock.w0) * clock.rate : clock.tl0 + (c - clock.ctx0) * clock.rate;
    clock.lastT = Math.max(clock.lastT, t);
    return clock.lastT;
  }
  function stop() { clock.on = false; stopAll(); }
  function stopAll() { for (const s of sched.values()) kill(s); sched.clear(); }
  function kill(s) { try { s.src.stop(); } catch { } try { s.src.disconnect(); s.gain.disconnect(); } catch { } }

  // 재생 중 매 화면 갱신마다: 곧 나올 컷 예약, 바뀐 컷 다시 예약, 음량 맞추기
  function sync(clips, playing) {
    if (!playing || !clock.on || clock.wall) { if (sched.size) stopAll(); return; }   // 컴퓨터 시계로 가는 동안은 소리가 안 나니 예약 안 함
    const ac = dep.ctx(), cNow = ac.currentTime, rate = clock.rate;
    const tNow = clock.tl0 + (cNow - clock.ctx0) * rate;   // 이번 예약의 기준 한 쌍 (cNow, tNow)
    const keep = new Set(), alive = new Set();
    for (const c of clips) {
      if (!audible(c)) continue;
      const old = sched.get(c.id);
      if (old) { const k = keyOf(c, rate); if (k && old.sig === k + '|' + c.start.toFixed(4) + '|' + c.dur.toFixed(4)) alive.add(c.id); }
      const end = c.start + c.dur;
      if (end <= tNow || c.start > tNow + AHEAD * rate) continue;
      const key = keyOf(c, rate), e = key && bufs.get(key);
      if (!e || e.state !== 'ok') continue;
      keep.add(c.id);
      const sig = key + '|' + c.start.toFixed(4) + '|' + c.dur.toFixed(4);
      let s = sched.get(c.id);
      if (s && s.sig !== sig) { kill(s); sched.delete(c.id); s = null; }
      const g = dep.gainOf(c, Math.max(tNow, c.start));
      if (!s) {
        const tl = Math.max(c.start, tNow + START_LEAD * rate);
        const when = cNow + (tl - tNow) / rate, off = (tl - c.start) / rate;
        if (off >= e.buf.duration - 0.005) continue;
        const src = ac.createBufferSource(); src.buffer = e.buf;
        const gain = ac.createGain();
        src.connect(gain).connect(dep.out(ac));
        const mid = tl - c.start > 0.05;   // 컷 중간부터(되감기·바꿔 끼우기) → 짧게 겹치며 들어옴
        if (mid) { gain.gain.setValueAtTime(0, when); gain.gain.linearRampToValueAtTime(g, when + SWAP_FADE); stat.swaps++; }
        else gain.gain.setValueAtTime(g, Math.max(cNow, when - 0.001));
        src.start(when, off);
        src.stop(when + (end - tl) / rate + 0.01);
        s = { src, gain, sig, key, rampUntil: when + SWAP_FADE + 0.005, endCtx: when + (end - tl) / rate };
        sched.set(c.id, s); stat.scheduled++; e.used = performance.now();
        continue;
      }
      if (cNow > s.rampUntil) { const v = s.gain.gain; if (Math.abs(v.value - g) > 1e-3) v.setTargetAtTime(g, cNow, 0.008); }
    }
    // 끝난 컷은 예약해 둔 stop 이 끝냄 — 여기서 바로 끊으면 끝 몇 ms 가 잘림. 지워졌거나 바뀐 컷만 바로 끊음
    for (const [id, s] of [...sched]) if (!keep.has(id)) { if (alive.has(id) && s.endCtx > cNow - 0.05) continue; kill(s); sched.delete(id); }
  }
  function clear() { stop(); queue.length = 0; bufs.clear(); bytes = 0; }
  function stats() { return { ...stat, bufs: bufs.size, bytesMB: +(bytes / 1e6).toFixed(1), jobs, queued: queue.length, scheduled: sched.size }; }
  return { prepare, ready, play, now, stop, sync, clear, stats, isScheduled: (id) => sched.has(id), bufferOf: (c, rate) => { const k = keyOf(c, rate), e = k && bufs.get(k); return e && e.buf; }, get on() { return clock.on; } };
}
module.exports = { createVAudio };
