'use strict';
/* 강냉컷 폰 앱 — 그리기는 PC 강냉컷과 같은 render.js (www/render.js 는 ../src/render.js 를 복사한 것: npm run copy)
   PC 「폰으로 보내기」 파일(.kangcut.zip, 압축 없음)을 가져와 재생·간단 편집하고, 「PC로 보내기」로 고친 프로젝트(.json)를 돌려줌 */
const $ = (s) => document.querySelector(s);
const R = { renderFrame, transformAt, projectDuration, EFFECTS, registerEffect, FX, effVal, TEXT_ANIMS, registerTextAnim, ANIM_DEF, textBounds, fontPxOf, shiftKfs, trimToWindow, isActive, volumeAt };
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return String(m).padStart(2, '0') + ':' + s.toFixed(1).padStart(4, '0'); };
let toastT = 0;
function toast(msg, ms = 2600) { const el = $('#toast'); el.textContent = msg; el.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.add('hidden'), ms); }

// ── 저장소 (IndexedDB): pkgs = 가져온 파일, proj = 폰에서 고친 프로젝트 ──
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((res, rej) => { const q = indexedDB.open('kangcut', 1); q.onupgradeneeded = () => { q.result.createObjectStore('pkgs', { keyPath: 'id' }); q.result.createObjectStore('proj', { keyPath: 'id' }); }; q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  return dbP;
}
const tx = async (store, mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store, mode), st = t.objectStore(store), r = fn(st); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); };
const dbGet = (s, k) => tx(s, 'readonly', (st) => st.get(k));
const dbPut = (s, v) => tx(s, 'readwrite', (st) => st.put(v));
const dbDel = (s, k) => tx(s, 'readwrite', (st) => st.delete(k));
const dbAll = (s) => tx(s, 'readonly', (st) => st.getAll());

// ── 압축 없는 zip 읽기: 큰 영상도 통째로 안 읽고 그 부분만 잘라(slice) 씀 ──
async function readZip(blob) {
  const tl = Math.min(blob.size, 66000), tail = new DataView(await blob.slice(blob.size - tl).arrayBuffer());
  let eo = -1; for (let i = tl - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eo = i; break; }
  if (eo < 0) throw new Error('zip 파일이 아니에요');
  const n = tail.getUint16(eo + 10, true), cdSize = tail.getUint32(eo + 12, true), cdOff = tail.getUint32(eo + 16, true);
  const cd = new DataView(await blob.slice(cdOff, cdOff + cdSize).arrayBuffer()), dec = new TextDecoder(), map = new Map();
  for (let i = 0, p = 0; i < n; i++) {
    const method = cd.getUint16(p + 10, true), size = cd.getUint32(p + 20, true), nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), off = cd.getUint32(p + 42, true);
    map.set(dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl)), { off, size, method });
    p += 46 + nl + el + cl;
  }
  return {
    has: (name) => map.has(name),
    async blob(name, type) {
      const e = map.get(name); if (!e) return null;
      if (e.method !== 0) throw new Error('압축된 항목은 못 열어요: ' + name);
      const lh = new DataView(await blob.slice(e.off, e.off + 30).arrayBuffer()), ds = e.off + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
      return blob.slice(ds, ds + e.size, type || '');
    },
    async text(name) { const b = await this.blob(name); return b ? b.text() : null; },
  };
}
const MIME = { mp4: 'video/mp4', m4a: 'audio/mp4', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ttf: 'font/ttf', otf: 'font/otf' };

// ── 홈 ──
async function renderHome() {
  const list = (await dbAll('pkgs')).sort((a, b) => b.added - a.added), box = $('#plist');
  const edited = new Set((await dbAll('proj')).map((p) => p.id));
  box.innerHTML = list.length ? '' : '<p class="hint">아직 가져온 프로젝트가 없어요.</p>';
  for (const p of list) {
    const d = document.createElement('div'); d.className = 'pcard';
    d.innerHTML = `<div class="nm"><b>${esc(p.name)}</b><span>${(p.size / 1048576).toFixed(0)}MB · ${new Date(p.added).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}${edited.has(p.id) ? ' · 고친 것 있음' : ''}</span></div><button class="acc" data-a="open">열기</button><button data-a="del">지우기</button>`;
    d.querySelector('[data-a=open]').onclick = () => openPkg(p.id);
    d.querySelector('[data-a=del]').onclick = async () => { if (!confirm(`「${p.name}」을(를) 폰에서 지울까요? (PC 파일은 그대로)`)) return; await dbDel('pkgs', p.id); await dbDel('proj', p.id); renderHome(); };
    box.appendChild(d);
  }
}
$('#pick').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    toast('가져오는 중…', 60000);
    const z = await readZip(f), man = JSON.parse(await z.text('manifest.json') || 'null');
    if (!man || man.app !== 'kangcut') throw new Error('PC 강냉컷 「폰으로 보내기」로 만든 파일이 아니에요');
    const id = 'p' + Date.now();
    await dbPut('pkgs', { id, name: man.name || f.name, file: f, size: f.size, added: Date.now() });
    toast('가져왔어요'); renderHome();
  } catch (err) { toast('못 가져왔어요: ' + (err.message || err), 5000); }
};

