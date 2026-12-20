// 새 재생기(시험) — 영상 장면을 강냉컷이 직접 풀어서 미리보기에 씀 (2026-12-20 사용자 「새 재생기로 가자」)
// 기본 재생기는 컷마다 <video> 를 열고 currentTime 으로 옮겨서, 짧은 컷이 많으면 같은 원본을 동시에 여러 번 풀며 멈췄음.
// 여기서는 mediabunny(파일 뜯기 + WebCodecs 하드웨어 풀기, MPL-2.0, src/lib)로 컷마다 「칸」 하나를 만들고,
// 칸은 재생 중이면 앞으로 나올 장면을 몇 장 미리 풀어 두고(queue), 멈춰 있으면 그 시각 장면 한 장만 꺼냄.
// 줄(트랙)마다 지금 컷 + 다음 컷 2개까지만 칸을 둠. 소리는 기본 재생기가 그대로 맡음(영상 파일도 <audio> 로만 엶).
// 못 여는 파일은 failed 로 표시 → 그 컷만 기본 재생기가 맡음.
'use strict';
const MB = require('./lib/mediabunny.cjs');

const MAXQ = 5;          // 칸마다 미리 풀어 둘 장면 수 (1080p 한 장 ≈ 8MB)
// 풀린 장면(VideoFrame)은 받자마자 칸의 그림판에 옮겨 그리고 바로 돌려줌 — 디코더는 내준 장면을 몇 장 넘게 돌려받지 못하면 멈추고,
// 지금 컷·다음 컷 디코더가 같이 장면을 쥐고 있으면 서로 막혀 재생 속도를 겨우 따라갔음 (시험: 혼자면 5초 분량 121장을 0.26초, 10장 쥐면 8장에서 멈춤)
const AHEAD = 2.5;       // 몇 초 앞 컷부터 칸을 만들어 둘지
const NEXT_PER_TRACK = 2;  // 줄마다 미리 준비할 다음 컷 수
const BEHIND = 0.5;      // 재생 중 풀기가 이만큼(초) 뒤처지면 지금 자리로 건너뜀

