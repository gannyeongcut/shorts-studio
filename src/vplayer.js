// 새 재생기(시험) — 영상 장면을 강냉컷이 직접 풀어서 미리보기에 씀 (2026-12-20 사용자 「새 재생기로 가자」)
// 기본 재생기는 컷마다 <video> 를 열고 currentTime 으로 옮겨서, 짧은 컷이 많으면 같은 원본을 동시에 여러 번 풀며 멈췄음.
// 여기서는 mediabunny(파일 뜯기 + WebCodecs 하드웨어 풀기, MPL-2.0, src/lib)로 컷마다 「칸」 하나를 만들고,
// 칸은 재생 중이면 앞으로 나올 장면을 몇 장 미리 풀어 두고(queue), 멈춰 있으면 그 시각 장면 한 장만 꺼냄.
// 줄(트랙)마다 지금 컷 + 다음 컷 2개까지만 칸을 둠. 소리는 src/vaudio.js(준비 전인 컷만 기본 재생기가 <audio> 로 대신).
// 못 여는 파일은 failed 로 표시 → 그 컷만 기본 재생기가 맡음.
// 끌기(2026-12-20 사용자, OpenReel 링 버퍼 + FreeCut 끌기 저장소 생각): 풀린 장면을 원본 화질 그대로 원본별로 모아 둠
// (한도 = 설정 「그래픽 메모리」, 자동이면 그래픽카드 메모리의 1/6 · 최대 2GB ≈ 1080p 240장 ≈ 10초). 처음엔 640px 로 줄였는데, 9:16 꽉 채우기면
// 원본 1px 이 미리보기에서 1.19px 로 커져서 줄인 장면은 흐렸음(2026-12-20 사용자 「우리 것만 열화할 이유 있나?」).
// 재생선을 끌면 모아 둔 장면을 바로 보여 줌(그대로 최종 화질). 없으면 앞으로 끌 때는 풀던 자리에서 이어서 풀고 끄는 쪽으로 몇 장 더 풀어 둠,
// 뒤로 끌 때는 1초 앞에서부터 풀어 그 사이를 다 모아 둠(다음 뒤로 끌기는 바로 나옴). 멀리 뛸 때만 그 자리에서 새로 풂.
'use strict';
const MB = require('./lib/mediabunny.cjs');

// 풀린 장면(VideoFrame)은 받자마자 칸의 그림판에 옮겨 그리고 바로 돌려줌 — 디코더는 내준 장면을 몇 장 넘게 돌려받지 못하면 멈추고,
// 지금 컷·다음 컷 디코더가 같이 장면을 쥐고 있으면 서로 막혀 재생 속도를 겨우 따라갔음 (시험: 혼자면 5초 분량 121장을 0.26초, 10장 쥐면 8장에서 멈춤)
const AHEAD = 2.5;       // 몇 초 앞 컷부터 칸을 만들어 둘지
const BEHIND = 0.5;      // 재생 중 풀기가 이만큼(초) 뒤처지면 지금 자리로 건너뜀
// 「미리 풀기 양」(설정): 줄마다 준비할 다음 컷 수 · 칸마다 미리 풀어 둘 장면 수(1080p 한 장 ≈ 8MB) · 앞으로 끌 때 더 풀어 둘 장면 수(FreeCut 은 3장)
const LEVELS = { low: { next: 1, maxq: 3, ahead: 2 }, normal: { next: 2, maxq: 5, ahead: 4 }, high: { next: 3, maxq: 6, ahead: 6 } };
const BACK_FILL = 1.0;   // 뒤로 끌다 모아 둔 게 없으면 이만큼(초) 앞에서부터 풀어 모아 둠
const SCRUB_JUMP = 1.5;  // 멈춰서 앞으로 이만큼(초) 안이면 풀던 자리에서 이어서 풂