// ── 열기 ──
let PK = null, P = null, zip = null, urls = new Map(), imgs = new Map(), mediaMap = new Map(), fxLoaded = false;
let time = 0, playing = false, p0 = 0, t0 = 0, sel = null, needDraw = true, undo = [], redo = [];
async function openPkg(id) {
  try {
    toast('여는 중…', 60000);
    PK = await dbGet('pkgs', id); zip = await readZip(PK.file);
    const man = JSON.parse(await zip.text('manifest.json'));
    const saved = await dbGet('proj', id);
    P = JSON.parse(saved ? saved.json : await zip.text('project.json'));
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls = new Map(); imgs = new Map(); mediaMap = new Map(P.media.map((m) => [m.id, m]));
    const files = [];
    for (const m of P.media) { const x = m.x_phone || {}; if (x.file) files.push(x.file); for (const s of x.segs || []) files.push(s.file); }
    for (const f of man.fonts || []) files.push(f.file);
    for (const f of files) { const b = await zip.blob(f, MIME[f.split('.').pop().toLowerCase()]); if (b) urls.set(f, URL.createObjectURL(b)); }
    await Promise.all((man.fonts || []).map(async (f) => { try { const ff = new FontFace(f.family, `url(${urls.get(f.file)})`); await ff.load(); document.fonts.add(ff); } catch (e) { console.warn('글꼴', f.family, e); } }));
    if (!fxLoaded && zip.has('my-effects.js')) {   // 내 효과 (PC 개인 파일 그대로)
      try { const m = { exports: {} }; new Function('module', 'exports', await zip.text('my-effects.js'))(m, m.exports); if (typeof m.exports === 'function') m.exports(R); fxLoaded = true; } catch (e) { console.warn(e); toast('내 효과를 못 읽었어요: ' + e.message, 4000); }
    }
    await Promise.all(P.media.filter((m) => m.type === 'image' && m.x_phone && urls.get(m.x_phone.file)).map((m) => new Promise((res) => { const im = new Image(); im.onload = () => { imgs.set(m.id, im); res(); }; im.onerror = res; im.src = urls.get(m.x_phone.file); })));
    undo = []; redo = []; sel = null; time = 0; playing = false;
    $('#home').classList.add('hidden'); $('#ed').classList.remove('hidden');
    $('#pname').textContent = PK.name;
    toast('열었어요', 1200);
    layout(); renderTL(); renderTools(); seek(0);
  } catch (e) { console.error(e); toast('못 열었어요: ' + (e.message || e), 5000); }
}
$('#bBack').onclick = () => { stopAll(); playing = false; $('#ed').classList.add('hidden'); $('#home').classList.remove('hidden'); renderHome(); };

// ── 저장 · 되돌리기 ──
let saveT = 0;
const snap = () => JSON.stringify({ tracks: P.tracks, clips: P.clips, notes: P.notes });
function commit(before) { undo.push(before); if (undo.length > 100) undo.shift(); redo = []; saveSoon(); renderTL(); renderTools(); needDraw = true; }
function saveSoon() { clearTimeout(saveT); saveT = setTimeout(() => dbPut('proj', { id: PK.id, json: JSON.stringify(P), modified: Date.now() }), 400); }
function restore(s) { const o = JSON.parse(s); P.tracks = o.tracks; P.clips = o.clips; P.notes = o.notes; if (sel && !P.clips.some((c) => c.id === sel)) sel = null; saveSoon(); renderTL(); renderTools(); needDraw = true; }
$('#bUndo').onclick = () => { if (!undo.length) return toast('되돌릴 게 없어요'); redo.push(snap()); restore(undo.pop()); };
$('#bRedo').onclick = () => { if (!redo.length) return toast('다시 할 게 없어요'); undo.push(snap()); restore(redo.pop()); };