function createVPlayer(dep) {
  // dep: { pathOf(clip) → 파일 경로|null, srcTime(clip, t) → 원본 시각, requestDraw() }
  const files = new Map();     // 경로 → { input, track, ready, failed }
  const slots = new Map();     // 클립 id → 칸
  const lastShown = new Map(); // 줄 → 마지막으로 보인 { img, w, h } (새 칸이 아직 장면이 없을 때 대신 보여 줌)
  const stat = { opened: 0, restarts: 0, stills: 0, failed: 0 };

  function file(p) {
    let f = files.get(p);
    if (f) return f;
    f = { input: null, track: null, failed: false, ok: false };
    f.ready = (async () => {
      try {
        f.input = new MB.Input({ source: new MB.FilePathSource(p), formats: MB.ALL_FORMATS });
        f.track = await f.input.getPrimaryVideoTrack();
        if (!f.track || !(await f.track.canDecode())) throw new Error('풀 수 없는 영상');
        f.ok = true; stat.opened++;
      } catch (e) { if (f.disposed) return; f.failed = true; stat.failed++; console.warn('[새 재생기] 못 엶 → 기본 재생기로', p, e && e.message); dep.requestDraw(); }
    })();
    files.set(p, f);
    return f;
  }
  // 이 컷을 새 재생기가 맡을 수 있나 (모르면 일단 맡음 — 열기 실패가 확인되면 그때 기본 재생기로)
  function handles(clip) {
    if (clip.type !== 'video') return false;
    const p = dep.pathOf(clip); if (!p) return false;
    return !file(p).failed;
  }

  const closeS = (s) => { try { s && s.close(); } catch { } };
  // 장면 한 장 = { cv(그림판), ts(원본 시각), w, h }. 그림판은 칸마다 돌려 씀
  function grab(s, sample) {
    const w = sample.displayWidth, h = sample.displayHeight;
    let cv = s.free.pop();
    if (!cv || cv.width !== w || cv.height !== h) { cv = document.createElement('canvas'); cv.width = w; cv.height = h; }
    try { const g = cv.getContext('2d', { alpha: false }); sample.draw(g, 0, 0, w, h); } catch (e) { console.warn('[새 재생기] 장면 옮기기 오류', e); }
    const it = { cv, ts: sample.timestamp, w, h };
    closeS(sample);
    return it;
  }
  const give = (s, it) => { if (it && s.free.length < MAXQ + 2) s.free.push(it.cv); };
  function makeSlot(clip, p) {
    const f = file(p);
    const s = { id: clip.id, track: clip.track, path: p, f, sink: null, gen: 0, q: [], free: [], shown: null, img: null, shownFor: null,
      mode: null, itStart: 0, ended: false, wake: null, stillBusy: false, stillWant: null, dead: false };
    slots.set(clip.id, s);
    return s;
  }
  function sinkOf(s) { if (!s.sink && s.f.ok) s.sink = new MB.VideoSampleSink(s.f.track); return s.sink; }
  function show(s, it) {
    if (s.shown && s.shown !== it) give(s, s.shown);
    s.shown = it; s.img = it.cv;
  }
  function stopPump(s) { s.gen++; for (const x of s.q) give(s, x); s.q.length = 0; s.mode = null; s.ended = false; if (s.wake) { s.wake(); s.wake = null; } }
  // 재생: t 부터 장면을 차례로 풀어 queue 에 MAXQ 장까지 쌓아 둠
  async function pump(s, t) {
    stopPump(s); stat.restarts++;
    const gen = s.gen; s.mode = 'play'; s.itStart = t;
    await s.f.ready; if (gen !== s.gen || !s.f.ok) return;
    const it = sinkOf(s).samples(Math.max(0, t));
    try {
      while (gen === s.gen && !s.dead) {
        if (s.q.length >= MAXQ) { await new Promise(r => { s.wake = r; }); continue; }
        const r = await it.next();
        if (gen !== s.gen || s.dead) { r.value && closeS(r.value); break; }
        if (r.done) { s.ended = true; break; }
        s.q.push(grab(s, r.value));
        if (s.q.length === 1) dep.requestDraw();
      }
    } catch (e) { if (!s.f.disposed) console.warn('[새 재생기] 풀기 오류', e); }
    finally { try { await it.return(); } catch { } }
  }
  // 멈춤: 그 시각 장면 한 장 (끄는 동안 계속 바뀌면 마지막 것만 다시 꺼냄)
  async function still(s, t) {
    s.stillWant = t;
    if (s.stillBusy) return;
    s.stillBusy = true;
    try {
      await s.f.ready;
      while (!s.dead && s.f.ok && s.stillWant != null && s.shownFor !== s.stillWant && s.mode !== 'play') {
        const want = s.stillWant;
        const sm = await sinkOf(s).getSample(Math.max(0, want)); stat.stills++;
        if (s.dead || s.mode === 'play') { closeS(sm); break; }
        if (sm) { show(s, grab(s, sm)); s.shownFor = want; dep.requestDraw(); } else s.shownFor = want;
      }
    } catch (e) { if (!s.f.disposed) console.warn('[새 재생기] 장면 꺼내기 오류', e); }
    s.stillBusy = false;
  }
  function kill(s, keepAsLast) {
    s.dead = true; stopPump(s);
    if (keepAsLast && s.shown) {
      lastShown.set(s.track, { img: s.img, w: s.shown.w, h: s.shown.h });
    }
    s.shown = null; s.img = null;
    slots.delete(s.id);
  }

  // 매 화면 갱신마다: 칸 배정 + 칸마다 재생/멈춤 맞추기
  function sync(clips, t, playing, force) {
    const byTrack = new Map();
    for (const c of clips) {
      if (!handles(c)) continue;
      const active = t >= c.start && t < c.start + c.dur + Math.max(0, c._post || 0);
      const soon = !active && c.start > t && c.start - t <= AHEAD;
      if (!active && !soon) continue;
      let L = byTrack.get(c.track); if (!L) byTrack.set(c.track, L = { act: [], next: [] });
      (active ? L.act : L.next).push(c);
    }
    const keep = new Set();
    for (const L of byTrack.values()) {
      L.next.sort((a, b) => a.start - b.start);
      for (const c of L.act) keep.add(c.id);
      for (const c of L.next.slice(0, NEXT_PER_TRACK)) keep.add(c.id);
    }
    for (const s of [...slots.values()]) if (!keep.has(s.id)) kill(s, true);
    for (const L of byTrack.values()) {
      for (const c of [...L.act, ...L.next.slice(0, NEXT_PER_TRACK)]) {
        const p = dep.pathOf(c);
        let s = slots.get(c.id);
        if (s && s.path !== p) { kill(s, false); s = null; }
        if (!s) s = makeSlot(c, p);
        const active = L.act.includes(c);
        const target = active ? dep.srcTime(c, t) : c.in;
        if (playing) {
          if (force || s.mode !== 'play') { pump(s, target); continue; }
          // 뒤로 갔거나, 너무 뒤처졌으면 지금 자리에서 다시
          const lastTs = s.q.length ? s.q[s.q.length - 1].ts : (s.shown ? s.shown.ts : s.itStart);
          if (active && (target < s.itStart - 0.05 || (target - lastTs > BEHIND && !s.ended))) pump(s, target);
        } else {
          if (s.mode === 'play') stopPump(s);
          if (force || s.shownFor !== target) still(s, target);
        }
      }
    }
  }
  // 그리기: 그 시각까지의 마지막 장면
  function source(clip, t, playing) {
    const s = slots.get(clip.id);
    if (s && s.mode === 'play') {
      const target = dep.srcTime(clip, t) + 1e-4;
      let took = false;
      while (s.q.length && s.q[0].ts <= target) { show(s, s.q.shift()); took = true; }
      if (took && s.wake) { s.wake(); s.wake = null; }
    }
    if (s && s.img) {
      return { src: s.img, w: s.shown.w, h: s.shown.h };
    }
    const fb = lastShown.get(clip.track);   // 새 컷이 아직 장면이 없으면 같은 줄의 마지막 장면
    return fb && fb.img ? { src: fb.img, w: fb.w, h: fb.h } : null;
  }
  // 장면이 없어 화면이 비는 중인가 (「불러오는 중」 표시용)
  function blank(clip) { const s = slots.get(clip.id); return !(s && s.img) && !lastShown.get(clip.track); }
  function busy(clip) { const s = slots.get(clip.id); return !s || s.stillBusy || (!s.img); }
  function resetAll() {
    for (const s of [...slots.values()]) kill(s, false);
    lastShown.clear();
    for (const f of files.values()) { f.disposed = true; try { f.input && f.input.dispose && f.input.dispose(); } catch { } }
    files.clear();
  }
  function stats() { return { ...stat, slots: slots.size, queued: [...slots.values()].reduce((a, s) => a + s.q.length, 0) }; }
  return { handles, sync, source, blank, busy, resetAll, stats, slots };
}
module.exports = { createVPlayer };