function createVPlayer(dep) {
  // dep: { pathOf(clip) → 파일 경로|null, srcTime(clip, t) → 원본 시각, requestDraw(), cacheBytes() → 끌기용 장면 모음 한도(바이트), level() → 'low'|'normal'|'high' }
  const LV = () => LEVELS[dep.level && dep.level()] || LEVELS.normal;
  const CACHE_BYTES = () => (dep.cacheBytes && dep.cacheBytes()) || 1e9;
  const files = new Map();     // 경로 → { input, track, ready, failed }
  const slots = new Map();     // 클립 id → 칸
  const lastShown = new Map(); // 줄 → 마지막으로 보인 { img, w, h } (새 칸이 아직 장면이 없을 때 대신 보여 줌)
  const stat = { opened: 0, restarts: 0, stills: 0, failed: 0, hits: 0, cached: 0 };
  // ── 끌기용 장면 모음 (원본마다 시각 순 정렬, 전체에서 오래 넣은 것부터 버림) ──
  const ring = [];             // 넣은 순서 [{ f, e }]
  let ringBytes = 0;
  const inUse = (cv) => { for (const s of slots.values()) if (s.img === cv) return true; for (const v of lastShown.values()) if (v.img === cv) return true; return false; };
  function findC(f, t) {        // t 를 덮는 장면 (ts ≤ t < ts+dur)
    const a = f.cache; let lo = 0, hi = a.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].ts <= t + 1e-4) { k = m; lo = m + 1; } else hi = m - 1; }
    if (k < 0) return null;
    // 장면 끝 = 길이가 있으면 그만큼, 없으면(mkv 는 0 으로 옴) 바로 다음 장면 시각(0.1초 안일 때), 그것도 없으면 0.045초
    const e = a[k], nx = a[k + 1];
    const end = e.dur > 0 ? e.ts + e.dur : (nx && nx.ts - e.ts < 0.1 ? nx.ts : e.ts + 0.045);
    return t < end - 1e-6 ? e : null;
  }
  function addC(f, it) {
    if (!f.cache || findC(f, it.ts)) return;
    let cv = null;
    const need = it.w * it.h * 4;
    while (ring.length && ringBytes + need > CACHE_BYTES()) {   // 한도를 넘으면 오래 넣은 것부터 버림 (지금 화면에 보이는 그림판은 다시 안 씀)
      const old = ring.shift(); const a = old.f.cache, i = a ? a.indexOf(old.e) : -1; if (i >= 0) a.splice(i, 1);
      ringBytes -= old.e.cv.width * old.e.cv.height * 4; if (!cv && !inUse(old.e.cv)) cv = old.e.cv;
    }
    const cw = it.w, ch = it.h;
    if (!cv || cv.width !== cw || cv.height !== ch) { cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; }
    try { cv.getContext('2d', { alpha: false }).drawImage(it.cv, 0, 0, cw, ch); } catch { return; }
    const e = { cv, ts: it.ts, dur: it.dur, w: it.w, h: it.h, cached: true };
    const a = f.cache; let i = a.length; while (i > 0 && a[i - 1].ts > e.ts) i--; a.splice(i, 0, e);
    ring.push({ f, e }); ringBytes += cw * ch * 4; stat.cached++;
  }

  function file(p) {
    let f = files.get(p);
    if (f) return f;
    f = { input: null, track: null, failed: false, ok: false, cache: [] };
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
    const it = { cv, ts: sample.timestamp, dur: sample.duration || 0, w, h };
    closeS(sample);
    return it;
  }
  const give = (s, it) => { if (it && !it.cached && s.free.length < LV().maxq + 3) s.free.push(it.cv); };
  function makeSlot(clip, p) {
    const f = file(p);
    const s = { id: clip.id, track: clip.track, path: p, f, sink: null, gen: 0, q: [], free: [], shown: null, img: null, shownFor: null,
      mode: null, itStart: 0, ended: false, wake: null, stillBusy: false, stillWant: null, dead: false,
      sit: null, cur: null, peek: null };   // sit = 멈춤용으로 풀던 자리(이어 풀기), cur = 거기서 마지막으로 푼 큰 장면, peek = 미리 하나 더 푼 것
    slots.set(clip.id, s);
    return s;
  }
  function sinkOf(s) { if (!s.sink && s.f.ok) s.sink = new MB.VideoSampleSink(s.f.track); return s.sink; }
  function show(s, it) {
    if (s.shown && s.shown !== it && s.shown !== s.cur) give(s, s.shown);
    s.shown = it; s.img = it.cv;
  }
  function stopPump(s) { s.gen++; for (const x of s.q) give(s, x); s.q.length = 0; s.mode = null; s.ended = false; if (s.wake) { s.wake(); s.wake = null; } }
  // 재생: t 부터 장면을 차례로 풀어 queue 에 maxq 장까지 쌓아 둠
  async function pump(s, t) {
    stopPump(s); stat.restarts++;
    const gen = s.gen; s.mode = 'play'; s.itStart = t;
    await s.f.ready; if (gen !== s.gen || !s.f.ok) return;
    const it = sinkOf(s).samples(Math.max(0, t));
    try {
      while (gen === s.gen && !s.dead) {
        if (s.q.length >= LV().maxq) { await new Promise(r => { s.wake = r; }); continue; }
        const r = await it.next();
        if (gen !== s.gen || s.dead) { r.value && closeS(r.value); break; }
        if (r.done) { s.ended = true; break; }
        const g = grab(s, r.value); addC(s.f, g); s.q.push(g);
        if (s.q.length === 1) dep.requestDraw();
      }
    } catch (e) { if (!s.f.disposed) console.warn('[새 재생기] 풀기 오류', e); }
    finally { try { await it.return(); } catch { } }
  }
  // 멈춤용 풀기 닫기
  async function closeSit(s) {
    const it = s.sit; s.sit = null;
    if (s.peek) { give(s, s.peek); s.peek = null; }
    if (s.cur && s.cur !== s.shown) give(s, s.cur); s.cur = null;
    if (it) { try { await it.return(); } catch { } }
  }
  // 멈춤: 그 시각 장면. 모아 둔 장면이 있으면 바로 보여 주고(원본 화질), 없으면 풂
  async function still(s, t) {
    if (s.stillWant != null && Math.abs(t - s.stillWant) > 1e-6) s.dir = t > s.stillWant ? 1 : -1;
    s.stillWant = t;
    const hit = s.f.ok && findC(s.f, t);
    if (hit) { if (s.shown !== hit) { show(s, hit); stat.hits++; dep.requestDraw(); } s.shownFor = t; }
    if (s.stillBusy) return;
    s.stillBusy = true;
    try {
      await s.f.ready;
      for (;;) {
        while (!s.dead && s.f.ok && s.stillWant != null && s.shownFor !== s.stillWant && s.mode !== 'play') {
          const want = s.stillWant; stat.stills++;
          const h = findC(s.f, want);
          if (h) { if (s.shown !== h) { show(s, h); stat.hits++; dep.requestDraw(); } s.shownFor = want; continue; }
          // 뒤로 갔거나 멀리 뛰었으면 새로 풂(뒤로 끄는 중이면 1초 앞에서부터), 아니면 풀던 자리에서 이어서
          const ref = s.cur || s.peek;
          if (!s.sit || !ref || (s.cur && want < s.cur.ts - 1e-4) || want - ref.ts > SCRUB_JUMP) {
            await closeSit(s); s.sit = sinkOf(s).samples(Math.max(0, s.dir < 0 ? want - BACK_FILL : want));
          }
          while (!s.dead && s.mode !== 'play') {
            if (s.cur && s.cur.ts + Math.max(s.cur.dur, 0.001) > s.stillWant + 1e-4 && s.cur.ts <= s.stillWant + 1e-4) break;   // 이미 그 장면
            let it = s.peek; s.peek = null;
            if (!it) { const r = await s.sit.next(); if (s.dead || s.mode === 'play') { r.value && closeS(r.value); break; } if (r.done) break; it = grab(s, r.value); addC(s.f, it); }
            if (it.ts <= s.stillWant + 1e-4) { if (s.cur && s.cur !== s.shown) give(s, s.cur); s.cur = it; }
            else { s.peek = it; break; }
            if (s.stillWant < s.cur.ts - 1e-4 || s.stillWant - s.cur.ts > SCRUB_JUMP) break;   // 끄는 사이 뒤로 갔거나 멀리 뜀 → 바깥에서 새로
          }
          if (s.dead || s.mode === 'play') break;
          if (s.cur && s.cur.ts <= want + 1e-4 && !findC(s.f, s.stillWant)) { show(s, s.cur); dep.requestDraw(); }
          else { const h2 = findC(s.f, want); if (h2 && s.shown !== h2) { show(s, h2); dep.requestDraw(); } }
          if (s.stillWant === want) s.shownFor = want;
        }
        // 앞으로 끄는 중이면 끄는 쪽으로 몇 장 더 풀어 모아 둠 (새 요청이 오면 바로 그만)
        if (s.dead || s.mode === 'play' || s.dir <= 0 || !s.sit || !s.f.ok) break;
        let n = 0;
        while (n < LV().ahead && s.shownFor === s.stillWant && !s.dead && s.mode !== 'play') {
          let it = s.peek; s.peek = null;
          if (!it) { const r = await s.sit.next(); if (s.dead || s.mode === 'play') { r.value && closeS(r.value); break; } if (r.done) break; it = grab(s, r.value); addC(s.f, it); }
          if (s.cur && s.cur !== s.shown) give(s, s.cur); s.cur = it; n++;
        }
        if (s.shownFor === s.stillWant || s.dead || s.mode === 'play') break;   // 그새 새 요청이 왔으면 한 번 더
      }
    } catch (e) { if (!s.f.disposed) console.warn('[새 재생기] 장면 꺼내기 오류', e); }
    s.stillBusy = false;
  }
  function kill(s, keepAsLast) {
    s.dead = true; stopPump(s); closeSit(s);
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
      for (const c of L.next.slice(0, LV().next)) keep.add(c.id);
    }
    for (const s of [...slots.values()]) if (!keep.has(s.id)) kill(s, true);
    for (const L of byTrack.values()) {
      for (const c of [...L.act, ...L.next.slice(0, LV().next)]) {
        const p = dep.pathOf(c);
        let s = slots.get(c.id);
        if (s && s.path !== p) { kill(s, false); s = null; }
        if (!s) s = makeSlot(c, p);
        const active = L.act.includes(c);
        const target = active ? dep.srcTime(c, t) : c.in;
        if (playing) {
          if (s.sit) closeSit(s);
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
    lastShown.clear(); ring.length = 0; ringBytes = 0;
    for (const f of files.values()) { f.disposed = true; try { f.input && f.input.dispose && f.input.dispose(); } catch { } }
    files.clear();
  }
  // 한도를 낮췄으면 바로 줄임
  function trimCache() {
    while (ring.length && ringBytes > CACHE_BYTES()) { const old = ring.shift(); const a = old.f.cache, i = a ? a.indexOf(old.e) : -1; if (i >= 0) a.splice(i, 1); ringBytes -= old.e.cv.width * old.e.cv.height * 4; }
  }
  function stats() { return { ...stat, slots: slots.size, queued: [...slots.values()].reduce((a, s) => a + s.q.length, 0) }; }
  return { handles, sync, source, blank, busy, resetAll, stats, slots, trimCache, cacheUsed: () => ringBytes };
}
module.exports = { createVPlayer };