// ── PC로 보내기: 고친 프로젝트(.json) ──
$('#bSend').onclick = async () => {
  const data = JSON.stringify({ format: 'kangcut-phone', v: 1, made: Date.now(), project: P });
  const name = (PK.name || '프로젝트').replace(/[\\/:*?"<>|]/g, '_') + ' (폰에서 고침).json';
  const cap = window.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform()) {
    try {
      const Filesystem = cap.registerPlugin('Filesystem'), Share = cap.registerPlugin('Share');
      const w = await Filesystem.writeFile({ path: name, data, directory: 'CACHE', encoding: 'utf8' });
      await Share.share({ title: name, text: 'PC 강냉컷 「메뉴 → 폰에서 고친 것 가져오기」로 여세요', files: [w.uri], dialogTitle: 'PC로 보내기' });
    } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast('보내기 실패: ' + (e.message || e), 5000); }
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = name; a.click();
};

// ── 재생: 클립마다 <video>/<audio> (폰용 구간 파일) ──
const els = new Map();   // key → { el, used }
const curEl = new Map(); // 클립 id → 지금 쓰는 el
function trackOf(c) { return P.tracks.find((t) => t.id === c.track); }
function segOf(m, srcT) { const ss = (m.x_phone && m.x_phone.segs) || []; return ss.find((s) => srcT >= s.s - 0.05 && srcT <= s.e + 0.05) || null; }
function sync(t) {
  const now = performance.now();
  for (const c of P.clips) {
    if (c.type !== 'video' && c.type !== 'audio') continue;
    const m = mediaMap.get(c.mediaId), tr = trackOf(c); if (!m || !tr || tr.hidden) continue;
    const active = R.isActive(c, t); if (!active) { const e = curEl.get(c.id); if (e && !e.paused) e.pause(); continue; }
    const sp = c.speed || 1, srcT = (c.in || 0) + (t - c.start) * sp;
    let file, base = 0;
    if (m.type === 'video') { const s = segOf(m, srcT); if (!s) continue; file = s.file; base = s.s; } else file = m.x_phone && m.x_phone.file;
    const url = file && urls.get(file); if (!url) continue;
    const key = c.id + '|' + file;
    let o = els.get(key);
    if (!o) {
      const el = document.createElement(m.type === 'video' ? 'video' : 'audio');
      el.preload = 'auto'; el.playsInline = true; el.setAttribute('playsinline', ''); el.src = url;
      el.addEventListener('seeked', () => { needDraw = true; }); el.addEventListener('loadeddata', () => { needDraw = true; });
      o = { el }; els.set(key, o);
    }
    o.used = now; curEl.set(c.id, o.el);
    const el = o.el, local = srcT - base;
    const vol = R.volumeAt ? R.volumeAt(c, t) : (c.volume == null ? 1 : c.volume);
    el.muted = !!(c.muted || c.noAudio || tr.muted || vol <= 0); el.volume = clamp(vol, 0, 1);
    if (Math.abs(el.playbackRate - sp) > 1e-3) el.playbackRate = sp;
    if (playing) {
      if (el.paused) { el.currentTime = Math.max(0, local); el.play().catch(() => { }); }
      else if (Math.abs(el.currentTime - local) > 0.3) el.currentTime = Math.max(0, local);
    } else {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - local) > 0.02) el.currentTime = Math.max(0, local);
    }
  }
  for (const [k, o] of els) if (now - o.used > 6000) { o.el.pause(); o.el.removeAttribute('src'); o.el.load(); els.delete(k); }   // 오래 안 쓴 것은 풀어 줌 (폰 영상 해독기 수가 적음)
}
function stopAll() { for (const o of els.values()) o.el.pause(); }
function sourceFor(c) {
  const m = mediaMap.get(c.mediaId); if (!m) return null;
  if (m.type === 'image') { const im = imgs.get(m.id); return im ? { src: im, w: im.naturalWidth, h: im.naturalHeight } : null; }
  const el = curEl.get(c.id); if (!el || el.readyState < 2) return null;
  return { src: el, w: m.w || el.videoWidth, h: m.h || el.videoHeight };
}
const dur = () => Math.max(0.1, R.projectDuration(P));
function seek(t, fromTL) { time = clamp(t, 0, dur()); if (playing) { p0 = performance.now(); t0 = time; } needDraw = true; if (!fromTL) followTL(); }
function setPlay(on) {
  playing = on; $('#bPlay').textContent = on ? '❚❚' : '▶';
  if (on) { if (time >= dur() - 0.05) time = 0; p0 = performance.now(); t0 = time; } else stopAll();
  needDraw = true;
}
$('#bPlay').onclick = () => setPlay(!playing);
let playUntil = null;   // 고른 애니메이션 한 번 보여 주기
function loop(now) {
  if (P && !$('#ed').classList.contains('hidden')) {
    if (playing) { time = t0 + (now - p0) / 1000; if (time >= dur() || (playUntil != null && time >= playUntil)) { time = Math.min(time, dur()); playUntil = null; setPlay(false); } }
    sync(time);
    if (playing || needDraw) { draw(); needDraw = false; }
    $('#tcur').textContent = fmt(time); $('#tdur').textContent = fmt(dur());
    if (playing) followTL();
  }
  requestAnimationFrame(loop);
}

// ── 미리보기 ──
const pv = $('#pv'), pctx = pv.getContext('2d');
function layout() {
  const box = $('#pvbox'), bw = box.clientWidth, bh = box.clientHeight, ar = P.width / P.height;
  let w = bw, h = bw / ar; if (h > bh) { h = bh; w = bh * ar; }
  const dpr = Math.min(2, devicePixelRatio || 1);
  pv.style.width = w + 'px'; pv.style.height = h + 'px';
  pv.width = Math.round(Math.min(P.width, w * dpr)); pv.height = Math.round(pv.width / ar);
  needDraw = true;
}
addEventListener('resize', () => { if (P) { layout(); renderTL(); } });
function clipBox(c, tf) {   // 화면에서 차지하는 네모 (프로젝트 px, 가운데·폭·높이)
  const W = P.width, H = P.height, cx = W / 2 + tf.x * W / 2, cy = H / 2 - tf.y * H / 2;
  if (c.type === 'text') { const b = R.textBounds(pctx, c, tf, W, H); return { cx, cy, w: b.w, h: b.h }; }
  const m = mediaMap.get(c.mediaId);
  if (c.type === 'compound' || !m || !m.w) return { cx, cy, w: W * tf.scale, h: H * tf.scale };
  const k = Math.min(W / m.w, H / m.h) * tf.scale; return { cx, cy, w: m.w * k, h: m.h * k };
}
function draw() {
  R.renderFrame(pctx, P, time, sourceFor, { scale: pv.width / P.width });
  const c = selClip();
  if (c && c.type !== 'audio' && c.type !== 'effect' && R.isActive(c, time)) {   // 고른 클립 테두리
    const k = pv.width / P.width, tf = R.transformAt(c, time), b = clipBox(c, tf);
    pctx.save(); pctx.translate(b.cx * k, b.cy * k); pctx.rotate((tf.rot || 0) * Math.PI / 180);
    pctx.strokeStyle = '#fff'; pctx.lineWidth = 2; pctx.strokeRect(-b.w * k / 2, -b.h * k / 2, b.w * k, b.h * k); pctx.restore();
  }
}
// 미리보기 손가락: 고른 클립 옮기기(한 손가락)·크기(두 손가락), 아무것도 안 골랐으면 누른 곳 클립 고르기
const touches = new Map(); let pvDrag = null;
function pvPoint(e) { const r = pv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * P.width, (e.clientY - r.top) / r.height * P.height]; }
function hitClip(px, py) {
  for (const tr of P.tracks) {
    if (tr.hidden) continue;
    const cs = P.clips.filter((c) => c.track === tr.id && c.type !== 'audio' && c.type !== 'effect' && R.isActive(c, time));
    for (const c of cs.reverse()) { const tf = R.transformAt(c, time), b = clipBox(c, tf), a = -(tf.rot || 0) * Math.PI / 180, dx = px - b.cx, dy = py - b.cy, rx = dx * Math.cos(a) - dy * Math.sin(a), ry = dx * Math.sin(a) + dy * Math.cos(a); if (Math.abs(rx) <= b.w / 2 && Math.abs(ry) <= b.h / 2) return c; }
  }
  return null;
}
$('#pvbox').addEventListener('pointerdown', (e) => {
  if (!P) return;
  touches.set(e.pointerId, pvPoint(e)); $('#pvbox').setPointerCapture(e.pointerId);
  if (touches.size === 1) {
    const [px, py] = pvPoint(e), hit = hitClip(px, py);
    let c = selClip();
    if (!c || c.type === 'audio' || c.type === 'effect' || !R.isActive(c, time) || (hit && hit !== c && !insideSel(px, py))) { if (hit) { sel = hit.id; renderTL(); renderTools(); needDraw = true; } c = hit; }
    if (!c) { sel = null; renderTL(); renderTools(); needDraw = true; pvDrag = null; return; }
    if (c.kfs && c.kfs.pos && c.kfs.pos.length) { pvDrag = null; toast('이 클립은 위치 키프레임이 있어서 폰에서는 못 옮겨요'); return; }
    pvDrag = { c, before: snap(), x0: c.x || 0, y0: c.y || 0, s0: c.scale == null ? 1 : c.scale, p: [px, py], moved: false };
  } else if (touches.size === 2 && pvDrag) {
    const [a, b] = [...touches.values()]; pvDrag.d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); pvDrag.s0 = pvDrag.c.scale == null ? 1 : pvDrag.c.scale;
  }
});
function insideSel(px, py) { const c = selClip(); if (!c || !R.isActive(c, time)) return false; const b = clipBox(c, R.transformAt(c, time)); return Math.abs(px - b.cx) <= b.w / 2 && Math.abs(py - b.cy) <= b.h / 2; }
$('#pvbox').addEventListener('pointermove', (e) => {
  if (!touches.has(e.pointerId)) return; touches.set(e.pointerId, pvPoint(e));
  if (!pvDrag) return;
  const c = pvDrag.c;
  if (touches.size >= 2 && pvDrag.d0) {
    if (c.kfs && c.kfs.scale && c.kfs.scale.length) return;
    const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    c.scale = +clamp(pvDrag.s0 * d / pvDrag.d0, 0.05, 20).toFixed(4); pvDrag.moved = true; needDraw = true;
  } else if (touches.size === 1) {
    const [px, py] = pvPoint(e);
    let nx = pvDrag.x0 + (px - pvDrag.p[0]) / (P.width / 2), ny = pvDrag.y0 - (py - pvDrag.p[1]) / (P.height / 2);
    if (Math.abs(nx) < 0.02) nx = 0; if (Math.abs(ny) < 0.012) ny = 0;   // 가운데 붙기
    if (Math.abs(px - pvDrag.p[0]) + Math.abs(py - pvDrag.p[1]) > 6) { c.x = +nx.toFixed(4); c.y = +ny.toFixed(4); pvDrag.moved = true; needDraw = true; }
  }
});
const pvUp = (e) => { touches.delete(e.pointerId); if (!touches.size && pvDrag) { if (pvDrag.moved) commit(pvDrag.before); pvDrag = null; } };
$('#pvbox').addEventListener('pointerup', pvUp); $('#pvbox').addEventListener('pointercancel', pvUp);

// ── 타임라인: 가운데 흰 선이 재생 위치, 밀어서 이동, 두 손가락으로 확대·축소 ──
const tl = $('#tl'), tlIn = $('#tlIn');
let pps = 60, tlProg = false;
const rowH = (tr) => (tr.main ? 46 : 34);
const half = () => tl.clientWidth / 2;
function clipLabel(c) {
  if (c.type === 'text') return c.text || '';
  if (c.type === 'effect') return (R.EFFECTS[c.fx] || {}).name || c.fx || '효과';
  if (c.type === 'compound') return c.name || '복합';
  const m = mediaMap.get(c.mediaId); return (m && m.name) || c.type;
}
function renderTL() {
  if (!P) return;
  const W = dur() * pps + tl.clientWidth;
  tlIn.style.width = W + 'px'; tlIn.innerHTML = '';
  for (const tr of P.tracks) {
    const row = document.createElement('div'); row.className = 'trow'; row.style.height = rowH(tr) + 'px'; row.style.width = W + 'px';
    if (tr.hidden) row.style.opacity = 0.4;
    for (const c of P.clips.filter((x) => x.track === tr.id)) {
      const d = document.createElement('div'); d.className = 'clip ' + c.type + (c.id === sel ? ' sel' : ''); d.dataset.id = c.id;
      d.style.left = (half() + c.start * pps) + 'px'; d.style.width = Math.max(4, c.dur * pps) + 'px';
      d.textContent = clipLabel(c);
      if (c.id === sel) d.insertAdjacentHTML('beforeend', '<i class="hd l"></i><i class="hd r"></i>');
      row.appendChild(d);
    }
    tlIn.appendChild(row);
  }
  tlIn.style.height = Math.max(tl.clientHeight, P.tracks.reduce((a, t) => a + rowH(t) + 1, 0) + 20) + 'px';
  followTL();
}
function followTL() { tlProg = true; tl.scrollLeft = time * pps; requestAnimationFrame(() => { tlProg = false; }); }
tl.addEventListener('scroll', () => { if (tlProg || playing || clipDrag) return; seek(tl.scrollLeft / pps, true); });
tl.addEventListener('click', (e) => {
  if (clipDrag && clipDrag.moved) return;
  const d = e.target.closest('.clip'); sel = d ? (sel === d.dataset.id ? null : d.dataset.id) : null;
  renderTL(); renderTools(); needDraw = true;
});
// 두 손가락 확대·축소
let pinch = null;
tl.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { const [a, b] = e.touches; pinch = { d0: Math.abs(a.clientX - b.clientX) || 1, pps0: pps }; } }, { passive: true });
tl.addEventListener('touchmove', (e) => { if (pinch && e.touches.length === 2) { e.preventDefault(); const [a, b] = e.touches; pps = clamp(pinch.pps0 * (Math.abs(a.clientX - b.clientX) || 1) / pinch.d0, 8, 600); renderTL(); } }, { passive: false });
tl.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });
// 고른 클립: 몸통을 끌면 옮기기, 양 끝 흰 손잡이를 끌면 길이
let clipDrag = null;
tlIn.addEventListener('pointerdown', (e) => {
  const d = e.target.closest('.clip.sel'); if (!d || pinch) return;
  const c = selClip(); if (!c) return;
  e.preventDefault(); d.setPointerCapture(e.pointerId);
  const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
  clipDrag = { c, mode, x0: e.clientX, s0: c.start, d0: c.dur, in0: c.in || 0, kfs0: c.kfs ? JSON.parse(JSON.stringify(c.kfs)) : null, before: snap(), moved: false, el: d };
});
tlIn.addEventListener('pointermove', (e) => {
  if (!clipDrag) return;
  const { c, mode } = clipDrag, dt = (e.clientX - clipDrag.x0) / pps;
  if (Math.abs(e.clientX - clipDrag.x0) > 4) clipDrag.moved = true; if (!clipDrag.moved) return;
  const m = mediaMap.get(c.mediaId), sp = c.speed || 1, media = (c.type === 'video' || c.type === 'audio') && m;
  const snapT = (t) => { const cand = [time, 0]; for (const x of P.clips) if (x !== c) cand.push(x.start, x.start + x.dur); for (const v of cand) if (Math.abs(v - t) * pps < 10) return v; return t; };
  if (mode === 'move') c.start = +Math.max(0, snapT(clipDrag.s0 + dt)).toFixed(4);
  else if (mode === 'l') {
    let ns = snapT(clipDrag.s0 + dt); ns = Math.min(ns, clipDrag.s0 + clipDrag.d0 - 0.1); ns = Math.max(ns, 0);
    if (media) ns = Math.max(ns, clipDrag.s0 - clipDrag.in0 / sp);
    const d = ns - clipDrag.s0; c.start = +ns.toFixed(4); c.dur = +(clipDrag.d0 - d).toFixed(4);
    if (media) c.in = +(clipDrag.in0 + d * sp).toFixed(4);
    if (clipDrag.kfs0) c.kfs = R.shiftKfs(clipDrag.kfs0, -d);
  } else {
    let ne = snapT(clipDrag.s0 + clipDrag.d0 + dt); ne = Math.max(ne, clipDrag.s0 + 0.1);
    if (media && m.duration) ne = Math.min(ne, clipDrag.s0 + (m.duration - clipDrag.in0) / sp);
    c.dur = +(ne - clipDrag.s0).toFixed(4);
  }
  clipDrag.el.style.left = (half() + c.start * pps) + 'px'; clipDrag.el.style.width = Math.max(4, c.dur * pps) + 'px';
  needDraw = true;
});
const clipUp = () => {
  if (!clipDrag) return;
  const { c, moved, before } = clipDrag;
  if (moved) {
    if (P.clips.some((x) => x !== c && x.track === c.track && x.start < c.start + c.dur - 1e-3 && x.start + x.dur > c.start + 1e-3)) { restore(before); toast('같은 줄의 다른 클립과 겹쳐서 되돌렸어요'); }
    else commit(before);
  }
  setTimeout(() => { clipDrag = null; }, 0);
};
tlIn.addEventListener('pointerup', clipUp); tlIn.addEventListener('pointercancel', clipUp);

// ── 도구 ──
const selClip = () => (P && sel ? P.clips.find((c) => c.id === sel) : null);
function renderTools() {
  const c = selClip(), b = [];
  if (!c) b.push(['T', '자막 추가', addText], ['✦', '효과 추가', () => effectSheet(null)]);
  else {
    b.push(['✂', '자르기', splitSel], ['🗑', '삭제', delSel]);
    if (c.type === 'text') b.push(['Aa', '글자', textSheet], ['▶', '애니메이션', animSheet]);
    if (c.type === 'effect') b.push(['✦', '효과 바꾸기', () => effectSheet(c)], ['▣', c.range === 'full' ? '범위: 화면 전체' : '범위: 영상 칸', toggleRange]);
    if (c.type === 'video' || c.type === 'audio') b.push(['🔈', c.muted ? '소리 켜기' : '소리 끄기', toggleMute]);
    b.push(['⧉', '복제', dupSel]);
  }
  const nav = $('#tools'); nav.innerHTML = '';
  for (const [i, l, fn] of b) { const x = document.createElement('button'); x.innerHTML = `<i>${i}</i>${esc(l)}`; x.onclick = fn; nav.appendChild(x); }
}
function splitSel() {
  const c = selClip(); if (!c) return;
  if (!(time > c.start + 0.02 && time < c.start + c.dur - 0.02)) return toast('흰 선(재생 위치)이 고른 클립 안에 있어야 잘라요');
  const before = snap(), a = R.trimToWindow(c, -1e9, time), b = R.trimToWindow(c, time, 1e9);
  b.id = 'c' + uid();
  if (a.anim) { a.anim = { ...a.anim }; delete a.anim.out; if (!a.anim.in) delete a.anim; }
  if (b.anim) { b.anim = { ...b.anim }; delete b.anim.in; if (!b.anim.out) delete b.anim; }
  const i = P.clips.indexOf(c); P.clips.splice(i, 1, a, b); sel = b.id;
  commit(before);
}
function delSel() {
  const c = selClip(); if (!c) return;
  const before = snap(), tr = trackOf(c);
  P.clips = P.clips.filter((x) => x !== c);
  if (tr && tr.main) for (const x of P.clips) if (x.track === c.track && x.start >= c.start + c.dur - 1e-3) x.start = +(x.start - c.dur).toFixed(4);   // 메인 영상은 빈틈을 당겨 메움
  sel = null; commit(before);
}
function dupSel() {
  const c = selClip(); if (!c) return;
  const before = snap(), d = JSON.parse(JSON.stringify(c)); d.id = 'c' + uid(); d.start = c.start + c.dur;
  if (P.clips.some((x) => x.track === c.track && x.start < d.start + d.dur - 1e-3 && x.start + x.dur > d.start + 1e-3)) d.track = newTrackFor(c.type === 'text' ? 'text' : 'other');
  P.clips.push(d); sel = d.id; commit(before);
}
function toggleMute() { const c = selClip(); const before = snap(); c.muted = !c.muted; if (!c.muted) delete c.muted; commit(before); }
function toggleRange() { const c = selClip(); const before = snap(); if (c.range === 'full') delete c.range; else c.range = 'full'; commit(before); }
const free = (trId, s, d) => !P.clips.some((x) => x.track === trId && x.start < s + d - 1e-3 && x.start + x.dur > s + 1e-3);
function newTrackFor(kind) {
  const tr = { id: 'tr' + uid(), name: kind === 'text' ? '글자' : kind === 'effect' ? '효과' : '레이어' };
  if (kind === 'effect') { tr.effect = true; const mi = P.tracks.findIndex((t) => t.main); P.tracks.splice(mi < 0 ? P.tracks.length : mi, 0, tr); }
  else { let i = 0; while (i < P.tracks.length && P.clips.some((c) => c.track === P.tracks[i].id && c.tpl)) i++; P.tracks.splice(i, 0, tr); }   // 템플릿 줄 바로 아래
  return tr.id;
}
function addText() {
  const before = snap();
  const like = P.clips.filter((c) => c.type === 'text' && c.start <= time + 0.01).sort((a, b) => b.start - a.start)[0] || P.clips.find((c) => c.type === 'text');
  const st = like ? JSON.parse(JSON.stringify(like)) : { font: 'GmarketSansTTFMedium', size: 10, color: '#ffffff', stroke: { color: '#000000', w: 0.4 }, x: 0, y: -0.3, scale: 1, rot: 0, opacity: 1 };
  for (const k of ['id', 'track', 'start', 'dur', 'kfs', 'kf', 'anim', 'fx', 'spans', 'special', 'tpl']) delete st[k];
  const c = Object.assign(st, { type: 'text', id: 'c' + uid(), text: '자막', start: +time.toFixed(3), dur: 2 });
  const tr = P.tracks.find((t) => !t.main && !t.effect && P.clips.some((x) => x.track === t.id && x.type === 'text') && P.clips.filter((x) => x.track === t.id).every((x) => x.type === 'text') && free(t.id, c.start, c.dur));
  c.track = tr ? tr.id : newTrackFor('text');
  P.clips.push(c); sel = c.id; commit(before); textSheet();
}

// ── 아래에서 올라오는 판 ──
function openSheet(title, html, onclose) { $('#shTitle').textContent = title; $('#shBody').innerHTML = html; $('#sheet').classList.remove('hidden'); $('#sheet').__close = onclose; }
function closeSheet() { $('#sheet').classList.add('hidden'); const f = $('#sheet').__close; $('#sheet').__close = null; if (f) f(); }
$('#shClose').onclick = closeSheet;
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
const COLORS = ['#ffffff', '#ffe600', '#ff2b2b', '#5ff5d0', '#a3fd20', '#ff7ab8', '#000000'];
function textSheet() {
  const c = selClip(); if (!c) return;
  const before = snap();
  openSheet('글자', `<textarea id="sTx">${esc(c.text)}</textarea>
    <div class="row"><label>색</label>${COLORS.map((k) => `<button class="sw ${String(c.color || '#ffffff').toLowerCase() === k ? 'on' : ''}" data-c="${k}" style="background:${k}"></button>`).join('')}</div>
    <div class="row"><label>크기</label><input type="range" id="sSz" min="3" max="40" step="0.5" value="${c.size || 10}"><span id="sSzV">${c.size || 10}</span></div>`,
    () => { if (snap() !== before) commit(before); });
  $('#sTx').oninput = (e) => { c.text = e.target.value; if (c.spans) delete c.spans; needDraw = true; };
  $('#shBody').querySelectorAll('.sw').forEach((b) => b.onclick = () => { c.color = b.dataset.c; if (c.spans) delete c.spans; $('#shBody').querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x === b)); needDraw = true; });
  $('#sSz').oninput = (e) => { c.size = +e.target.value; $('#sSzV').textContent = c.size; needDraw = true; };
}
let animSide = 'in';
function animSheet() {
  const c = selClip(); if (!c) return;
  const before = snap();
  const draw_ = () => {
    const a = c.anim || {}, cur = a[animSide] || '';
    const list = Object.entries(R.TEXT_ANIMS).filter(([, s]) => s.side === animSide || s.side === 'both');
    const dk = animSide === 'in' ? 'inDur' : 'outDur', dv = +(a[dk] == null ? R.ANIM_DEF[dk] : a[dk]);
    $('#shBody').innerHTML = `<div class="seg"><button data-s="in" class="${animSide === 'in' ? 'on' : ''}">인</button><button data-s="out" class="${animSide === 'out' ? 'on' : ''}">아웃</button></div>
      <div class="chips"><button data-k="" class="${cur ? '' : 'on'}">없음</button>${list.map(([k, s]) => `<button data-k="${k}" class="${k === cur ? 'on' : ''}">${s.mine ? '<span class="mine">내 전용</span>' : ''}${esc(s.name)}</button>`).join('')}</div>
      ${cur ? `<div class="row"><label>길이</label><input type="range" id="aD" min="0.1" max="${Math.max(0.2, Math.min(5, c.dur)).toFixed(2)}" step="0.05" value="${dv}"><span id="aDV">${dv.toFixed(2)}초</span></div>` : ''}`;
    $('#shBody').querySelectorAll('[data-s]').forEach((b) => b.onclick = () => { animSide = b.dataset.s; draw_(); });
    $('#shBody').querySelectorAll('[data-k]').forEach((b) => b.onclick = () => { c.anim = { ...(c.anim || {}) }; if (b.dataset.k) c.anim[animSide] = b.dataset.k; else delete c.anim[animSide]; if (!c.anim.in && !c.anim.out) delete c.anim; draw_(); needDraw = true; if (b.dataset.k) previewAnim(c); });
    const r = $('#aD'); if (r) { r.oninput = () => { c.anim[dk] = +r.value; $('#aDV').textContent = (+r.value).toFixed(2) + '초'; needDraw = true; }; r.onchange = () => previewAnim(c); }
  };
  openSheet('애니메이션', '', () => { if (snap() !== before) commit(before); });
  draw_();
}
function previewAnim(c) {   // 고른 부분만 한 번 재생
  const a = c.anim || {}, i = a.in ? (a.inDur == null ? R.ANIM_DEF.inDur : a.inDur) : 0, o = a.out ? (a.outDur == null ? R.ANIM_DEF.outDur : a.outDur) : 0;
  if (animSide === 'in' && i) { seek(c.start); playUntil = c.start + Math.min(c.dur, i + 0.5); }
  else if (animSide === 'out' && o) { seek(Math.max(c.start, c.start + c.dur - o - 0.3)); playUntil = c.start + c.dur - 0.01; }
  else return;
  setPlay(true); followTL();
}
function effectSheet(c) {
  const list = Object.entries(R.EFFECTS);
  if (!list.length) return toast('이 폰에는 효과가 없어요 (PC 개인 파일 my-effects.js 가 없던 파일)');
  openSheet(c ? '효과 바꾸기' : '효과 추가 (흰 선 자리)', `<div class="chips">${list.map(([k, E]) => `<button data-k="${k}" class="${c && c.fx === k ? 'on' : ''}">${esc(E.name || k)}</button>`).join('')}</div>`);
  $('#shBody').querySelectorAll('[data-k]').forEach((b) => b.onclick = () => {
    const before = snap(), E = R.EFFECTS[b.dataset.k];
    if (c) { c.fx = b.dataset.k; delete c.eff; }
    else {
      const d = E.dur || 0.3, s = +Math.max(0, time - d / 2).toFixed(3);
      const tr = P.tracks.find((t) => t.effect && free(t.id, s, d));
      const n = { type: 'effect', id: 'c' + uid(), fx: b.dataset.k, start: s, dur: d, in: 0, speed: 1, track: tr ? tr.id : newTrackFor('effect') };
      P.clips.push(n); sel = n.id;
    }
    closeSheet(); commit(before);
  });
}

renderHome();
requestAnimationFrame(loop);
