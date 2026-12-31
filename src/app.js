'use strict';
/* 강냉컷 — 편집기 본체 */
const { ipcRenderer, webUtils } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const R = require('./render.js');
const LIVE = require('./live.js');   // 바로 재생(장면 코드) — 2026-12-27

const $ = (s) => document.querySelector(s);
// 맥: 윈도우의 Ctrl 자리는 Command(⌘), Alt 자리는 Option(⌥). 맥의 Control+클릭은 우클릭이라 쓰지 않음
const IS_MAC = process.platform === 'darwin';
// 메모(탭·M 키·홈 「요청 남은」)를 쓸지 — 맥은 스킬 버튼(skills.js)으로 시키니 기본 꺼짐, 윈도우는 그대로 켜짐 (2026-12-30 사용자). 설정에서 바꾸고 다시 켜면 적용
const memoOn = (() => { const v = localStorage.getItem('memoOn'); return v == null ? !IS_MAC : v === '1'; })();
const modKey = (e) => IS_MAC ? e.metaKey : e.ctrlKey;
const ASSETS = path.join(__dirname, '..', 'assets');
const PREVIEW_SCALE = 2 / 3;            // 미리보기 캔버스 720x1280
const SNAP_PX = 8;
const COLORS = [
  ['#ffffff', '흰색'], ['#f9fe02', '노랑'], ['#ff8e25', '주황'], ['#fe0400', '빨강'], ['#ff7ab8', '분홍'],
  ['#f4c70f', '금색'], ['#3ad7ff', '하늘'], ['#7dff6a', '연두'], ['#000000', '검정']
];
const SPEEDS_DEF = [0.42, 0.5, 0.6, 0.7, 0.86, 0.94, 0.97, 0.99, 1, 1.2, 1.5, 2];
// 자주 쓰는 배속 — 사용자가 「+」로 넣고 오른쪽 클릭으로 뺌 (2026-12-18). localStorage 'speedList' 에 전체 목록
const speedList = () => { try { const a = JSON.parse(localStorage.getItem('speedList')); if (Array.isArray(a) && a.length) return a; } catch { } return SPEEDS_DEF.slice(); };
const saveSpeeds = (a) => localStorage.setItem('speedList', JSON.stringify([...new Set(a.map(x => +(+x).toFixed(2)))].sort((x, y) => x - y)));
function speedChipsHtml(attr, cur) {
  return speedList().map(s => `<button data-${attr}="${s}" class="${cur != null && Math.abs(cur - s) < 1e-4 ? 'on' : ''}" title="오른쪽 클릭 = 목록에서 빼기">${s}x</button>`).join('')
    + `<button class="spd-add" data-spadd="${attr}" title="자주 쓰는 배속 넣기">+</button>`;
}
// 칩 누르면 pick, 「+」는 숫자 칸으로 바뀌어 Enter 로 넣음, 오른쪽 클릭은 빼기
function bindSpeedChips(attr, pick) {
  insp.querySelectorAll(`[data-${attr}]`).forEach(b => {
    b.onclick = () => pick(+b.dataset[attr]);
    b.oncontextmenu = (e) => { e.preventDefault(); const v = +b.dataset[attr]; saveSpeeds(speedList().filter(x => Math.abs(x - v) > 1e-4)); toast(`자주 쓰는 배속에서 ${v}x 를 뺐어요`); renderInspector(); };
  });
  insp.querySelectorAll(`[data-spadd="${attr}"]`).forEach(b => b.onclick = () => {
    const inp = document.createElement('input'); inp.className = 'num spd-new'; inp.placeholder = '1.15'; b.replaceWith(inp); inp.focus();
    let fin = false; const done = (ok) => { if (fin) return; fin = true; const v = parseFloat(inp.value); if (ok && v > 0) { const nv = clamp(v, SPEED_MIN, SPEED_MAX); saveSpeeds([...speedList(), nv]); toast(`자주 쓰는 배속에 ${+nv.toFixed(2)}x 를 넣었어요`); } renderInspector(); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    inp.addEventListener('blur', () => done(true));
  });
}

let PATHS = { userData: os.tmpdir(), resources: '', videos: os.homedir() };
let FFMPEG = 'ffmpeg';

// ───────────────────────── 상태 ─────────────────────────
let project = null;          // 지금 편집 중인 범위 (복합 클립 안이면 그 안)
let root = null, scopePath = [];   // root = 저장되는 전체
let filePath = null;
let dirty = false;
let selection = [];               // clip id 배열
let time = 0;
let pps = 80;                     // 초당 픽셀
// ── 설정 (메뉴 > 설정) ──
const SETTINGS_DEF = {
  panSens: { label: '스페이스+끌기 이동 민감도', min: 0.2, max: 5, step: 0.1, def: 1, unit: '배', help: '스페이스를 누른 채 타임라인을 끌 때 아래 스크롤바가 마우스보다 얼마나 움직이나 (1 = 마우스와 똑같이)' },
  nudge1: { label: 'Alt + 방향키 이동 거리', min: 1, max: 50, step: 1, def: 1, unit: 'px', help: '영상·자막을 고르고 Alt+방향키를 누를 때 움직이는 픽셀 (1080×1920 기준)' },
  nudge5: { label: 'Ctrl + Alt + 방향키 이동 거리', min: 1, max: 50, step: 1, def: 5, unit: 'px', help: 'Ctrl·Alt를 누른 채 ↑↓ (← →는 클립 맨 앞·끝으로 재생선)' },
  nudge10: { label: 'Shift + 방향키 이동 거리', min: 1, max: 50, step: 1, def: 10, unit: 'px', help: '영상·자막을 고르고 Shift를 누른 채 방향키 (Alt를 같이 눌러도 됨)' },
  zoomSens: { label: '확대 버튼 민감도', min: 5, max: 100, step: 1, def: 25, unit: '%', help: '확대·축소 버튼 한 번에 컷 길이가 몇 % 늘어나거나 줄어드나 (기본 25%). 휠 확대는 캡컷처럼 정해진 단계로 움직여요' }
};
const setting = (k) => { const v = parseFloat(localStorage.getItem('set.' + k)); return isFinite(v) ? v : SETTINGS_DEF[k].def; };
const zoomStep = () => 1 + setting('zoomSens') / 100;
// 확대 막대는 로그 눈금: 0.3px/초(긴 영상 전체) ~ 1200px/초(프레임 단위)
// 확대 범위 = 캡컷과 같게 (2026-12-18): 최대 = 1프레임에 약 113px.
// 최소 = 프로젝트 전체가 타임라인 폭의 1/4 에 들어오는 크기 — 길이마다 달라짐 (캡컷 캡처 55초~24분 모두 끝이 같은 자리). 막대 양끝이 곧 이 두 값
const ZMAX = 3400;
const zmin = () => {
  const w = document.getElementById('tlScroll').clientWidth || 1200;
  const d = Math.max(1, (typeof project !== 'undefined' && project) ? R.projectDuration(project) : 60);
  return clamp(w * 0.25 / d, 0.02, ZMAX / 2);
};
const zToPps = (v) => zmin() * Math.pow(ZMAX / zmin(), v / 1000);
const ppsToZ = (p) => clamp(Math.log(p / zmin()) / Math.log(ZMAX / zmin()) * 1000, 0, 1000);
const undoStack = [], redoStack = [];
let clipboard = null;

const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (o) => JSON.parse(JSON.stringify(o));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fps = () => project.fps || 30;
const frame = () => 1 / fps();
// 멈춰 있고 재생선이 「고른 클립의 끝」에 딱 붙어 있으면 그 클립의 마지막 보이는 프레임을 기준으로 보여 주고 키프레임도 거기 넣음
// (클립은 끝 시각 바로 앞 프레임까지만 보이므로, 끝에 대면 아무것도 안 보이던 불편)
function T() {
  if (typeof player === 'undefined' || player.playing || !selection.length) return time;
  const f = frame();
  for (const id of selection) {
    const c = clipById(id); if (!c || c.type === 'audio' || (trackById(c.track) || {}).locked) continue;
    const e = c.start + c.dur;
    if (Math.abs(time - e) < f / 2) return Math.max(c.start, e - f);
  }
  return time;
}

function newProject() {
  return {
    format: 'shorts-studio-ssp', version: 2, name: '새 프로젝트', width: 1080, height: 1920, fps: 30,
    media: [],
    tracks: [
      { id: 'main', name: '메인 영상', main: true, magnet: true }   // 다른 트랙은 클립을 넣을 때 생김 (캡컷처럼)
    ],
    clips: []
  };
}

function fmt(t, withFrac = true) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = t - m * 60;
  return String(m).padStart(2, '0') + ':' + (withFrac ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0'));
}
// 시:분:초:프레임
// 재생 시간 칸은 초로 (2026-12-18 사용자 — 「00:00:59:25」의 25가 프레임이라 헷갈림): 59.83초, 1분 넘으면 1:05.20
function fmtSec(t) {
  t = Math.round(Math.max(0, t) * fps()) / fps();
  if (t < 60) return t.toFixed(2) + '초';
  const m = Math.floor(t / 60), s = t - m * 60;
  return m + ':' + s.toFixed(2).padStart(5, '0');
}
// 재생 시간 칸을 눌러 「초(15.67초)」 ↔ 「분:초:프레임(00:15:20)」 바꾸기 — 사람마다 편한 게 달라 컴퓨터마다 기억.
// 시간 자리는 없음: 1시간 16분이면 분이 76
const timeFrames = () => localStorage.getItem('timeFmt') === 'frames';
function fmtMSF(t) {
  const f = fps(), tot = Math.round(Math.max(0, t) * f), s = Math.floor(tot / f);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 60))}:${p(s % 60)}:${p(tot % f)}`;
}
const fmtClock = (t) => timeFrames() ? fmtMSF(t) : fmtSec(t);
function fmtTC(t) {
  t = Math.max(0, t);
  const f = fps(), tot = Math.round(t * f);
  const fr = tot % f, s = Math.floor(tot / f);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(fr)}`;
}
const icon = (name, cls = '') => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
function toast(msg, ms = 2200) {
  const el = $('#toast'); el.textContent = typeof macText === 'function' ? macText(msg) : msg; el.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

// ───────────────────────── 되돌리기 ─────────────────────────
// 연동(캡컷 「메인 트랙 연동」): 메인 영상 컷이 움직이면(옮기기·지우기·길이 바꾸기로 당겨짐) 그 컷 위에서 시작하던 자막·소리도 같이
const linkOn = () => localStorage.getItem('linkage') !== '0';
function applyLinkage(beforeJson) {
  if (!linkOn() || scopePath.length || !beforeJson) return;
  let prev; try { prev = JSON.parse(beforeJson); } catch { return; }
  const mp = prev.tracks.find(t => t.main), mn = root.tracks.find(t => t.main); if (!mp || !mn) return;
  const prevMain = prev.clips.filter(c => c.track === mp.id), prevById = new Map(prev.clips.map(c => [c.id, c])), curById = new Map(root.clips.map(c => [c.id, c]));
  for (const c of root.clips) {
    if (c.track === mn.id) continue;
    if ((root.tracks.find(t => t.id === c.track) || {}).locked) continue;   // 잠긴 줄은 안 따라감
    const p = prevById.get(c.id); if (!p || p.track === mp.id) continue;
    if (Math.abs(p.start - c.start) > 1e-6) continue;                 // 이번에 이미 따로 움직인 클립은 그대로
    const anchor = prevMain.find(a => p.start >= a.start - 1e-6 && p.start < a.start + a.dur - 1e-6); if (!anchor) continue;
    const now = curById.get(anchor.id); if (!now || now.track !== mn.id) continue;   // 그 컷이 지워졌으면 제자리
    const d = now.start - anchor.start;
    // 컷이 통째로 옮겨졌을 때만(시작·끝이 같이 움직임) 따라감 — 왼끝을 늘이거나 줄여 시작만 바뀐 건 옮긴 게 아님
    if (Math.abs((now.start + now.dur) - (anchor.start + anchor.dur) - d) > 1e-4) continue;
    if (Math.abs(d) > 1e-6) c.start = Math.max(0, c.start + d);
  }
}
function commit(before) {
  try { applyLinkage(before); } catch (e) { console.warn(e); }
  try { fitTemplates(); } catch (e) { console.warn(e); }
  try { autoPruneTracks(); } catch (e) { console.warn(e); }
  undoStack.push(before || JSON.stringify(root));
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
  setDirty(); partsSoon();
}
function snapshot() { return JSON.stringify(root); }
// ── 같은 종류 여러 개 편집: 속성 창은 처음 고른 클립(pid)으로 그리고, 그 클립에서 실제로 바뀐 칸만 나머지에도 똑같이 넣음 ──
// (글자 내용·시간·자리·키프레임은 클립마다 그대로. 되돌리기는 한 번에 전부)
let multiCtx = null;   // { pid, ids }
function commitRoot(b) { commit(b); }   // 그때그때의 commit (control.js 가 손봄 기록으로 감쌈) — 미리 잡아 두면 기록이 빠짐
const MULTI_SKIP = new Set(['id', 'type', 'text', 'spans', 'fontSpans', 'start', 'dur', 'in', 'track', 'mediaId', 'name', 'linkId', 'kfs', 'fx', 'autoFit', 'trans', 'adj']);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const sameV = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function findDeep(clips, id) { for (const c of clips || []) { if (c.id === id) return c; const r = c.clips && findDeep(c.clips, id); if (r) return r; } return null; }
// 바뀐 하위 값만 덮음 (예: 테두리 색만 바꾸면 각자의 테두리 굵기는 그대로)
function mergeChange(pv, nv, ov) {
  if (nv === undefined) return undefined;
  if (isObj(pv) && isObj(nv) && isObj(ov)) {
    const res = clone(ov);
    for (const k of new Set([...Object.keys(pv), ...Object.keys(nv)])) {
      if (sameV(pv[k], nv[k])) continue;
      const v = mergeChange(pv[k], nv[k], ov[k]); if (v === undefined) delete res[k]; else res[k] = v;
    }
    return res;
  }
  return clone(nv);
}
let multiPrev = { key: null, pid: null, clip: null };
// 고른 클립 전부에 cur 의 그 값(경로)을 그대로 — 처음 고른 클립이 이미 그 값이어도 들어가게
function copyPath(cur, o, path) {
  let a = cur, b = o;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    if (!isObj(a[k])) { if (a[k] === undefined) delete b[k]; else b[k] = clone(a[k]); return; }
    if (!isObj(b[k])) return;   // 다른 클립엔 그 묶음(예: 테두리)이 꺼져 있으면 그대로 둠
    a = a[k]; b = b[k];
  }
  const k = path[path.length - 1];
  if (a[k] === undefined) delete b[k]; else b[k] = clone(a[k]);
}
function mirrorMulti(beforeJson, force = []) {
  if (!multiCtx || !beforeJson) return;
  if (multiCtx.ownAll) return;   // 이미 클립마다 따로 고침
  // pid 도 같이 봐야 함: 다른 묶음을 고르고 값을 안 바꾼 채 칸만 지나가면 프로젝트 내용이 같아서, 전 묶음의 첫 클립과 견줘 위치·색까지 덮었음 (2026-12-20)
  if (multiPrev.key !== beforeJson || multiPrev.pid !== multiCtx.pid) { let r; try { r = JSON.parse(beforeJson); } catch { return; } multiPrev = { key: beforeJson, pid: multiCtx.pid, clip: findDeep(r.clips, multiCtx.pid) }; }
  const prev = multiPrev.clip, cur = clipById(multiCtx.pid); if (!prev || !cur) return;
  const others = multiCtx.ids.filter(id => id !== multiCtx.pid).map(clipById).filter(o => o && o.type === cur.type && !isLocked(o));
  for (const k of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
    if (MULTI_SKIP.has(k) || k.startsWith('_') || sameV(prev[k], cur[k])) continue;
    if (multiCtx.ownPos && (k === 'x' || k === 'y')) continue;   // 위치는 이미 클립마다 움직인 만큼 옮겨 둠 (shiftPos) — 같은 값으로 덮지 않게
    for (const o of others) {
      if (k === 'speed') { if ((o.speed || 1) !== (cur.speed || 1)) changeLenWithRipple(o, () => setSpeed(o, cur.speed || 1), true); continue; }
      const v = mergeChange(prev[k], cur[k], o[k]); if (v === undefined) delete o[k]; else o[k] = v;
    }
  }
  for (const path of force) for (const o of others) {
    if (path[0] === 'speed') { if ((o.speed || 1) !== (cur.speed || 1)) changeLenWithRipple(o, () => setSpeed(o, cur.speed || 1), true); continue; }
    copyPath(cur, o, path);
  }
}
// 고른 클립들의 값이 서로 다르면 칸을 비우고 「여러 값」
function multiVal(c, k) {
  if (k === 'volume') return R.volumeAt(c, T());
  if (GROUP_OF[k]) return R.transformAt(c, T())[k];
  if (k === 'strokeW') return c.stroke ? c.stroke.w : undefined;
  if (SUB_K[k]) return c[SUB_K[k][0]] ? subv(c, ...SUB_K[k]) : undefined;
  if (k.startsWith('ef_')) return (c.eff || {})[k.slice(3)];
  if (k.startsWith('adj_')) return adjVal(c, k.slice(4));
  return c[k];
}
// 여러 개 고른 때의 위치 칸: 「지금 보고 있는」 클립(재생 위치에 있는 것, 없으면 처음 고른 것)의 값. 고치면 그 차이만큼 전부 움직임
function showMultiPos(cs) {
  const r = cs.find(c => R.isActive(c, T())) || cs[0]; if (!r) return;
  multiCtx.ref = r.id;
  const tf = R.transformAt(r, T());
  for (const k of ['x', 'y']) insp.querySelectorAll(`input[data-k="${k}"]`).forEach(i => { i.value = fmtV(k, tf[k]); i.title = '지금 보고 있는 클립의 위치 — 바꾸면 바뀐 만큼 고른 클립이 다 같이 움직여요'; });
}
function markMixed(cs) {
  showMultiPos(cs);
  insp.querySelectorAll('input[data-k]').forEach(inp => {
    const k = inp.dataset.k; if (k === 'x' || k === 'y' || k.startsWith('mask') || k.startsWith('crop')) return;
    const vs = cs.map(c => multiVal(c, k));
    if (vs.every(v => typeof v === 'number' ? Math.abs(v - vs[0]) < 1e-6 : sameV(v, vs[0]))) return;
    inp.classList.add('mixed');
    if (inp.type !== 'range') { inp.value = ''; inp.placeholder = '여러 값'; }
  });
  const fb = insp.querySelector('#iFont');
  if (fb && cs.some(c => c.font !== cs[0].font)) { fb.querySelector('span').textContent = '여러 글꼴'; fb.classList.add('mixed'); }
  const ta = insp.querySelector('#iText');
  if (ta) { ta.disabled = true; ta.value = `글자 내용은 자막마다 따로예요 (${cs.length}개). 내용을 고치려면 하나만 골라요.`; ta.classList.add('mixed'); }
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  root = JSON.parse(undoStack.pop()); applyScope();
  afterLoad(); setDirty();
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  root = JSON.parse(redoStack.pop()); applyScope();
  afterLoad(); setDirty();
}
function setDirty() { dirty = true; updateTitle(); if (typeof PRE !== 'undefined') PRE.stale(); }
function updateTitle() {
  const nm = root ? root.name : '';
  { const el = $('#projName'); el.textContent = nm; if (dirty) { const d = document.createElement('span'); d.className = 'dirty'; d.textContent = ' •'; el.appendChild(d); } }   // 이름은 끌어서 골라 복사할 수 있게, 저장 표시 점은 안 골라지게
  $('#playerName').textContent = '— ' + nm;
  // 창 제목 = 작업 표시줄에서 창 구별 (창 여러 개)
  document.title = homeOpen || !root ? '강냉컷' : '강냉컷 — ' + nm + (typeof claudeFolder !== 'undefined' && claudeFolder && projFolder && claudeFolder === projFolder ? ' · 클로드 작업 중' : '');
  $('#winbar span').textContent = document.title;
  if (typeof ctlPublish === 'function') ctlPublish();   // 창 목록 파일도 바로 (다른 세션이 이 창을 홈 화면으로 잘못 보지 않게)
}
function afterLoad() {
  setTimeout(ensureAudioProxies, 300);
  selection = selection.filter(id => project.clips.some(c => c.id === id));
  player.resetAll();
  renderMediaList(); renderTimeline(); renderInspector(); requestDraw();
  setTimeout(preloadAllClips, 500);
}

// ───────────────────────── 조회 도우미 ─────────────────────────
const clipById = (id) => project.clips.find(c => c.id === id);
const mediaById = (id) => project.media.find(m => m.id === id);
const trackById = (id) => project.tracks.find(t => t.id === id);
const lockedTrack = (tid) => !!(trackById(tid) || {}).locked;
const isLocked = (c) => !!c && lockedTrack(c.track);   // 잠긴 줄의 클립 — 고르기·끌기·당기기에서 빠짐
const selClips = () => selection.map(clipById).filter(c => c && !isLocked(c));
const clipEnd = (c) => c.start + c.dur;
const clipsOn = (tid) => project.clips.filter(c => c.track === tid).sort((a, b) => a.start - b.start);
function overlaps(clip, tid, start = clip.start, dur = clip.dur, ignore = []) {
  return project.clips.some(o => o.track === tid && o !== clip && !ignore.includes(o.id) && start < clipEnd(o) - 1e-6 && start + dur > o.start + 1e-6);
}
function mediaLen(clip) {
  const m = mediaById(clip.mediaId);
  if (!m || m.type === 'image' || !m.duration) return Infinity;
  return m.duration;
}
// 복합 클립 늘리기·줄이기 (2026-12-18): 안쪽 클립 전부를 같은 비율(k)로 — 시작·길이·키프레임 시각 ×k.
// 자막·이미지·효과는 그대로 길어지고, 영상·소리는 배속 그대로 원본을 더 꺼냄(원본이 모자라면 거기까지), 안쪽 복합 클립은 그 안도 같은 비율로.
function scaleInner(src, k) {
  const sk = (kfs, len) => kfs ? Object.fromEntries(Object.entries(kfs).map(([g, l]) => [g, l.map(q => ({ ...q, t: Math.min(len, q.t * k) }))])) : kfs;
  return src.map(o => {
    const x = clone(o);
    x.start = o.start * k;
    if (x.type === 'compound') { x.clips = scaleInner(o.clips, k); x.in = (o.in || 0) * k; x.dur = Math.min(o.dur * k, R.innerDuration(x) - x.in); }
    else if (x.type === 'video' || x.type === 'audio') { const room = (mediaLen(x) - (x.in || 0)) / (x.speed || 1); x.dur = Math.max(frame(), Math.min(o.dur * k, room)); }
    else x.dur = o.dur * k;
    if (o.kfs) x.kfs = sk(o.kfs, x.dur);
    return x;
  });
}
function maxDur(clip) {
  if (clip.type === 'compound') return R.innerDuration(clip) - (clip.in || 0);
  if (clip.type === 'text' || clip.type === 'image' || clip.type === 'effect') return Infinity;
  return (mediaLen(clip) - clip.in) / (clip.speed || 1);
}

// 메인 트랙 자석: 빈틈 없이 0초부터 붙임
function compactMain() {
  for (const tr of project.tracks) {
    if (!tr.main || !tr.magnet || tr.locked) continue;
    let t = 0;
    for (const c of clipsOn(tr.id)) { c.start = t; t += c.dur; }
  }
}

// 겹치면 빈 트랙 찾아서 옮기기
// 겹칠 때 옮겨 갈 줄: 안 겹치면 undefined, 빈 줄이 없으면 null (새 줄을 만들어야 함)
// 같은 종류 줄로만 — 영상이 오디오 줄에 섞이면 그 줄이 영상 줄로 보여 소리까지 메인 위로 올라감 (2026-12-27 사용자)
function overlapTrack(clip, start) {
  if (!overlaps(clip, clip.track)) return undefined;
  const trs = project.tracks, order = [];
  for (let d = 1; d < trs.length; d++) { if (start + d < trs.length) order.push(start + d); if (start - d >= 0) order.push(start - d); }
  for (const i of order) if (!trs[i].main && !trs[i].locked && trackKind(trs[i]) === clipKind(typeOf(clip)) && !overlaps(clip, trs[i].id)) return trs[i];
  return null;
}
// 끌던 클립이 옆 클립에 살짝(30픽셀, 자기 길이의 절반까지) 겹치면 새 줄로 튕기지 않고 옆 클립 끝에 딱 붙임. 붙인 자리를 돌려줌 (2026-12-24 사용자)
function nudgeToFit(moving, on) {
  if (!on || !moving.some(m => overlaps(m, m.track))) return null;
  const ids = moving.map(m => m.id), tol = Math.min(30 / pps, ...moving.map(m => m.dur / 2));
  let best = null;
  for (const m of moving) for (const o of clipsOn(m.track)) {
    if (ids.includes(o.id)) continue;
    for (const [d, line] of [[o.start - clipEnd(m), o.start], [clipEnd(o) - m.start, clipEnd(o)]]) {
      if (Math.abs(d) > tol || (best && Math.abs(d) >= Math.abs(best.d))) continue;
      if (moving.every(x => x.start + d >= -1e-6 && !overlaps(x, x.track, x.start + d, x.dur, ids))) best = { d, line };
    }
  }
  if (!best) return null;
  for (const m of moving) m.start = Math.max(0, m.start + best.d);
  return best.line;
}
function resolveOverlap(clip, preferIndex) {
  if (!overlaps(clip, clip.track)) return;
  const trs = project.tracks;
  const start = preferIndex != null ? preferIndex : trs.findIndex(t => t.id === clip.track);
  const to = overlapTrack(clip, start);
  if (to) { clip.track = to.id; return; }
  const nt = { id: 'tr' + uid(), name: audOnly(clip) ? '오디오' : clip.type === 'text' ? '글자' : '영상' };
  trs.splice(Math.max(0, start), 0, nt);
  clip.track = nt.id;
}

function freeTrackFor(type, start, dur) {
  const prefer = type === 'audio' ? project.tracks.filter(t => /^aud|오디오|나레이션|효과음/.test(t.id + t.name))
    : type === 'text' ? project.tracks.filter(t => /^txt|글자/.test(t.id + t.name))
    : project.tracks.filter(t => !t.main && /^ov|영상/.test(t.id + t.name));
  for (const tr of prefer) if (!tr.locked && trackKind(tr) === clipKind(type) && !overlaps({}, tr.id, start, dur)) return tr.id;
  const nt = { id: 'tr' + uid(), name: type === 'audio' ? '오디오' : type === 'text' ? '글자' : '영상' };
  if (type === 'audio') project.tracks.push(nt); else project.tracks.unshift(nt);
  return nt.id;
}

// ───────────────────────── 글꼴 ─────────────────────────
const fontFiles = new Map();   // 이름 → 경로
const fontLoads = new Map();
// 글꼴 열쇠(key) = 파일 이름(확장자 뺀 것) — 프로젝트에 저장되는 값이라 바꾸지 않음. .ttc 묶음은 「파일이름#번호」
// 목록에는 글꼴 안에 적힌 실제 이름(한국어 우선)을 보여 줌
const fontLabels = new Map();   // key → 보이는 이름
const fontIdx = new Map();      // key → .ttc 안 번호
let fontNameCache = null;
// 글꼴 파일의 name 표에서 이름 읽기 (필요한 부분만 읽음)
function readFontNames(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const rd = (pos, len) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b; };
    const head = rd(0, 12);
    const offs = head.toString('latin1', 0, 4) === 'ttcf' ? (() => { const n = Math.min(head.readUInt32BE(8), 64); const t = rd(12, 4 * n); return [...Array(n)].map((_, i) => t.readUInt32BE(i * 4)); })() : [0];
    return offs.map(o => {
      const nt = rd(o + 4, 2).readUInt16BE(0), dir = rd(o + 12, 16 * nt);
      let nameOff = -1, nameLen = 0;
      for (let i = 0; i < nt; i++) if (dir.toString('latin1', i * 16, i * 16 + 4) === 'name') { nameOff = dir.readUInt32BE(i * 16 + 8); nameLen = dir.readUInt32BE(i * 16 + 12); }
      if (nameOff < 0) return null;
      const t = rd(nameOff, Math.min(nameLen, 1 << 20)), count = t.readUInt16BE(2), so = t.readUInt16BE(4);
      const got = {};
      for (let i = 0; i < count; i++) {
        const r = 6 + i * 12; if (r + 12 > t.length) break;
        const pid = t.readUInt16BE(r), lang = t.readUInt16BE(r + 4), nid = t.readUInt16BE(r + 6), len = t.readUInt16BE(r + 8), off = t.readUInt16BE(r + 10);
        if (pid !== 3 || ![1, 2, 4, 16, 17].includes(nid) || so + off + len > t.length) continue;
        const b = Buffer.from(t.subarray(so + off, so + off + len)); b.swap16();
        const str = b.toString('utf16le').trim(); if (!str) continue;
        const pri = lang === 0x412 ? 0 : lang === 0x409 ? 1 : 2;
        if (!got[nid] || got[nid].pri > pri) got[nid] = { pri, str };
      }
      const ko = (n) => got[n] && got[n].pri === 0 ? got[n].str : null, any = (n) => got[n] && got[n].str;
      const join = (f, sub) => f ? f + (sub && !/^(regular|normal|보통|표준)$/i.test(sub) ? ' ' + sub : '') : null;
      // 순서: 한국어 전체 이름 → 한국어 가족 이름+굵기 → 전체 이름 → 가족 이름+굵기
      return ko(4) || join(ko(16) || ko(1), any(17) || any(2)) || any(4) || join(any(16) || any(1), any(17) || any(2));
    });
  } finally { fs.closeSync(fd); }
}
function scanFonts() {
  const dirs = [path.join(ASSETS, 'fonts')];   // 앱에 든 글꼴(나눠 줘도 되는 것만 — assets/fonts/LICENSE.md). 컴퓨터에 깐 같은 이름 글꼴이 있으면 뒤에서 그걸로 바뀜
  if (process.env.WINDIR) dirs.push(path.join(process.env.WINDIR, 'Fonts'));
  if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
  if (process.platform === 'darwin') dirs.push('/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts'));   // 맥 글꼴 폴더
  dirs.push(path.join(PATHS.mine || PATHS.userData, 'fonts'));
  if (process.env.SHORTS_FONT_DIR) dirs.push(process.env.SHORTS_FONT_DIR);
  const cacheFile = path.join(PATHS.userData, 'fontnames.json');
  if (!fontNameCache) { try { fontNameCache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { fontNameCache = {}; } }
  let changed = false;
  for (const d of dirs) {
    let list = [];
    try { list = fs.readdirSync(d); } catch { continue; }
    for (const f of list) {
      if (!/\.(ttf|otf|ttc)$/i.test(f)) continue;
      const p = path.join(d, f), base = f.replace(/\.(ttf|otf|ttc)$/i, '');
      let names = null;
      try {
        const st = fs.statSync(p), ck = st.size + ':' + Math.round(st.mtimeMs), hit = fontNameCache[p];
        if (hit && hit.ck === ck) names = hit.names; else { names = readFontNames(p); fontNameCache[p] = { ck, names }; changed = true; }
      } catch { names = [null]; }
      if (/\.ttc$/i.test(f)) names.forEach((n, i) => { const k = base + '#' + i; fontFiles.set(k, p); fontIdx.set(k, i); fontLabels.set(k, n || k); });
      else { fontFiles.set(base, p); fontIdx.delete(base); fontLabels.set(base, names[0] || base); }
    }
  }
  if (changed) try { fs.writeFileSync(cacheFile, JSON.stringify(fontNameCache)); } catch { }
}
const fontLabel = (k) => fontLabels.get(k) || k;
// ── 글꼴 검색 목록 (초성 · 띄어쓰기 무시) ──
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const isJamo = (ch) => CHO.includes(ch);
function choOf(ch) { const k = ch.charCodeAt(0) - 0xAC00; return k >= 0 && k < 11172 ? CHO[Math.floor(k / 588)] : null; }
// 이름에서 q 찾기 → [시작, 끝) (원래 글자 위치) 또는 null. 띄어쓰기는 무시, 자음만 친 글자는 그 초성의 글자와 맞음
function fontMatch(name, q) {
  q = q.toLowerCase().replace(/\s+/g, ''); if (!q) return [0, 0];
  const idx = [], ch = [];
  for (let i = 0; i < name.length; i++) if (!/\s/.test(name[i])) { idx.push(i); ch.push(name[i].toLowerCase()); }
  const qs = [...q];
  for (let i = 0; i + qs.length <= ch.length; i++) {
    let ok = true;
    for (let j = 0; j < qs.length && ok; j++) { const a = ch[i + j], b = qs[j]; ok = a === b || (isJamo(b) && choOf(a) === b); }
    if (ok) return [idx[i], idx[i + qs.length - 1] + 1];
  }
  return null;
}
// 글꼴 즐겨찾기 — 별을 켠 글꼴은 목록 맨 위 (이 PC에 저장, 모든 프로젝트 같이)
const fontFavs = () => { try { return new Set(JSON.parse(localStorage.getItem('fontFavs') || '[]')); } catch { return new Set(); } };
function toggleFontFav(f) { const s = fontFavs(); s.has(f) ? s.delete(f) : s.add(f); localStorage.setItem('fontFavs', JSON.stringify([...s])); return s.has(f); }
// 글꼴 미리보기 — 목록에서 마우스를 올린(또는 ↑↓ 로 간) 글꼴로 화면만 바꿔 그림. 클립은 안 건드려서 저장·되돌리기에 안 섞임
let fontPrev = null;   // Map(클립 id → 그 글꼴을 입힌 사본)
const fontPrevProject = () => fontPrev ? { ...project, clips: project.clips.map(c => fontPrev.get(c.id) || c) } : project;
function setFontPrev(list, s, e, len, f) {
  fontPrev = f ? new Map(list.map(c => { const k = { ...c }; paintTextFont(k, s, e, len, f); if (k.fitWidth) fitTextWidth(k); return [c.id, k]; })) : null;
  requestDraw();
}
function openFontPicker(anchor, fonts, cur, onPick, onPreview) {
  document.getElementById('fontPop')?.remove(); if (fontPrev) setFontPrev([], 0, 0, 0, null);
  const pop = document.createElement('div'); pop.id = 'fontPop';
  pop.innerHTML = `<div class="fp-s"><svg class="ic"><use href="#i-search"/></svg><input type="text" placeholder="글꼴 이름 · 초성 검색 (예: 나눔, ㄱㅁ)" spellcheck="false"></div><div class="fp-l"></div><div class="fp-h">마우스를 올리면 화면에 미리 보여요 · ↑↓ 고르기 · Enter 적용 · Esc 닫기</div>`;
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = r.left + 'px'; pop.style.width = Math.max(r.width, 260) + 'px';
  const below = innerHeight - r.bottom - 10, above = r.top - 10;
  if (below >= 260 || below >= above) { pop.style.top = r.bottom + 2 + 'px'; pop.style.maxHeight = Math.max(160, below) + 'px'; }
  else { pop.style.bottom = (innerHeight - r.top + 2) + 'px'; pop.style.maxHeight = above + 'px'; }
  const inp = pop.querySelector('input'), list = pop.querySelector('.fp-l');
  let shown = [], hi = 0, keepHi = null;
  const label = (f) => fontLabel(f) + (fontFiles.has(f) ? '' : ' (이 PC에 없음)');
  const draw = () => {
    const q = inp.value;
    shown = [];
    const favs = fontFavs();
    for (const f of fonts) { const nm = label(f); const m = fontMatch(nm, q) || (q.trim() && fontMatch(f, q) ? [0, 0] : null); if (m) shown.push([f, nm, m]); }
    shown = [...shown.filter(x => favs.has(x[0])), ...shown.filter(x => !favs.has(x[0]))];   // 즐겨찾기 먼저 (각각 원래 순서대로)
    const nFav = shown.filter(x => favs.has(x[0])).length;
    const top = !keepHi && !q.trim() && nFav > 0;   // 즐겨찾기가 있으면 지금 글꼴 자리로 내려가지 않고 맨 위(즐겨찾기)부터 보여 줌
    if (keepHi) { hi = Math.max(0, shown.findIndex(x => x[0] === keepHi)); keepHi = null; }
    else if (!q.trim()) { hi = shown.findIndex(x => x[0] === cur); if (top && hi >= nFav) hi = -1; else hi = Math.max(0, hi); }   // -1 = 아직 안 고름 (바로 Enter 를 눌러도 글꼴이 안 바뀌고, ↓ 는 첫 즐겨찾기부터)
    else hi = 0;
    list.innerHTML = shown.length ? shown.map(([f, nm, [a, b]], i) => `<div class="fp-i${i === hi ? ' hi' : ''}${f === cur ? ' cur' : ''}${i === nFav - 1 && nFav < shown.length ? ' fav-end' : ''}" data-i="${i}"><span class="fp-n">${escapeHtml(nm.slice(0, a))}${b > a ? `<mark>${escapeHtml(nm.slice(a, b))}</mark>` : ''}${escapeHtml(nm.slice(b))}</span><span class="fp-star${favs.has(f) ? ' on' : ''}" title="${favs.has(f) ? '즐겨찾기 빼기' : '즐겨찾기 — 목록 맨 위에 둠'}">${favs.has(f) ? '★' : '☆'}</span></div>`).join('') : '<div class="fp-none">맞는 글꼴이 없어요</div>';
    const el = list.children[hi]; if (top) list.scrollTop = 0; else if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  };
  const move = (d) => { if (!shown.length) return; list.children[hi]?.classList.remove('hi'); hi = hi < 0 ? (d > 0 ? 0 : shown.length - 1) : (hi + d + shown.length) % shown.length; const el = list.children[hi]; el.classList.add('hi'); el.scrollIntoView({ block: 'nearest' }); keyAt = performance.now(); preview(shown[hi][0]); };
  let keyAt = 0, want = null, timer = 0; const mine = new Set();   // mine = 미리보기 때문에 새로 읽은 글꼴 (안 쓰면 닫을 때 메모리에서 뺌)
  const preview = (f) => {
    if (!onPreview || f === want) return; want = f; clearTimeout(timer);
    if (!f) { onPreview(null); return; }
    timer = setTimeout(async () => {   // 휙 지나가는 글꼴까지 다 읽지 않게 잠깐 머문 것만
      if (!fontLoads.has(f) && fontFiles.has(f)) mine.add(f);
      await ensureFont(f); if (want === f && pop.isConnected) onPreview(f);
    }, 80);
  };
  const close = (keep) => {
    pop.remove(); window.removeEventListener('mousedown', outside, true); preview(null); clearTimeout(timer);
    const used = new Set(allClipsDeep((root || project).clips).filter(c => c.type === 'text').flatMap(fontsOfClip)); used.add(keep);
    for (const f of mine) if (!used.has(f)) { const pr = fontLoads.get(f); fontLoads.delete(f); Promise.resolve(pr).then(() => { if (!fontLoads.has(f)) for (const ff of [...document.fonts]) if (ff.family.replace(/^"|"$/g, '') === f) document.fonts.delete(ff); }); }
  };
  const pick = (i) => { const x = shown[i]; close(x && x[0]); if (x && x[0] !== cur) onPick(x[0]); };
  const outside = (e) => { if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  inp.addEventListener('input', draw);
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!e.isComposing) pick(hi); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  list.addEventListener('mouseover', (e) => { const it = e.target.closest('.fp-i'); if (it && performance.now() - keyAt > 150) preview(shown[+it.dataset.i][0]); });   // 키보드로 넘길 때 줄이 마우스 밑을 지나가는 것은 무시
  list.addEventListener('mouseleave', () => preview(null));
  list.addEventListener('mousedown', (e) => {
    const it = e.target.closest('.fp-i'); if (!it) return;
    e.preventDefault();
    if (e.target.closest('.fp-star')) {   // 별 = 즐겨찾기 켜고 끄기 (글꼴은 안 바뀜, 목록은 열린 채로)
      const f = shown[+it.dataset.i][0], st = list.scrollTop;
      toggleFontFav(f); keepHi = f; draw(); list.scrollTop = st; inp.focus(); return;
    }
    pick(+it.dataset.i);
  });
  window.addEventListener('mousedown', outside, true);
  draw(); inp.focus();
}
// .ttc 묶음에서 글꼴 하나만 떼어 낸 단독 글꼴 파일(버퍼) 만들기 — 브라우저는 묶음을 바로 못 읽음
function ttcFace(buf, idx) {
  const o = buf.readUInt32BE(12 + 4 * idx), nt = buf.readUInt16BE(o + 4);
  const tabs = [...Array(nt)].map((_, i) => { const r = o + 12 + i * 16; return { tag: buf.subarray(r, r + 4), sum: buf.readUInt32BE(r + 4), off: buf.readUInt32BE(r + 8), len: buf.readUInt32BE(r + 12) }; });
  let pos = 12 + 16 * nt; const at = tabs.map(t => { const p = pos; pos += (t.len + 3) & ~3; return p; });
  const out = Buffer.alloc(pos);
  buf.copy(out, 0, o, o + 12);
  tabs.forEach((t, i) => { const r = 12 + i * 16; t.tag.copy(out, r); out.writeUInt32BE(t.sum, r + 4); out.writeUInt32BE(at[i], r + 8); out.writeUInt32BE(t.len, r + 12); buf.copy(out, at[i], t.off, t.off + t.len); });
  return out;
}
const fontBuffer = (key) => { const b = fs.readFileSync(fontFiles.get(key)); return fontIdx.has(key) ? ttcFace(b, fontIdx.get(key)) : b; };
// 글꼴 추가: 고른 .ttf/.otf/.ttc 를 userData/fonts 에 복사 (Windows에 설치하지 않아도 이 앱에서 씀)
const FONT_EXT = /\.(ttf|otf|ttc)$/i;
async function addFonts(paths) {
  const dir = path.join(PATHS.userData, 'fonts'); fs.mkdirSync(dir, { recursive: true });
  const added = [], bad = [];
  for (const p of paths) {
    if (!FONT_EXT.test(p)) { bad.push(path.basename(p)); continue; }
    const dst = path.join(dir, path.basename(p));
    try {
      const raw = fs.readFileSync(p), isTtc = raw.toString('latin1', 0, 4) === 'ttcf';
      await new FontFace('__chk' + uid(), isTtc ? ttcFace(raw, 0) : raw).load();   // 실제로 읽어 봐서 깨진 파일 거르기
      if (path.resolve(p).toLowerCase() !== path.resolve(dst).toLowerCase()) fs.copyFileSync(p, dst);
      scanFonts();
      const base = path.basename(p).replace(FONT_EXT, '');
      const keys = [...fontFiles.keys()].filter(k => fontFiles.get(k) === dst && (k === base || k.startsWith(base + '#')));
      for (const k of keys) { fontLoads.delete(k); await ensureFont(k); added.push(k); }
    } catch (e) { bad.push(path.basename(p)); }
  }
  if (added.length) toast(`글꼴 ${added.length}개를 추가했어요: ${added.slice(0, 3).map(fontLabel).join(', ')}${added.length > 3 ? ' 외' : ''}`, 4000);
  if (bad.length) toast(`글꼴로 못 읽은 파일: ${bad.slice(0, 3).join(', ')} (.ttf·.otf·.ttc만 돼요)`, 5000);
  return added;
}
const pickFonts = async () => addFonts(await ipcRenderer.invoke('open-files', { title: '글꼴 추가', properties: ['openFile', 'multiSelections'], filters: [{ name: '글꼴 (ttf, otf, ttc)', extensions: ['ttf', 'otf', 'ttc'] }] }));
function ensureFont(name) {
  if (!name || fontLoads.has(name)) return fontLoads.get(name) || Promise.resolve();
  const p = fontFiles.get(name);
  if (!p) { fontLoads.set(name, Promise.resolve()); return fontLoads.get(name); }
  const pr = (async () => {
    try {
      const ff = new FontFace(name, fontBuffer(name));
      await ff.load(); document.fonts.add(ff); requestDraw();
    } catch (e) { console.warn('font', name, e); }
  })();
  fontLoads.set(name, pr);
  return pr;
}
function allClipsDeep(clips) { const out = []; const walk = (cs) => cs.forEach(c => { out.push(c); if (c.clips) walk(c.clips); }); walk(clips || []); return out; }
const fontsOfClip = (c) => [c.font, ...(c.fontSpans || []).map(x => x.font)];   // 일부만 다른 글꼴까지
async function ensureAllFonts() {
  const names = new Set(allClipsDeep((root || project).clips).filter(c => c.type === 'text').flatMap(fontsOfClip));
  await Promise.all([...names].map(ensureFont));
  try { fitAllTitles(); } catch { }
  const missing = [...names].filter(n => n && !fontFiles.has(n));
  if (missing.length) toast(`이 PC에 없는 글꼴이 있어요: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' 외' : ''} — 그 자막은 다른 글꼴로 보이고 내보내져요. 글꼴을 설치하면 그대로 나와요.`, 7000);
}

// ───────────────────────── ffmpeg 도우미 ─────────────────────────
function run(args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, args, { windowsHide: true });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', (e) => resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }));
    p.on('close', code => resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() }));
    if (opts.onProc) opts.onProc(p);
  });
}
async function probe(file) {
  const r = await run(['-hide_banner', '-i', file]);
  const s = r.stderr;
  const dm = s.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const duration = dm ? (+dm[1]) * 3600 + (+dm[2]) * 60 + parseFloat(dm[3]) : 0;
  const hasVideo = /Stream #.*Video:/.test(s) && !/Video: (png|mjpeg).*attached pic/.test(s);
  const hasAudio = /Stream #.*Audio:/.test(s);
  const am = s.match(/Stream #[^\n]*Audio: (\w+)/);
  const vm = s.match(/Stream #[^\n]*Video: [^\n]*?, (\d{2,5})x(\d{2,5})/);
  const vc = s.match(/Stream #[^\n]*Video: (\w+)/), fm = s.match(/Stream #[^\n]*Video:[^\n]*?([\d.]+) fps/);
  return { duration, hasVideo, hasAudio, audioCodec: am ? am[1] : '', vcodec: vc ? vc[1] : '', fps: fm ? +fm[1] : 0, w: vm ? +vm[1] : 0, h: vm ? +vm[2] : 0, ok: r.code !== -1 };
}
// ── 미리듣기용 소리 파일 ──
// 화면 엔진(Chromium)이 못 트는 소리(EAC3·AC3·DTS 등)는 AAC 사본을 한 번 만들어 그걸로 틂. 내보내기는 원본을 씀.
const PLAYABLE_AUDIO = /^(aac|mp3|opus|vorbis|flac|pcm_s16le|pcm_s24le|pcm_s32le|pcm_f32le|pcm_u8)$/;
const proxyJobs = new Map();
function needsAudioProxy(m) { return (m.type === 'video' || m.type === 'audio') && m.hasAudio && m.audioCodec && (!PLAYABLE_AUDIO.test(m.audioCodec) || leadIns.get(resolveMediaPath(m)) === true); }
// 구간만 받은 mp4 는 0초 앞에 안 보이는 화면이 1~4초 붙어 있는데, <video> 는 소리를 그만큼 늦게 틂(화면은 맞음) → 소리 사본을 따로 틂 (2026-12-29 사용자 「싱크가 안맞는데」)
const leadIns = new Map();   // 원본 경로 → 앞에 안 보이는 화면이 있나
async function checkLeadIn(p) {
  if (leadIns.has(p)) return;
  let v = false, input = null;
  try {
    const MB = require('./lib/mediabunny.cjs');
    input = new MB.Input({ source: new MB.FilePathSource(p), formats: MB.ALL_FORMATS });
    const t = await input.getPrimaryVideoTrack(), k = t && await new MB.EncodedPacketSink(t).getFirstPacket();
    v = !!k && k.timestamp < -0.05;
  } catch { } finally { try { input && input.dispose(); } catch { } }
  leadIns.set(p, v);
}
// ── 미리보기용 영상 사본: 화면 엔진이 못 여는 영상(ProRes·MPEG-2·XviD 등)은 720p H.264 사본을 한 번 만들어 그걸로 미리보기 (내보내기는 원본) ──
const vproxyCache = new Map(), vproxyJobs = new Map(), vproxyNeeded = new Set();
const proxy4kOn = () => localStorage.getItem('proxy4k') === '1';   // 4K 도 사본으로 (설정, 기본 꺼짐 — 2026-12-24 사용자 「처음에 기다려도 나중에 편하게」)
// 모든 영상을 사본으로 (설정, 기본 꺼짐 — 2026-12-24 사용자): 받은 영상은 키프레임이 4~6초에 하나라 재생선을 왔다갔다 하면 멈칫함. 사본은 6장마다 하나. 10분 넘는 영상은 만드는 데 오래 걸려 뺌
const proxyAllOn = () => localStorage.getItem('proxyAll') === '1';
const denseProxy = () => proxy4kOn() || proxyAllOn();
const proxyNoAlpha = new Set();   // 투명 배경 영상: 사본을 만들면 배경이 검게 나와서 안 만듦
const proxyQ = () => { const q = localStorage.getItem('proxyQ'); return q === '1080' || (!q && denseProxy()) ? 1080 : 720; };   // 사본 화질 (설정, 짧은 쪽 px)
const vproxyPathFor = (file) => proxyPathFor(file).replace(/\.m4a$/, (proxyQ() === 1080 ? '_v1080' : '_v') + (proxyAllOn() ? 's' : '') + '.mp4');
// 미리보기에 사본을 쓸지: 바로 못 여는 형식(needProxy)이거나 무거운 영상일 때만. 예전 기준으로 만든 4K 사본은 안 씀
function previewProxy(m) {
  const v = readyVideoProxy(m);
  return v && (m.needProxy || (heavyProxyOn() && isHeavyVideo(m))) ? v : null;
}
function proxyForBadMedia(m) { m.needProxy = true; if (readyVideoProxy(m)) { player.resetAll(); requestDraw(); } else ensureVideoProxy(m); }
function readyVideoProxy(m) {
  if (!m || m.type !== 'video') return null;
  const p = resolveMediaPath(m);
  let v = vproxyCache.get(p);
  if (v === undefined) { const f = vproxyPathFor(p); v = fs.existsSync(f) ? f : null; if (v) vproxyCache.set(p, v); else return null; }
  return v;
}
// 무거운 원본(4K 넘는 것, ProRes·DNxHD)은 미리보기를 가벼운 사본으로 (내보내기는 원본). 4K까지는 원본으로 선명하게 (2026-12-20 사용자)
const heavyProxyOn = () => localStorage.getItem('heavyProxy') !== '0' || proxyAllOn();
function isHeavyVideo(m) {
  if (!m || m.type !== 'video') return false;
  const long = Math.max(m.w || 0, m.h || 0), short = Math.min(m.w || 0, m.h || 0);
  if (proxyAllOn() && long && (m.duration || 0) <= 600 && /^(h264|hevc|av1|vp9|vp8)?$/i.test(m.vcodec || '') && !proxyNoAlpha.has(resolveMediaPath(m))) return true;
  return long > (denseProxy() ? 2000 : 4000) || /prores|dnxhd|dnxhr/i.test(m.vcodec || '');
}
// ── 구간 사본: 1분 넘는 원본은 통째로 말고 타임라인에 올린 구간 앞뒤 20초만 사본으로 (2026-12-27 사용자) ──
// 파일 이름 = 통짜 사본 이름 + _시작-끝(원본 초). 파일 안 시각은 0부터라 쓸 때 시작만큼 뺌. 구간 사본이 되기 전엔 통짜 사본이 있으면 그걸 씀
const PART_PAD = 20, PART_MIN = 60;
const partLists = new Map();   // 원본 경로|종류 → [{ a, b, f, ready }] (ready 아님 = 만드는 중이거나 못 만든 것 — 다시 안 만듦)
function partList(p, kind, outOf) {
  const k = p + '|' + kind; let l = partLists.get(k);
  if (!l) {
    const out = outOf(), dir = path.dirname(out), base = path.basename(out, '.mp4') + '_'; let names = []; try { names = fs.readdirSync(dir); } catch { }
    l = names.filter(n => n.startsWith(base)).map(n => [n, /^(\d+)-(\d+)\.mp4$/.exec(n.slice(base.length))]).filter(x => x[1]).map(([n, r]) => ({ a: +r[1], b: +r[2], f: path.join(dir, n), ready: true }));
    partLists.set(k, l);
  }
  return l;
}
const clipSrcEnd = (c) => (c.in || 0) + c.dur * (c.speed || 1);
const partCovers = (x, c) => (c.in || 0) >= x.a - 1e-3 && clipSrcEnd(c) <= x.b + 1e-3;
const clipsUsing = (m) => root ? R.leafClips(root).filter(c => c.type === 'video' && c.mediaId === m.id) : [];
// 아직 안 덮인 컷들의 구간을 앞뒤로 늘리고 겹치면 합쳐서 목록에 넣고 돌려줌
function newParts(m, list, out) {
  const rs = clipsUsing(m).filter(c => !list.some(x => partCovers(x, c))).map(c => [Math.max(0, Math.floor((c.in || 0) - PART_PAD)), Math.ceil(Math.min(m.duration, clipSrcEnd(c) + PART_PAD))]).sort((x, y) => x[0] - y[0]);
  const add = [];
  for (const [a, b] of rs) { const l = add[add.length - 1]; if (l && a <= l.b) l.b = Math.max(l.b, b); else add.push({ a, b, ready: false }); }
  for (const x of add) { x.f = out.replace(/\.mp4$/, `_${x.a}-${x.b}.mp4`); list.push(x); }
  return add;
}
// 차례가 왔을 때 그 구간을 쓰는 컷이 이미 없으면 (지웠거나 다른 프로젝트를 열었으면) 안 만듦
function partUnused(m, list, x) { if (clipsUsing(m).some(c => partCovers(x, c))) return false; const i = list.indexOf(x); if (i >= 0) list.splice(i, 1); return true; }
const partVideo = (m) => denseProxy() && !newPlayerOn() && !m.needProxy && m.duration > PART_MIN && /^(h264|hevc|av1|vp9|vp8)?$/i.test(m.vcodec || '') && isHeavyVideo(m);
const videoParts = (p) => partList(p, 'v' + proxyQ() + (proxyAllOn() ? 's' : ''), () => vproxyPathFor(p));
const readyPart = (m, c) => partVideo(m) ? videoParts(resolveMediaPath(m)).find(x => x.ready && partCovers(x, c)) : null;
let partTimer = null;
function partsSoon() {   // 컷을 넣거나 늘려서 덮이지 않은 구간이 생기면 손을 멈춘 뒤 만듦
  clearTimeout(partTimer);
  partTimer = setTimeout(() => { if (!root) return; ensureScrubProxies(); for (const m of root.media) if (m.type === 'video' && partVideo(m)) ensureVideoProxy(m); }, 1500);
}
let proxyTurn = Promise.resolve();
async function ensureVideoProxy(m, part) {
  const p = resolveMediaPath(m); if (!fs.existsSync(p)) return;
  if (!part && partVideo(m)) { const l = videoParts(p); for (const x of newParts(m, l, vproxyPathFor(p))) ensureVideoProxy(m, x); return; }
  const out = part ? part.f : vproxyPathFor(p), Q = proxyQ(), len = part ? part.b - part.a : m.duration || 600, list = part && videoParts(p);
  if (part && fs.existsSync(out)) { part.ready = true; return; }   // 다른 창이 먼저 만들어 둠
  if (fs.existsSync(out) || vproxyJobs.has(out)) return;
  vproxyJobs.set(out, true);
  if (proxyAllOn() && !m.needProxy && /\.webm$/i.test(p) && /alpha_mode/i.test((await run(['-hide_banner', '-i', p])).stderr || '')) { proxyNoAlpha.add(p); vproxyJobs.delete(out); return; }
  const dense = denseProxy(), all = proxyAllOn();
  vproxyNeeded.add(p);
  const free = await ipcRenderer.invoke('free-space', PATHS.userData);
  if (free >= 0 && free < len * (all ? 2000000 : Q === 1080 ? 900000 : 400000) + 300e6) { vproxyJobs.delete(out); toast('디스크 공간이 모자라서 미리보기용 영상을 못 만들어요 (내보내기는 정상)', 6000); return; }
  const job = (async () => {   // 60 → 30프레임은 fps 필터로 — 전에 쓰던 -r 30 은 그림이 소리보다 0.05초 늦게 나왔음 (2026-12-27 원본과 대조)
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const tmp = out + '.part.mp4';
    if (!part) toast(all && !m.needProxy ? `「${m.name}」 재생선이 부드럽게 따라오게 미리보기 사본을 만드는 중이에요. 처음 한 번만 걸리고, 내보내기는 원본으로 해요.` : isHeavyVideo(m) ? `「${m.name}」은(는) 무거운 영상(${m.w}×${m.h}${m.fps ? ' ' + Math.round(m.fps) + 'fps' : ''})이라 미리보기를 부드럽게 하려고 가벼운 사본을 만드는 중이에요. 내보내기는 원본으로 해요.` : `「${m.name}」은(는) 미리보기에서 바로 못 여는 형식이라 미리보기용 영상을 만드는 중이에요. 처음 한 번만 걸려요.`, 7000);
    renderMediaList();
    let done; const turn = proxyTurn;
    if (dense) { proxyTurn = new Promise(ok => done = ok); await turn; }   // 사본은 한 번에 하나씩 — 여러 개를 한꺼번에 만들면 편집이 버벅임
    if (part && partUnused(m, list, part)) { done(); vproxyJobs.delete(out); vproxyNeeded.delete(p); renderMediaList(); return; }
    const r = await run(['-hide_banner', '-loglevel', 'error', '-y', ...(dense && IS_MAC ? ['-hwaccel', 'videotoolbox'] : []), ...(part ? ['-ss', String(part.a), '-t', String(len)] : []), '-i', p, '-map', '0:v:0', '-map', '0:a:0?', '-vf', ((m.fps || 0) > 50 && !(all && Math.max(m.w || 0, m.h || 0) <= 2000) ? 'fps=30,' : '') + (Q === 1080 ? "scale='if(gt(iw,ih),-2,trunc(min(1080,iw)/2)*2)':'if(gt(iw,ih),trunc(min(1080,ih)/2)*2,-2)'" : "scale='if(gt(iw,ih),-2,720)':'if(gt(iw,ih),720,-2)'"), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', all ? '20' : '23', '-g', dense ? '6' : '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-b:a', '160k', '-movflags', '+faststart', tmp]);
    if (done) done();
    vproxyJobs.delete(out);
    if (part && r.code === 0 && fs.existsSync(tmp)) { await renameRetry(tmp, out); part.ready = true; vproxyNeeded.delete(p); requestDraw(); toast(`「${m.name}」 미리보기 준비 끝`); }   // 이 구간을 쓰는 컷만 새로 열림
    else if (r.code === 0 && fs.existsSync(tmp)) { await renameRetry(tmp, out); if (out === vproxyPathFor(p)) vproxyCache.set(p, out); vproxyNeeded.delete(p); player.resetAll(); requestDraw(); toast(`「${m.name}」 미리보기 준비 끝`); }
    else { try { fs.unlinkSync(tmp); } catch { } toast('미리보기용 영상을 만들지 못했어요 (내보내기는 원본으로 정상)', 5000); }
    renderMediaList();
  })();
  vproxyJobs.set(out, job);
}
// ── 재생선 끌기용 사본 (2026-12-27 사용자 「흰선 끌면 미리보기가 안 바뀌고 위치만 바뀜」) ──
// 4K·키프레임이 드문 원본은 한 장 찾는 데 0.5~1.5초라 끄는 동안 그림이 안 바뀜. 모든 장이 키프레임인 720p 사본을 만들어 「끄는 동안만」 보여 주고, 손을 멈추거나 놓으면 원본
const scrubProxyOn = () => { const v = localStorage.getItem('scrubProxy'); return (v == null ? IS_MAC : v === '1') && !newPlayerOn(); };
const scrubPathFor = (file, m) => proxyPathFor(file).replace(/\.m4a$/, (m.fps || 0) > 31 ? '_scrub60.mp4' : '_scrub.mp4');   // 60프레임 원본은 사본도 60 (30으로 줄이면 천천히 끌 때 뚝뚝 끊겨 보임)
const scrubReady = new Map(), scrubJobs = new Set();   // 원본 경로 → 사본 경로
const scrubParts = (p, m) => partList(p, (m.fps || 0) > 31 ? 's60' : 's', () => scrubPathFor(p, m));
let scrubTurn = Promise.resolve();
function ensureScrubProxies() {
  if (!root || !scrubProxyOn()) return;
  const used = new Set(R.leafClips(root).filter(c => c.type === 'video').map(c => c.mediaId));
  for (const m of root.media) {
    if (m.type !== 'video' || !used.has(m.id) || !(m.duration > 0 && m.duration <= 600)) continue;   // 10분 넘는 영상은 오래 걸려 뺌
    const p = resolveMediaPath(m); if (scrubReady.has(p) || scrubJobs.has(p) || !fs.existsSync(p)) continue;
    const whole = scrubPathFor(p, m); if (fs.existsSync(whole)) { scrubReady.set(p, whole); continue; }
    const list = m.duration > PART_MIN ? scrubParts(p, m) : null;   // 긴 원본은 쓰는 구간만
    if (!list) scrubJobs.add(p);
    for (const part of list ? newParts(m, list, whole) : [null]) scrubTurn = scrubTurn.then(async () => {   // 한 번에 하나씩 — 편집이 버벅이지 않게
      const out = part ? part.f : whole, len = part ? part.b - part.a : m.duration;
      try {
        if (part && partUnused(m, list, part)) return;
        const free = await ipcRenderer.invoke('free-space', PATHS.userData); if (free >= 0 && free < len * 2000000 + 1e9) return;
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const tmp = out + '.part.mp4';
        const q = await run(['-hide_banner', '-loglevel', 'error', '-y', ...(IS_MAC ? ['-hwaccel', 'videotoolbox'] : []), ...(part ? ['-ss', String(part.a), '-t', String(len)] : []), '-i', p, '-map', '0:v:0', '-an', ...((m.fps || 0) > 61 ? ['-r', '60'] : []), '-vf', "scale='if(gt(iw,ih),-2,720)':'if(gt(iw,ih),720,-2)'", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '1', '-bf', '0', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp]);
        if (q.code === 0 && fs.existsSync(tmp)) { await renameRetry(tmp, out); if (part) part.ready = true; else scrubReady.set(p, out); } else { try { fs.unlinkSync(tmp); } catch { } }
      } catch (e) { console.warn('[끌기용 사본]', e); } finally { scrubJobs.delete(p); }
    });
  }
}
// 끄는 동안의 그림: 컷마다 사본 <video> 하나. 찾은 장면을 바로 복사하고, 그새 재생선이 더 갔으면 이어서 찾음
const SCRUB = {
  on: false, gen: 0, els: new Map(), idle: null,
  begin() { this.gen++; },
  move() { this.on = scrubProxyOn(); clearTimeout(this.idle); this.idle = setTimeout(() => this.end(), 200); },   // 손을 멈추면 원본으로
  end() { clearTimeout(this.idle); if (!this.on) return; this.on = false; player.sync(true); requestDraw(); },
  reset() { for (const s of this.els.values()) { s.el.removeAttribute('src'); s.el.load(); } this.els.clear(); },
  file(c) {   // { f, a } — a = 사본이 시작하는 원본 시각 (통짜 사본은 0)
    const m = mediaById(c.mediaId); if (!m || m.type !== 'video') return null;
    const p = resolveMediaPath(m), f = scrubReady.get(p); if (f) return { f, a: 0 };
    return m.duration > PART_MIN ? scrubParts(p, m).find(x => x.ready && partCovers(x, c)) : null;
  },
  seek(c, want) {   // 사본이 맡으면 true
    const g = this.on && this.file(c); if (!g) return false;
    const f = g.f; want -= g.a;
    let s = this.els.get(c.id);
    if (!s || s.f !== f) {
      const el = document.createElement('video'); el.muted = true; el.preload = 'auto'; el.src = fileUrl(f);
      s = { el, f, a: g.a, want, still: null, at: null, gen: -1 };
      const next = () => { if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - s.want) > 0.01) el.currentTime = s.want; };
      s.next = next;
      el.addEventListener('loadedmetadata', next);
      const grab = () => { if (el.readyState < 2 || !el.videoWidth) return; const k = { el, still: s.still }; keepStill(k, el.videoWidth, el.videoHeight); s.still = k.still; s.at = el.currentTime; s.gen = this.gen; requestDraw(); next(); };
      el.addEventListener('seeked', grab);
      this.els.set(c.id, s);
      while (this.els.size > 6) { const id = this.els.keys().next().value; const o = this.els.get(id); o.el.removeAttribute('src'); o.el.load(); this.els.delete(id); }
    } else { this.els.delete(c.id); this.els.set(c.id, s); }   // 최근에 쓴 것을 뒤로
    s.want = Math.max(0, Math.min(want, (s.el.duration || 1e9) - 0.02)); s.next();
    return true;
  },
  still(c) {   // 끄는 중 = 이번 끌기에서 찾은 장면, 놓은 뒤 = 지금 자리와 가까운 장면만 (원본이 준비될 때까지)
    const s = this.els.get(c.id); if (!s || !s.still || player.playing) return null;
    const want = c.in + (T() - c.start) * (c.speed || 1);
    return (this.on ? s.gen === this.gen : Math.abs(s.at + s.a - want) < 0.1) ? s.still : null;
  }
};
// ── 타임라인용 파형·장면 썸네일: 원본을 한 번 읽어 userData/cache 에 저장 ──
const cacheFile = (file, ext) => path.join(PATHS.userData, 'cache', path.basename(proxyPathFor(file), '.m4a') + ext);
const peaksMem = new Map(), stripMem = new Map(), analyzing = new Set();
let tlRedrawT = null;
const redrawTimelineSoon = () => { clearTimeout(tlRedrawT); tlRedrawT = setTimeout(() => renderTimeline(), 150); };
function peaksOf(m) {      // 초당 100칸, 0~255
  const p = resolveMediaPath(m); if (peaksMem.has(p)) return peaksMem.get(p);
  const f = cacheFile(p, '.peaks');
  if (fs.existsSync(f)) { const b = fs.readFileSync(f); peaksMem.set(p, b); return b; }
  analyzeMedia(m); return null;
}
function stripOf(m) {      // { img, iv, count, cols }
  const p = resolveMediaPath(m); if (stripMem.has(p)) { const v = stripMem.get(p); return v && v.img.complete ? v : null; }
  const f = cacheFile(p, '.strip.jpg'), mf = cacheFile(p, '.strip.json');
  if (fs.existsSync(f) && fs.existsSync(mf)) { const meta = JSON.parse(fs.readFileSync(mf, 'utf8')); const img = new Image(); img.onload = redrawTimelineSoon; img.src = fileUrl(f); stripMem.set(p, { ...meta, img }); return null; }
  analyzeMedia(m); return null;
}
async function analyzeMedia(m) {
  const p = resolveMediaPath(m); if (analyzing.has(p) || !fs.existsSync(p)) return;
  analyzing.add(p);
  try {
    fs.mkdirSync(path.join(PATHS.userData, 'cache'), { recursive: true });
    if (m.hasAudio && !fs.existsSync(cacheFile(p, '.peaks'))) {
      // 소리: 모노 4000Hz로 읽어 0.01초마다 가장 큰 값
      const out = [];
      await new Promise((res) => {
        const pr = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', p, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
        let carry = Buffer.alloc(0), cnt = 0, mx = 0;
        pr.stdout.on('data', (d) => {
          const b = carry.length ? Buffer.concat([carry, d]) : d, n = b.length >> 1;
          for (let i = 0; i < n; i++) { const v = Math.abs(b.readInt16LE(i * 2)); if (v > mx) mx = v; if (++cnt === 40) { out.push(Math.min(255, Math.round(Math.sqrt(mx / 32768) * 255))); cnt = 0; mx = 0; } }
          carry = b.length & 1 ? b.subarray(b.length - 1) : Buffer.alloc(0);
        });
        pr.on('close', res); pr.on('error', res);
      });
      if (out.length) fs.writeFileSync(cacheFile(p, '.peaks'), Buffer.from(out));
    }
    if (m.type === 'video' && !fs.existsSync(cacheFile(p, '.strip.jpg'))) {
      // 장면 썸네일: 키프레임만 읽어서 일정 간격으로 96x54 칸을 한 장(가로 30칸)에
      const dur = m.duration || 10, count = Math.max(4, Math.min(600, Math.ceil(dur))), iv = dur / count, cols = 30, rows = Math.ceil(count / cols);
      const tmp = cacheFile(p, '.strip.part.jpg');
      const r = await run(['-hide_banner', '-loglevel', 'error', '-y', ...(dur > 600 ? ['-skip_frame', 'nokey'] : []), '-i', p, '-an', '-sn', '-vf', `fps=1/${iv.toFixed(4)},scale=96:54:force_original_aspect_ratio=increase,crop=96:54,tile=${cols}x${rows}`, '-frames:v', '1', '-q:v', '5', tmp]);
      if (r.code === 0 && fs.existsSync(tmp)) { await renameRetry(tmp, cacheFile(p, '.strip.jpg')); fs.writeFileSync(cacheFile(p, '.strip.json'), JSON.stringify({ iv, count, cols })); }
    }
  } catch (e) { console.warn('analyze', e); }
  analyzing.delete(p); stripMem.delete(p); peaksMem.delete(p);
  redrawTimelineSoon();
}
// 클립 안에 장면 썸네일·파형 그리기
function paintLane(cv, c, laneH) {
  if (c.type === 'compound') {   // 소리만 든 복합 클립: 안쪽 파형을 제자리에 이어 그림
    const wpx = Math.max(4, c.dur * pps), k = Math.min(1, 16000 / wpx);
    cv.width = Math.ceil(wpx * k); cv.height = Math.max(4, laneH);
    const g = cv.getContext('2d', { willReadFrequently: true });
    for (const l of R.leafClips({ tracks: project.tracks, clips: [c] })) {
      const one = document.createElement('canvas');
      paintLane(one, { ...l, muted: l.muted || l._muted || c.muted, volume: (l.volume ?? 1) * (c.volume ?? 1) }, laneH);
      if (mediaById(l.mediaId)) g.drawImage(one, (l.start - c.start) * pps * k, 0, l.dur * pps * k, cv.height);
    }
    return;
  }
  const m = mediaById(c.mediaId); if (!m) return;
  const wpx = Math.max(4, c.dur * pps), W = Math.min(Math.ceil(wpx), 16000), k = W / wpx;
  cv.width = W; cv.height = Math.max(4, laneH);
  // willReadFrequently = 그래픽카드 대신 보통 메모리에 그림. 조각마다 그래픽 층이 따로 생기면 조각이 수백 개일 때 재생 화면이 초당 10번 안팎으로 떨어짐 (2026-12-22, 소리 조각 800개에서 9 → 48번)
  const g = cv.getContext('2d', { willReadFrequently: true }), sp = c.speed || 1, src0 = c.in || 0;
  const srcAt = (x) => src0 + (x / k / pps) * sp;
  if (c.type === 'video') {
    const st = stripOf(m);
    if (st) {
      const th = cv.height, tw = th * 96 / 54;
      // 칸 자리를 원본 시각에 맞춤 — 앞을 늘리거나 줄여도 그림이 제자리에 있고 가장자리만 움직임 (전엔 클립 왼쪽 끝 기준이라 칸이 통째로 밀렸음)
      const x0 = -(((src0 / sp) * pps * k) % tw);
      for (let x = x0; x < W; x += tw) { const idx = clamp(Math.floor(srcAt(x + tw / 2) / st.iv), 0, st.count - 1); g.drawImage(st.img, (idx % st.cols) * 96, Math.floor(idx / st.cols) * 54, 96, 54, x, 0, tw, th); }
    } else if (m.thumb) { const im = imageCache.get('thumb:' + m.id) || (() => { const i = new Image(); i.onload = redrawTimelineSoon; i.src = m.thumb; imageCache.set('thumb:' + m.id, i); return i; })(); if (im.complete && im.naturalWidth) { const th = cv.height, tw = th * 16 / 9; for (let x = 0; x < W; x += tw) g.drawImage(im, x, 0, tw, th); } }
  }
  if (c.type === 'audio') {
    const pk = peaksOf(m); if (!pk) return;
    if (pk.max == null) { let mm = 1; for (let i = 0; i < pk.length; i++) if (pk[i] > mm) mm = pk[i]; pk.max = mm; }
    const vol = c.muted ? 0 : clamp(c.volume == null ? 1 : c.volume, 0, 10), H = cv.height, top = 17, h = H - top - 1;
    const bw = 2, step = 3;
    for (let x = 0; x < W; x += step) {
      const a = Math.floor(srcAt(x) * 100), b = Math.max(a + 1, Math.floor(srcAt(x + step) * 100));
      let mx = 0; for (let i = a; i < b && i < pk.length; i++) if (pk[i] > mx) mx = pk[i];
      const amp = (mx / pk.max) * Math.sqrt(vol), bh = Math.min(h, amp * h);
      if (bh < 1) continue;
      g.fillStyle = '#0e81b3'; g.fillRect(x, H - bh, bw, bh);
      if (mx >= 254 && vol >= 1) { g.fillStyle = '#ff8a3d'; g.fillRect(x, H - bh, bw, 2); }   // 넘침
    }
    return;
  }
  const showWave = c.type === 'video' && m.hasAudio && !c.noAudio;
  if (showWave) {
    const pk = peaksOf(m); if (!pk) return;
    const vol = c.muted ? 0.15 : clamp(c.volume == null ? 1 : c.volume, 0.15, 10);
    const h = 9, y0 = cv.height;
    if (pk.max == null) { let mm = 1; for (let i = 0; i < pk.length; i++) if (pk[i] > mm) mm = pk[i]; pk.max = mm; }
    if (c.type === 'video') { g.fillStyle = '#004d52'; g.fillRect(0, y0 - h, W, h); }
    g.fillStyle = '#5fa9ad';
    for (let x = 0; x < W; x++) {
      const a = Math.floor(srcAt(x) * 100), b = Math.max(a + 1, Math.floor(srcAt(x + 1) * 100));
      let mx = 0; for (let i = a; i < b && i < pk.length; i++) if (pk[i] > mx) mx = pk[i];
      const bh = Math.min(h - 1, (mx / pk.max) * (h - 1) * Math.sqrt(vol)); if (bh > 0.5) g.fillRect(x, y0 - bh, 1, bh);
    }
  }
}
// 방금 만든 파일은 백신 검사 등으로 잠깐 잠겨 있을 수 있어 이름 바꾸기를 몇 번 다시 해 봄
// 2026-12-27: renameSync 는 백신이 검사하는 동안(6초쯤) 앱 전체가 멈춰서 기다리는 방식만 비동기로
async function renameRetry(a, b) {
  for (let i = 0; i < 12; i++) { try { await fs.promises.rename(a, b); return true; } catch (e) { if (!/EBUSY|EPERM|EACCES/.test(e.code || '')) throw e; await new Promise(r => setTimeout(r, 250)); } }
  fs.copyFileSync(a, b); try { fs.unlinkSync(a); } catch { } return true;
}
const proxyCache = new Map();   // 원본 경로 → 만들어진 미리듣기 파일 경로
function readyProxy(m) {
  if (!m || !needsAudioProxy(m)) return null;
  const p = resolveMediaPath(m);
  let v = proxyCache.get(p);
  if (v === undefined) { const f = proxyPathFor(p); v = fs.existsSync(f) ? f : null; if (v) proxyCache.set(p, v); }
  return v;
}
// 영상에서 떼어 낸 소리 클립은 소리만 그대로 복사한 파일(다시 압축 안 함)로 틂 — 4K 영상 파일을 <audio> 로 열면
// 큰 영상 덩어리 사이에서 소리를 찾느라 재생·찾기가 늦음. 내보내기는 그대로 원본 (2026-12-20 사용자)
const aonlyCache = new Map(), aonlyJobs = new Map();
function audioOnlyPathFor(m) { const src = resolveMediaPath(m), ext = /\.(webm|mkv)$/i.test(src) ? '.webm' : /^pcm/.test(m.audioCodec || '') ? '.wav' : '.mp4';   // 원본과 같은 갈래의 틀 — mp4 원본의 「앞부분 건너뛰기」 표시가 살아야 소리가 안 밀림
  return proxyPathFor(src).replace(/\.m4a$/, '_a' + ext);
}
function readyAudioOnly(m) {
  if (!m || m.type !== 'video' || !m.hasAudio || !m.audioCodec || needsAudioProxy(m)) return null;
  const p = resolveMediaPath(m); let v = aonlyCache.get(p);
  if (v === undefined) { const f = audioOnlyPathFor(m); v = fs.existsSync(f) ? f : null; if (v) aonlyCache.set(p, v); }
  return v;
}
async function ensureAudioOnly(m) {
  if (!m || m.type !== 'video' || !m.hasAudio) return;
  const p = resolveMediaPath(m); if (!fs.existsSync(p)) return;
  if (!m.audioCodec) m.audioCodec = (await probe(p)).audioCodec;
  await checkLeadIn(p);
  if (!m.audioCodec || needsAudioProxy(m) || readyAudioOnly(m)) return;
  const out = audioOnlyPathFor(m); if (aonlyJobs.has(out)) return;
  const job = (async () => {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const tmp = out.replace(/(\.\w+)$/, '.part$1');
    const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', p, '-map', '0:a:0', '-vn', '-c:a', 'copy', tmp]);
    aonlyJobs.delete(out);
    if (r.code === 0 && fs.existsSync(tmp)) { await renameRetry(tmp, out); aonlyCache.set(p, out); player.resetAll(); requestDraw(); }
    else { try { fs.unlinkSync(tmp); } catch { } console.warn('소리만 복사 못 함 (원본 영상으로 틂)', m.name, (r.stderr || '').slice(-200)); }
  })();
  aonlyJobs.set(out, job); return job;
}
const usesAsAudio = (clips, id) => clips.some(c => (c.type === 'audio' && c.mediaId === id) || (c.clips && usesAsAudio(c.clips, id)));
function proxyPathFor(file) {
  let st = { size: 0, mtimeMs: 0 }; try { st = fs.statSync(file); } catch { }
  const h = require('crypto').createHash('sha1').update(file + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 16);
  return path.join(PATHS.userData, 'proxies', h + '.m4a');
}
async function ensureAudioProxies() {
  ensureScrubProxies();
  for (const m of root.media) {
    if (m.builtin || m.type === 'image') continue;
    if (m.type === 'video' && m.hasAudio && usesAsAudio(root.clips || [], m.id)) ensureAudioOnly(m);   // 예전에 떼어 낸 소리도
    if (!m.hasAudio) { if (m.type === 'video' && heavyProxyOn() && isHeavyVideo(m) && (partVideo(m) || !readyVideoProxy(m))) ensureVideoProxy(m); continue; }
    const p = resolveMediaPath(m); if (!fs.existsSync(p)) continue;
    if (!m.audioCodec || (m.type === 'video' && m.fps == null)) { const pr = await probe(p); m.audioCodec = pr.audioCodec; m.vcodec = pr.vcodec; m.fps = pr.fps; }
    if (heavyProxyOn() && isHeavyVideo(m) && (partVideo(m) || !readyVideoProxy(m))) ensureVideoProxy(m);
    if (m.type === 'video') await checkLeadIn(p);
    if (!needsAudioProxy(m)) continue;
    const out = proxyPathFor(p);
    if (fs.existsSync(out)) { if (!proxyCache.get(p)) { proxyCache.set(p, out); player.resetAll(); requestDraw(); } continue; }
    if (proxyJobs.has(out)) continue;
    proxyJobs.set(out, true);          // 공간 확인(기다림) 전에 먼저 찜 — 두 번 불려도 한 번만 만들게
    const free = await ipcRenderer.invoke('free-space', PATHS.userData);
    if (free >= 0 && free < (m.duration || 600) * 30000 + 200e6) { proxyJobs.delete(out); toast('디스크 공간이 모자라서 미리듣기용 소리를 못 만들어요 (내보내기 소리는 정상)', 6000); continue; }
    const job = (async () => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = out + '.part.m4a';
      toast(leadIns.get(p) ? `「${m.name}」 미리보기 소리를 화면에 맞추는 중이에요. 처음 한 번만 걸려요.` : `「${m.name}」 소리(${m.audioCodec.toUpperCase()})는 미리보기에서 바로 못 틀어서 미리듣기용 소리를 만드는 중이에요. 처음 한 번만 걸려요 (긴 영상은 몇 분).`, 7000);
      renderMediaList();
      const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', p, '-map', '0:a:0', '-vn', '-ac', '2', '-c:a', 'aac', '-b:a', '160k', '-f', 'mp4', tmp]);
      proxyJobs.delete(out);
      if (r.code === 0 && fs.existsSync(tmp)) { await renameRetry(tmp, out); proxyCache.set(p, out); player.resetAll(); requestDraw(); toast(`「${m.name}」 소리 준비 끝 — 이제 미리보기에서 소리가 나요`); }
      else { try { fs.unlinkSync(tmp); } catch { } toast('미리듣기용 소리를 만들지 못했어요 (내보내기 소리는 정상): ' + (r.stderr || '').slice(-120), 6000); }
      renderMediaList();
    })();
    proxyJobs.set(out, job);
  }
}
// 미디어 썸네일: 프로젝트 파일에 그림을 넣지 않고 cache 폴더에 jpg 로 (되돌리기 기록·저장 파일이 가벼워짐). 돌려주는 값 = 파일 주소
async function thumbOf(file, at) {
  const f = cacheFile(file, '.thumb.jpg');
  if (!fs.existsSync(f)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=200:-2', '-q:v', '4', f]);
    if (r.code !== 0 || !fs.existsSync(f)) return null;
  }
  return fileUrl(f);
}
// 옛 프로젝트의 그림 썸네일(data:)은 cache 파일로 옮김
function moveThumbsOut(p) {
  for (const m of p.media || []) {
    if (!m.thumb || !String(m.thumb).startsWith('data:image')) continue;
    try { const f = cacheFile(m.path || m.id, '.thumb.jpg'); fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.from(m.thumb.split(',')[1], 'base64')); m.thumb = fileUrl(f); } catch { delete m.thumb; }
  }
}
function mediaDims(m) {
  return new Promise((resolve) => {
    if (m.type === 'image') {
      const im = new Image(); im.onload = () => resolve([im.naturalWidth, im.naturalHeight]); im.onerror = () => resolve([0, 0]);
      im.src = fileUrl(m.path);
    } else if (m.type === 'video') {
      const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
      v.onloadedmetadata = () => { resolve([v.videoWidth, v.videoHeight]); v.removeAttribute('src'); v.load(); };
      v.onerror = () => resolve([0, 0]);
      v.src = fileUrl(m.path);
    } else resolve([0, 0]);
  });
}
const fileUrl = (p) => pathToFileURL(p).href;
function resolveMediaPath(m) {
  if (m.builtin) return path.join(ASSETS, 'presets', m.builtin);
  return m.path;
}

// ───────────────────────── 미디어 가져오기 ─────────────────────────
const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const AUD_EXT = /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i;
async function importFiles(paths) {
  if (!paths.length) return;
  const before = snapshot();
  let added = 0;
  for (const p of paths) {
    if (project.media.some(m => m.path === p)) continue;
    const type = IMG_EXT.test(p) ? 'image' : AUD_EXT.test(p) ? 'audio' : 'video';
    const m = { id: 'm' + uid(), path: p, name: path.basename(p), type, duration: 0, w: 0, h: 0, hasAudio: false };
    toast('불러오는 중: ' + m.name);
    if (type !== 'image') {
      const pr = await probe(p);
      if (!pr.ok) { toast('ffmpeg 를 찾을 수 없어요'); return; }
      m.duration = pr.duration; m.hasAudio = pr.hasAudio; m.audioCodec = pr.audioCodec; m.vcodec = pr.vcodec; m.fps = pr.fps;
      if (type === 'video' && !pr.hasVideo) m.type = 'audio';
    }
    [m.w, m.h] = await mediaDims(m);
    if (m.type === 'video' && (!m.w || !m.h)) { const pr2 = await probe(p); m.w = pr2.w; m.h = pr2.h; m.needProxy = true; setTimeout(() => ensureVideoProxy(m), 500); }
    if (m.type === 'video') m.thumb = await thumbOf(p, Math.min(1, m.duration / 2));
    else if (m.type === 'image') m.thumb = fileUrl(p);
    project.media.push(m); added++;
  }
  if (added) { commit(before); renderMediaList(); toast(added + '개 가져왔어요'); ensureAudioProxies(); }
}

const usedMediaIds = () => new Set(R.leafClips(root).map(c => c.mediaId));
function renderMediaList() {
  const usedIds = usedMediaIds();
  const box = $('#mediaList'); box.innerHTML = '';
  const q = ($('#mediaSearch').value || '').trim().toLowerCase();
  const list = project.media.filter(m => !m.builtin);
  $('#mediaEmpty').classList.toggle('hidden', list.length > 0);
  const nameCount = {}; for (const m of list) nameCount[m.name] = (nameCount[m.name] || 0) + 1;
  const shown = (m) => nameCount[m.name] > 1 && m.path ? path.basename(path.dirname(m.path)) + '/' + m.name : m.name;
  for (const m of list) {
    if (q && !shown(m).toLowerCase().includes(q)) continue;
    const d = document.createElement('div');
    d.className = `media-item ${m.type}` + (fs.existsSync(m.path) ? '' : ' missing') + (usedIds.has(m.id) ? ' used' : '') + (mediaSel.has(m.id) ? ' sel' : '');
    d.draggable = true; d.dataset.id = m.id;
    const ic = m.type === 'audio' ? 'music' : m.type === 'image' ? 'image' : 'film';
    d.innerHTML = `<div class="thumb" style="${m.thumb ? `background-image:url('${m.thumb}')` : ''}">${m.thumb ? '' : icon(ic)}</div>
      <div class="meta" title="${escapeHtml(m.path)}">${escapeHtml(shown(m))}</div>
      ${m.duration ? `<span class="dur">${fmt(m.duration, false)}</span>` : ''}
      ${vproxyNeeded.has(resolveMediaPath(m)) && !readyVideoProxy(m) ? `<span class="prep" title="미리보기용 영상을 만드는 중이에요.">영상 준비 중…</span>` : needsAudioProxy(m) && !readyProxy(m) ? `<span class="prep" title="미리보기용 소리를 만드는 중이에요. 끝나면 소리가 나요.">소리 준비 중…</span>` : ''}
      <button class="add" title="타임라인에 넣기">${icon('plus')}</button><button class="rm" title="목록에서 빼기">빼기</button>`;
    d.addEventListener('dragstart', (e) => {
      if (!mediaSel.has(m.id)) { mediaSel.clear(); markMediaSel(); }
      dragMediaList = mediaSel.size > 1 ? project.media.filter(x => mediaSel.has(x.id)) : [m];   // 여러 개 고른 채 끌면 같이 (목록 순서대로)
      e.dataTransfer.setData('text/media', m.id); e.dataTransfer.effectAllowed = 'copy'; dragMediaItem = m; noDragImage(e);
    });
    d.addEventListener('dragend', () => { dragMediaItem = null; dragMediaList = []; hideDropPh(); });
    d.querySelector('.add').onclick = (e) => { e.stopPropagation(); addMediaClip(m, null, null); };
    d.querySelector('.rm').onclick = (e) => {
      e.stopPropagation();
      if (usedMediaIds().has(m.id)) { toast('타임라인에서 쓰는 중인 파일이에요'); return; }
      const b = snapshot(); project.media = project.media.filter(x => x !== m); commit(b); renderMediaList();
    };
    if (!fs.existsSync(m.path)) d.title = '파일을 찾을 수 없어요. 눌러서 다시 연결';
    d.onclick = async (e) => {
      if (fs.existsSync(m.path)) {   // 누르면 고르기, ⌘·Shift 누르고 누르면 더하기·빼기
        if (e.metaKey || e.ctrlKey || e.shiftKey) { if (mediaSel.has(m.id)) mediaSel.delete(m.id); else mediaSel.add(m.id); }
        else { mediaSel.clear(); mediaSel.add(m.id); }
        markMediaSel(); return;
      }
      const [p] = await ipcRenderer.invoke('open-files', { properties: ['openFile'] });
      if (p) { const b = snapshot(); m.path = p; commit(b); player.resetAll(); renderMediaList(); requestDraw(); }
    };
    box.appendChild(d);
  }
}

function addMediaClip(m, trackId, start, opts = {}) {
  const before = snapshot();
  const type = m.type;
  const dur = opts.dur || (type === 'image' ? 3 : (m.duration || 3));   // opts.in·dur = 보관함에서 잘라 둔 구간만
  const c = { id: 'c' + uid(), type, mediaId: m.id, start: 0, dur, in: opts.in || 0, speed: 1, volume: 1, x: 0, y: 0, scale: 1, rot: 0, opacity: 1 };
  if (!trackId) {
    if (type === 'audio') { c.start = start ?? time; c.track = freeTrackFor('audio', c.start, dur); }
    else {
      const main = project.tracks.find(t => t.main);
      const mainClips = main ? clipsOn(main.id) : [];
      c.start = start ?? time; c.track = freeTrackFor('video', c.start, dur);   // 메인 영상 줄은 비워 두고 그 위 줄로 (2026-12-19 사용자)
    }
  } else {
    c.start = Math.max(0, start ?? time);
    // 메인 줄 아래는 효과음(오디오)만, 영상·이미지는 메인 위로 (2026-12-19 사용자)
    const ti = project.tracks.findIndex(t => t.id === trackId), mi = project.tracks.findIndex(t => t.main);
    const below = mi >= 0 && ti >= mi;   // 메인 줄 자신 포함
    const fits = ti >= 0 && fitsTrack(type, project.tracks[ti]);
    c.track = type === 'audio' ? (below && ti !== mi && fits ? trackId : freeTrackFor('audio', c.start, dur)) : (below || !fits ? freeTrackFor('video', c.start, dur) : trackId);
  }
  if (type === 'video' && m.w && m.h) c.scale = coverScale(m); // 기본: 화면 꽉 채우기
  if (opts.volume != null && isFinite(+opts.volume)) c.volume = +opts.volume;   // 보관함 줄마다 정한 음량
  project.clips.push(c);
  resolveOverlap(c);
  compactMain();
  selection = [c.id];
  commit(before);
  renderTimeline(); renderInspector(); requestDraw();
}
function coverScale(m, c) {
  const W = project.width, H = project.height, cr = c && R.cropOf(c);
  const w = m.w * (cr ? 1 - cr.l - cr.r : 1), h = m.h * (cr ? 1 - cr.t - cr.b : 1);
  return Math.max(W / w, H / h) / Math.min(W / w, H / h);
}

// ───────────────────────── 글자 프리셋 / 템플릿 ─────────────────────────
// 실제 쓰는 자막 값 (실제 CapCut 프로젝트의 대사 28개 · 나레이션 18개가 전부 이 값, 자막 높이 −0.396 = shorts-work 기준)
const TEXT_BASE = { type: 'text', font: 'GmarketSansTTFBold', size: 14, color: '#ffffff', spans: [], italic: true, letterSpacing: -0.1, lineSpacing: 0.02, maxWidth: 0.82, align: 'center', stroke: { color: '#000000', w: 0.06 }, shadow: null, x: 0, y: -0.396, scale: 0.846, rot: 0, opacity: 1 };
const TEXT_PRESETS = [
  { name: '대사', desc: '흰 글자 + 검은 테두리 · G마켓산스', text: '등장인물 대사', p: {} },
  { name: '나레이션 · 심리', desc: '노랑', text: '나레이션', p: { color: '#faff03' } },
  { name: '효과음', desc: '주황', text: '효과음', p: { color: '#ff8e25', y: -0.374 } },
  { name: '분홍 강조', desc: '분홍', text: '강조', p: { color: '#ff7ab8' } },
  { name: '빨강 강조', desc: '빨강', text: '강조', p: { color: '#fe0400' } },
  { name: '빨간 띠 대사', desc: 'Bold · 그림자 · 빨간 띠 위치', text: '이 사람 조폭이에요!', p: { font: 'GmarketSansTTFBold', size: 9.3, scale: 1, letterSpacing: 0, y: -0.608, shadow: { color: '#000000', alpha: 0.9, dist: 5, blur: 0.047, angle: -45 } } },
  { name: '특수 자막', desc: '노랑 + 검은 테두리 · 대사의 0.9배 · 기울기 없음 (CapCut 「0714 (2)」 기준)', text: '쾅!', p: { color: '#faff03', scale: 0.761, rot: 0, y: 0.15, special: true } },
  { name: '제목 2줄', desc: '노랑 / 빨강 · Bold', text: '첫째 줄 제목\n둘째 줄 제목', p: { font: 'GmarketSansTTFBold', size: 16.09, scale: 1, color: '#f9fe02', spans: [{ s: 7, e: 14, color: '#fe0400' }], letterSpacing: -0.1, lineSpacing: 0, stroke: null, y: 0.664 } }
];
// 추가 자막 프리셋 (assets/presets/text-presets.json — CapCut 「나의 사전 설정7」에서 옮긴 것 등)
let TEXT_PRESETS_EXTRA = [];
const MINE = new WeakSet();   // 개인 파일(userData my-text-presets.json · my-templates.json)에서 온 자막 사전 설정·템플릿 → 「내 전용」 표시 (저장하는 값엔 안 들어감)
const mineBadge = '<span class="an-mine">내 전용</span>';
function loadTextPresetsExtra() {
  try { TEXT_PRESETS_EXTRA = JSON.parse(fs.readFileSync(path.join(ASSETS, 'presets', 'text-presets.json'), 'utf8')); } catch { TEXT_PRESETS_EXTRA = []; }
  // 내 자막 프리셋: userData/my-text-presets.json (저장소 밖 개인 파일, 내 템플릿 my-templates.json 과 짝)
  try { const mine = JSON.parse(fs.readFileSync(path.join(PATHS.userData, 'my-text-presets.json'), 'utf8')); mine.forEach(t => { if (t && typeof t === 'object') { migrateBox(t); MINE.add(t); } }); TEXT_PRESETS_EXTRA = TEXT_PRESETS_EXTRA.concat(mine); } catch { }
}
// ── 자막 → 내 자막 프리셋 (자막 우클릭 메뉴, 2026-12-23 사용자) ──
const myTextFile = () => path.join(PATHS.userData, 'my-text-presets.json');
function readMyText() {   // 파일이 없으면 빈 목록. 있는데 못 읽으면 null — 덮어써서 있던 것을 잃지 않게
  if (!fs.existsSync(myTextFile())) return [];
  try { const a = JSON.parse(fs.readFileSync(myTextFile(), 'utf8')); return Array.isArray(a) ? a : null; } catch { return null; }
}
function writeMyText(fn) {
  const a = readMyText(); if (!a) { toast('내 자막 프리셋 파일(my-text-presets.json)을 못 읽어서 그대로 뒀어요', 5000); return false; }
  if (fn(a) === false) return false;
  try { const f = myTextFile(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(a, null, 1)); fs.renameSync(tmp, f); } catch (e) { reportError('my-text-presets.json', e); toast('프리셋을 저장하지 못했어요: ' + (e.message || e), 5000); return false; }
  loadTextPresetsExtra(); renderTextPresets(); return true;
}
const sameMyText = (tp) => (x) => x && (tp.id ? x.id === tp.id : !x.id && x.name === tp.name && x.text === tp.text);
// 글자 모양만 (자리·시간·줄은 빼고). 움직임(키프레임)이 있으면 길이도 같이 — 그래야 같은 모양으로 움직임
function presetFromText(c, name) {
  const p = {}, SKIP = new Set(['id', 'type', 'text', 'start', 'dur', 'in', 'speed', 'volume', 'muted', 'track', 'name', 'tpl', 'trans', 'mediaId', 'autoFit', 'linkId', 'ttsGroup']);
  for (const [k, v] of Object.entries(c)) if (!SKIP.has(k) && k[0] !== '_' && v !== undefined) p[k] = clone(v);
  for (const k of ['stroke', 'shadow']) if (p[k] == null) p[k] = null;   // 없는 것도 적어야 기본 테두리가 안 생김
  const kf = p.kfs && Object.values(p.kfs).some(l => l && l.length); if (!kf) delete p.kfs;
  return { id: 'mt' + uid(), name, text: c.text || '', ...(kf ? { dur: +c.dur.toFixed(3) } : {}), p };
}
async function saveTextPreset(c) {
  const n = await prompt2('내 자막 프리셋 이름', escapeHtml(String(c.text || '').split('\n')[0].trim().slice(0, 20))); if (!n) return;
  let tp = null;
  const ok = writeMyText(a => {
    tp = presetFromText(c, n); const i = a.findIndex(x => x && x.name === n);
    if (i < 0) { a.push(tp); return; }
    if (!confirm(`「${n}」 프리셋이 이미 있어요. 지금 자막으로 바꿀까요?`)) return false;
    a[i] = tp.group || !a[i].group ? tp : { ...tp, group: a[i].group };
  });
  if (!ok) return;
  showLeftTab('text'); const el = document.querySelector(`#textPresetList [data-mt="${tp.id}"]`); if (el) el.scrollIntoView({ block: 'center' });
  toast(`「${n}」 내 자막 프리셋으로 저장했어요`);
}
async function renameTextPreset(tp) {
  const n = await prompt2('프리셋 이름', escapeHtml(tp.name)); if (!n || n === tp.name) return;
  if (writeMyText(a => { const x = a.find(sameMyText(tp)); if (!x) return false; x.name = n; })) toast(`「${n}」(으)로 바꿨어요`);
}
function deleteTextPreset(tp) {
  if (!confirm(`「${tp.name}」 프리셋을 지울까요? 이미 넣은 자막은 그대로예요.`)) return;
  if (writeMyText(a => { const i = a.findIndex(sameMyText(tp)); if (i < 0) return false; a.splice(i, 1); })) toast(`「${tp.name}」 프리셋을 지웠어요`);
}
function presetSample(tp, cv) {
  // 실제 자막 그리기(render.js)로 미리보기 — 글꼴·테두리·그림자·두 가지 색이 그대로 보임
  const W = 1080, H = 1920, k = cv.width / W, g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#0b0b0c'; g.fillRect(0, 0, cv.width, cv.height);
  const c = Object.assign(clone(TEXT_BASE), clone(tp.p), { text: (tp.text || '').split('\n')[0], maxWidth: 50 });   // 견본은 늘 한 줄로
  // 크기 맞추기 (2026-12-23 사용자 「카드형 강조 정도 크기가 좋은데」): 장식을 뺀 글자만 그려 실제 크기를 재고, 높이는 모두 같게 · 긴 글은 칸 너비까지
  const draw = (g, c, sc, dx, dy) => { g.setTransform(k, 0, 0, k, dx, dy); g.translate(0, -H / 2 + cv.height / k / 2); R.drawText(g, c, { x: 0, y: 0, scale: sc, rot: 0, opacity: 1 }, W, H); };
  const plain = Object.assign(clone(c), { color: '#ffffff', spans: [], stroke: null, stroke2: null, rays: null, glow: null, shadow: null, bg: null, underline: null, tone2: null, vfx: null });
  const m = document.createElement('canvas'); m.width = cv.width; m.height = cv.height;
  const mg = m.getContext('2d', { willReadFrequently: true });
  let sc = 9 / ((c.size || 14) * Math.max(4, c.text.length || 1)), dx = 0, dy = 0;   // 처음엔 칸 밖으로 안 나가게 작게
  for (let pass = 0; pass < 3; pass++) {   // 작게 재면 오차가 커서, 맞춘 크기로 다시 재며 자리를 잡음
    mg.setTransform(1, 0, 0, 1, 0, 0); mg.clearRect(0, 0, m.width, m.height); draw(mg, plain, sc, dx, dy);
    const px = mg.getImageData(0, 0, m.width, m.height).data; let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (px[(y * m.width + x) * 4 + 3] > 60) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) break;
    const f = Math.min(cv.height * 0.6 / (y1 - y0 + 1), cv.width * 0.86 / (x1 - x0 + 1));
    dx = (dx - ((x0 + x1 + 1) / 2 - cv.width / 2)) * f; dy = (dy - ((y0 + y1 + 1) / 2 - cv.height / 2)) * f; sc *= f;
  }
  draw(g, c, sc, dx, dy);
}
const DRAG_ADD = [];
// 끌 때 따라다니는 카드 그림 없앰 — 마우스를 가려서 (2026-12-19 사용자). 놓일 자리는 타임라인에 흐린 클립으로 보임
const BLANK_IMG = new Image(); BLANK_IMG.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
// 대신 카드 그림을 직접 띄워서 따라오게 — 타임라인 칸 안에 들어오면 숨김 (2026-12-19 사용자: 원래는 보이다가 타임라인에서만 안 보이게)
let dragCard = null;
function noDragImage(e) {
  try { e.dataTransfer.setDragImage(BLANK_IMG, 0, 0); } catch { }
  const src = e.currentTarget, r = src.getBoundingClientRect();
  dragCard = src.cloneNode(true); dragCard.classList.add('drag-card');
  Object.assign(dragCard.style, { width: r.width + 'px', height: r.height + 'px', left: r.left + 'px', top: r.top + 'px' });
  dragCard._dx = e.clientX - r.left; dragCard._dy = e.clientY - r.top;
  document.body.appendChild(dragCard);
  src.addEventListener('dragend', () => { if (dragCard) { dragCard.remove(); dragCard = null; } }, { once: true });
}
document.addEventListener('dragover', (e) => {
  if (!dragCard) return;
  dragCard.style.left = (e.clientX - dragCard._dx) + 'px'; dragCard.style.top = (e.clientY - dragCard._dy) + 'px';
  dragCard.style.visibility = tlScroll.contains(e.target) ? 'hidden' : '';
}, true);
let dragCur = -1;
// info = { kind: 'text'|'effect'|'tpl', span: (t) => [start, dur] } — 끄는 동안 놓일 자리를 점선 상자로 보여 줌
function dragToTimeline(b, fn, info) {
  const i = DRAG_ADD.push({ fn, info }) - 1;
  b.draggable = true; b.title = (b.title ? b.title + ' — ' : '') + '타임라인에 끌어다 놓으세요';
  b.addEventListener('dragstart', (e) => { dragCur = i; e.dataTransfer.setData('text/addfn', String(i)); e.dataTransfer.effectAllowed = 'copy'; noDragImage(e); });
  b.addEventListener('dragend', () => { dragCur = -1; hideDropPh(); });
  b.onclick = () => toast('타임라인에 끌어다 놓으세요', 1500);
}
// 놓을 줄: 가리킨 줄이 맞는 종류이고 그 자리가 비어 있으면 그 줄, 아니면 null(새 줄)
// 이 줄에 넣을 수 있나: 잠김·메인 아님, 소리는 메인 아래·나머지는 메인 위, 같은 종류(빈 줄은 아무거나), 그 시간이 비어 있음
function dropFits(kind, tr, start, dur) {
  if (!tr || tr.locked || tr.main) return false;
  const below = project.tracks.indexOf(tr) > project.tracks.findIndex(t => t.main);
  if ((kind === 'audio') !== below) return false;
  const type = kind === 'audio' ? 'audio' : kind === 'media' ? 'video' : kind === 'effect' ? 'effect' : 'text';
  return fitsTrack(type, tr) && !overlaps({}, tr.id, start, dur);
}
// 놓을 줄: 가리킨 줄에 들어가면 그 줄, 못 들어가면(다른 종류·자리 참) 들어갈 수 있는 줄 중 가장 가까운 줄, 없으면 null(새 줄) (2026-12-19 사용자)
function dropTrackFor(kind, rowEl, start, dur) {
  if (kind === 'tpl') return null;
  const hov = rowEl ? project.tracks.find(t => t.id === rowEl.dataset.track) : null;
  if (hov && dropFits(kind, hov, start, dur)) return hov.id;
  const hi = hov ? project.tracks.indexOf(hov) : (kind === 'audio' ? project.tracks.length - 1 : 0);
  const cand = project.tracks.filter(t => dropFits(kind, t, start, dur)).sort((a, b) => Math.abs(project.tracks.indexOf(a) - hi) - Math.abs(project.tracks.indexOf(b) - hi));
  return cand.length ? cand[0].id : null;
}
let dropPh = null;
function hideDropPh() { showSnap(null); if (dropPh) { dropPh.remove(); dropPh = null; } document.querySelectorAll('.clip.fx-drop').forEach(x => x.classList.remove('fx-drop')); }
// 끄는 효과 칸이 가리키는 영상·사진 클립 (그 클립에만 걸 때)
function fxDropClip(it, e) {
  if (!it || !it.info || !it.info.fx || !e.target.closest) return null;
  const el = e.target.closest('.clip'), c = el && clipById(el.dataset.id);
  return c && (c.type === 'video' || c.type === 'image' || c.type === 'compound') && !isLocked(c) ? c : null;
}
let dragMediaItem = null;   // 미디어 칸에서 끄는 중인 파일
// 보관함(효과음·BGM)에서 끄는 것: 미디어처럼 다루다가 놓을 때 가져옴 (library.js)
const libDragMedia = (id) => id && id.startsWith('lib:') && dragMediaItem && dragMediaItem._lib && dragMediaItem.id === id ? dragMediaItem : null;
async function placeMedia(m, trackId, t) {
  if (!m._lib) return addMediaClip(m, trackId, t);
  const { kind, it } = m._lib, p = libPath(kind, it);
  if (!fs.existsSync(p)) { toast('보관함 파일이 없어요: ' + it.name); return; }
  if (!root.media.some(x => x.path === p)) await importFiles([p]);
  const real = root.media.find(x => x.path === p); if (real) addMediaClip(real, trackId, t, libClipOpts(it));
}
// 미디어 칸 여러 개 고르기: 빈 곳에서 네모로 끌기 · ⌘/Shift 누르고 누르기 (2026-12-19 사용자)
const mediaSel = new Set();
let dragMediaList = [];
const mediaDur = (m) => m.type === 'image' ? 3 : (m.duration || 3);
function markMediaSel() { document.querySelectorAll('#mediaList .media-item').forEach(el => el.classList.toggle('sel', mediaSel.has(el.dataset.id))); }
(function mediaMarquee() {
  const view = $('#tab-media'); if (!view) return;   // 미디어 칸 전체(카드 아래 빈 곳까지)에서 네모 끌기
  view.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !$('#view-media') || $('#view-media').offsetParent === null || e.target.closest('.media-item, button, input, .lib-tools, .drop-hint')) return;
    e.preventDefault();
    const add = e.metaKey || e.ctrlKey || e.shiftKey, base = add ? new Set(mediaSel) : new Set();
    const vr = view.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY + view.scrollTop;
    const box = document.createElement('div'); box.className = 'media-marquee'; view.appendChild(box);
    const mm = (ev) => {
      const y1 = ev.clientY + view.scrollTop, L = Math.min(x0, ev.clientX), R2 = Math.max(x0, ev.clientX), T = Math.min(y0, y1), B = Math.max(y0, y1);
      Object.assign(box.style, { left: (L - vr.left) + 'px', top: (T - vr.top) + 'px', width: (R2 - L) + 'px', height: (B - T) + 'px' });
      mediaSel.clear(); base.forEach(id => mediaSel.add(id));
      document.querySelectorAll('#mediaList .media-item').forEach(el => { const r = el.getBoundingClientRect(), ry = r.top + view.scrollTop; if (r.right > L && r.left < R2 && ry + r.height > T && ry < B) mediaSel.add(el.dataset.id); });
      markMediaSel();
    };
    const mu = () => { box.remove(); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    if (!add) { mediaSel.clear(); markMediaSel(); }
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
})();
// 고른 것 한 번에 빼기: 미디어 칸을 마지막으로 눌렀을 때 ⌫/Delete (타임라인에서 쓰는 중인 건 남김)
let mediaFocus = false;
document.addEventListener('mousedown', (e) => { mediaFocus = !!(e.target.closest && e.target.closest('#tab-media')); }, true);
document.addEventListener('keydown', (e) => {
  if (!mediaFocus || !mediaSel.size || !(e.key === 'Backspace' || e.key === 'Delete') || (e.target.closest && e.target.closest('input, textarea, [contenteditable]'))) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const used = usedMediaIds(), del = project.media.filter(m => mediaSel.has(m.id) && !used.has(m.id)), kept = mediaSel.size - del.length;
  if (del.length) { const b = snapshot(); project.media = project.media.filter(m => !del.includes(m)); commit(b); }
  mediaSel.clear(); renderMediaList();
  toast(`${del.length}개 뺐어요` + (kept ? ` · 타임라인에서 쓰는 ${kept}개는 남겼어요` : ''), 2500);
}, true);
// 여러 개 넣기: 놓은 자리부터 하나씩 이어서, 각자 맞는 줄에
function addMediaMany(list, rowEl, t) {
  for (const m of list) {
    const st = t, du = mediaDur(m);
    addMediaClip(m, dropTrackFor(m.type === 'audio' ? 'audio' : 'media', rowEl, st, du), st);
    t = st + du;
  }
}
function mediaDragInfo(m) {
  if (dragMediaList.length > 1 && m === dragMediaItem) {   // 여러 개: 이어 붙인 전체 길이로 흐린 표시
    const tot = dragMediaList.reduce((a, x) => a + mediaDur(x), 0), f = dragMediaList[0];
    return { key: 'mm' + dragMediaList.map(x => x.id).join(), info: { kind: f.type === 'audio' ? 'audio' : 'media', type: f.type, label: `${f.name || ''} 외 ${dragMediaList.length - 1}개`, span: (t) => [t, tot] } };
  }
  const dur = m.type === 'image' ? 3 : (m.duration || 3);
  return { key: 'm' + m.id, info: { kind: m.type === 'audio' ? 'audio' : 'media', type: m.type, label: m.name || '', span: (t) => [t, dur] } };
}
// 자석: 끌어 놓는 것도 클립 끝·재생 위치·0초에 붙게 (도구 줄 자석 켜져 있을 때, 2026-12-19 사용자). 붙은 자리에 세로선
function snapDropT(t, info) {
  if (!$('#tSnap').checked || !info) { showSnap(null); return t; }
  const [st, du] = info.span(t), pts = snapPoints([], info.type || 'other'), lim = SNAP_PX / pps;
  let best = null, bd = lim;
  for (const p of pts) { const d1 = Math.abs(p - st), d2 = Math.abs(p - (st + du)); if (d1 < bd) { bd = d1; best = [p, p - st]; } if (d2 < bd) { bd = d2; best = [p, p - st - du]; } }
  if (!best) { showSnap(null); return t; }
  showSnap(best[0]); return Math.max(0, t + best[1]);
}
const dropT = (e) => Math.max(0, (e.clientX - tlRows.getBoundingClientRect().left) / pps);
function showDropPh(e) {
  const it = dragMediaItem ? mediaDragInfo(dragMediaItem) : DRAG_ADD[dragCur]; if (!it || !it.info) return;
  { const tc = dragMediaItem ? null : fxDropClip(it, e), el = tc && tlRows.querySelector(`.clip[data-id="${tc.id}"]`);
    document.querySelectorAll('.clip.fx-drop').forEach(x => x !== el && x.classList.remove('fx-drop'));
    if (el) { el.classList.add('fx-drop'); if (dropPh) { dropPh.remove(); dropPh = null; } return; } }   // 영상 클립 위 = 그 클립에만 건다는 표시
  const key = dragMediaItem ? it.key : String(dragCur);
  const t = snapDropT(dropT(e), it.info);
  const [st, du] = it.info.span(t), rowEl = e.target.closest && e.target.closest('.trow');
  const tid = dropTrackFor(it.info.kind, rowEl, st, du);
  // 실제 클립 모양(색·이름)을 흐리게 — 클립 옮길 때 자리 표시와 같게 (2026-12-19 사용자)
  if (!dropPh || dropPh.dataset.for !== key) {
    if (dropPh) dropPh.remove(); dropPh = document.createElement('div'); dropPh.dataset.for = key;
    dropPh.className = `clip ${it.info.type || 'text'} ph drop-ph`;
    dropPh.innerHTML = (it.info.type === 'compound' ? '<div class="cmp-body"></div>' : '') + `<div class="bar"><span class="nm">${escapeHtml(it.info.label || '')}</span></div>`;
  }
  dropPh.classList.toggle('newrow', !tid);
  dropPh.style.left = (st * pps + (tid ? 0 : tlRows.offsetLeft)) + 'px'; dropPh.style.width = Math.max(4, du * pps) + 'px';
  // 새 줄로 들어갈 때: 맨 위 줄 바로 위 빈 곳에 같은 점선 상자 (2026-12-19 — 얇은 선은 안 보였음)
  if (!tid) { const h = 34; dropPh.style.top = (it.info.kind === 'audio' ? tlRows.offsetTop + tlRows.offsetHeight + 4 : Math.max(0, tlRows.offsetTop - h - 4)) + 'px'; dropPh.style.height = h + 'px'; }   // 새 소리 줄은 맨 아래에 생김
  else { dropPh.style.top = ''; dropPh.style.height = ''; }
  const host = tid ? tlRows.querySelector(`.trow[data-track="${tid}"]`) : $('#tlInner');
  if (host && dropPh.parentNode !== host) host.appendChild(dropPh);
  dropPh.dataset.track = tid || '';
}
function renderTextPresets() {
  const box = $('#textPresetList'); box.innerHTML = '';
  const groups = [['기본', TEXT_PRESETS]];
  const extra = {}; for (const tp of TEXT_PRESETS_EXTRA) { const g = tp.group || (MINE.has(tp) ? '내 자막' : '추가'); (extra[g] = extra[g] || []).push(tp); }
  for (const [g, list] of Object.entries(extra)) groups.push([g, list]);
  for (const [gname, list] of groups) {
    if (groups.length > 1) { const h = document.createElement('div'); h.className = 'tp-group'; h.textContent = gname; box.appendChild(h); }
    for (const tp of list) {
      const b = document.createElement('button'); b.className = 'preset-btn';
      b.title = tp.desc || '';
      const cv = document.createElement('canvas'); cv.width = 356; cv.height = 124; cv.className = 'sample-cv';
      const sb = document.createElement('div'); sb.className = 'sample-box'; sb.appendChild(cv); b.appendChild(sb);
      if (MINE.has(tp)) { sb.insertAdjacentHTML('beforeend', mineBadge); b.title = (b.title ? b.title + ' — ' : '') + '내 전용(개인 파일 my-text-presets.json) · 오른쪽 클릭 = 이름 바꾸기·지우기';
        if (tp.id) b.dataset.mt = tp.id;
        b.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); popMenu([['이름 바꾸기', '', true, () => renameTextPreset(tp)], ['지우기…', '', true, () => deleteTextPreset(tp)]], e.clientX, e.clientY); }; }
      sb.insertAdjacentHTML('beforeend', `<span class="tp-font">${escapeHtml(tp.fontName || fontLabel((tp.p && tp.p.font) || TEXT_BASE.font))}</span>`);   // 글꼴명은 그림 구석에 작게 (이름에 붙이면 어수선함)
      b.insertAdjacentHTML('beforeend', `<div class="desc">${escapeHtml(tp.name)}</div>`);
      dragToTimeline(b, (t, tid) => addTextClip(tp, t, tid), { kind: 'text', type: 'text', label: tp.text || tp.name, span: (t) => [t, tp.dur || 2] });
      box.appendChild(b);
      const draw = () => { try { presetSample(tp, cv); } catch (e) { console.warn(e); } };
      draw(); Promise.all(fontsOfClip({ ...TEXT_BASE, ...tp.p }).map(ensureFont)).then(draw);
    }
  }
}
function addTextClip(tp, at, trackId) {
  const before = snapshot();
  const c = Object.assign(clone(TEXT_BASE), clone(tp.p), { id: 'c' + uid(), text: tp.text, start: at ?? time, dur: tp.dur || 2 });
  if (tp.anim && tp.anim.in === 'slideLeft') {   // 왼쪽에서 들어오기: 왼쪽 밖에서 미끄러져 들어오며 나타남
    const d = Math.min(tp.anim.dur || 0.5, c.dur * 0.8), x = c.x || 0, y = c.y || 0;
    c.kfs = { pos: [{ t: 0, x: x - 0.5, y }, { t: d * 0.6, x: x - 0.06, y }, { t: d, x, y }], opacity: [{ t: 0, v: 0 }, { t: d * 0.6, v: 1 }] };
  }
  if (trackId === null) { const nt = { id: 'tr' + uid(), name: '글자' }; project.tracks.unshift(nt); c.track = nt.id; }   // 끌어 놓을 때 가리킨 줄에 못 넣으면 맨 위 새 줄 (점선 표시와 같게)
  else c.track = trackId || freeTrackFor('text', c.start, c.dur);
  project.clips.push(c);
  fontsOfClip(c).forEach(ensureFont);
  // 프리셋에 딸린 그림(예: 「쭈구리 대사」 땀 선) — 자막 자리 기준으로 같이 넣음
  for (const ex of tp.extras || []) {
    if (ex.type !== 'image') continue;
    let m = root.media.find(x => x.builtin === ex.asset);
    if (!m) { m = { id: 'm' + uid(), builtin: ex.asset, path: path.join(ASSETS, 'presets', ex.asset), name: ex.label || ex.asset, type: 'image', w: ex.w, h: ex.h }; root.media.push(m); }
    const im = { id: 'c' + uid(), type: 'image', mediaId: m.id, start: c.start, dur: c.dur, in: 0, speed: 1, volume: 1, x: (c.x || 0) + (ex.dx || 0), y: (c.y || 0) + (ex.dy || 0), scale: ex.scale || 1, rot: 0, opacity: 1, name: ex.label };
    if (ex.behind) {   // 글자 뒤에 깔 그림(예: 「만화 강조」 빗살 빛) — 글자 줄 바로 아래에 새 줄
      const nt = { id: 'tr' + uid(), name: ex.label || '그림' };
      project.tracks.splice(project.tracks.findIndex(t => t.id === c.track) + 1, 0, nt); im.track = nt.id;
    } else im.track = freeTrackFor('video', im.start, im.dur);
    project.clips.push(im);
  }
  selection = [c.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  setTimeout(() => { const ta = $('#inspector textarea.txt'); if (ta) { ta.focus(); ta.select(); } }, 30);
}

let TEMPLATES = [];
function loadTemplates() {
  try { TEMPLATES = JSON.parse(fs.readFileSync(path.join(ASSETS, 'presets', 'presets.json'), 'utf8')); } catch { TEMPLATES = []; }
  try { const mine = JSON.parse(fs.readFileSync(path.join(PATHS.userData, 'my-templates.json'), 'utf8')); mine.forEach(t => t && typeof t === 'object' && MINE.add(t)); TEMPLATES = TEMPLATES.concat(mine); } catch { }
  // 복합 클립을 우클릭해 저장한 내 사전 설정 (userData/my-cc-presets.json, 캡컷 것과 같은 모양)
  try { const mine = JSON.parse(fs.readFileSync(path.join(PATHS.userData, 'my-cc-presets.json'), 'utf8')); mine.forEach(t => t && typeof t === 'object' && MINE.add(t)); TEMPLATES = TEMPLATES.concat(mine); } catch { }
  // 캡컷에서 가져온 사전 설정 (userData/capcut-presets.json — 「캡컷 사전 설정 가져오기」가 만듦)
  try { TEMPLATES = TEMPLATES.concat(JSON.parse(fs.readFileSync(path.join(PATHS.userData, 'capcut-presets.json'), 'utf8'))); } catch { }
}
// 사용자 캡컷의 「나의 사전 설정」을 읽기만 해서 통째로 옮김 (캡컷 화면 순서 그대로). 캡컷 파일은 안 건드림
const ccPresetDir = () => process.platform === 'darwin' ? path.join(os.homedir(), 'Movies', 'CapCut', 'User Data', 'Presets', 'Combination', 'Presets')
  : path.join(process.env.LOCALAPPDATA || '', 'CapCut', 'User Data', 'Presets', 'Combination', 'Presets');   // 윈도우 캡컷 (2026-12-20)
async function importCapcutPresets() {
  const dir = ccPresetDir();
  let names = [];
  try { names = JSON.parse(fs.readFileSync(path.join(dir, 'CombinationPresetVirtualStore.json'), 'utf8')).preset_virtual_store.flatMap(g => (g.value || []).map(v => v.name)).filter(Boolean); } catch { }
  if (!names.length) try { names = fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'preset_draft'))); } catch { }
  const out = [], warns = [];
  for (const [i, name] of names.entries()) {
    const folder = path.join(dir, name, 'preset_draft'); if (!ccDraftFile(folder)) continue;
    toast(`캡컷 사전 설정 가져오는 중 (${i + 1}/${names.length}) ${name}`, 4000);
    try {
      const { proj, warn } = await convertCapcut(folder);
      for (const t of proj.tracks) { delete t.main; delete t.magnet; }
      const thumb = path.join(dir, name, name + '.jpeg');
      out.push({ id: 'cc' + uid(), name, cc: true, thumb: fs.existsSync(thumb) ? thumb : null, media: proj.media, tracks: proj.tracks, clips: proj.clips });
      if (warn.length) warns.push(name + ': ' + warn.join(', '));
    } catch (e) { warns.push(name + ': ' + e.message); }
  }
  fs.writeFileSync(path.join(PATHS.userData, 'capcut-presets.json'), JSON.stringify(out, null, 1));
  loadTemplates(); renderTemplates();
  toast(`캡컷 사전 설정 ${out.length}개를 가져왔어요` + (warns.length ? ` (못 옮긴 것 있음: ${warns.join(' / ')})` : ''), 8000);
  return { count: out.length, warns };
}
// 템플릿 폴더 (2026-12-20 사용자): 개인 파일 userData/preset-folders.json { folders:[{id,name}], map:{템플릿키: 폴더id} } — GitHub 안 올라감
const tplKey = (tp) => tp.id || 'n:' + tp.name;
let tplFolder = null;   // 지금 열린 폴더 (null = 전체)
function loadTplFolders() { try { const d = JSON.parse(fs.readFileSync(path.join(PATHS.userData, 'preset-folders.json'), 'utf8')); return { folders: d.folders || [], map: d.map || {}, order: d.order || [] }; } catch { return { folders: [], map: {}, order: [] }; } }
function saveTplFolders(d) { fs.writeFileSync(path.join(PATHS.userData, 'preset-folders.json'), JSON.stringify(d, null, 1)); }
async function newTplFolder() {
  const n = await prompt2('새 폴더 이름', '새 폴더'); if (!n) return;
  const d = loadTplFolders(); d.folders.push({ id: 'pf' + uid(), name: n }); saveTplFolders(d); renderTemplates();
}
async function renameTplFolder(id) {
  const d = loadTplFolders(), f = d.folders.find(x => x.id === id); if (!f) return;
  const n = await prompt2('폴더 이름', f.name); if (!n) return;
  f.name = n; saveTplFolders(d); renderTemplates();
}
async function deleteTplFolder(id) {
  const d = loadTplFolders(), f = d.folders.find(x => x.id === id); if (!f) return;
  const i = await choose2(`「${f.name}」 폴더를 지울까요?`, '안에 있던 템플릿은 지워지지 않고 밖으로 나와요.', ['폴더 지우기', '취소']); if (i !== 0) return;
  d.folders = d.folders.filter(x => x.id !== id); for (const k of Object.keys(d.map)) if (d.map[k] === id) delete d.map[k];
  saveTplFolders(d); if (tplFolder === id) tplFolder = null; renderTemplates();
}
function putTplInFolder(tp, id) {
  const d = loadTplFolders(); if (id) d.map[tplKey(tp)] = id; else delete d.map[tplKey(tp)];
  saveTplFolders(d); renderTemplates();
  const f = d.folders.find(x => x.id === id);
  toast(id ? `「${tp.name}」을(를) 「${f ? f.name : ''}」 폴더에 넣었어요` : `「${tp.name}」을(를) 폴더에서 뺐어요`, 2000);
}
// 폴더 카드·뒤로 카드: 템플릿 카드를 끌어다 놓으면 그 폴더로 (뒤로 카드 = 폴더에서 빼기)
function tplDropTarget(el, folderId) {
  const tpOf = () => { const d = DRAG_ADD[dragCur]; return d && d.info && d.info.tp; };
  el.addEventListener('dragover', (e) => { if (!tpOf()) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; el.classList.add('drop'); });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', (e) => { el.classList.remove('drop'); const tp = tpOf(); if (!tp) return; e.preventDefault(); e.stopPropagation(); dragCur = -1; hideDropPh(); putTplInFolder(tp, folderId); });
}
// 템플릿 카드끼리: 끌어다 다른 카드 왼쪽·오른쪽 절반에 놓으면 그 앞·뒤로 순서 옮김 (2026-12-20 사용자)
function tplReorderTarget(el, tp, shown) {
  const dragTp = () => { const d = DRAG_ADD[dragCur]; return d && d.info && d.info.tp; };
  const side = (e) => { const r = el.getBoundingClientRect(); return e.clientX < r.left + r.width / 2 ? 'l' : 'r'; };
  const clear = () => el.classList.remove('drop-l', 'drop-r');
  el.addEventListener('dragover', (e) => { const d = dragTp(); if (!d || d === tp) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; clear(); el.classList.add('drop-' + side(e)); });
  el.addEventListener('dragleave', clear);
  el.addEventListener('drop', (e) => {
    clear(); const d = dragTp(); if (!d || d === tp) return; e.preventDefault(); e.stopPropagation(); dragCur = -1; hideDropPh();
    const keys = shown.map(tplKey).filter(k => k !== tplKey(d));
    let i = keys.indexOf(tplKey(tp)); if (side(e) === 'r') i++;
    keys.splice(i, 0, tplKey(d));
    const fd = loadTplFolders(); fd.order = keys;
    if ((fd.map[tplKey(d)] || null) !== (fd.map[tplKey(tp)] || null)) { if (fd.map[tplKey(tp)]) fd.map[tplKey(d)] = fd.map[tplKey(tp)]; else delete fd.map[tplKey(d)]; }   // 다른 폴더 카드 옆에 놓으면 그 폴더로
    saveTplFolders(fd); renderTemplates();
  });
}
function tplFolderCard(label, ic, onOpen) {
  const b = document.createElement('button'); b.className = 'tpl-btn tpl-folder';
  b.innerHTML = `<div class="tpl-box">${icon(ic)}</div><div class="tn"></div>`;
  b.querySelector('.tn').textContent = label; b.onclick = onOpen;
  return b;
}
function renderTemplates() {
  const box = $('#templateList'); box.innerHTML = '';
  const q = ($('#presetSearch').value || '').trim().toLowerCase();
  const fd = loadTplFolders();
  if (tplFolder && !fd.folders.some(f => f.id === tplFolder)) tplFolder = null;
  const inFolder = (tp) => { const id = fd.map[tplKey(tp)]; return id && fd.folders.some(f => f.id === id) ? id : null; };
  if (!q) {
    if (tplFolder) {
      const f = fd.folders.find(x => x.id === tplFolder);
      const back = tplFolderCard('← ' + f.name, 'folder', () => { tplFolder = null; renderTemplates(); });
      back.title = '눌러서 전체로 · 템플릿을 여기로 끌어다 놓으면 폴더에서 빼기'; tplDropTarget(back, null); box.appendChild(back);
    } else {
      for (const f of fd.folders) {
        const n = TEMPLATES.filter(tp => inFolder(tp) === f.id).length;
        const b = tplFolderCard(f.name, 'folder', () => { tplFolder = f.id; renderTemplates(); });
        b.querySelector('.tpl-box').insertAdjacentHTML('beforeend', `<span class="dur">${n}개</span>`);
        b.title = `${f.name} 폴더 · 누르면 열기 · 우클릭 = 이름 바꾸기·지우기 · 템플릿을 끌어다 놓으면 넣기`;
        b.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); popMenu([['이름 바꾸기', '', true, () => renameTplFolder(f.id)], ['폴더 지우기…', '', true, () => deleteTplFolder(f.id)]], e.clientX, e.clientY); };
        tplDropTarget(b, f.id); box.appendChild(b);
      }
    }
  }
  // 순서: preset-folders.json 의 order(카드를 끌어 바꾼 순서) → 없는 것은 원래 순서대로 뒤에
  const oi = new Map(fd.order.map((k, i) => [k, i])), base = new Map(TEMPLATES.map((t, i) => [t, i]));
  const shown = TEMPLATES.slice().sort((a, b) => ((oi.has(tplKey(a)) ? oi.get(tplKey(a)) : 1e6 + base.get(a)) - (oi.has(tplKey(b)) ? oi.get(tplKey(b)) : 1e6 + base.get(b))));
  shown.forEach((tp, i) => {
    if (q ? !tp.name.toLowerCase().includes(q) : inFolder(tp) !== tplFolder) return;
    const b = document.createElement('button'); b.className = 'tpl-btn';
    const tbox = document.createElement('div'); tbox.className = 'tpl-box';
    const cv = document.createElement('canvas'); cv.width = 108; cv.height = 192;
    if (tp.w > tp.h) { cv.width = 320; cv.height = 180; cv.style.cssText = 'width:100%;height:auto;aspect-ratio:16/9'; }   // 가로 템플릿
    tbox.appendChild(cv);
    const leaves = (cs) => cs.flatMap(c => c.type === 'compound' ? leaves(c.clips || []) : [c]);
    const nL = tp.cc ? leaves(tp.clips).length : tp.layers.length;
    tbox.insertAdjacentHTML('beforeend', `<span class="dur">${nL}개</span>` + (MINE.has(tp) ? mineBadge : ''));
    b.appendChild(tbox);
    const info = document.createElement('div'); info.className = 'tn'; info.textContent = tp.name;
    const Ls = tp.cc ? leaves(tp.clips) : tp.layers;
    b.title = `${tp.name} · ${nL}개 레이어 · ${Ls.filter(l => l.type === 'text').map(l => (l.text || '').split('\n')[0]).filter(s => s.trim()).slice(0, 2).join(' / ')}`;
    if (MINE.has(tp)) b.title += ' — 내 전용(개인 파일)';
    b.appendChild(info);
    b.title += ' — 더블클릭: 내 타임라인 템플릿 갈아끼우기 · 우클릭: 메뉴';
    b.addEventListener('dblclick', (e) => { e.preventDefault(); swapTemplate(tp); });
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      const items = [['갈아끼우기', '', true, () => swapTemplate(tp)]];
      if (tp.cc) items.push(['수정', '', true, () => editPreset(tp)]);
      if (fd.folders.length) items.push(...fd.folders.filter(f => f.id !== inFolder(tp)).map(f => [`「${f.name}」 폴더로`, '', true, () => putTplInFolder(tp, f.id)]));
      if (inFolder(tp)) items.push(['폴더에서 빼기', '', true, () => putTplInFolder(tp, null)]);
      if (presetFile(tp)) items.push(['삭제…', '', true, () => deletePreset(tp)]);
      popMenu(items, e.clientX, e.clientY);
    });
    dragToTimeline(b, (t) => applyTemplate(tp, t), { kind: 'tpl', type: 'compound', label: tp.name, tp, span: (t) => { const st = t < 0.3 ? 0 : t; return [st, tp.cc ? 3 : Math.max(1, (contentEnd() || 60) - st)]; } });
    b.onclick = null;
    if (presetFile(tp)) {
      const x = document.createElement('span'); x.className = 'tpl-del'; x.title = '이 사전 설정 지우기'; x.innerHTML = '<svg class="ic sm"><use href="#i-trash"/></svg>';
      for (const ev of ['pointerdown', 'mousedown', 'dblclick']) x.addEventListener(ev, (e) => e.stopPropagation());
      x.onclick = (e) => { e.stopPropagation(); e.preventDefault(); deletePreset(tp); };
      tbox.appendChild(x);
    }
    tplReorderTarget(b, tp, shown);
    box.appendChild(b);
    if (tp.cc) { if (tp.thumb) { cv.remove(); tbox.style.backgroundImage = `url('${fileUrl(tp.thumb)}')`; tbox.style.backgroundSize = 'contain'; tbox.style.backgroundPosition = 'center'; tbox.style.backgroundRepeat = 'no-repeat'; } }
    else drawTemplateThumb(cv, tp);
  });
  if (!q && !tplFolder) {
    const nb = tplFolderCard('새 폴더', 'plus', newTplFolder); nb.title = '템플릿 폴더 만들기'; box.appendChild(nb);
  }
  // 「캡컷 사전 설정 가져오기」·「선택한 클립을 내 템플릿으로 저장」 버튼은 뺌 (2026-12-19 사용자) — 저장은 복합 클립 우클릭 → 사전 설정으로 저장
}
async function drawTemplateThumb(cv, tp) {
  const fake = { width: tp.w || 1080, height: tp.h || 1920, tracks: [], clips: [] };
  const imgs = {};
  for (const [i, L] of tp.layers.entries()) {
    fake.tracks.push({ id: 't' + i });
    fake.clips.push(Object.assign({}, L, { id: 'x' + i, track: 't' + i, start: 0, dur: 1 }));
    if (L.type === 'image') imgs[i] = await loadImage(L.asset ? path.join(ASSETS, 'presets', L.asset) : L.path);
    if (L.type === 'text') await Promise.all(fontsOfClip(L).map(ensureFont));
  }
  const ctx = cv.getContext('2d');
  R.renderFrame(ctx, fake, 0.5, (c) => { const im = imgs[+c.id.slice(1)]; return im ? { src: im, w: im.naturalWidth, h: im.naturalHeight } : null; }, { scale: cv.width / fake.width });
}
const imageCache = new Map();
function loadImage(p) {
  if (imageCache.has(p)) return imageCache.get(p);
  const pr = new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = fileUrl(p); });
  imageCache.set(p, pr);
  pr.then(im => { if (im) { imageCache.set(p, Promise.resolve(im)); imageCache.get(p).value = im; requestDraw(); } });
  return pr;
}
function imageNow(p) { const pr = imageCache.get(p); if (pr && pr.value) return pr.value; if (!pr) loadImage(p); return null; }

// 사전 설정 깔기: CapCut처럼 복합 클립 하나로 (안쪽에 레이어마다 트랙). 영상 길이에 자동으로 맞춤
function applyTemplate(tp, at, swap) {
  if (tp.cc) return applyCcPreset(tp, at, swap);
  const wide = tp.w > 0 && tp.h > 0, resize = wide && (root.width !== tp.w || root.height !== tp.h);   // 화면 크기가 정해진 템플릿(가로 16:9)
  if (resize && (scopePath.length || root.clips.length)) { toast('가로(16:9) 템플릿이에요. 새 프로젝트를 만들어 빈 화면에 깔아 주세요.', 5000); return; }
  const start = swap ? swap.start : at == null || at < 0.3 ? 0 : at;
  const before = snapshot();
  if (resize) { root.width = tp.w; root.height = tp.h; }
  const len = swap ? swap.dur : wide ? 5 : Math.max(1, (contentEnd() || 60) - start);
  const tracks = [], clips = [];
  tp.layers.forEach((L) => {
    const tr = { id: 'tr' + uid(), name: (L.label || (L.type === 'text' ? (L.text || '').split('\n')[0].slice(0, 8) : '레이어')).trim() || '글자' };
    tracks.push(tr);
    const c = Object.assign(clone(L), { id: 'c' + uid(), track: tr.id, start: 0, dur: len });
    delete c.z; delete c.kf; delete c.kfs; delete c.label;
    if (L.type === 'image') {
      let m;
      if (L.asset) {
        m = root.media.find(x => x.builtin === L.asset);
        if (!m) { m = { id: 'm' + uid(), builtin: L.asset, path: path.join(ASSETS, 'presets', L.asset), name: L.label || L.asset, type: 'image', w: L.w, h: L.h }; root.media.push(m); }
      } else {
        m = { id: 'm' + uid(), path: L.path, name: path.basename(L.path || ''), type: 'image', w: L.w, h: L.h }; root.media.push(m);
      }
      c.mediaId = m.id; c.name = L.label; delete c.asset; delete c.w; delete c.h;
    } else { fontsOfClip(c).forEach(ensureFont); if (!L.noFit && ((L.text || '').includes('\n') || (L.size || 0) >= 15)) c.fitWidth = 0.95; delete c.noFit; }
    clips.push(c);
  });
  const comp = { id: 'c' + uid(), type: 'compound', name: tp.name, tpl: true, autoFit: true, start, dur: len, in: 0,
    x: 0, y: 0, scale: 1, rot: 0, opacity: 1, volume: 1, tracks, clips };
  if (swap) { if (swap.autoFit === false) comp.autoFit = false; if (wide) ensureAllFonts().then(() => setTimeout(fitAllTitles, 0)); return finishSwap(comp, swap, before, tp); }
  const tr = { id: 'tr' + uid(), name: '템플릿' };
  project.tracks.unshift(tr); comp.track = tr.id;
  project.clips.push(comp);
  selection = [comp.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  if (wide) { ensureAllFonts().then(() => { fitAllTitles(); }); toast(`「${tp.name}」을(를) 깔았어요. 두 번 눌러 안으로 들어가 글자·사진을 바꾸고, Ctrl+PrtSc 로 그림을 저장하세요.`, 7000); return; }
  toast(`「${tp.name}」을(를) 복합 클립 하나로 깔았어요. 영상 길이에 자동으로 맞춰져요. 글자는 두 번 눌러 안으로 들어가 바꾸세요.`, 5000);
}
// 캡컷 사전 설정: 캡컷처럼 복합 클립 하나로, 안쪽은 캡컷 시간·위치 그대로
function applyCcPreset(tp, at, swap) {
  const before = snapshot();
  const mid = new Map();
  for (const m of tp.media) {
    let e = root.media.find(x => x.path === m.path);
    if (!e) { e = Object.assign(clone(m), { id: 'm' + uid() }); root.media.push(e); }
    mid.set(m.id, e.id);
  }
  const renew = (tracks, clips) => {
    const tid = new Map(tracks.map(t => [t.id, 'tr' + uid()]));
    return [tracks.map(t => Object.assign(clone(t), { id: tid.get(t.id) })), clips.map(c => {
      const n = Object.assign(clone(c), { id: 'c' + uid(), track: tid.get(c.track) });
      if (n.mediaId) n.mediaId = mid.get(n.mediaId) || n.mediaId;
      if (n.type === 'compound') [n.tracks, n.clips] = renew(c.tracks, c.clips);
      if (n.type === 'text') fontsOfClip(n).forEach(ensureFont);
      return n;
    })];
  };
  // 캡컷 사전 설정은 보통 복합 클립 하나가 통째로 들어 있음 → 그 안쪽을 바로 씀 (복합 안에 복합이 또 생기지 않게)
  const one = tp.clips.length === 1 && tp.clips[0].type === 'compound' && !(tp.clips[0].in > 0) ? tp.clips[0] : null;
  const [tracks, clips] = one ? renew(one.tracks, one.clips) : renew(tp.tracks, tp.clips);
  const len = Math.max(0.1, ...clips.map(c => c.start + c.dur));
  if (swap) {
    // 갈아끼울 땐 원래 템플릿 길이에 맞춤: 처음부터 끝까지 덮던 레이어를 그 길이로 늘림
    const want = swap.dur;
    if (want > len) for (const c of clips) if (c.start < 1e-3 && c.start + c.dur >= len - 1e-3 && c.type !== 'compound') c.dur = want;
    const comp = { id: 'c' + uid(), type: 'compound', name: tp.name, start: swap.start, dur: len, in: 0, x: 0, y: 0, scale: 1, rot: 0, opacity: 1, volume: 1, tracks, clips };
    comp.dur = Math.min(want, R.innerDuration(comp));
    return finishSwap(comp, swap, before, tp);
  }
  const tr = { id: 'tr' + uid(), name: '사전 설정' };
  project.tracks.unshift(tr);
  const comp = { id: 'c' + uid(), type: 'compound', name: tp.name, track: tr.id, start: at ?? (time || 0), dur: len, in: 0, x: 0, y: 0, scale: 1, rot: 0, opacity: 1, volume: 1, tracks, clips };
  project.clips.push(comp);
  selection = [comp.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`「${tp.name}」을(를) 복합 클립 하나로 깔았어요. 두 번 눌러 안으로 들어가 바꾸세요.`, 4000);
}
// ── 템플릿 갈아끼우기 (사전 설정 카드 더블클릭, 2026-12-20 사용자) ──
// 타임라인(맨 바깥)에 깔린 템플릿을 고른 템플릿으로 바꿈. 자리·길이·줄은 그대로, 제목·작품명 같은 글자는 새 템플릿의 같은 이름 칸으로 옮김
function currentTemplateClip() {
  const total = R.projectDuration(root);
  // 소리·영상만 든 복합 클립(BGM 묶음 등)은 갈아끼우면 통째로 사라지므로 뺌
  const drawn = (c) => c.tpl || (c.clips || []).some(k => k.type === 'compound' ? drawn(k) : k.type !== 'audio' && k.type !== 'video');
  const sel = selClips().find(c => isTemplateClip(c, total) && drawn(c));
  if (sel && root.clips.includes(sel)) return sel;
  const cands = root.clips.filter(c => isTemplateClip(c, total) && drawn(c));
  return cands.find(c => c.tpl) || cands.sort((a, b) => b.dur - a.dur)[0] || null;
}
function swapTemplate(tp) {
  if (presetEdit) { toast('사전 설정 수정 중에는 갈아끼울 수 없어요'); return; }
  if (scopePath.length) { toast('복합 클립 안에서 나와서 바꿔 주세요'); return; }
  const old = currentTemplateClip();
  if (!old) return applyTemplate(tp, 0);   // 깔린 템플릿이 없으면 0초부터 새로 깖
  if ((trackById(old.track) || {}).locked) { toast('템플릿 줄이 잠겨 있어요'); return; }
  applyTemplate(tp, old.start, old);
}
// 복합 클립 안쪽 글자 칸 목록: [{ clip, name(그 글자가 놓인 줄 이름) }]
function textSlots(comp) {
  const out = [];
  const walk = (node) => {
    for (const c of node.clips || []) {
      if (c.type === 'compound') walk(c);
      else if (c.type === 'text') { const t = (node.tracks || []).find(x => x.id === c.track); out.push({ clip: c, name: ((t && t.name) || '').trim() }); }
    }
  };
  walk(comp);
  return out;
}
// 옛 템플릿 글자 → 새 템플릿. 칸마다 역할(제목 윗줄·아랫줄·두 줄 한 칸·작품명)을 찾아 옮김
// 역할 찾기: ① 줄 이름(「제목 윗줄」「제목 아랫줄」「제목 2줄」「출처 줄」) ② 없으면(캡컷에서 가져온 템플릿처럼 줄 이름이 글자 내용일 때)
//   「#」으로 시작하거나 줄 이름에 출처·작품이 있는 칸 = 작품명, 나머지 글자 칸을 위에서부터 제목 윗줄·아랫줄로 봄 (빈 칸은 뺌)
// 내보내기 이름 = 템플릿 제목 (윗줄 + 아랫줄을 한 칸 띄워 이음, 제목 2줄 한 칸이면 줄바꿈을 띄어쓰기로). 없으면 ''
function templateTitleName() {
  try {
    const t = currentTemplateClip(); if (!t) return '';
    const r = templateRoles(t), tx = (s) => s ? String(s.clip.text || '').replace(/\s*\n\s*/g, ' ').trim() : '';
    const name = r.two ? tx(r.two) : [tx(r.top), tx(r.bottom)].filter(Boolean).join(' ');
    return safeName(name) || '';
  } catch { return ''; }
}
function templateRoles(comp) {
  const slots = textSlots(comp).filter(s => (s.clip.text || '').trim());
  const R2 = {}, used = new Set();
  const byName = (re) => { const hit = slots.filter(s => re.test(s.name)); return hit.length === 1 ? hit[0] : null; };
  const set = (k, s) => { if (s && !used.has(s)) { R2[k] = s; used.add(s); } };
  set('top', byName(/^제목 ?윗줄$/)); set('bottom', byName(/^제목 ?아랫줄$/)); set('two', byName(/^제목 ?2줄$/)); set('src', byName(/^(출처|작품)/));
  if (!R2.src) set('src', slots.find(s => !used.has(s) && (/^#/.test((s.clip.text || '').trim()) || /출처|작품/.test(s.name))));
  if (!R2.top && !R2.bottom && !R2.two) {
    const rest = slots.filter(s => !used.has(s)).sort((x, y) => (y.clip.y || 0) - (x.clip.y || 0));
    if (rest.length === 1 && (rest[0].clip.text || '').includes('\n')) set('two', rest[0]);
    else { set('top', rest[0]); set('bottom', rest[1]); }
  }
  return R2;
}
function carryTemplateTexts(oldC, newC) {
  const A = templateRoles(oldC), B = templateRoles(newC);
  const tx = (s) => s ? s.clip.text || '' : null;
  let top = tx(A.top), bottom = tx(A.bottom);
  if (A.two) { const [x, ...y] = tx(A.two).split('\n'); top = x; bottom = y.join('\n') || null; }
  const moved = [], lost = [];
  const put = (s, v, label) => { if (v == null) return; if (s) { s.clip.text = v; moved.push(label); } else lost.push(label); };
  if (B.two) put(B.two, [top, bottom].filter(v => v != null).join('\n') || null, '제목');
  else { put(B.top, top, '제목 윗줄'); put(B.bottom, bottom, '제목 아랫줄'); }
  // 작품명 칸이 없는 템플릿(카드형 등)을 거쳐도 잃지 않게: 못 옮긴 작품명은 복합 클립에 기억해 두었다가 다음에 옮김
  const srcText = A.src ? tx(A.src) : oldC.x_keepSrc || null;
  if (srcText != null) {
    // 「#」은 새 템플릿 쪽 모양을 따름 (새 칸 글자가 #으로 시작하면 붙이고, 아니면 뗌)
    let v = srcText.trim().replace(/^#\s*/, '');
    if (B.src && /^#/.test((tx(B.src) || '').trim())) v = '#' + v;
    put(B.src, v, '작품명');
    if (!B.src) newC.x_keepSrc = srcText;
  }
  return { moved, lost };
}
function finishSwap(comp, old, before, tp) {
  comp.track = old.track;
  const i = project.clips.indexOf(old);
  project.clips.splice(i, 1, comp);
  const { moved, lost } = carryTemplateTexts(old, comp);
  selection = [comp.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`템플릿을 「${tp.name}」(으)로 갈아끼웠어요` + (moved.length ? ` · 옮긴 글자: ${moved.join(', ')}` : '') + (lost.length ? ` · 새 템플릿에 칸이 없어 빠진 것: ${lost.join(', ')}` : '') + ' (Ctrl+Z로 되돌리기)', 5000);
}
// 템플릿을 뺀 나머지가 끝나는 시각
function pruneEmptyTracks(scope) {
  scope = scope || project;
  const before = scope.tracks.length;
  scope.tracks = scope.tracks.filter(t => t.main || scope.clips.some(c => c.track === t.id));
  return before - scope.tracks.length;
}
// 손볼 때마다 빈 줄 지우기 — 메인 줄과, 「줄 추가」로 막 만들어 아직 한 번도 안 쓴 줄(fresh)은 남김
function autoPruneTracks() {
  const scope = project;
  scope.tracks = scope.tracks.filter(t => {
    if (scope.clips.some(c => c.track === t.id)) { delete t.fresh; return true; }
    return t.main || t.fresh;
  });
}
function contentEnd(exclude) {
  let e = 0;
  for (const c of root.clips) if (c !== exclude && !(c.type === 'compound' && c.autoFit)) e = Math.max(e, c.start + c.dur);
  return e;
}
// 복합 클립을 영상 끝까지 늘리기 (템플릿이면 안쪽 레이어도 같이)
function fitCompoundToEnd(comp) {
  const end = contentEnd(comp);
  if (end <= comp.start + 1e-3) return false;
  const want = end - comp.start;
  if (Math.abs(want - comp.dur) < 1e-4) return false;
  if (comp.tpl) { const innerEnd = want + (comp.in || 0); for (const c of comp.clips) if (c.start < 1e-4) c.dur = Math.max(c.dur, innerEnd); }
  comp.dur = Math.min(want, R.innerDuration(comp) - (comp.in || 0));
  return true;
}
function fitTemplates() {
  for (const c of root.clips) {
    if (c.type !== 'compound' || !c.autoFit) continue;
    if (root.clips.some(x => x !== c && x.track === c.track)) { c.autoFit = false; continue; }   // 같은 트랙에 조각이 더 있으면(잘라 쓴 것) 자동으로 안 늘림
    fitCompoundToEnd(c);
  }
}
// 복합 클립 → 「나의 사전 설정」에 저장 (우클릭 메뉴, 2026-12-19 사용자). 캡컷 사전 설정과 같은 모양이라 끌어 놓기·깔기가 그대로 됨
async function saveCompoundPreset(c) {
  const f = path.join(PATHS.userData, 'my-cc-presets.json');
  let mine = []; try { mine = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { }
  const n = await prompt2('사전 설정 이름', c.name && c.name !== '복합 클립' ? c.name : '내 사전 설정 ' + (mine.length + 1));
  if (!n) return;
  const id = 'myp' + uid(), P = presetFromCompound(c, id, n); P.thumb = await presetThumb(c, id);
  mine.push(P); fs.writeFileSync(f, JSON.stringify(mine, null, 1));
  loadTemplates(); renderTemplates(); toast(`「${n}」 사전 설정으로 저장했어요`);
}
// 간단한 입력창 (Electron 은 prompt() 를 지원하지 않음)
function prompt2(label, def) {
  return new Promise((resolve) => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="modal-box"><h2>${label}</h2><input style="width:100%" value="${def || ''}"><div class="btns"><button class="c">취소</button><button class="accent o">확인</button></div></div>`;
    document.body.appendChild(m);
    const inp = m.querySelector('input'); inp.focus(); inp.select();
    const done = (v) => { m.remove(); resolve(v); };
    m.querySelector('.c').onclick = () => done(null);
    m.querySelector('.o').onclick = () => done(inp.value.trim());
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') done(inp.value.trim()); if (e.key === 'Escape') done(null); };
  });
}

// ───────────────────────── 미리보기 재생기 ─────────────────────────
const stage = $('#stage');
stage.width = Math.round(1080 * PREVIEW_SCALE); stage.height = Math.round(1920 * PREVIEW_SCALE);
// 가로 화면(1280×720 등, 2026-12-22 사용자): 미리보기 캔버스를 프로젝트 화면 크기에 맞춤. 세로 1080×1920 은 전과 똑같이 720×1280
const stageScale = () => { const w = project && project.width || 1080, h = project && project.height || 1920; return w === 1080 && h === 1920 ? PREVIEW_SCALE : Math.min(1, 1280 / Math.max(w, h)); };
function fitStage() {
  const k = stageScale(), w = Math.round((project.width || 1080) * k), h = Math.round((project.height || 1920) * k);
  if (stage.width === w && stage.height === h) return;
  stage.width = w; stage.height = h; stage.style.aspectRatio = w === 720 && h === 1280 ? '' : `${w} / ${h}`; const rt = document.querySelector('.ratio'); if (rt) rt.textContent = w > h ? '16:9' : '9:16'; $('#stageWrap').classList.toggle('wide', w > h);
}
const sctx = stage.getContext('2d');
let needDraw = true;
function requestDraw() { needDraw = true; }

// 새 재생기(시험): 설정 「새 재생기」를 켜면 영상 장면은 vplayer, 소리는 vaudio 가 맡음 (소리가 준비 전인 컷만 아래 player 가 <audio> 로 대신)
const newPlayerOn = () => localStorage.getItem('newPlayer') === '1';
const vpPathMemo = new Map();
// ── 새 재생기가 그래픽카드를 얼마나 쓸지 (2026-12-20 사용자: 그래픽카드 메모리에 맞춰 자동 + 설정에서 올리고 내리기) ──
// 그래픽 메모리 = 윈도우 장치 기록(HardwareInformation.qwMemorySize, 카드마다 정확한 바이트). 못 읽으면 컴퓨터 메모리로 어림
let gpuVram = +localStorage.getItem('gpuVram') || 0;
function detectVram() {
  if (process.platform !== 'win32') return;
  require('child_process').execFile('reg', ['query', 'HKLM\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', '/s', '/v', 'HardwareInformation.qwMemorySize'], { windowsHide: true }, (err, out) => {
    const v = Math.max(0, ...[...String(out || '').matchAll(/REG_QWORD\s+0x([0-9a-f]+)/gi)].map(x => parseInt(x[1], 16)));
    if (v > 0) { gpuVram = v; localStorage.setItem('gpuVram', String(v)); VP.trimCache(); }
  });
}
setTimeout(detectVram, 1500);
const VP_FRAME = 1920 * 1080 * 4;   // 1080p 한 장
const vpAutoBytes = () => gpuVram ? clamp(gpuVram / 6, 256e6, 2e9) : clamp(os.totalmem() * 0.0625, 256e6, 2e9);   // 자동 = 그래픽 메모리의 1/6 (12GB → 2GB)
const vpMaxBytes = () => gpuVram ? Math.max(512e6, gpuVram / 2) : 4e9;                                             // 막대 끝 = 그래픽 메모리의 절반
const vpCacheBytes = () => { const mb = +localStorage.getItem('vpCacheMB'); return mb > 0 ? clamp(mb * 1e6, 256e6, vpMaxBytes()) : vpAutoBytes(); };
const vpLevel = () => localStorage.getItem('vpLevel') || 'normal';
const VP = require('./vplayer.js').createVPlayer({
  pathOf: (c) => {   // 매 화면 컷마다 불려서 2초 기억 — readyVideoProxy 는 사본이 없으면 매번 디스크를 봄 (잘게 자른 프로젝트에서 화면 갱신이 초당 9번까지 떨어졌음)
    const m = mediaById(c.mediaId); if (!m || m.type !== 'video') return null;
    const now = performance.now(), k = m.id + '|' + m.path, hit = vpPathMemo.get(k);
    if (hit && now - hit.t < 2000) return hit.p;
    const p = readyVideoProxy(m) || resolveMediaPath(m); vpPathMemo.set(k, { p, t: now }); return p;
  },
  srcTime: (c, t) => {   // 기본 재생기 sync 와 같은 식 — 겹치는 전환이 끝날 때까지 마지막 장면, 컷 끝 너머(잘라 낸 장면)는 안 보임
    const lt0 = c._post && t >= clipEnd(c) - 1e-3 ? Math.max(0, c.dur - frame()) : t - c.start;
    return Math.min(c.in + lt0 * (c.speed || 1), c.in + c.dur * (c.speed || 1) - 0.02);
  },
  requestDraw: () => requestDraw(),
  cacheBytes: () => vpCacheBytes(), level: () => vpLevel()
});
const vpHandles = (c) => newPlayerOn() && VP.handles(c);
// 새 재생기의 소리: 컷마다 ffmpeg(atempo, 내보내기와 같은 식)로 미리 풀어 Web Audio 로 예약 재생. 시계도 소리 시계 (src/vaudio.js)
const clipSilent = (c) => c.muted || c.noAudio || c._muted || (trackById(c.track) || {}).muted;
const vaSrc = (c) => {   // 새 재생기가 소리를 맡을 컷이면 원본 경로 (화면을 기본 재생기가 맡는 영상 컷은 소리도 거기서)
  if (c.type !== 'audio' && !(c.type === 'video' && vpHandles(c))) return null;
  if (clipSilent(c)) return null;
  const m = mediaById(c.mediaId); if (!m || !m.hasAudio) return null;
  return resolveMediaPath(m);
};
const vaStartMemo = new Map();
const VA = require('./vaudio.js').createVAudio({
  ctx: () => player.ctx(), out: (ac) => LIMITER.out(ac), ffmpeg: () => FFMPEG, spawn,
  startOf: (p) => {   // 파일 시작 시각 (ffmpeg 「start:」) — 한 번만 재고 기억
    if (!vaStartMemo.has(p)) vaStartMemo.set(p, run(['-hide_banner', '-i', p]).then(r => { const m = r.stderr.match(/start: (-?[\d.]+)/); return m ? +m[1] : 0; }));
    return vaStartMemo.get(p);
  },
  srcOf: vaSrc,
  gainOf: (c, t) => {   // 기본 재생기 sync 와 같은 식
    const tr = trackById(c.track) || {};
    let g = clipSilent(c) ? 0 : R.volumeAt(c, t) * (tr.volume ?? 1);
    const lt = t - c.start;
    if (c.fadeIn && lt < c.fadeIn) g *= Math.max(0, lt / c.fadeIn);
    if (c.fadeOut && c.dur - lt < c.fadeOut) g *= Math.max(0, (c.dur - lt) / c.fadeOut);
    return g;
  },
  requestDraw: () => requestDraw()
});
// 소리 장치를 미리 깨워 둠 — 처음 AudioContext 를 만들 때 50~160ms 멈칫하는 걸 재생 전에 치름 (OpenReel 의 warm-up 생각)
setTimeout(() => { if (newPlayerOn()) try { player.ctx(); } catch { } }, 500);
const vaTakes = (c) => newPlayerOn() && (c.type === 'audio' || vpHandles(c)) && (!vaSrc(c) || VA.ready(c, player.rate));   // 기본 재생기가 이 컷을 안 열어도 됨
const player = {
  playing: false, t0: 0, time0: 0, rate: 1, els: new Map(), actx: null,
  ctx() { if (!this.actx) { this.actx = new AudioContext(); LIMITER.out(this.actx); } return this.actx; },
  // 다 쓴 영상 창은 버리지 않고 잠깐 맡아 둠 — 같은 영상의 다른 컷이 다시 쓰면 파일을 새로 열지 않아 빨리 나옴
  pool: new Map(), poolN: 0,
  resetAll() { SCRUB.reset(); VP.resetAll(); for (const id of [...this.els.keys()]) this.drop(id); for (const list of this.pool.values()) list.forEach(e => this.kill(e)); this.pool.clear(); this.poolN = 0; },
  kill(e) { for (const x of [e, e.aud].filter(Boolean)) { try { x.el.pause(); x.el.removeAttribute('src'); x.el.load(); x.gain && x.gain.disconnect(); } catch { } } },
  drop(id) { const e = this.els.get(id); if (!e) return; this.kill(e); this.els.delete(id); },
  park(id) {
    const e = this.els.get(id); if (!e) return; this.els.delete(id);
    try { e.el.pause(); if (e.aud) e.aud.el.pause(); } catch { }
    e.parked = performance.now();
    const list = this.pool.get(e.key) || []; list.push(e); this.pool.set(e.key, list); this.poolN++;
    while (this.poolN > 6) {           // 너무 많이 쥐고 있지 않게 오래된 것부터 버림
      let ok = null, ot = Infinity; for (const [k, l] of this.pool) if (l.length && l[0].parked < ot) { ot = l[0].parked; ok = k; }
      if (ok == null) break; this.kill(this.pool.get(ok).shift()); this.poolN--;
    }
  },
  get(clip) {
    let e = this.els.get(clip.id);
    const m = mediaById(clip.mediaId);
    if (!m) return null;
    const p = resolveMediaPath(m);
    // 소리 클립(영상에서 떼어 낸 원본 소리 포함)은 <audio> 로 — 전엔 영상 파일이면 <video> 로 열어 1080p 화면까지 한 번 더 풀어서,
    // 배속 구간에서 밀리고(waiting) 밀린 만큼 다시 찾느라 뚝뚝 끊겼음 (2026-12-18 「1217 하숙2」)
    const asAudio = clip.type === 'audio' || vpHandles(clip);
    const part = asAudio ? null : readyPart(m, clip);
    const vp = asAudio ? null : part ? part.f : previewProxy(m);   // 구간 사본 먼저 — 통짜 사본은 없으면 매번 디스크를 봄
    const ap = vp ? null : (readyProxy(m) || (clip.type === 'audio' ? readyAudioOnly(m) : null));   // 떼어 낸 소리 = 소리만 복사한 파일
    const key = p + '|' + (vp || '') + '|' + (ap || '') + (asAudio ? '|a' : '');
    if (e && e.key !== key) { this.drop(clip.id); e = null; }
    if (!e) { const list = this.pool.get(key); if (list && list.length) { e = list.pop(); this.poolN--; e.wait = true; e.still = null; e.stillAt = null; e._pre = false; this.els.set(clip.id, e); return e; } }
    if (!e) {
      const route = (el) => { try { const ac = this.ctx(); const src = ac.createMediaElementSource(el); const g = ac.createGain(); src.connect(g).connect(LIMITER.out(ac)); return g; } catch (err) { console.warn(err); return null; } };
      const el = document.createElement(asAudio || m.type === 'audio' ? 'audio' : 'video');
      el.preload = 'auto'; el.preservesPitch = true;
      el.src = fileUrl(vp || ((asAudio || m.type === 'audio') && ap ? ap : p));
      if (m.type === 'video' && !vp && !asAudio) {
        // 못 여는 영상이면 미리보기용 사본을 만듦
        el.addEventListener('error', () => { if (el.error && (el.error.code === 3 || el.error.code === 4)) proxyForBadMedia(m); });
        el.addEventListener('loadedmetadata', () => { if (!el.videoWidth) proxyForBadMedia(m); });
      }
      // 찾기가 끝난 그 순간의 장면을 복사해 둠 — 끄는 중엔 그리기 전에 다음 찾기가 시작돼서, 안 해 두면 새 장면이 한 번도 안 보임
      el.addEventListener('seeked', () => { const me = [...this.els.values()].find(x => x.el === el); if (me && !this.playing && el.readyState >= 2 && el.videoWidth) { me.wait = false; keepStill(me, el.videoWidth, el.videoHeight); } requestDraw(); });
      el.addEventListener('loadeddata', requestDraw);
      let gain = null, aud = null;
      if (m.type === 'video' && ap && !asAudio) {
        el.muted = true;                                   // 원본 소리는 못 트니 끄고
        const a = document.createElement('audio');         // 미리듣기용 소리를 따로 틂
        a.preload = 'auto'; a.preservesPitch = true; a.src = fileUrl(ap);
        aud = { el: a, gain: route(a) };
      } else gain = route(el);
      e = { el, gain, aud, key, path: p, media: m, off: part ? part.a : 0 };   // off = 구간 사본이 시작하는 원본 시각
      this.els.set(clip.id, e);
    }
    return e;
  },
  play() {
    if (this.playing) return;
    if (time >= R.projectDuration(project) - frame() * 1.5) time = 0;   // 끝(마지막 칸)에서 누르면 처음부터
    this.ctx().resume();
    this.playing = true; this.t0 = performance.now(); this.time0 = time;
    if (newPlayerOn()) VA.play(time, this.rate);
    this.follow = true; autoSL = tlScroll.scrollLeft;   // 재생을 누를 때마다 화면 따라가기 다시 켬
    $('#btnPlay').innerHTML = icon('pause');
  },
  pause() {
    this.playing = false; this.holding = false; this.holdSince = 0; VA.stop();
    for (const e of this.els.values()) { e.el.pause(); if (e.aud) e.aud.el.pause(); }
    $('#btnPlay').innerHTML = icon('play');
    requestDraw(); refreshTransPane();
    this.sync(true);
  },
  toggle() { this.playing ? this.pause() : this.play(); },
  // 매 화면 갱신마다 영상/소리 요소를 재생 위치에 맞춤
  sync(force) {
    const keep = new Set();
    // 끝 2.5초 안이면 처음 몇 초의 컷도 미리 열어 둠 — 끝에서 재생을 누르면 처음부터라 그때 새로 열면 멈칫함
    const left = R.projectDuration(project) - time, wrapTo = left < 2.5 ? 2.5 - left : -1;
    const pre = preloadAllOn() ? preloadSet() : null;   // 「모든 컷 미리 열어 두기」: 멀리 있는 컷도 열어서 시작 자리에 세워 둠 (2026-12-20 사용자)
    for (const c of R.leafClips(project)) {
      if (c.type !== 'video' && c.type !== 'audio') continue;
      if (vaTakes(c)) continue;   // 새 재생기가 화면·소리를 다 맡음 (소리가 아직 준비 전이면 그 컷만 여기서 <audio> 로 대신 틂)
      const near = time >= c.start - 2.5 && time < clipEnd(c) + Math.max(0.5, c._post || 0);   // 2.5초 앞부터 미리 열어 둠
      const wrap = !near && c.start <= wrapTo;
      if (!near && !wrap) {
        if (!pre || !pre.has(c.id)) continue;
        keep.add(c.id);
        const e = this.get(c); if (!e || e._pre) continue;
        e._pre = true; e._active = false;   // 한 번만 세워 둠 (가까워지면 아래에서 다시 맞춤)
        for (const el of e.aud ? [e.el, e.aud.el] : [e.el]) { if (!el.paused) el.pause(); if (!el.seeking) el.currentTime = clamp(c.in || 0, 0, (e.media.duration || 1e9) - 0.01) - e.off; }
        continue;
      }
      keep.add(c.id);
      const e = this.get(c); if (!e) continue;
      e._pre = false;
      const active = R.isActive(c, T());
      e._active = active;
      const tr = trackById(c.track) || {};
      const lt0 = c._post && T() >= clipEnd(c) - 1e-3 ? Math.max(0, c.dur - frame()) : T() - c.start;   // 겹치는 전환이 끝날 때까지 마지막 장면에 멈춤
      const want = c.in + lt0 * (c.speed || 1);
      const gn = e.aud ? e.aud.gain : e.gain;
      if (e.aud && e.gain) e.gain.gain.value = 0;
      if (gn) {
        let g = (c.muted || c.noAudio || tr.muted || c._muted) ? 0 : R.volumeAt(c, T()) * (tr.volume ?? 1);
        const lt = T() - c.start;
        if (c.fadeIn && lt < c.fadeIn) g *= lt / c.fadeIn;
        if (c.fadeOut && c.dur - lt < c.fadeOut) g *= Math.max(0, (c.dur - lt) / c.fadeOut);
        gn.gain.value = g;
      }
      if (SCRUB.on && !this.playing && c.type === 'video' && SCRUB.file(c)) { if (active) SCRUB.seek(c, want); continue; }   // 끄는 동안은 가벼운 사본만 찾음
      for (const el of e.aud ? [e.el, e.aud.el] : [e.el]) {
        if (active && this.playing && !this.holding) {
          const rate = clamp((c.speed || 1) * this.rate, 0.0625, 16);
          if (el.playbackRate !== rate) el.playbackRate = rate;
          // 미리 맞춰 둔 자리(컷 시작)와 가까우면 다시 찾지 말고 바로 틂 — 다시 찾으면 그만큼 또 기다림
          if (el.paused) { if (Math.abs(el.currentTime + e.off - want) > 0.15 && !el.seeking) el.currentTime = want - e.off; el.play().catch(() => { }); }
          else if (c._post && el === e.el && c.dur - lt0 < 0.15 && el.readyState >= 2 && !el.seeking && !pastEnd(c, e)) keepStill(e, el.videoWidth, el.videoHeight);   // 전환에서 잡아 둘 마지막 장면을 미리 복사 (컷 끝을 지나 한 칸 더 가도 다음 장면이 안 비치게)
          else if (Math.abs(el.currentTime + e.off - want) > 0.2 && el.readyState >= 3 && !el.seeking) el.currentTime = want - e.off;   // 받는 중(멈칫)엔 또 찾지 않음 — 찾으면 또 멈춤
        } else {
          if (!el.paused) el.pause();
          // 재생 중이어도 곧 나올 컷은 시작 자리로 미리 옮겨 둠 (전에는 멈춰 있을 때만 해서 컷이 바뀔 때 기다렸음)
          if (force || !this.playing || time < c.start || wrap) {
            const target = wrap ? c.in : active ? want : (time < c.start ? c.in : want);
            if (Math.abs(el.currentTime + e.off - target) > 0.01 && !el.seeking) el.currentTime = clamp(target, 0, (e.media.duration || 1e9) - 0.01) - e.off;
          }
        }
      }
    }
    for (const id of [...this.els.keys()]) if (!keep.has(id)) this.park(id);
    if (newPlayerOn()) {
      const leaf = R.leafClips(project);
      VP.sync(leaf, T(), this.playing, force);
      VA.prepare(leaf, time, this.rate); VA.sync(leaf, this.playing);
    }
  }
};

const pastEnd = (c, e) => e.el.currentTime + e.off >= c.in + c.dur * (c.speed || 1) - 0.012;   // 재생이 컷 끝(원본 기준)까지 감 — 그 뒤는 잘라 낸 장면
// 모든 컷 미리 열어 두기 (설정, 기본 켬). 컷이 아주 많으면 재생 위치에서 가까운 PRELOAD_MAX 개만
const PRELOAD_MAX = 60;
const preloadAllOn = () => localStorage.getItem('preloadAll') !== '0' && !newPlayerOn();   // 새 재생기를 켜면 안 씀 — 영상·소리를 새 재생기가 따로 준비함 (켜 둔 채면 <audio> 를 컷마다 또 열어 둠)
let preloadCache = { key: '', set: null };
function preloadSet() {
  const cs = R.leafClips(project).filter(c => c.type === 'video' || c.type === 'audio');
  const key = cs.length + '|' + (cs.length > PRELOAD_MAX ? Math.round(time) : 0) + '|' + cs.map(c => c.id).join(',');
  if (preloadCache.key === key) return preloadCache.set;
  const pick = cs.length > PRELOAD_MAX ? [...cs].sort((a, b) => Math.abs(a.start - time) - Math.abs(b.start - time)).slice(0, PRELOAD_MAX) : cs;
  preloadCache = { key, set: new Set(pick.map(c => c.id)) };
  return preloadCache.set;
}
// 프로젝트를 열 때: 모든 컷을 한 번에 열고, 다 열릴 때까지 「컷 미리 여는 중 n/N」
let preloadTimer = null;
function preloadAllClips() {
  clearInterval(preloadTimer); preloadTimer = null;
  if (!preloadAllOn() || !project || homeOpen) return;
  player.sync(true);
  const t0 = Date.now();
  preloadTimer = setInterval(() => {
    if (!project || homeOpen) { clearInterval(preloadTimer); preloadTimer = null; return; }
    const ids = [...preloadSet()], es = ids.map(id => player.els.get(id)).filter(Boolean);
    const ready = es.filter(e => [e.el, e.aud && e.aud.el].filter(Boolean).every(el => el.readyState >= 2 || el.error)).length;
    const n = ids.length;
    if (!n || ready >= n || Date.now() - t0 > 60000) { clearInterval(preloadTimer); preloadTimer = null; if (n && Date.now() - t0 > 800) toast(`컷 ${n}개 미리 열어 뒀어요`, 1500); requestDraw(); return; }
    if (Date.now() - t0 > 800) toast(`컷 미리 여는 중 ${ready}/${n}`, 1200);
  }, 400);
}
function sourceFor(clip) {
  if (clip.shape) return null;   // 도형은 render.js 가 바로 그림
  const m = mediaById(clip.mediaId);
  if (!m) return null;
  if (m.type === 'image') { const im = imageNow(resolveMediaPath(m)); return im ? { src: im, w: im.naturalWidth, h: im.naturalHeight } : null; }
  if (m.live) { const s = LIVE.source(m, clip, T(), player.playing, player.rate); if (s) return s; }   // 바로 재생: 장면 코드를 그 자리에서 그린 것 (live.js)
  if (vpHandles(clip)) return VP.source(clip, T(), player.playing);
  const e = player.els.get(clip.id);
  if (!e) return null;
  const el = e.el, w = el.videoWidth || m.w, h = el.videoHeight || m.h;
  const busy = el.seeking || el.readyState < 2;
  if (clip._hold && player.playing && e.still && !e.wait && pastEnd(clip, e)) return { src: e.still, w, h };
  if (SCRUB.on || busy || e.wait) { const st = SCRUB.still(clip); if (st) { const o = { src: st, w, h }; lastStill.set(clip.track, o); return o; } }
  if (e.wait && !busy) e.wait = false;   // 다시 쓴 창: 새 자리로 옮겨지기 전 옛 장면은 안 그림
  // 자리를 옮기는 동안(재생선 끌기)은 영상이 「준비 안 됨」이 되어 안 그려짐 → 마지막으로 찾아 둔 장면을 대신 보여 줌
  if (busy || e.wait) {
    if (e.still && !e.wait && !player.playing) { lastStill.set(clip.track, { src: e.still, w, h }); return { src: e.still, w, h }; }
    // 새 컷으로 막 넘어와 아직 한 장면도 없으면 같은 트랙에서 마지막으로 보인 장면 (멈춰 있을 때만)
    const fb = !player.playing && ((clip._tr && trStill.get(clip.id)) || lastStill.get(clip.track));   // 전환 중이면 그 컷의 장면 먼저 — 앞 컷 자리에 뒤 컷이 번쩍하지 않게
    return fb ? { src: fb.src, w: fb.w, h: fb.h } : null;
  }
  if (!player.playing && e.stillAt !== el.currentTime) keepStill(e, w, h);
  if (e.still) { const s = { src: e.still, w, h }; lastStill.set(clip.track, s); if (clip._tr && !player.playing) { trStill.delete(clip.id); trStill.set(clip.id, s); if (trStill.size > 6) trStill.delete(trStill.keys().next().value); } }
  return { src: el, w, h };
}
const trStill = new Map();   // 컷 → 전환에서 마지막으로 보인 장면 (되돌리기로 영상을 새로 여는 동안 씀, 최근 6개)
const lastStill = new Map();   // 트랙 → 마지막으로 보인 장면
// 멈춰 있을 때 그린 장면을 작게 복사해 둠 (끄는 중 빈 화면 대신 씀)
function keepStill(e, w, h) {
  const k = Math.min(1, 960 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
  let c = e.still;
  if (!c || c.width !== cw || c.height !== ch) { c = document.createElement('canvas'); c.width = cw; c.height = ch; }
  try { c.getContext('2d').drawImage(e.el, 0, 0, cw, ch); e.still = c; e.stillAt = e.el.currentTime; } catch (err) { }
}

function clipBox(c, tf) {
  const W = project.width, H = project.height;
  const cx = W / 2 + tf.x * W / 2, cy = H / 2 - tf.y * H / 2;
  if (c.type === 'text') { const b = R.textBounds(sctx, fontPrev && fontPrev.get(c.id) || c, tf, W, H); return { cx, cy, w: b.w, h: b.h }; }
  if (c.type === 'compound') return { cx, cy, w: W * tf.scale, h: H * tf.scale };
  const m = c.shape ? R.shapeSize(c.shape, W) : mediaById(c.mediaId); if (!m || !m.w) return null;
  const cr = R.cropOf(c), mw = m.w * (cr ? 1 - cr.l - cr.r : 1), mh = m.h * (cr ? 1 - cr.t - cr.b : 1);
  const s = (c.shape ? 1 : Math.min(W / mw, H / mh)) * tf.scale;
  return { cx, cy, w: mw * s, h: mh * s };
}

LIVE.setRedraw(() => { needDraw = true; });
let lastUiTime = -1, lastPlayFi = -1;
function loop() {
  if (player.playing) {
    if (newPlayerOn() && VA.on) time = VA.now();   // 새 재생기는 소리 시계
    else {
      // 지금 나올 컷이 아직 찾는 중이면 시계를 잠깐 세워 기다림 (최대 1.5초) — 안 그러면 시계만 앞서가서 어긋남 → 다시 찾기 → 또 끊김이 되풀이됨 (2026-12-20 사용자: 재생선 빨리 옮기면 소리 계속 끊김)
      const now = performance.now();
      const waiting = [...player.els.values()].some(e => e._active && [e.el, e.aud && e.aud.el].some(el => el && !el.error && (el.seeking || el.readyState < 3)));
      if (waiting && !player.holdSince) player.holdSince = now;
      if (!waiting) player.holdSince = 0;
      const hold = waiting && now - player.holdSince < 1500;
      if (hold !== !!player.holding) { player.holding = hold; if (hold) for (const e of player.els.values()) { e.el.pause(); if (e.aud) e.aud.el.pause(); } }
      if (hold) { player.t0 = now; player.time0 = time; }
      time = player.time0 + (now - player.t0) / 1000 * player.rate;
    }
    const end = R.projectDuration(project);
    if (time >= end) { time = Math.max(0, Math.round(end * fps()) / fps() - frame()); player.pause(); }   // 끝나면 처음으로 안 돌아가고 마지막 프레임에서 멈춤
    // 새 재생기: 프로젝트 화면 번호가 바뀔 때만 그림 — 모니터 주사율(70~144번/초)로 1080p 장면을 다 그리면 그래픽카드가 꽉 차서
    // 영상 풀기가 밀렸음(잘게 자른 프로젝트 25초에 화면 멈춤 0 → 16번). 30fps 프로젝트는 초당 30번이면 똑같이 보임
    const fi = Math.floor(time * fps() + 1e-6);
    if (!newPlayerOn() || fi !== lastPlayFi || !player.playing) { needDraw = true; lastPlayFi = fi; }
  }
  PRE.tick();
  if (needDraw) {
    needDraw = false;
    player.sync(false);
    fitStage();
    if (adjOff && adjOff !== adjOffKey()) setAdjOff(false);
    const pre = fontPrev || adjOff || LIVE.has(project) ? null : PRE.source();   // 미리 그려 둔 구간을 재생 중이면 그 영상 (prerender.js)
    if (pre) sctx.drawImage(pre, 0, 0, stage.width, stage.height); else R.renderFrame(sctx, adjOff ? adjOffProject(fontPrevProject()) : fontPrevProject(), T(), sourceFor, { scale: stageScale() });
    drawOverlay();
    if (time !== lastUiTime) { updatePlayheadUI(); lastUiTime = time; }
  }
  requestAnimationFrame(loop);
}
function seek(t) {
  time = clamp(t, 0, Math.max(R.projectDuration(project), 0));
  if (player.playing) { player.t0 = performance.now(); player.time0 = time; for (const e of player.els.values()) { e.el.pause(); if (e.aud) e.aud.el.pause(); } if (newPlayerOn()) VA.play(time, player.rate); }
  player.sync(true);
  requestDraw(); updatePlayheadUI(); refreshInspectorKf();
}

// ── 미리보기 위 선택 상자 (플레이어 전체 위에 그려서 화면 밖으로 나간 부분도 보이게) ──
const overlay = $('#overlay'), octx = overlay.getContext('2d');
function stageRectIn() {
  // 오버레이 기준, 실제로 그려진 9:16 영역
  const wr = overlay.getBoundingClientRect(), r = stage.getBoundingClientRect();
  const ar = (project.width || 1080) / (project.height || 1920); let w = r.width, h = r.height, ox = r.left - wr.left, oy = r.top - wr.top;
  if (w / h > ar) { const nw = h * ar; ox += (w - nw) / 2; w = nw; } else { const nh = w / ar; oy += (h - nh) / 2; h = nh; }
  return { ox, oy, w, h, wr };
}
const toView = (sr, px, py) => [sr.ox + px / project.width * sr.w, sr.oy + py / project.height * sr.h];
// 선택한 클립 상자의 꼭짓점·손잡이 (화면 좌표)
function selGeom(c) {
  if (!c || !R.isActive(c, T()) || audOnly(c)) return null;
  const tf = R.transformAt(c, T()), b = clipBox(c, tf); if (!b) return null;
  const sr = stageRectIn(), a = tf.rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const pt = (lx, ly) => toView(sr, b.cx + lx * cos - ly * sin, b.cy + lx * sin + ly * cos);
  const hw = b.w / 2, hh = b.h / 2;
  const corners = [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)];
  const center = toView(sr, b.cx, b.cy);
  const bottom = pt(0, hh);
  const off = 26; // 회전 손잡이: 상자 아래쪽으로 26px
  const rotH = [bottom[0] - sin * off, bottom[1] + cos * off];
  const sides = c.type === 'text' ? [pt(-hw, 0), pt(hw, 0)] : c.shape && !isSticker(c) || Math.min(b.w, b.h) * sr.w / project.width >= 36 ? [pt(-hw, 0), pt(hw, 0), pt(0, -hh), pt(0, hh)] : [];   // 글자: 좌우 손잡이로 상자 폭(줄 바꿈 폭) 조절 · 도형: 가로·세로 따로 · 영상·그림: 비율 그대로 크기 (상자가 너무 작으면 모서리와 겹쳐서 뺌)
  return { c, tf, b, sr, corners, center, rotH, sides, a };
}
// 「불러오는 중」은 보여 줄 장면이 하나도 없어 화면이 빌 때만 (앞 장면이라도 보이면 안 띄움 — 가려서 더 느려 보임), 1초 넘게 걸릴 때만
let loadingSince = 0;
function drawLoading() {
  const blank = (c) => {
    if (vpHandles(c)) return VP.blank(c);
    const e = player.els.get(c.id);
    if (!e) return true;
    if (e.el.readyState >= 2 && !e.el.seeking && !e.wait) return false;
    if (!player.playing && ((e.still && !e.wait) || lastStill.get(c.track))) return false;
    return e.el.readyState < 2;
  };
  const waiting = R.leafClips(project).some(c => c.type === 'video' && R.isActive(c, T()) && !c._hidden && !(trackById(c.track) || {}).hidden && blank(c));
  if (!waiting) { loadingSince = 0; return; }
  const now = performance.now();
  if (!loadingSince) loadingSince = now;
  setTimeout(requestDraw, 120);
  if (now - loadingSince < 1000) return;
  const sr = stageRectIn(), cx = sr.ox + sr.w / 2, cy = sr.oy + sr.h / 2;
  octx.save();
  octx.font = '600 13px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif'; octx.textAlign = 'center'; octx.textBaseline = 'middle';
  const msg = '영상 불러오는 중…', w = octx.measureText(msg).width + 46;
  octx.fillStyle = 'rgba(0,0,0,.72)'; octx.beginPath(); octx.roundRect(cx - w / 2, cy - 18, w, 36, 18); octx.fill();
  const a = (now / 160) % (Math.PI * 2);
  octx.strokeStyle = '#22d3df'; octx.lineWidth = 2.2; octx.beginPath(); octx.arc(cx - w / 2 + 20, cy, 7, a, a + Math.PI * 1.4); octx.stroke();
  octx.fillStyle = '#fff'; octx.fillText(msg, cx + 10, cy);
  octx.restore();
}
function drawOverlay() {
  const dpr = devicePixelRatio || 1, W = overlay.clientWidth, H = overlay.clientHeight;
  if (overlay.width !== Math.round(W * dpr) || overlay.height !== Math.round(H * dpr)) { overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr); }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, W, H);
  if (ytView) drawShortsUI(octx, stageRectIn());
  drawLoading();
  if (player.playing) return;
  if (stageGuides.length) {   // 자석에 붙은 화면 선 (가운데·가장자리) — 끄는 동안만
    const sr = stageRectIn(), k = sr.w / project.width;
    octx.save(); octx.strokeStyle = '#ff4fd8'; octx.lineWidth = 1; octx.setLineDash([4, 3]); octx.beginPath();
    for (const gd of stageGuides) { if (gd.x != null) { const x = sr.ox + gd.x * k; octx.moveTo(x, sr.oy); octx.lineTo(x, sr.oy + sr.h); } else { const y = sr.oy + gd.y * k; octx.moveTo(sr.ox, y); octx.lineTo(sr.ox + sr.w, y); } }
    octx.stroke(); octx.restore();
  }
  for (const c of selClips()) {
    if (c.type === 'effect' && selection.length === 1) {   // 효과가 걸리는 칸 (점선)
      const sr = stageRectIn(), W = project.width, H = project.height, k = sr.w / W, er = R.effectRect(c, project, T(), sourceFor, W, H) || { x: 0, y: 0, w: W, h: H };
      const rx = sr.ox + er.x * k, ry = sr.oy + er.y * k, rw = er.w * k, rh = er.h * k;
      octx.save(); octx.setLineDash([6, 4]); octx.strokeStyle = '#22d3df'; octx.lineWidth = 1.5; octx.strokeRect(rx, ry, rw, rh); octx.setLineDash([]);
      octx.fillStyle = '#fff'; octx.strokeStyle = '#22d3df';   // 끌 수 있는 손잡이 (모서리·변 가운데)
      for (const [hx, hy] of [[0, 0], [0.5, 0], [1, 0], [0, 0.5], [1, 0.5], [0, 1], [0.5, 1], [1, 1]]) { octx.beginPath(); octx.rect(rx + hx * rw - 4, ry + hy * rh - 4, 8, 8); octx.fill(); octx.stroke(); }
      octx.restore();
      if (maskEditOn(c)) { const mg = maskGeom(c); if (mg) drawMaskOverlay(c, mg); continue; }   // 효과 마스크
    }
    const g = selGeom(c); if (!g) continue;
    octx.strokeStyle = '#ffffff'; octx.lineWidth = 1.2;
    octx.beginPath(); g.corners.forEach(([x, y], i) => i ? octx.lineTo(x, y) : octx.moveTo(x, y)); octx.closePath(); octx.stroke();
    if (selection.length > 1) continue;
    { const mt = maskTarget(c); if (maskEditOn(mt)) { drawMaskOverlay(mt, g); continue; } }   // 마스크 칸이 열려 있으면 마스크 테두리·손잡이만
    for (const [x, y] of g.corners) { octx.beginPath(); octx.arc(x, y, 5, 0, Math.PI * 2); octx.fillStyle = '#fff'; octx.fill(); octx.strokeStyle = '#555'; octx.lineWidth = 1; octx.stroke(); }
    for (const [i, [x, y]] of g.sides.entries()) {   // 좌우 손잡이: 세로 막대 (도형은 위아래도)
      octx.save(); octx.translate(x, y); octx.rotate(g.a + (i > 1 ? Math.PI / 2 : 0)); octx.beginPath(); octx.roundRect(-3, -9, 6, 18, 3);
      octx.fillStyle = '#fff'; octx.fill(); octx.strokeStyle = '#555'; octx.lineWidth = 1; octx.stroke(); octx.restore();
    }
    // 회전 손잡이
    const [rx, ry] = g.rotH;
    octx.beginPath(); octx.arc(rx, ry, 8, 0, Math.PI * 2); octx.fillStyle = '#fff'; octx.fill();
    octx.strokeStyle = '#333'; octx.lineWidth = 1.4;
    octx.beginPath(); octx.arc(rx, ry, 4.2, -Math.PI * 0.15, Math.PI * 1.45); octx.stroke();
    octx.beginPath(); octx.moveTo(rx + 4.6, ry - 3.6); octx.lineTo(rx + 4, ry - 0.8); octx.lineTo(rx + 1.4, ry - 1.8); octx.stroke();
  }
}
new ResizeObserver(() => requestDraw()).observe(overlay);
// ── 유튜브 쇼츠 화면 미리보기 (가리는 자리 확인용, 내보내기에는 안 들어감) ──
let ytView = localStorage.getItem('ytView') === '1';
function drawShortsUI(g, sr) {
  const { ox, oy, w, h } = sr, X = (f) => ox + f * w, Y = (f) => oy + f * h, u = w / 100;
  g.save();
  g.beginPath(); g.rect(ox, oy, w, h); g.clip();
  // 위·아래 어둡게 (실제 앱의 그라데이션)
  let gr = g.createLinearGradient(0, oy, 0, Y(0.16)); gr.addColorStop(0, 'rgba(0,0,0,.45)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(ox, oy, w, h * 0.16);
  gr = g.createLinearGradient(0, Y(0.78), 0, oy + h); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.55)'); g.fillStyle = gr; g.fillRect(ox, Y(0.78), w, h * 0.22);
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
  g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = u * 0.8;
  const font = (px, wgt = 600) => { g.font = `${wgt} ${px}px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`; };
  // 상태 표시줄
  font(u * 4.2); g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText('9:41', X(0.07), Y(0.033));
  for (let i = 0; i < 4; i++) g.fillRect(X(0.80) + i * u * 1.5, Y(0.04) - (i + 1) * u * 0.7, u * 1, (i + 1) * u * 0.7);
  g.lineWidth = u * 0.6; g.beginPath(); g.arc(X(0.875), Y(0.042), u * 2.6, Math.PI * 1.25, Math.PI * 1.75); g.stroke(); g.beginPath(); g.arc(X(0.875), Y(0.042), u * 1.4, Math.PI * 1.25, Math.PI * 1.75); g.stroke();
  g.lineWidth = u * 0.4; g.strokeRect(X(0.905), Y(0.027), u * 5, u * 2.6); g.fillRect(X(0.905) + u * 0.6, Y(0.027) + u * 0.6, u * 3.8, u * 1.4);
  // 검색 · 더보기
  g.lineWidth = u * 0.75; g.beginPath(); g.arc(X(0.82), Y(0.115), u * 2.4, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.moveTo(X(0.82) + u * 1.8, Y(0.115) + u * 1.8); g.lineTo(X(0.82) + u * 3.6, Y(0.115) + u * 3.6); g.stroke();
  for (let i = -1; i <= 1; i++) { g.beginPath(); g.arc(X(0.935), Y(0.115) + i * u * 1.9, u * 0.65, 0, Math.PI * 2); g.fill(); }
  // 오른쪽 버튼 줄
  const btn = (yf, label, draw) => { const cx = X(0.92), cy = Y(yf); g.save(); g.translate(cx, cy); g.lineWidth = u * 0.7; draw(); g.restore(); font(u * 3.3, 600); g.textAlign = 'center'; g.fillText(label, cx, cy + u * 6.2); };
  const thumb = (down) => { g.save(); if (down) g.scale(1, -1); g.beginPath(); g.moveTo(-u * 3.4, -u * 0.6); g.lineTo(-u * 1.6, -u * 0.6); g.lineTo(-u * 1.6, u * 3.4); g.lineTo(-u * 3.4, u * 3.4); g.closePath(); g.stroke();
    g.beginPath(); g.moveTo(-u * 1.6, -u * 0.6); g.lineTo(u * 0.2, -u * 3.6); g.quadraticCurveTo(u * 1.4, -u * 3.8, u * 1.1, -u * 2.4); g.lineTo(u * 0.6, -u * 0.8); g.lineTo(u * 3, -u * 0.8); g.quadraticCurveTo(u * 3.8, -u * 0.6, u * 3.5, u * 0.4); g.lineTo(u * 2.6, u * 3); g.quadraticCurveTo(u * 2.3, u * 3.4, u * 1.6, u * 3.4); g.lineTo(-u * 1.6, u * 3.4); g.stroke(); g.restore(); };
  btn(0.39, '2.8만', () => thumb(false));
  btn(0.50, '싫어요', () => thumb(true));
  btn(0.61, '2.8만', () => { g.beginPath(); g.moveTo(-u * 3.4, -u * 3); g.lineTo(u * 3.4, -u * 3); g.lineTo(u * 3.4, u * 2); g.lineTo(-u * 1.2, u * 2); g.lineTo(-u * 3.4, u * 3.8); g.closePath(); g.stroke(); for (const yy of [-1.4, 0.3]) { g.beginPath(); g.moveTo(-u * 1.8, yy * u); g.lineTo(u * 1.8, yy * u); g.stroke(); } });
  btn(0.72, '공유', () => { g.beginPath(); g.moveTo(u * 0.6, -u * 3.2); g.lineTo(u * 3.8, 0); g.lineTo(u * 0.6, u * 3.2); g.lineTo(u * 0.6, u * 1.4); g.quadraticCurveTo(-u * 2.6, u * 1.2, -u * 3.6, u * 3.4); g.quadraticCurveTo(-u * 3, -u * 1.4, u * 0.6, -u * 1.4); g.closePath(); g.stroke(); });
  btn(0.83, '리믹스', () => { g.beginPath(); g.arc(0, 0, u * 3.2, Math.PI * 0.15, Math.PI * 1.85); g.stroke(); g.beginPath(); g.moveTo(-u * 1.3, 0); g.lineTo(u * 1.3, 0); g.moveTo(0, -u * 1.3); g.lineTo(0, u * 1.3); g.stroke(); });
  // 채널 · 설명
  g.fillStyle = '#9a9a9a'; g.beginPath(); g.arc(X(0.085), Y(0.915), u * 4, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(X(0.085), Y(0.908), u * 1.4, 0, Math.PI * 2); g.fill(); g.beginPath(); g.arc(X(0.085), Y(0.925), u * 2.3, Math.PI, 0); g.fill();
  font(u * 3.9, 700); g.textAlign = 'left'; g.fillText('@내 채널', X(0.155), Y(0.915));
  font(u * 3.6, 400); g.fillStyle = 'rgba(255,255,255,.85)'; g.fillText('영상 설명이 여기에 표시돼요', X(0.04), Y(0.965));
  // 오른쪽 아래 소리 버튼
  g.fillStyle = 'rgba(60,60,60,.9)'; const bx = X(0.92) - u * 4.6, by = Y(0.955) - u * 4.6; g.beginPath(); g.roundRect(bx, by, u * 9.2, u * 9.2, u * 1.6); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(X(0.92) - u * 1.1, Y(0.955) + u * 1.6, u * 1.2, 0, Math.PI * 2); g.fill(); g.fillRect(X(0.92), Y(0.955) - u * 2.6, u * 0.6, u * 4.2); g.fillRect(X(0.92), Y(0.955) - u * 2.6, u * 2.2, u * 0.7);
  g.restore();
}
function setYT(on) { ytView = on; localStorage.setItem('ytView', on ? '1' : '0'); $('#btnYT').classList.toggle('on', on); requestDraw(); }
$('#btnYT').onclick = () => setYT(!ytView);
setTimeout(() => setYT(ytView), 0);
function stagePoint(e) {
  const sr = stageRectIn();
  return [(e.clientX - sr.wr.left - sr.ox) / sr.w * project.width, (e.clientY - sr.wr.top - sr.oy) / sr.h * project.height];
}
function insideBox(c, px, py) {
  const tf = R.transformAt(c, T()), b = clipBox(c, tf); if (!b) return false;
  const a = -tf.rot * Math.PI / 180, dx = px - b.cx, dy = py - b.cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2;
}
// 그 자리가 실제로 보이는(불투명한) 곳인가 — 복합 클립·이미지의 빈 자리는 아래 클립을 잡게
const alphaCanvases = new Map();
function opaqueAt(c, px, py) {
  const tf = R.transformAt(c, T()), b = clipBox(c, tf); if (!b) return true;
  const a = -tf.rot * Math.PI / 180, dx = px - b.cx, dy = py - b.cy;
  // 마스크로 잘린 곳은 안 보이니 아래 클립을 잡게 (배경 흐림은 잘린 곳도 제 그림으로 채우니 그대로 잡힘)
  if (!c.bgBlur && R.maskHides(tf.masks, b.w, b.h, (dx * Math.cos(a) - dy * Math.sin(a)) * (c.flipX ? -1 : 1), dx * Math.sin(a) + dy * Math.cos(a))) return false;
  if (c.type !== 'compound' && c.type !== 'image' || isSticker(c)) return true;   // 움직이는 그림은 상자 어디를 눌러도 잡힘
  let lx = (dx * Math.cos(a) - dy * Math.sin(a)) / b.w + 0.5, ly = (dx * Math.sin(a) + dy * Math.cos(a)) / b.h + 0.5;
  if (c.flipX) lx = 1 - lx;
  try {
    if (c.type === 'compound') {
      const cv = R.compoundCanvases.get(c.id); if (!cv) return true;
      return cv.getContext('2d').getImageData(Math.floor(lx * cv.width), Math.floor(ly * cv.height), 1, 1).data[3] > 16;
    }
    if (c.shape) {
      const cr = R.cropOf(c), z = R.shapeSize(c.shape, project.width), k = Math.min(1, 400 / Math.max(z.w, z.h)), cv = R.shapeCanvas(c.shape, z.w * k, z.h * k, project.width * k);
      if (c.shape.noFill && !(c.shape.line > 0)) return true;   // 속도 테두리도 꺼져 안 보이면 상자로 잡음
      if (cr) { lx = cr.l + lx * (1 - cr.l - cr.r); ly = cr.t + ly * (1 - cr.t - cr.b); }
      return cv.getContext('2d').getImageData(Math.floor(lx * cv.width), Math.floor(ly * cv.height), 1, 1).data[3] > 16;
    }
    const m = mediaById(c.mediaId), im = m && imageNow(resolveMediaPath(m)); if (!im) return true;
    let cv = alphaCanvases.get(im);
    if (!cv) { cv = document.createElement('canvas'); cv.width = Math.min(512, im.naturalWidth); cv.height = Math.max(1, Math.round(cv.width * im.naturalHeight / im.naturalWidth)); cv.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0, cv.width, cv.height); alphaCanvases.set(im, cv); }
    return cv.getContext('2d').getImageData(Math.floor(lx * cv.width), Math.floor(ly * cv.height), 1, 1).data[3] > 16;
  } catch { return true; }
}
// want 를 주면 그중에서만 찾음
function hitTest(px, py, want = null) {
  for (const tr of project.tracks) {
    if (tr.hidden) continue;
    for (const c of project.clips.filter(c => c.track === tr.id && R.isActive(c, T()) && !audOnly(c))) if ((!want || want(c)) && insideBox(c, px, py) && opaqueAt(c, px, py)) return c;
  }
  return null;
}
// 겹친 자리를 누르면 타임라인에서 골라 둔 것이 먼저 잡힘 (2026-12-31 사용자). 미리보기에서 눌러 고른 것(stagePick)은 그런 힘이 없어 맨 위 것이 잡힘
let stagePick = null;
document.querySelector('#timeline').addEventListener('mousedown', () => { stagePick = null; }, true);
const heldAt = (px, py) => hitTest(px, py, c => selection.includes(c.id) && c.id !== stagePick && !isLocked(c));
// ── 미리보기에서 마스크 잡기 (마스크 칸이 열려 있을 때) ──
const maskEditOn = (c) => !!(c && c.masks && c.masks.length && activeMask(c) && selection.length === 1 && insp.querySelector('.ipane:not(.hidden) .segpane:not(.hidden) .mk-mask'));   // 마스크 칸(클립·효과)이 열려 있을 때
function maskFrame(c, g) {   // 마스크 틀 ↔ 화면 좌표 변환 (g = selGeom)
  const m = maskNow(c, activeMask(c)), bw = g.b.w, bh = g.b.h, fx = c.flipX ? -1 : 1;
  const sc = g.sr.w / project.width, ca = g.tf.rot * Math.PI / 180, ma = (m.rot || 0) * Math.PI / 180;
  const mx = (m.x || 0) * bw / 2, my = -(m.y || 0) * bh / 2;
  const localToView = (lx, ly) => { lx *= fx; return [g.sr.ox + (g.b.cx + lx * Math.cos(ca) - ly * Math.sin(ca)) * sc, g.sr.oy + (g.b.cy + lx * Math.sin(ca) + ly * Math.cos(ca)) * sc]; };
  const toV = (u, v) => localToView(mx + u * Math.cos(ma) - v * Math.sin(ma), my + u * Math.sin(ma) + v * Math.cos(ma));
  const viewToLocal = (vx, vy) => { const px = (vx - g.sr.ox) / sc - g.b.cx, py = (vy - g.sr.oy) / sc - g.b.cy; return [fx * (px * Math.cos(ca) + py * Math.sin(ca)), -px * Math.sin(ca) + py * Math.cos(ca)]; };
  const toM = (vx, vy) => { const [lx, ly] = viewToLocal(vx, vy), ux = lx - mx, uy = ly - my; return [ux * Math.cos(ma) + uy * Math.sin(ma), -ux * Math.sin(ma) + uy * Math.cos(ma)]; };
  const w = Math.abs(m.w * bw), h = Math.abs(m.h * bh);
  const hasBox = !['split', 'film'].includes(m.type);
  const pts = { center: toV(0, 0), rot: toV(0, (hasBox || m.type === 'film' ? -h / 2 : 0) - 26 / sc) };
  if (hasBox) pts.corners = [toV(-w / 2, -h / 2), toV(w / 2, -h / 2), toV(w / 2, h / 2), toV(-w / 2, h / 2)];
  if (m.type === 'film') pts.edges = [toV(0, -h / 2), toV(0, h / 2)];
  return { m, bw, bh, sc, ca, ma, mx, my, fx, w, h, toV, toM, viewToLocal, pts, hasBox };
}
function drawMaskOverlay(c, g) {
  const F = maskFrame(c, g), m = F.m;
  octx.save();
  octx.beginPath(); octx.rect(g.sr.ox, g.sr.oy, g.sr.w, g.sr.h); octx.clip();
  // 마스크 틀로 옮겨 모양 경로를 그대로 그림
  octx.save();
  octx.translate(g.sr.ox, g.sr.oy); octx.scale(F.sc, F.sc); octx.translate(g.b.cx, g.b.cy); octx.rotate(F.ca); octx.scale(F.fx, 1); octx.translate(F.mx, F.my); octx.rotate(F.ma);
  octx.beginPath();
  if (m.type === 'text') octx.rect(-F.w / 2, -F.h / 2, F.w, F.h);
  else if (m.type === 'split') { const L = (F.bw + F.bh) * 2; octx.moveTo(-L, 0); octx.lineTo(L, 0); }
  else if (m.type === 'film') { const L = (F.bw + F.bh) * 2; octx.moveTo(-L, -F.h / 2); octx.lineTo(L, -F.h / 2); octx.moveTo(-L, F.h / 2); octx.lineTo(L, F.h / 2); }
  else R.maskPathOnly(octx, m, F.bw, F.bh);
  octx.restore();
  octx.setLineDash([6, 4]); octx.lineWidth = 1.6; octx.strokeStyle = '#22d3df'; octx.stroke(); octx.setLineDash([]);
  const dot = ([x, y], r, fill) => { octx.beginPath(); octx.arc(x, y, r, 0, Math.PI * 2); octx.fillStyle = fill; octx.fill(); octx.strokeStyle = '#0b3438'; octx.lineWidth = 1; octx.stroke(); };
  octx.strokeStyle = '#22d3df'; octx.lineWidth = 1.2; octx.beginPath(); octx.moveTo(...F.pts.center); octx.lineTo(...F.pts.rot); octx.stroke();
  for (const p of F.pts.corners || []) dot(p, 5, '#fff');
  for (const p of F.pts.edges || []) dot(p, 5, '#fff');
  dot(F.pts.center, 4, '#22d3df');
  dot(F.pts.rot, 6.5, '#22d3df');
  octx.restore();
}
function maskHandleAt(e) {
  const c = maskTarget(selClips()[0]); if (!maskEditOn(c)) return null;
  const g = maskGeom(c); if (!g) return null;
  const F = maskFrame(c, g), wr = overlay.getBoundingClientRect(), vx = e.clientX - wr.left, vy = e.clientY - wr.top;
  const near = ([x, y], r) => Math.hypot(vx - x, vy - y) <= r;
  if (near(F.pts.rot, 11)) return { c, g, F, h: 'rot' };
  const ci = (F.pts.corners || []).findIndex(p => near(p, 9)); if (ci >= 0) return { c, g, F, h: 'corner' };
  if ((F.pts.edges || []).some(p => near(p, 9))) return { c, g, F, h: 'edge' };
  // 모든 마스크: 경계선 잡으면 마스크 크기, 안쪽 잡으면 마스크 옮기기 — 영상은 그대로 (2026-12-23 사용자, 12-19 "안쪽=영상 옮기기"에서 바뀜)
  const [u, w] = F.toM(vx, vy), k = F.sc, T = 7, t = F.m.type;   // k = 화면 px / 마스크 단위
  const nearV = (d) => Math.abs(d) * k <= T;
  if (t === 'split') { if (nearV(w)) return { c, g, F, h: 'move' }; }   // 분할선: 잡고 끌면 선 옮기기
  else if (t === 'film') {
    if (nearV(Math.abs(w) - F.h / 2)) return { c, g, F, h: 'edge' };
    if (Math.abs(w) < F.h / 2) return { c, g, F, h: 'move', inside: true };
  }
  else if (t === 'rect') {
    if (nearV(Math.abs(w) - F.h / 2) && Math.abs(u) <= F.w / 2 + T / k) return { c, g, F, h: 'edge' };
    if (nearV(Math.abs(u) - F.w / 2) && Math.abs(w) <= F.h / 2 + T / k) return { c, g, F, h: 'side' };
    if (Math.abs(u) < F.w / 2 && Math.abs(w) < F.h / 2) return { c, g, F, h: 'move', inside: true };
  } else if (F.w > 0 && F.h > 0) {   // 원 = 타원 테두리, 별·하트·텍스트 = 틀 테두리 → 같은 비율로 키우고 줄임
    const rn = t === 'circle' ? Math.hypot(2 * u / F.w, 2 * w / F.h) : Math.max(Math.abs(2 * u / F.w), Math.abs(2 * w / F.h));
    if (nearV((rn - 1) * Math.min(F.w, F.h) / 2)) return { c, g, F, h: 'ring', rn };
    if (rn < 1) return { c, g, F, h: 'move', inside: true };
  }
  return null;   // 마스크 바깥은 평소처럼 영상 잡기
}
// ── 마스크 자석 (2026-12-19 사용자) ──
// 화면 가장자리·가운데 선에 마스크 가운데·테두리가 붙음. 클립·마스크가 안 돌아가 있을 때만(돌아가 있으면 안 붙음). Ctrl/⌘ 누르면 안 붙음
let stageGuides = [];
const MASK_SNAP_PX = 8;   // 미리보기 화면 픽셀
function maskBoxProj(c, g) {   // 마스크를 화면(프로젝트 픽셀) 기준 상자로: { cx, cy, l, r, t, b, hasX, hasY } — 돌아가 있으면 null
  const F = maskFrame(c, g);
  if (Math.cos(F.ca) < 0.9999 || Math.abs(Math.sin(F.ma)) > 0.0001) return null;
  const [vx, vy] = F.toV(0, 0), cx = (vx - g.sr.ox) / F.sc, cy = (vy - g.sr.oy) / F.sc, t = F.m.type;
  const hw = ['split', 'film'].includes(t) ? 0 : F.w / 2, hh = t === 'split' ? 0 : F.h / 2;
  return { F, cx, cy, l: cx - hw, r: cx + hw, t: cy - hh, b: cy + hh, hasX: !['split', 'film'].includes(t), hasY: true };
}
function snapNearest(vals, targets, thr) {   // vals 중 하나를 targets 중 하나에 붙일 때 가장 작은 이동량 → { d, at } | null
  let best = null;
  for (const v of vals) for (const T of targets) { const d = T - v; if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: T }; }
  return best;
}
function maskSnapAfter(c, g, hit, ev, m) {   // dragMask 에서 값 넣은 뒤 화면에 맞게 보정
  stageGuides = [];
  if (modKey(ev)) return;
  const B = maskBoxProj(c, g); if (!B) return;
  const W = project.width, H = project.height, thr = MASK_SNAP_PX / B.F.sc, TX = [0, W / 2, W], TY = [0, H / 2, H];
  const fx = B.F.fx, bw = B.F.bw, bh = B.F.bh;
  if (hit.h === 'move') {
    const sx = B.hasX ? snapNearest([B.cx, B.l, B.r], TX, thr) : null, sy = snapNearest(B.F.m.type === 'film' ? [B.cy, B.t, B.b] : [B.cy], TY, thr);
    if (sx) { setMaskVal(c, m, 'maskX', (m.x || 0) + fx * sx.d / (bw / 2)); stageGuides.push({ x: sx.at }); }
    if (sy) { setMaskVal(c, m, 'maskY', (m.y || 0) - sy.d / (bh / 2)); stageGuides.push({ y: sy.at }); }
    return;
  }
  if (hit.h === 'rot') return;
  const keep = hit.h === 'ring' || (typeof hit.h === 'number' && m.link !== ev.shiftKey);   // 비율 고정
  const sx = (hit.h !== 'edge' && B.hasX) ? snapNearest([B.l, B.r], TX, thr) : null;
  const sy = hit.h !== 'side' ? snapNearest([B.t, B.b], TY, thr) : null;
  const pick = keep && sx && sy ? (Math.abs(sx.d) <= Math.abs(sy.d) ? 'x' : 'y') : null;
  if (sx && pick !== 'y') {
    const nw = 2 * Math.abs(sx.at - B.cx); if (nw >= 4) {
      if (keep) { const k = nw / (B.F.w || 1); setMaskVal(c, m, 'maskH', B.F.h * k / bh); }
      setMaskVal(c, m, 'maskW', nw / bw); stageGuides.push({ x: sx.at });
    }
  }
  if (sy && pick !== 'x') {
    const nh = 2 * Math.abs(sy.at - B.cy); if (nh >= 4) {
      if (keep) { const k = nh / (B.F.h || 1); setMaskVal(c, m, 'maskW', B.F.w * k / bw); }
      setMaskVal(c, m, 'maskH', nh / bh); stageGuides.push({ y: sy.at });
    }
  }
}
function dragMask(hit, e) {
  const { c, g, F } = hit, m = activeMask(c), before = snapshot(), wr = overlay.getBoundingClientRect();
  const v0 = [e.clientX - wr.left, e.clientY - wr.top], l0 = F.viewToLocal(...v0);
  const a0 = Math.atan2(l0[1] - F.my, l0[0] - F.mx);
  let moved = false;
  const mm = (ev) => {
    const v = [ev.clientX - wr.left, ev.clientY - wr.top], l = F.viewToLocal(...v);
    if (hit.h === 'move') {
      let nx = F.mx + (l[0] - l0[0]), ny = F.my + (l[1] - l0[1]);
      if (ev.shiftKey) { if (Math.abs(l[0] - l0[0]) >= Math.abs(l[1] - l0[1])) ny = F.my; else nx = F.mx; }   // Shift = 한 축으로만
      setMaskVal(c, m, 'maskX', nx / (F.bw / 2)); setMaskVal(c, m, 'maskY', -ny / (F.bh / 2));
    } else if (hit.h === 'rot') {
      let r = (F.m.rot || 0) + (Math.atan2(l[1] - F.my, l[0] - F.mx) - a0) * 180 / Math.PI;
      r = ((r + 540) % 360) - 180;
      if (ev.shiftKey) r = Math.round(r / 15) * 15;
      setMaskVal(c, m, 'maskRot', +r.toFixed(2));
    } else {
      const [u, w] = F.toM(...v);
      if (hit.h === 'edge') setMaskVal(c, m, 'maskH', Math.max(4, 2 * Math.abs(w)) / F.bh);
      else if (hit.h === 'side') setMaskVal(c, m, 'maskW', Math.max(4, 2 * Math.abs(u)) / F.bw);
      else if (hit.h === 'ring') {
        const rn = F.m.type === 'circle' ? Math.hypot(2 * u / F.w, 2 * w / F.h) : Math.max(Math.abs(2 * u / F.w), Math.abs(2 * w / F.h)), k2 = Math.max(0.02, rn / (hit.rn || 1));
        setMaskVal(c, m, 'maskW', Math.max(4, F.w * k2) / F.bw); setMaskVal(c, m, 'maskH', Math.max(4, F.h * k2) / F.bh);
      }
      else {
        const lock = m.link !== ev.shiftKey;   // Shift 를 누르면 그때만 반대로
        if (lock) { const r = Math.hypot(u, w) / (Math.hypot(F.w / 2, F.h / 2) || 1); setMaskVal(c, m, 'maskW', Math.max(4, F.w * r) / F.bw); setMaskVal(c, m, 'maskH', Math.max(4, F.h * r) / F.bh); }
        else { setMaskVal(c, m, 'maskW', Math.max(4, 2 * Math.abs(u)) / F.bw); setMaskVal(c, m, 'maskH', Math.max(4, 2 * Math.abs(w)) / F.bh); }
      }
    }
    maskSnapAfter(c, g, hit, ev, m);
    moved = true; requestDraw(); refreshInspectorKf();
  };
  const mu = () => { stageGuides = []; window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); if (moved) { commit(before); renderInspector(); renderTimeline(); } requestDraw(); };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
}
// 손잡이 찾기: 'rot' | 꼭짓점 번호 | null
function handleAt(e) {
  if (selection.length !== 1) return null;
  const g = selGeom(selClips()[0]); if (!g) return null;
  const wr = overlay.getBoundingClientRect(), mx = e.clientX - wr.left, my = e.clientY - wr.top;
  const near = ([x, y], r) => Math.hypot(mx - x, my - y) <= r;
  if (near(g.rotH, 11)) return { g, h: 'rot' };
  const i = g.corners.findIndex(p => near(p, 9)); if (i >= 0) return { g, h: i };
  const si = g.sides.findIndex(p => near(p, 10)); if (si >= 0) return { g, h: 'side', si };
  return null;
}
overlay.addEventListener('mousemove', (e) => {
  if (e.buttons) return;
  { const mh = maskHandleAt(e); if (mh && mh.h !== 'move') {
    // 대각선 화살표는 마우스가 가운데에서 어느 쪽인지 따라: 왼쪽위·오른쪽아래 = ↖↘, 오른쪽위·왼쪽아래 = ↗↙ (2026-12-23 사용자)
    const wr = overlay.getBoundingClientRect(), [cx, cy] = mh.F.pts.center, diag = (e.clientX - wr.left - cx) * (e.clientY - wr.top - cy) >= 0 ? 'nwse-resize' : 'nesw-resize';
    overlay.style.cursor = mh.h === 'edge' ? 'ns-resize' : mh.h === 'side' ? 'ew-resize' : mh.h === 'rot' ? 'default' : diag; return; } if (mh) { overlay.style.cursor = mh.inside ? 'default' : 'ns-resize'; return; } }   // 분할선 위: 위아래 화살표, 마스크 안쪽: 기본 화살표
  const h = handleAt(e);
  if (h) { overlay.style.cursor = h.h === 'rot' ? 'default' : h.h === 'side' ? (h.si > 1 ? 'ns-resize' : 'ew-resize') : (h.h % 2 ? 'nesw-resize' : 'nwse-resize'); return; }   // 회전 손잡이도 기본 화살표
  overlay.style.cursor = 'default';   // 요소 위에서도 기본 화살표 (4방향 화살표는 안 씀 — 2026-12-14 사용자)
});
// ── 효과 범위 끌기: 효과 클립 하나를 골랐을 때 미리보기 점선 칸 안을 끌면 옮기고, 가장자리·모서리를 끌면 크기
function effectRangeHit(e) {
  if (selection.length !== 1 || player.playing) return null;
  const c = selClips()[0]; if (!c || c.type !== 'effect' || isLocked(c)) return null;
  const W = project.width, H = project.height, er = R.effectRect(c, project, T(), sourceFor, W, H) || { x: 0, y: 0, w: W, h: H };
  const [px, py] = stagePoint(e), sr = stageRectIn(), tol = 9 * W / sr.w;
  if (px < er.x - tol || px > er.x + er.w + tol || py < er.y - tol || py > er.y + er.h + tol) return null;
  const ed = { l: Math.abs(px - er.x) < tol, r: Math.abs(px - (er.x + er.w)) < tol, t: Math.abs(py - er.y) < tol, b: Math.abs(py - (er.y + er.h)) < tol };
  const edge = ed.l || ed.r || ed.t || ed.b;
  if (!edge && (px < er.x || px > er.x + er.w || py < er.y || py > er.y + er.h)) return null;
  return { c, er, ed: edge ? ed : null, px, py };
}
const rangeCursor = (h) => !h ? '' : !h.ed ? 'default' : (h.ed.l && h.ed.t) || (h.ed.r && h.ed.b) ? 'nwse-resize' : (h.ed.r && h.ed.t) || (h.ed.l && h.ed.b) ? 'nesw-resize' : h.ed.l || h.ed.r ? 'ew-resize' : 'ns-resize';
overlay.addEventListener('mousemove', (e) => { if (e.buttons) return; const h = effectRangeHit(e); if (h || overlay.dataset.rgcur) { overlay.style.cursor = rangeCursor(h); overlay.dataset.rgcur = h ? '1' : ''; } });
function dragEffectRange(h, e) {
  // 칸은 화면 밖으로 나가도 됨(가장자리 글자까지 덮게) — MIN px 는 늘 화면 안에 남겨 다시 잡을 수 있게. 크기는 화면의 2배까지 (2026-12-23 사용자)
  const { c, er } = h, W = project.width, H = project.height, MIN = 40, before = snapshot();
  const k0 = c.kfs && c.kfs.range && c.kfs.range.length ? clone(c.kfs.range) : null, b0 = c.range && typeof c.range === 'object' ? { ...c.range } : null;
  let moved = false;
  const mm = (ev) => {
    const [qx, qy] = stagePoint(ev), dx = qx - h.px, dy = qy - h.py;
    let x0 = er.x, y0 = er.y, x1 = er.x + er.w, y1 = er.y + er.h;
    if (!h.ed) { const mx = clamp(dx, MIN - x1, W - MIN - x0), my = clamp(dy, MIN - y1, H - MIN - y0); x0 += mx; x1 += mx; y0 += my; y1 += my; }
    else {
      if (h.ed.l) x0 = clamp(x0 + dx, x1 - 2 * W, Math.min(x1, W) - MIN); if (h.ed.r) x1 = clamp(x1 + dx, Math.max(x0, 0) + MIN, x0 + 2 * W);
      if (h.ed.t) y0 = clamp(y0 + dy, y1 - 2 * H, Math.min(y1, H) - MIN); if (h.ed.b) y1 = clamp(y1 + dy, Math.max(y0, 0) + MIN, y0 + 2 * H);
    }
    const nv = { x: +(((x0 + x1) / 2 - W / 2) / (W / 2)).toFixed(4), y: +((H / 2 - (y0 + y1) / 2) / (H / 2)).toFixed(4), w: +((x1 - x0) / W).toFixed(4), h: +((y1 - y0) / H).toFixed(4) };
    const all = k0 && (ev.altKey !== (localStorage.getItem('moveAllKf') === '1'));   // Alt+끌기 = 칸 키프레임 전부 함께(옮기기·크기 같은 비율)
    if (all) {
      const o = { x: ((er.x + er.w / 2) - W / 2) / (W / 2), y: (H / 2 - (er.y + er.h / 2)) / (H / 2), w: er.w / W, h: er.h / H };
      const dx = nv.x - o.x, dy = nv.y - o.y, rw = nv.w / o.w, rh = nv.h / o.h, f = (q) => ({ ...q, x: +(q.x + dx).toFixed(4), y: +(q.y + dy).toFixed(4), w: +Math.min(2, q.w * rw).toFixed(4), h: +Math.min(2, q.h * rh).toFixed(4) });
      c.kfs.range = k0.map(f); if (b0) c.range = f({ x: +b0.x || 0, y: +b0.y || 0, w: b0.w == null ? 1 : +b0.w, h: b0.h == null ? 1 : +b0.h });
    } else if (k0) { c.kfs.range = clone(k0); setRangeVal(c, nv); }
    else if (!c.range || typeof c.range !== 'object') c.range = nv; else setRangeVal(c, nv);   // 칸 키프레임이 있으면 재생 위치 키프레임으로
    moved = true; syncKfDots(c); requestDraw();
  };
  const up = () => { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', up); if (moved) { commit(before); renderInspector(); } };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', up);
}
overlay.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  { const rh = effectRangeHit(e); if (rh) { e.preventDefault(); dragEffectRange(rh, e); return; } }
  { const mh = maskHandleAt(e); if (mh) { e.preventDefault(); dragMask(mh, e); return; } }
  const hd = handleAt(e);
  const [px, py] = stagePoint(e);
  let c = hd ? hd.g.c : heldAt(px, py) || hitTest(px, py);   // 타임라인에서 고른 것, 없으면 맨 위에 보이는 것 (자막이 영상보다 위)
  if (isLocked(c)) c = null;                // 잠긴 줄은 미리보기에서도 못 잡음
  if (!c) { selection = []; renderTimeline(); renderInspector(); requestDraw(); return; }
  if (!selection.includes(c.id)) { selection = [c.id]; stagePick = c.id; revealClip(c); }
  const before = snapshot();
  const tf0 = R.transformAt(c, T()), b0 = clipBox(c, tf0);
  const pos0 = c.kfs && c.kfs.pos ? clone(c.kfs.pos) : null, base0 = { x: c.x || 0, y: c.y || 0 };
  const sc0 = c.kfs && c.kfs.scale && c.kfs.scale.length ? clone(c.kfs.scale) : null, scBase0 = c.scale == null ? 1 : c.scale;
  // 여러 개를 골라 놓고 끌면 나머지도 움직인 만큼 같이 (각자 자리·움직임 모양은 그대로 — Alt+방향키와 같은 규칙)
  const group = !hd && selection.length > 1 ? nudgeTargets().filter(o => !isLocked(o)).map(o => [o, posBase(o)]) : [];
  let moved = false, axis = null;   // Shift 누른 채 끌면 처음 움직인 축(x/y)으로만
  const mB0 = (() => { try { const m = activeMask(c); if (!m || !m.type || m.type === 'none') return null; const g0 = selGeom(c); return g0 ? maskBoxProj(c, g0) : null; } catch { return null; } })();   // 마스크 화면 상자 (끌기 시작 때)
  // 크기 손잡이: 잡은 쪽의 반대쪽(모서리면 맞은편 모서리, 변이면 맞은편 변 가운데)이 고정점. Alt = 가운데 고정 (2026-12-28 사용자)
  const hv = !hd || hd.h === 'rot' ? null : hd.h === 'side' ? [[-1, 0], [1, 0], [0, -1], [0, 1]][hd.si] : [[-1, -1], [1, -1], [1, 1], [-1, 1]][hd.h];
  const rad = tf0.rot * Math.PI / 180, rotV = (x, y) => [x * Math.cos(rad) - y * Math.sin(rad), x * Math.sin(rad) + y * Math.cos(rad)];
  const posReset = () => { if (pos0) c.kfs.pos = clone(pos0); else if (c.kfs) delete c.kfs.pos; c.x = base0.x; c.y = base0.y; };   // 끌다가 Alt 를 누르거나 떼도 처음 자리에서 다시 셈
  const centerTo = (cx, cy, all) => {   // 상자 가운데를 (cx, cy) 로
    const x = tf0.x + (cx - b0.cx) / (project.width / 2), y = tf0.y - (cy - b0.cy) / (project.height / 2);
    if (all) { shiftPos(c, x - tf0.x, y - tf0.y); return; }
    if (sc0 && !(pos0 && pos0.length) && sc0.length > 1) c.kfs.pos = sc0.map(k => ({ t: k.t, x: base0.x, y: base0.y }));   // 확대 키프레임만 있던 클립: 다른 키프레임 때의 자리는 그대로 두려고 위치 키프레임도 같이 만듦
    setTf(c, { x: +x.toFixed(6), y: +y.toFixed(6) });
  };
  const mm = (ev) => {
    let [qx, qy] = stagePoint(ev);
    if (hd && hd.h === 'rot') {
      const a0 = Math.atan2(py - b0.cy, px - b0.cx), a1 = Math.atan2(qy - b0.cy, qx - b0.cx);
      let r = tf0.rot + (a1 - a0) * 180 / Math.PI;
      r = ((r + 540) % 360) - 180;
      if (ev.shiftKey) r = Math.round(r / 15) * 15;
      else if (!modKey(ev)) for (const s of [-180, -90, 0, 90, 180]) if (Math.abs(r - s) < 3) r = s;
      setTf(c, { rot: +r.toFixed(2) });
    } else if (hd && hd.h === 'side' && c.shape && !isSticker(c)) {   // 도형: 그 방향 크기만. 맞은편 변 고정, Alt = 가운데 고정
      const cr = R.cropOf(c), v = hd.si > 1, keep = cr ? (v ? 1 - cr.t - cr.b : 1 - cr.l - cr.r) : 1, k = project.width * (tf0.scale || 1) * keep, mid = ev.altKey;
      const [ux, uy] = rotV(...hv), out = (qx - b0.cx) * ux + (qy - b0.cy) * uy, half0 = (v ? b0.h : b0.w) / 2;   // out = 가운데에서 잡은 변 쪽으로 간 거리
      const size = +clamp((mid ? Math.abs(out) * 2 : out + half0) / k, 0.005, 8).toFixed(4), d = mid ? 0 : size * k / 2 - half0;
      c.shape[v ? 'h' : 'w'] = size; posReset(); if (!mid) centerTo(b0.cx + ux * d, b0.cy + uy * d);
    } else if (hd && hd.h === 'side' && c.type === 'text') {
      // 가운데 기준 양쪽으로 같이 벌어짐. 상자 폭 = 마우스까지 거리 × 2 (회전된 상자 축 방향)
      const a = tf0.rot * Math.PI / 180, lx = Math.abs((qx - b0.cx) * Math.cos(a) + (qy - b0.cy) * Math.sin(a));
      const Wp = project.width * tf0.scale, minW = R.fontPxOf ? R.fontPxOf(c, project.width) * tf0.scale * 1.2 : 40;
      c.maxWidth = +(Math.max(lx * 2, minW) / Wp).toFixed(4); c.boxW = true; requestDraw();
    } else if (hd) {
      const mid = ev.altKey, [ax, ay] = mid ? [0, 0] : [-hv[0], -hv[1]];   // 고정점 (상자 가운데 기준, -1~1)
      const [ox, oy] = rotV(ax * b0.w / 2, ay * b0.h / 2), fx = b0.cx + ox, fy = b0.cy + oy;   // 고정점의 화면 자리
      const [ux, uy] = rotV((hv[0] - ax) * b0.w / 2, (hv[1] - ay) * b0.h / 2), L = Math.hypot(ux, uy);   // 고정점 → 잡은 손잡이
      const along = (x, y) => ((x - fx) * ux + (y - fy) * uy) / L, edge = hd.h === 'side';
      const d0 = mid && !edge ? Math.hypot(px - fx, py - fy) : along(px, py), d1 = mid && !edge ? Math.hypot(qx - fx, qy - fy) : along(qx, qy);
      if (d0 > 1) {
        let s = clamp(tf0.scale * d1 / d0, 0.02, 30);
        stageGuides = [];
        // 크기 바꿀 때 움직이는 테두리가 화면 가장자리에 붙음 (Ctrl 누르면 안 붙음, 회전 0°·180°만) (2026-12-20 사용자)
        const r180 = ((tf0.rot % 180) + 180) % 180;
        if (!modKey(ev) && c.type !== 'text' && (r180 < 0.01 || r180 > 179.99)) {
          const W = project.width, H = project.height, thr = MASK_SNAP_PX / (stageRectIn().w / W), hw = b0.w / 2 / tf0.scale, hh = b0.h / 2 / tf0.scale;   // 배율 1일 때 반폭·반높이
          let best = null;
          for (const [key, X, f, half, o] of [['x', 0, fx, hw, ox], ['x', W, fx, hw, ox], ['y', 0, fy, hh, oy], ['y', H, fy, hh, oy]]) for (const side of [-1, 1]) {
            const k = side * half - o / tf0.scale;   // 배율 1마다 고정점에서 이 테두리까지 거리 (0 = 고정된 테두리)
            if (Math.abs(k) < 1e-6) continue;
            const need = (X - f) / k, d = Math.abs(s - need) * Math.abs(k);   // 이 배율이면 테두리가 X 에 닿음 · 화면 픽셀(프로젝트 기준) 차이
            if (need >= 0.02 && d < thr && (!best || d < best.d)) best = { d, s: need, g: key === 'x' ? { x: X } : { y: X } };
          }
          if (best) { s = best.s; stageGuides.push(best.g); }
        }
        const r = s / tf0.scale;
        const all = !!sc0 && (ev.altKey !== (localStorage.getItem('moveAllKf') === '1'));
        posReset();
        if (all) { c.kfs.scale = sc0.map(k => ({ ...k, v: +(k.v * r).toFixed(4) })); c.scale = +(scBase0 * r).toFixed(4); }   // Alt+모서리 = 확대 키프레임 전부 같은 비율로
        else { if (sc0) c.kfs.scale = clone(sc0); setTf(c, { scale: tf0.scale * r }); }
        if (!mid) centerTo(fx - ox * r, fy - oy * r, all);
      }
    } else {
      if (!ev.shiftKey) axis = null;
      else if (!axis && Math.hypot(qx - px, qy - py) > 6) axis = Math.abs(qx - px) >= Math.abs(qy - py) ? 'x' : 'y';
      if (axis === 'x') qy = py; else if (axis === 'y') qx = px;
      let nx = tf0.x + (qx - px) / (project.width / 2), ny = tf0.y - (qy - py) / (project.height / 2);
      stageGuides = [];
      if (!modKey(ev)) {   // 가운데 붙기 (Ctrl 누르면 안 붙음). 마스크가 있으면 마스크 가운데·테두리도 화면 가운데·가장자리에 붙음 (2026-12-19)
        if (Math.abs(nx) < 0.015) { nx = 0; stageGuides.push({ x: project.width / 2 }); }
        if (Math.abs(ny) < 0.01) { ny = 0; stageGuides.push({ y: project.height / 2 }); }
        if (mB0) {
          const W = project.width, H = project.height, dx = (nx - tf0.x) * W / 2, dy = -(ny - tf0.y) * H / 2, thr = MASK_SNAP_PX / mB0.F.sc;
          const sx = mB0.hasX ? snapNearest([mB0.cx + dx, mB0.l + dx, mB0.r + dx], [0, W / 2, W], thr) : null;
          const sy = snapNearest(mB0.F.m.type === 'film' || mB0.hasX ? [mB0.cy + dy, mB0.t + dy, mB0.b + dy] : [mB0.cy + dy], [0, H / 2, H], thr);
          if (sx) { nx += sx.d / (W / 2); stageGuides = stageGuides.filter(q => q.x == null); stageGuides.push({ x: sx.at }); }
          if (sy) { ny -= sy.d / (H / 2); stageGuides = stageGuides.filter(q => q.y == null); stageGuides.push({ y: sy.at }); }
        }
        const r180 = ((tf0.rot % 180) + 180) % 180;
        if (!mB0 && b0 && c.type !== 'text' && (r180 < 0.01 || r180 > 179.99)) {   // 영상·그림 테두리도 화면 가장자리에 붙음 (2026-12-20 사용자)
          const W = project.width, H = project.height, thr = MASK_SNAP_PX / (stageRectIn().w / W);
          const cx = W / 2 + nx * W / 2, cy = H / 2 - ny * H / 2;
          const sx = snapNearest([cx - b0.w / 2, cx + b0.w / 2], [0, W], thr), sy = snapNearest([cy - b0.h / 2, cy + b0.h / 2], [0, H], thr);
          if (sx && !stageGuides.some(q => q.x != null)) { nx += sx.d / (W / 2); stageGuides.push({ x: sx.at }); }
          if (sy && !stageGuides.some(q => q.y != null)) { ny -= sy.d / (H / 2); stageGuides.push({ y: sy.at }); }
        }
      }
      if (group.length > 1) {
        for (const [o, b] of group) shiftPos(o, nx - tf0.x, ny - tf0.y, b);
        moved = true; requestDraw(); refreshInspectorKf(); return;
      }
      const moveAll = pos0 && (ev.altKey !== (localStorage.getItem('moveAllKf') === '1'));
      if (moveAll) {   // 위치 키프레임 전부를 같은 만큼 평행 이동 (움직임 모양은 그대로)
        const dx = nx - tf0.x, dy = ny - tf0.y;
        c.kfs.pos = pos0.map(k => ({ ...k, x: k.x + dx, y: k.y + dy })); c.x = base0.x + dx; c.y = base0.y + dy;
      } else setTf(c, { x: nx, y: ny });
    }
    moved = true; requestDraw(); refreshInspectorKf();
  };
  const mu = () => { stageGuides = []; window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); if (moved) { commit(before); renderInspector(); renderTimeline(); if (group.length > 1) toast(`고른 ${group.length}개를 같은 만큼 옮겼어요`); } requestDraw(); };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
});
// 미리보기에서 고른 클립: 맞는 속성 탭을 열고, 타임라인을 그 클립으로 옮기고 잠깐 반짝
function revealClip(c) {
  if (c.type === 'text') inspTab.text = 'text';
  else if (c.type === 'video' || c.type === 'image' || c.type === 'compound') inspTab[c.type] = 'video';
  renderTimeline(); renderInspector(); requestDraw();
  const x = c.start * pps, w = tlScroll.clientWidth;
  if (x < tlScroll.scrollLeft || x > tlScroll.scrollLeft + w - 40) tlScroll.scrollLeft = Math.max(0, x - w * 0.25);
  requestAnimationFrame(() => {
    const el = tlRows.querySelector(`.clip[data-id="${c.id}"]`); if (!el) return;
    const rr = el.getBoundingClientRect(), sr = tlScroll.getBoundingClientRect();
    if (rr.top < sr.top + 26 || rr.bottom > sr.bottom) tlScroll.scrollTop += rr.top - sr.top - 60;
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  });
}
// 두 번 누르기: 자막이면 글자 칸으로, 템플릿(복합 클립)이면 안으로 들어가 누른 자리의 클립을 고름
overlay.addEventListener('dblclick', (e) => {
  const [px, py] = stagePoint(e);
  const c = hitTest(px, py);
  if (!c) return;
  if (c.type === 'text') { selection = [c.id]; stagePick = c.id; revealClip(c); setTimeout(() => { const ta = $('#inspector textarea.txt'); if (ta) { ta.focus(); ta.select(); } }, 30); return; }
  if (c.type !== 'compound') return;
  const tf = R.transformAt(c, T()), b = clipBox(c, tf), W = project.width, H = project.height;
  const a = -tf.rot * Math.PI / 180, dx = px - b.cx, dy = py - b.cy;
  let lx = (dx * Math.cos(a) - dy * Math.sin(a)) / tf.scale, ly = (dx * Math.sin(a) + dy * Math.cos(a)) / tf.scale;
  if (c.flipX) lx = -lx;
  enterCompound(c);
  const inner = hitTest(lx + W / 2, ly + H / 2);
  if (inner) { selection = [inner.id]; revealClip(inner); if (inner.type === 'text') setTimeout(() => { const ta = $('#inspector textarea.txt'); if (ta) { ta.focus(); ta.select(); } }, 30); }
});
let wheelCommitT = null, wheelBefore = null;
overlay.addEventListener('wheel', (e) => {
  const c = selClips().find(c => R.isActive(c, T()) && c.type !== 'audio');
  if (!c) return;
  e.preventDefault();
  if (!wheelBefore) wheelBefore = snapshot();
  const tf = R.transformAt(c, T());
  if (feelOn()) for (const o of selClips()) {   // 고른 것 전부 같은 비율·각도만큼
    if (o === c || o.type === 'audio' || isLocked(o) || !R.isActive(o, T())) continue;
    const q = R.transformAt(o, T());
    setTf(o, e.shiftKey ? { rot: q.rot + (e.deltaY > 0 ? 1 : -1) } : { scale: clamp(q.scale * (e.deltaY > 0 ? 0.97 : 1.03), 0.02, 30) });
  }
  if (e.shiftKey) setTf(c, { rot: tf.rot + (e.deltaY > 0 ? 1 : -1) });
  else setTf(c, { scale: clamp(tf.scale * (e.deltaY > 0 ? 0.97 : 1.03), 0.02, 30) });
  requestDraw(); refreshInspectorKf();
  clearTimeout(wheelCommitT);
  wheelCommitT = setTimeout(() => { commit(wheelBefore); wheelBefore = null; renderInspector(); renderTimeline(); }, 400);
}, { passive: false });

// ── 키프레임 (값마다 따로: 확대·위치·회전·불투명도·볼륨) ──
const TF_GROUPS = ['scale', 'pos', 'rot'];
const GROUP_OF = { scale: 'scale', x: 'pos', y: 'pos', rot: 'rot', opacity: 'opacity', volume: 'volume' };
const BASE_OF = { scale: 'scale', rot: 'rot', opacity: 'opacity', volume: 'volume' };
const kfList = (c, g) => (c.kfs && c.kfs[g]) || [];
const atKey = (list, lt) => list.find(k => Math.abs(k.t - lt) < frame() / 2);
const hasKfAt = (c, g) => !!atKey(kfList(c, g), T() - c.start);
function kfTimes(c, groups) {
  const gs = groups || Object.keys(c.kfs || {});
  return [...new Set(gs.flatMap(g => kfList(c, g).map(k => +k.t.toFixed(4))))].sort((a, b) => a - b);
}
// ── 마스크 (여러 개, 모양 7가지) — 그리기는 render.js, 키프레임 이름은 'm:<id>:<pos|size|rot|feather|round>' ──
function migrateBox(c) { if (c && c.box) { if (!c.bg) c.bg = R.boxToBg(c.box, c); delete c.box; } }   // 예전 「글자 뒤 상자」 → 배경(줄마다)
function migrateMask(c) {   // 예전 분할 마스크 하나(c.mask) → c.masks
  if (c.mask && !c.masks) { if (c.mask.type === 'split') c.masks = [{ ...R.MASK_DEF, id: 'm' + uid(), ...c.mask }]; }
  delete c.mask;
}
const maskById = (c, id) => (c.masks || []).find(m => m.id === id);
// ── 효과 마스크 (2026-12-20 사용자): 효과 줄 클립은 c.masks = 효과가 걸릴 모양(틀 = 범위 칸), 영상에 건 효과는 c.fxs[i].masks(틀 = 클립 상자)
// 영상에 건 효과의 마스크는 클립처럼 보이는 겉(Proxy)으로 감싸 마스크 편집 코드를 그대로 씀 — masks·maskOff 만 그 효과 것, 나머지(위치·키프레임)는 클립 것
const mkKey = (c) => c.__mk || c.id;   // 고른 마스크 기억 칸
const FX_SEG = 3;                     // 동영상 탭 안 「효과」 칸 번호
const fxSel = {};                     // 클립 id → 고른 클립 효과 id
const clipFxOf = (c) => (c.fxs || []).find(e => e.id === fxSel[c.id]) || (c.fxs || [])[0] || null;
const fxViews = new WeakMap();
function fxMaskView(c, e) {
  const v = fxViews.get(e); if (v && v.c === c) return v.p;
  const own = (k) => k === 'masks' || k === 'maskOff';
  const p = new Proxy(c, {
    get: (t, k) => k === '__mk' ? c.id + ':' + e.id : k === '__fx' ? e : own(k) ? e[k] : t[k],
    set: (t, k, val) => { if (own(k)) e[k] = val; else t[k] = val; return true; },
    deleteProperty: (t, k) => { if (own(k)) delete e[k]; else delete t[k]; return true; },
    has: (t, k) => own(k) ? k in e : k in t
  });
  fxViews.set(e, { c, p }); return p;
}
function maskTarget(c) {   // 마스크 편집이 걸릴 대상: 「효과」 칸이 열려 있으면 고른 클립 효과
  if (!c || (c.type !== 'video' && c.type !== 'image' && c.type !== 'compound') || (segSel[c.type] || 0) !== FX_SEG) return c;
  const e = clipFxOf(c); return e ? fxMaskView(c, e) : c;
}
function maskGeom(c) {   // 마스크 틀 (selGeom 모양) — 효과 줄 클립은 효과 범위 칸
  if (c && c.type === 'effect') {
    if (!R.isActive(c, T())) return null;
    const W = project.width, H = project.height, er = R.effectRect(c, project, T(), sourceFor, W, H) || { x: 0, y: 0, w: W, h: H };
    return { c, tf: { rot: 0 }, b: { cx: er.x + er.w / 2, cy: er.y + er.h / 2, w: er.w, h: er.h }, sr: stageRectIn() };
  }
  return selGeom(c);
}
function addClipFx(c, fx) { const e = { id: 'fx' + uid(), fx }; c.fxs = [...(c.fxs || []), e]; fxSel[c.id] = e.id; return e; }
const cfVal = (e, k) => e.eff && e.eff[k] != null ? +e.eff[k] : ((R.EFFECTS[e.fx] || {}).def || {})[k];
const maskG = (m, f) => `m:${m.id}:${f}`;
const maskNow = (c, m) => R.maskAt(c, m, T());
const MASK_FIELD = { maskX: ['pos', 'x'], maskY: ['pos', 'y'], maskW: ['size', 'w'], maskH: ['size', 'h'], maskRot: ['rot', 'v'], maskFeather: ['feather', 'v'], maskRound: ['round', 'v'] };
function setMaskVal(c, m, k, v) {
  const [f, n] = MASK_FIELD[k], g = maskG(m, f), field = n === 'v' ? f : n;
  const list = kfList(c, g);
  if (!list.length) { m[field] = v; return; }
  const lt = clamp(T() - c.start, 0, c.dur);
  let kf = atKey(list, lt);
  if (!kf) { kf = { t: lt, ...curGroupVal(c, g) }; list.push(kf); list.sort((a, b) => a.t - b.t); }
  kf[n] = v;
}
// 효과 값 키프레임 (2026-12-23 사용자): 'e:<값>' = 효과 줄 클립, 'f:<효과id>:<값>' = 영상에 건 효과 (둘 다 그 클립 kfs 안, [{t, v}])
const isEfG = (g) => g.startsWith('e:') || g.startsWith('f:');
function efGroupInfo(c, g) {   // → { o: eff 를 담는 곳, k: 값 이름, view: R.effValAt 에 줄 것 } | null
  if (g.startsWith('e:')) return { o: c, k: g.slice(2), view: c };
  const [, id, k] = g.split(':'), e = (c.fxs || []).find(x => x.id === id); if (!e) return null;
  return { o: e, k, view: { fx: e.fx, eff: e.eff || {}, kfs: c.kfs, kfPre: 'f:' + id + ':' } };
}
const efNow = (c, g) => { const i = efGroupInfo(c, g); return i ? R.effValAt(i.view, i.k, T() - c.start) : 0; };
function setEfVal(c, g, v) {   // 키프레임이 있으면 재생 위치 키프레임을 만들거나 고침, 없으면 기본값
  const i = efGroupInfo(c, g); if (!i) return;
  const list = kfList(c, g);
  if (!list.length) { i.o.eff = i.o.eff || {}; i.o.eff[i.k] = +v; return; }
  const lt = clamp(T() - c.start, 0, c.dur);
  let kf = atKey(list, lt);
  if (!kf) { kf = { t: lt, v: efNow(c, g) }; list.push(kf); list.sort((a, b) => a.t - b.t); }
  kf.v = +v;
}
function setGroupBase(c, g, val) {   // 키프레임을 다 지웠을 때 남길 값
  if (isEfG(g)) { const i = efGroupInfo(c, g); if (i) { i.o.eff = i.o.eff || {}; i.o.eff[i.k] = val.v; } return; }
  if (g.startsWith('m:')) {
    const [, id, f] = g.split(':'), m = maskById(c, id); if (!m) return;
    if (f === 'pos') Object.assign(m, { x: val.x, y: val.y }); else if (f === 'size') Object.assign(m, { w: val.w, h: val.h }); else m[f] = val.v;
  } else if (g === 'range') c.range = { ...(c.range && typeof c.range === 'object' ? c.range : {}), x: val.x, y: val.y, w: val.w, h: val.h };
  else if (g === 'pos') Object.assign(c, { x: val.x, y: val.y }); else c[BASE_OF[g]] = val.v;
}
function curGroupVal(c, g) {
  if (isEfG(g)) return { v: efNow(c, g) };
  if (g.startsWith('m:')) {
    const [, id, f] = g.split(':'), m = maskById(c, id), v = m ? maskNow(c, m) : R.MASK_DEF;
    return f === 'pos' ? { x: v.x, y: v.y } : f === 'size' ? { w: v.w, h: v.h } : { v: v[f] };
  }
  if (g === 'volume') return { v: R.volumeAt(c, T()) };
  if (g === 'range') return rangeNow(c);
  const tf = R.transformAt(c, T());
  return g === 'pos' ? { x: tf.x, y: tf.y } : { v: tf[BASE_OF[g]] };
}
// 값 바꾸기: 그 값에 키프레임이 있으면 재생 위치의 키프레임을 만들거나 고침, 없으면 기본값을 고침
// ── 방향키로 고른 영상·자막 위치 옮기기 (1px, Ctrl 5px, Shift 10px — 1080×1920 기준 픽셀) ──
// Z / X = 고른 클립 하나의 같은 줄 이전·다음 클립으로 고르기 바꾸기. 재생선은 그대로, 여러 개·안 골랐으면 아무것도 안 함
function selectNeighbor(dir) {
  if (selection.length !== 1) return;
  const cur = project.clips.find(c => c.id === selection[0]); if (!cur) return;
  const row = project.clips.filter(c => c.track === cur.track && !isLocked(c)).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  const i = row.indexOf(cur), nx = row[i + dir]; if (i < 0 || !nx) return;
  selection = [nx.id]; renderTimeline(); renderInspector(); requestDraw();
  const x0 = nx.start * pps, x1 = clipEnd(nx) * pps, w = tlScroll.clientWidth;   // 화면 밖이면 타임라인만 그쪽으로 (재생선은 안 움직임)
  if (x1 < tlScroll.scrollLeft || x0 > tlScroll.scrollLeft + w) tlScroll.scrollLeft = Math.max(0, x0 - w / 2);
}
const nudgeTargets = () => selection.map(id => project.clips.find(c => c.id === id)).filter(c => c && c.type !== 'audio');
// 위치를 dx·dy 만큼. 위치 키프레임(등장 떨림 등)이 있으면 전부 같이 평행 이동 — 움직임 모양은 그대로, 자리만 옮김
const posBase = (c) => ({ x: c.x || 0, y: c.y || 0, pos: c.kfs && c.kfs.pos && c.kfs.pos.length ? clone(c.kfs.pos) : null });
function shiftPos(c, dx, dy, b = posBase(c)) {
  if (b.pos) c.kfs.pos = b.pos.map(k => ({ ...k, x: +(k.x + dx).toFixed(6), y: +(k.y + dy).toFixed(6) }));
  c.x = +(b.x + dx).toFixed(6); c.y = +(b.y + dy).toFixed(6);
}
let nudgeBefore = null, nudgeTimer = 0;
function nudgeSel(k, step) {
  const list = nudgeTargets(); if (!list.length) return;
  if (!nudgeBefore) nudgeBefore = snapshot();          // 연달아 누른 것은 되돌리기 한 번에
  const dx = k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0;
  const dy = k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0;
  const ux = dx / (project.width / 2), uy = -dy / (project.height / 2);
  for (const c of list) shiftPos(c, ux, uy);
  requestDraw(); refreshInspectorKf();
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => { if (nudgeBefore) { commit(nudgeBefore); nudgeBefore = null; renderInspector(); } }, 500);
}
function setProp(c, props) {
  const groups = {};
  for (const [k, v] of Object.entries(props)) {
    const g = GROUP_OF[k];
    if (!g) { c[k] = v; continue; }
    (groups[g] = groups[g] || {})[k] = v;
  }
  for (const [g, vals] of Object.entries(groups)) {
    const list = kfList(c, g);
    if (!list.length) { Object.assign(c, vals); continue; }
    const lt = clamp(T() - c.start, 0, c.dur);
    let k = atKey(list, lt);
    if (!k) { k = { t: lt, ...curGroupVal(c, g) }; list.push(k); list.sort((a, b) => a.t - b.t); }
    if (g === 'pos') { if ('x' in vals) k.x = vals.x; if ('y' in vals) k.y = vals.y; }
    else k.v = Object.values(vals)[0];
  }
}
const setTf = setProp;
// 효과 칸(직접 정한 칸) — 키프레임(kfs.range)이 있으면 재생 위치 값, 값 바꾸기는 그 자리 키프레임을 만들거나 고침
function rangeNow(c) {
  const r = c.range && typeof c.range === 'object' ? c.range : {}, base = { x: +r.x || 0, y: +r.y || 0, w: r.w == null ? 1 : +r.w, h: r.h == null ? 1 : +r.h };
  const k = c.kfs && c.kfs.range; return k && k.length ? { ...base, ...R.kfInterp(k, T() - c.start, ['x', 'y', 'w', 'h']) } : base;
}
function setRangeVal(c, v) {
  const list = kfList(c, 'range');
  if (!list.length) { c.range = { ...(c.range && typeof c.range === 'object' ? c.range : {}), ...v }; return; }
  const lt = T() - c.start, cur = { ...rangeNow(c), ...v }, k = atKey(list, lt);
  if (k) Object.assign(k, cur); else { list.push({ t: lt, ...cur }); list.sort((a, b) => a.t - b.t); }
}
function toggleGroupKf(c, g, on) {
  const lt = T() - c.start;
  c.kfs = c.kfs || {};
  const list = c.kfs[g] = c.kfs[g] || [];
  const i = list.findIndex(k => Math.abs(k.t - lt) < frame() / 2);
  if (i >= 0 && !on) {
    const val = curGroupVal(c, g);
    list.splice(i, 1);
    if (!list.length) setGroupBase(c, g, val);
  } else if (i < 0 && on) { list.push({ t: lt, ...curGroupVal(c, g) }); list.sort((a, b) => a.t - b.t); }
  if (!list.length) delete c.kfs[g];
  if (!Object.keys(c.kfs).length) delete c.kfs;
}
// ◇ 누르기: 고른 값들에 키프레임이 다 있으면 빼고, 하나라도 없으면 넣음
function toggleKeyframe(c, groups) {
  c = c || selClips()[0];
  if (!c) return;
  if (!R.isActive(c, T())) { toast('재생 위치를 클립 위로 옮겨 주세요'); return; }
  groups = groups || (c.type === 'audio' ? ['volume'] : TF_GROUPS);
  const before = snapshot();
  const allOn = groups.every(g => hasKfAt(c, g));
  const cs = feelOn() && selection.includes(c.id) ? selClips().filter(o => o.type === c.type && !isLocked(o) && R.isActive(o, T())) : [c];
  for (const o of cs.length ? cs : [c]) for (const g of groups) toggleGroupKf(o, g, !allOn);
  commit(before); renderTimeline(); renderInspector(); requestDraw();
}
function clearKf(c, groups) {
  if (!c.kfs) return;
  for (const g of groups) {
    if (!c.kfs[g]) continue;
    const val = curGroupVal(c, g);
    delete c.kfs[g];
    setGroupBase(c, g, val);
  }
  if (!Object.keys(c.kfs).length) delete c.kfs;
}
const mapKfs = (kfs, fn) => kfs ? Object.fromEntries(Object.entries(kfs).map(([g, l]) => [g, l.map(k => ({ ...k, t: fn(k.t) }))])) : undefined;

// ───────────────────────── 타임라인 ─────────────────────────
const tlRows = $('#tlRows'), tlRuler = $('#tlRuler'), tlInner = $('#tlInner'), tlScroll = $('#tlScroll'), tlHeads = $('#tlHeads');
// 트랙 종류별 높이 (글자 트랙은 얇게, 메인 영상은 두껍게)
const ROW_HS = { main: 56, video: 56, text: 26, audio: 52, effect: 26 };   // 캡컷 캡처 실측: 클립 높이 글자 21·영상 51·오디오 48 + 줄 사이 4
// 소리만 든 복합 클립은 오디오로 다룸 — 줄 종류·자리·색·파형 (2026-12-27 사용자)
const audOnly = (c) => c.type === 'audio' || (c.type === 'compound' && !c.tpl && c.clips.length > 0 && c.clips.every(audOnly));
const typeOf = (c) => audOnly(c) ? 'audio' : c.type;
function trackKind(tr) {
  if (tr.main) return 'main';
  const cs = clipsOn(tr.id);
  if (cs.length) {
    if (cs.every(c => c.type === 'text')) return 'text';
    if (cs.every(audOnly)) return 'audio';
    if (cs.every(c => c.type === 'effect')) return 'effect';
    return 'video';
  }
  const s = tr.id + tr.name;
  if (tr.effect) return 'effect';
  if (/^aud|오디오|나레이션|효과음/.test(s)) return 'audio';
  if (/^txt|글자/.test(s)) return 'text';
  return 'video';
}
const rowH = (tr) => ROW_HS[trackKind(tr)];
// ── 보이는 곳만 그리기: 화면 폭 양옆으로 한 화면씩 여유 ──
function visRange() {
  const w = tlScroll.clientWidth || 1600, x = tlScroll.scrollLeft;
  return [Math.max(0, (x - w) / pps), (x + 2 * w) / pps];
}
const visClipsOn = (tid) => { const [a, b] = visRange(); return clipsOn(tid).filter(c => clipEnd(c) >= a && c.start <= b); };
let rulerRange = null;
function renderRuler(dur) {
  dur = dur || Math.max(R.projectDuration(project), 60);
  tlRuler.innerHTML = '';
  const [a, b] = visRange(); rulerRange = [a, b, pps];
  const steps = [1 / 30, 2 / 30, 5 / 30, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800];
  const major = steps.find(s => s * pps >= 110) || 1800;   // 숫자 사이를 넉넉히 (촘촘하면 답답해 보임)
  const minor = major / 5;
  const i0 = Math.max(0, Math.floor(a / minor)), i1 = Math.min(Math.ceil((dur + 20) / minor), Math.ceil(b / minor));
  for (let i = i0 - (i0 % 5); i <= i1; i++) {
    const t = i * minor, isMajor = i % 5 === 0;
    const d = document.createElement('div'); d.className = 'tick' + (isMajor ? '' : ' minor');
    d.style.left = t * pps + 'px';
    if (isMajor) { const fr = Math.round((t - Math.floor(t + 1e-6)) * fps()); d.innerHTML = `<span>${major < 1 && fr ? fr + 'f' : fmt(t + 1e-6, false)}</span>`; }
    tlRuler.appendChild(d);
  }
  const lim = document.createElement('div'); lim.className = 'tick limit'; lim.style.left = 60 * pps + 'px'; lim.title = '60초'; tlRuler.appendChild(lim);
  if (typeof PRE !== 'undefined') PRE.paint();
}
// 타임라인 음량 선 (캡컷처럼): 소리 칸에 마우스를 올렸을 때만 흰 가로선. 위아래로 끌면 음량
// 높이 비율은 캡컷 캡처 실측: 0dB 가 소리 칸 위에서 72% 아래, 위 끝 +20dB, 그 아래는 소리 크기(배율)에 비례해 맨 아래 = 무음
// 영상은 아래 소리 띠(9px) 안에서만, 오디오는 클립 전체
const VOL_MAX = 20, VOL_F0 = 0.72;
const volToF = (v) => { if (v <= 0.0001) return 1; const db = 20 * Math.log10(v); return db >= 0 ? VOL_F0 * (1 - Math.min(db, VOL_MAX) / VOL_MAX) : VOL_F0 + (1 - VOL_F0) * (1 - v); };
const fToVol = (f) => f <= VOL_F0 ? Math.pow(10, VOL_MAX * (1 - f / VOL_F0) / 20) : Math.max(0, 1 - (f - VOL_F0) / (1 - VOL_F0));
const pickKey = (e) => modKey(e) && !e.shiftKey;   // ⌘(Ctrl)+누르기 = 여러 개 고르기 — 음량 선·소리 띠·재생선 위에서도 그 클립을 넣고 빼기 (2026-12-28 사용자)
const togglePick = (c) => { selection = selection.includes(c.id) ? selection.filter(i => i !== c.id) : [...selection, c.id]; renderTimeline(); renderInspector(); requestDraw(); };
function addVolLine(d, c) {
  const z = document.createElement('div'); z.className = 'volz' + (c.type === 'video' ? ' v' : '');
  const vl = document.createElement('div'); vl.className = 'vol'; z.appendChild(vl);
  const place = (v) => { vl.style.top = (volToF(v) * 100) + '%'; const db = v <= 0.0001 ? null : 20 * Math.log10(v); vl.dataset.db = db == null ? '-∞dB' : (db > 0.05 ? '+' : '') + db.toFixed(1) + 'dB'; };
  const now = () => place(c.muted ? 0 : kfList(c, 'volume').length ? R.volumeAt(c, clamp(T(), c.start, clipEnd(c))) : (c.volume ?? 1));   // 음량 키프레임이 있으면 재생 위치 값
  now(); if (kfList(c, 'volume').length) { z.classList.add('kv'); z._now = now; }
  vl.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || isLocked(c) || pickKey(e)) return; e.stopPropagation(); e.preventDefault();
    const before = snapshot(), r = z.getBoundingClientRect();
    let moved = false; z.classList.add('drag');
    const mm = (ev) => {
      let f = clamp((ev.clientY - r.top) / r.height, 0, 1); if (Math.abs(f - VOL_F0) < 0.03) f = VOL_F0;   // 0dB 에 살짝 붙음
      const v = fToVol(f), nv = v <= 0.0001 ? 0 : +v.toFixed(4); setProp(c, { volume: nv }); c.muted = false;   // 음량 키프레임이 있으면 재생 위치 키프레임을 고침 (오른쪽 칸과 같게)
      place(nv); moved = true; player.sync && player.sync(true);
      const cv = d.querySelector('canvas.lane'); if (cv) try { paintLane(cv, c, cv.height); } catch { }   // 끄는 동안 파형 높이도 같이
    };
    const up = () => { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', up); z.classList.remove('drag'); if (moved) { commit(before); renderInspector(); renderTimeline(); } };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', up);
  });
  // 음량 띠(선 근처)를 눌러도 이 클립이 골라지지 않게 — 작업하던 클립 선택 그대로 (2026-12-20 사용자)
  z.addEventListener('mousedown', (e) => { if (e.button === 0 && e.target === z && !pickKey(e)) { e.stopPropagation(); e.preventDefault(); } });
  d.appendChild(z);
}
// 줄이 적어 타임라인 칸이 남으면 캡컷처럼 줄 묶음을 위아래 가운데에 (넘치면 위부터)
function centerTracks() {
  tlRows.style.marginTop = '0px';
  const pad = Math.max(0, Math.floor((tlScroll.clientHeight - 26 - tlRows.offsetHeight) / 2));
  tlRows.style.marginTop = pad + 'px';
  tlHeads.style.paddingTop = (26 + pad) + 'px';
}
new ResizeObserver(() => { centerTracks(); tlHeads.scrollTop = tlScroll.scrollTop; }).observe(tlScroll);   // 창 크기뿐 아니라 타임라인 높이를 끄는 동안에도 계속 가운데로 (2026-12-28 사용자)
// 메인 줄 아래에는 오디오 줄만 — 다른 줄(영상·글자·효과)이 아래에 생기면 메인 바로 위로 올림 (2026-12-19 사용자)
// 반대로 메인 위에 있는 오디오 줄은 메인 바로 아래로 내림 — 복합 클립을 풀어서 나온 것도 (2026-12-23 사용자)
function keepAudioBelowMain() {
  const mi = project.tracks.findIndex(t => t.main); if (mi < 0) return;
  const isAud = (t) => trackKind(t) === 'audio';
  for (const t of project.tracks) if (t.name === '영상' && clipsOn(t.id).length && isAud(t)) t.name = '오디오';   // 전에 영상 줄에 만들어진 소리 묶음
  const above = project.tracks.slice(0, mi), below = project.tracks.slice(mi + 1);
  if (!above.some(isAud) && below.every(isAud)) return;
  project.tracks = [...above.filter(t => !isAud(t)), ...below.filter(t => !isAud(t)), project.tracks[mi], ...above.filter(isAud), ...below.filter(isAud)];
}
function renderTimeline() {
  keepAudioBelowMain();
  // 줄을 지웠다 다시 만들면 잠깐 높이가 0이 돼 세로 스크롤이 맨 위로 튐 — 기억해 뒀다가 되돌림
  const keepTop = tlScroll.scrollTop;
  const dur = Math.max(R.projectDuration(project), 60);
  // 끝 뒤에 화면 한 폭만큼 여유 — 끝 근처에서 Ctrl+휠로 줄여도 마우스 아래 지점이 그대로 있게
  const width = (dur + 20) * pps + (tlScroll.clientWidth || 1200);
  tlInner.style.width = width + 'px';
  renderRuler(dur);
  // 복합 클립 안: 바깥에서 실제로 보이는 구간(in ~ in+길이) 밖은 어둡게 (캡컷처럼)
  tlInner.querySelectorAll('.scope-dim').forEach(e => e.remove());
  if (scopePath.length && project.comp) {
    const a = project.comp.in || 0, b = a + project.comp.dur;
    for (const [x0, x1] of [[0, a], [b, dur + 20]]) {
      if (x1 - x0 <= 1e-3) continue;
      const d = document.createElement('div'); d.className = 'scope-dim';
      d.style.left = x0 * pps + 'px'; d.style.width = (x1 - x0) * pps + 'px'; d.title = '바깥에서는 안 보이는 구간';
      tlInner.appendChild(d);
    }
  }
  // 트랙 머리
  tlHeads.innerHTML = '';
  for (const tr of project.tracks) {
    const kind = trackKind(tr), H = ROW_HS[kind];
    const h = document.createElement('div'); h.className = 'thead' + (tr.main ? ' main' : '') + (tr.locked ? ' locked' : '') + (H < 30 ? ' short' : '');
    h.style.height = H + 'px';
    const ty = kind === 'text' ? 'text' : kind === 'audio' ? 'music' : kind === 'effect' ? 'fx' : 'film';
    h.title = tr.name + (tr.main ? ' (메인 트랙)' : '');
    h.innerHTML = `<span class="nm">${escapeHtml(tr.name)}</span>${icon(ty, 'ty')}
      <button class="lk${tr.locked ? ' on' : ''}" data-a="lock" title="${tr.locked ? '잠금 풀기' : '이 줄 잠그기 — 고르기·끌기·당기기에서 빠짐'}">${icon(tr.locked ? 'lock' : 'unlock')}</button>
      <button class="${tr.hidden ? 'off' : ''}" data-a="eye" title="${tr.hidden ? '보이기' : '숨기기'}">${icon(tr.hidden ? 'eyeoff' : 'eye')}</button>
      ${kind !== 'text' && kind !== 'effect' ? `<button class="${tr.muted ? 'off' : ''}${(tr.volume ?? 1) !== 1 ? ' adj' : ''}" data-a="mute" title="${tr.muted ? '소리 켜기' : '이 줄 소리 끄기'} · 우클릭 = 줄 볼륨 (지금 ${Math.round((tr.volume ?? 1) * 100)}%)">${icon(tr.muted ? 'volx' : 'vol')}</button>` : ''}
      <button data-a="more" title="트랙 메뉴">${icon('more')}</button>`;
    const mb = h.querySelector('[data-a="mute"]');
    if (mb) mb.oncontextmenu = (ev) => { ev.preventDefault(); ev.stopPropagation(); openTrackVol(tr, mb); };
    h.querySelectorAll('button').forEach(b => b.onclick = (ev) => {
      const a = b.dataset.a;
      if (a === 'more') { ev.stopPropagation(); openTrackMenu(tr, b); return; }
      const before = snapshot();
      if (a === 'eye') tr.hidden = !tr.hidden;
      if (a === 'mute') tr.muted = !tr.muted;
      if (a === 'lock') {
        tr.locked = !tr.locked; if (!tr.locked) delete tr.locked;
        if (tr.locked) selection = selection.filter(id => (clipById(id) || {}).track !== tr.id);
        toast(tr.locked ? '줄을 잠갔어요' : '잠금을 풀었어요', 1500); renderInspector();
      }
      commit(before); renderTimeline(); requestDraw();
    });
    tlHeads.appendChild(h);
  }
  updateMagnetBtn();
  // 트랙 줄과 클립
  tlRows.innerHTML = '';
  project.tracks.forEach((tr, ti) => {
    const row = document.createElement('div'); row.className = 'trow' + (tr.main ? ' main' : '') + (tr.locked ? ' locked' : ''); row.dataset.track = tr.id;
    row.style.height = rowH(tr) + 'px';
    row.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/media')) { e.preventDefault(); row.classList.add('drop'); } });
    row.addEventListener('dragleave', () => row.classList.remove('drop'));
    row.addEventListener('drop', (e) => {
      row.classList.remove('drop');
      const id = e.dataTransfer.getData('text/media'); const m = mediaById(id) || libDragMedia(id); if (!m) return;
      e.preventDefault();
      if (tr.locked) { toast('잠긴 줄에는 못 넣어요'); return; }
      const inf = mediaDragInfo(m).info, t = snapDropT(dropT(e), inf); hideDropPh();
      if (dragMediaList.length > 1) { addMediaMany(dragMediaList, row, t); return; }
      placeMedia(m, dropTrackFor(inf.kind, row, ...inf.span(t)), t);   // 흐린 표시와 같은 줄
    });
    for (const c of visClipsOn(tr.id)) row.appendChild(clipEl(c));
    if (tr.locked) { const lk = document.createElement('div'); lk.className = 'lockveil'; row.appendChild(lk); }   // 빗금 (클릭은 빈 칸처럼)
    row.dataset.ids = visClipsOn(tr.id).map(c => c.id).join();
    tlRows.appendChild(row);
  });
  transBadges();
  tlHeads.style.paddingBottom = Math.max(0, tlScroll.offsetHeight - tlScroll.clientHeight) + 'px';   // 오른쪽 가로 스크롤바 높이만큼 — 맨 아래까지 내려도 트랙 이름과 줄이 맞게
  centerTracks();
  tlScroll.scrollTop = keepTop;
  tlHeads.scrollTop = tlScroll.scrollTop;
  updatePlayheadUI();
  paintRange($('#tZoom'));
  const used = usedMediaIds();
  document.querySelectorAll('#mediaList .media-item').forEach(el => el.classList.toggle('used', used.has(el.dataset.id)));
}
// 속도 탭이 열린 채 컷 하나를 고르면 그 컷 양 끝이 「속도 손잡이」(끌면 원본 구간은 그대로, 속도만 바뀜 — 늘리면 느려짐)
function speedHandleOn(c) { return selection.length === 1 && selection[0] === c.id && (c.type === 'video' || c.type === 'audio') && inspTab[c.type] === 'speed'; }
function clipSub(c) {
  let sub = '';
  if (c.speed && c.speed !== 1) sub += `×${+c.speed.toFixed(2)} `;
  if (c.volume != null && c.volume !== 1 && c.type !== 'text') sub += `${Math.round(c.volume * 100)}% `;
  return sub;
}
const isSticker = (c) => !!(c && c.shape && c.shape.kind === 'sticker');   // 「애니메이션」 탭의 움직이는 그림 (stickers.js)
const stickerThumbs = new Map();
function stickerThumb(sh) {
  const id = sh.key + R.stickerColors(sh).join(); let u = stickerThumbs.get(id); if (u) return u;
  const cv = document.createElement('canvas'); cv.width = cv.height = 96; if (!paintSticker(cv, sh, R.STICKERS[sh.key].still)) return '';
  u = cv.toDataURL(); if (stickerThumbs.size > 200) stickerThumbs.clear(); stickerThumbs.set(id, u); return u;
}
// 네모 칸 한가운데에 그 시각의 모습을 (목록 칸·타임라인 그림)
function paintSticker(cv, sh0, t, fill = 0.98) {
  const sh = { ...sh0, ...R.stickerShape(sh0.key) };   // 빠르기·이어 움직이기·늘린 비율은 빼고 색만
  delete sh.speed; const f = cv.width * fill / Math.max(sh.w, sh.h), w = sh.w * f, h = sh.h * f, k = R.stickerCanvas(sh, w, h, t); if (!k) return false;
  const g = cv.getContext('2d'), x = (cv.width - w) / 2, y = (cv.height - h) / 2; g.clearRect(0, 0, cv.width, cv.height);
  g.drawImage(k.cv, x + k.x * w, y + k.y * h, k.w * w, k.h * h); return true;
}
const shapeThumbs = new Map();
function shapeThumb(sh) {   // 타임라인 클립에 보일 작은 그림
  if (sh.kind === 'sticker') return R.STICKERS[sh.key] ? stickerThumb(sh) : '';
  const k = JSON.stringify(sh); let u = shapeThumbs.get(k);
  if (!u) { const z = R.shapeSize(sh, 1080), f = 64 / Math.max(z.w, z.h); u = R.shapeCanvas(sh, z.w * f, z.h * f, 1080 * f).toDataURL(); if (shapeThumbs.size > 200) shapeThumbs.clear(); shapeThumbs.set(k, u); }
  return u;
}
function clipEl(c) {
  const d = document.createElement('div');
  d.dataset.id = c.id;
  d.className = `clip ${c.type}` + (c.type === 'compound' && audOnly(c) ? ' aud' : '') + (c.shape ? ' shape' : '') + (dragPh.has(c.id) ? ' ph' : '') + (selection.includes(c.id) ? ' sel' : '') + (c.muted ? ' muted' : '') + (c.noAudio ? ' noaudio' : '');
  d.style.left = c.start * pps + 'px';
  d.style.width = Math.max(4, c.dur * pps) + 'px';
  const m = mediaById(c.mediaId);
  let name = c.type === 'text' ? (c.text || '').replace(/\n/g, ' ') : c.type === 'effect' ? (c.name || (R.EFFECTS[c.fx] || {}).name || '효과')  : (c.name || (c.shape ? R.SHAPES[c.shape.kind] || '도형' : m ? m.name : '?'));
  if (c.type === 'compound') d.innerHTML = `<div class="cmp-body"></div>`;
  const sub = clipSub(c);
  if (speedHandleOn(c)) d.classList.add('spd');
  if (c.shape) d.innerHTML = `<div class="thumbs" style="background-image:url('${shapeThumb(c.shape)}')"></div>`;
  if (c.type === 'image' && m) d.innerHTML = `<div class="thumbs" style="background-image:url('${m.thumb || fileUrl(resolveMediaPath(m))}')"></div>`;
  d.innerHTML += `<div class="bar">${c.type === 'compound' ? icon(audOnly(c) ? 'music' : 'template', 'cmpi') : ''}<span class="nm">${escapeHtml(name)}</span>${c.fxs && c.fxs.length ? `<span class="fxb" title="이 클립에 건 효과: ${escapeHtml(c.fxs.map(e => (R.EFFECTS[e.fx] || {}).name || e.fx).join(', '))}">fx</span>` : ''}${c.type === 'text' || c.type === 'audio' ? '' : `<span class="sub">${sub}${fmt(c.dur)}</span>`}</div><div class="h l"></div><div class="h r"></div>`;
  d.title = `${name}\n${fmt(c.start)} 부터 · 길이 ${fmt(c.dur)}${sub ? ' · ' + sub : ''}`;
  if (c.type === 'video' || audOnly(c)) {
    const cv = document.createElement('canvas'); cv.className = 'lane';
    const tr = trackById(c.track), laneH = (tr ? rowH(tr) : 56) - 4 - (audOnly(c) ? 0 : 14);
    try { paintLane(cv, c, laneH); } catch (e) { console.warn(e); }
    cv.dataset.lk = c.dur + '|' + (c.in || 0) + '|' + (c.speed || 1) + '|' + pps;
    d.insertBefore(cv, d.firstChild);
    if (!(c.type === 'video' && (c.noAudio || !(m && m.hasAudio)))) addVolLine(d, c);
  }
  if (selection.includes(c.id)) {   // 캡컷처럼 고른 클립에만, 너무 촘촘하면 건너뜀
    let lastX = -1e9;
    for (const t of kfTimes(c)) {
      const x = t * pps; if (x - lastX < 8) continue; lastX = x;
      const dot = document.createElement('div'); dot.className = 'kfd'; dot.style.left = x + 'px'; dot.dataset.t = t; if (Math.abs(T() - (c.start + t)) < frame() / 2) dot.classList.add('on'); if (kfGrabbed(c.id, t)) dot.classList.add('grab'); dot.title = '누르면 이 키프레임으로 가기 (가서 미리보기나 오른쪽 칸에서 값을 고치면 이 키프레임이 바뀌어요) · 좌우로 끌면 시각 옮기기 (재생선은 그대로) · Ctrl+누르기 = 하나씩 더 고르기, Shift+누르기 = 그 사이 전부 · Delete = 고른 것 지우기';
      // 누르면 재생선을 그 키프레임에 맞춤 → 그 자리에서 끌거나 값을 바꾸면 이 키프레임이 고쳐짐 (캡컷처럼)
      // 끌면 그 시각의 키프레임(확대·위치·회전 등 그 자리 전부)을 옮김. 한 프레임 단위, 컷 안에서만
      dot.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return; e.stopPropagation(); e.preventDefault();
        if (player.playing) player.pause();
        if (!selection.includes(c.id)) selection = [c.id];
        const f = frame();
        // Ctrl = 하나씩 더하고 빼기, Shift = 먼저 고른 것부터 여기까지 전부 (같은 클립 안에서만) — 2026-12-18
        if (e.ctrlKey || e.metaKey) {
          if (selKf && selKf.id === c.id) { const has = selKf.ts.findIndex(q => Math.abs(q - t) < f / 2); if (has >= 0) selKf.ts.splice(has, 1); else selKf.ts.push(t); selKf.a = t; if (!selKf.ts.length) selKf = null; }
          else selKf = { id: c.id, ts: [t], a: t };
          renderTimeline(); return;
        }
        if (e.shiftKey && selKf && selKf.id === c.id && selKf.a != null) {
          const lo = Math.min(selKf.a, t) - f / 2, hi = Math.max(selKf.a, t) + f / 2;
          selKf.ts = kfTimes(c).filter(q => q >= lo && q <= hi);
          renderTimeline(); return;
        }
        const multi = kfGrabbed(c.id, t) && selKf.ts.length > 1;   // 여럿 고른 것 중 하나를 잡으면 다 같이 끔
        if (!multi) selKf = { id: c.id, ts: [t], a: t };
        const moveTs = selKf.ts.slice();
        const x0 = e.clientX, before = snapshot();
        const orig = clone(c.kfs || {});
        let dragging = false, nt = t;
        const mm = (ev) => {
          if (!dragging && Math.abs(ev.clientX - x0) < 4) return;
          dragging = true;
          const lo = -Math.min(...moveTs), hi = Math.max(0, c.dur - f) - Math.max(...moveTs);
          const dlt = clamp(Math.round((t + (ev.clientX - x0) / pps) / f) * f - t, lo, hi);
          nt = t + dlt;
          const kfs = clone(orig);
          for (const g of Object.keys(kfs)) {
            const list = kfs[g], mv = list.filter(k => moveTs.some(q => Math.abs(k.t - q) < f / 2)); if (!mv.length) continue;
            mv.forEach(k => { k.t = Math.round((k.t + dlt) / f) * f; });
            const rest = list.filter(o => !mv.includes(o) && !mv.some(k => Math.abs(o.t - k.t) < f / 2));   // 옮긴 자리에 있던 같은 값 키프레임은 덮어씀
            kfs[g] = [...rest, ...mv].sort((a, b) => a.t - b.t);
          }
          c.kfs = kfs;
          if (moveTs.length === 1) { dot.style.left = nt * pps + 'px'; dot.dataset.t = nt; dot.classList.add('drag'); }
          else { selKf.ts = moveTs.map(q => q + dlt); selKf.a = nt; renderTimelineFast(); }
          requestDraw();   // 재생선은 그대로 둠 (끄는 마름모와 겹쳐 보여서 불편 — 2026-12-16 사용자)
        };
        const mu = () => {
          window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu);
          if (dragging && Math.abs(nt - t) >= f / 2) { selKf = { id: c.id, ts: moveTs.map(q => q + (nt - t)), a: nt }; commit(before); renderTimeline(); renderInspector(); requestDraw(); }
          else if (dragging) { c.kfs = orig; selKf = { id: c.id, ts: moveTs, a: t }; renderTimeline(); requestDraw(); }   // 제자리로 돌아오면 아무것도 안 바뀜
          else { selKf = { id: c.id, ts: [t], a: t }; seek(c.start + t); renderTimeline(); renderInspector(); }       // 그냥 누르기 = 그 키프레임으로 가기 (여럿 고른 것도 이 하나로)
        };
        window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
      });
      d.appendChild(dot);
    }
  }
  d.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (isLocked(c)) return;   // 잠긴 줄: 빈 칸처럼 (클릭 = 재생 위치, 끌기 = 사각형)
    e.stopPropagation();
    let mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
    // 속도 탭이면 끝 손잡이 위쪽 절반 = 속도 손잡이(하얀 괄호), 아래쪽 절반 = 보통 자르기
    if (mode !== 'move' && speedHandleOn(c)) { const r = d.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) mode = mode === 'l' ? 'sl' : 'sr'; }
    // Ctrl+끌기는 클립 위에서 시작해도 사각형으로 (더하기/빼기는 상자 안을 보고) — 안 움직이고 떼면 그 클립만 넣고 빼기
    if (pickKey(e) && mode === 'move') {
      e.preventDefault();
      startMarquee(e, () => togglePick(c));
      return;
    }
    // 더블클릭은 직접 셈 — 첫 클릭에서 타임라인을 다시 그려 클립 칸이 새로 바뀌므로 브라우저 dblclick이 안 옴
    const now = performance.now();
    if (mode === 'move' && clipDbl.id === c.id && now - clipDbl.t < 450 && Math.abs(e.clientX - clipDbl.x) < 6 && Math.abs(e.clientY - clipDbl.y) < 6) {
      clipDbl.id = null; e.preventDefault(); clipDblAction(c); return;
    }
    clipDbl.id = c.id; clipDbl.t = now; clipDbl.x = e.clientX; clipDbl.y = e.clientY;
    startClipDrag(e, c, mode);
  });
  d.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (isLocked(c)) { toast('잠긴 줄이에요 — 줄 머리의 자물쇠를 눌러 풀어요'); return; }
    if (!selection.includes(c.id)) { selection = [c.id]; renderTimeline(); renderInspector(); requestDraw(); }
    openClipMenu(e.clientX, e.clientY);
  });
  d.addEventListener('dblclick', () => { if (performance.now() - clipDbl.done > 600) clipDblAction(c); });
  const rg = spRangeOf(c);
  if (rg) { const X = (v) => clamp((v - c.in) / (c.speed || 1), 0, c.dur) * pps, el = document.createElement('div'), a = X(rg.a ?? rg.b), b = X(rg.b ?? rg.a); el.className = 'sp-range'; el.style.left = a + 'px'; el.style.width = Math.max(2, b - a) + 'px'; d.appendChild(el); }
  d.dataset.kfs = kfSig(c);   // 키프레임이 바뀌면 syncKfDots 가 이 클립만 다시 그림
  return d;
}
const clipDbl = { id: null, t: 0, x: 0, y: 0, done: 0 };
function clipDblAction(c) {
  clipDbl.done = performance.now();
  if (c.type === 'compound') { enterCompound(c); return; }
  if (c.type === 'text') { const ta = $('#inspector textarea.txt'); if (ta) ta.focus(); }
}
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// 자석은 붙을 수 있는 것끼리만: 글자는 글자 클립끼리, 나머지(영상·이미지·소리·효과·묶음)는 나머지끼리. 0초·재생 위치는 모두 (2026-12-19 사용자)
// 단, 글자 끝을 끌어 길이를 바꿀 때는 영상·소리 등 다른 줄 클립 끝에도 붙음 (2026-12-27 사용자)
const snapGroup = (type) => type === 'text' ? 'text' : 'other';
// 다만 자막은 컷(영상·이미지·묶음) 시작·끝에도 붙음 (2026-12-27 사용자가 정함). 컷을 끌 때 자막에 붙지는 않음
const snapsTo = (type, other) => snapGroup(type) === snapGroup(other) || (type === 'text' && ['video', 'image', 'compound'].includes(other));
// 줄에도 같은 종류끼리만: 글자 줄엔 글자만, 소리 줄엔 소리만, 효과 줄엔 효과만, 영상 줄엔 영상·이미지·묶음만. 빈 줄은 아무거나 (2026-12-19 사용자)
const clipKind = (type) => type === 'text' ? 'text' : type === 'audio' ? 'audio' : type === 'effect' ? 'effect' : 'video';
function fitsTrack(type, tr) { return !tr.main && (!clipsOn(tr.id).length || trackKind(tr) === clipKind(type)); }   // 메인 영상 줄로는 아무것도 안 들어감 — 메인은 붙어 버리는(빈틈 없이 당겨지는) 줄이라 (2026-12-19 사용자)
function snapPoints(exclude, type) {
  const pts = [0, time];
  for (const c of project.clips) if (!exclude.includes(c.id) && (!type || snapsTo(type, c.type))) { pts.push(c.start, clipEnd(c)); }
  return pts;
}
let snapLineEl = null;
function showSnap(t) {
  if (t == null) { if (snapLineEl) snapLineEl.remove(); snapLineEl = null; return; }
  if (!snapLineEl) { snapLineEl = document.createElement('div'); snapLineEl.className = 'snapline'; tlInner.appendChild(snapLineEl); }
  snapLineEl.style.left = t * pps + 'px';
}
// 끄는 중 마우스가 타임라인 화면 왼쪽·오른쪽 끝(40px)에 닿아 있으면 저절로 넘김 — 끝에 가까울수록 빠르게, 마우스를 안 움직여도 계속
// getX: 마지막 마우스 x · onTick: 넘긴 뒤 다시 계산할 일 · 돌려주는 함수를 부르면 멈춤
// getPos: 마지막 마우스 {x, y} (없으면 null) — 위·아래 끝(눈금 줄 아래 ~ 가로 스크롤바 위)에서는 세로로도 넘김
function edgeAutoScroll(getPos, onTick) {
  const speed = (d) => Math.min(40, d * 0.6 + 4);
  const maxTop = Math.max(0, tlScroll.scrollHeight - tlScroll.clientHeight);   // 세로 끝 = 끌기 시작 때 트랙 맨 아래 (끄는 상자가 자리를 늘려도 그 밑으로는 안 감)
  const timer = setInterval(() => {
    const p = getPos(); if (!p) return;
    const r = tlScroll.getBoundingClientRect(), edge = 40;
    let vx = 0, vy = 0;
    if (p.x > r.right - edge) vx = speed(p.x - (r.right - edge));
    else if (p.x < r.left + edge && tlScroll.scrollLeft > 0) vx = -speed((r.left + edge) - p.x);
    const top = r.top + 26, bottom = r.top + tlScroll.clientHeight;          // 눈금 줄(26px) 아래부터, 가로 스크롤바 위까지
    if (p.y == null) { /* 길이 바꾸기 등: 세로는 안 넘김 */ }
    else if (p.y > bottom - edge && tlScroll.scrollTop < maxTop) vy = Math.min(speed(p.y - (bottom - edge)), maxTop - tlScroll.scrollTop);
    else if (p.y < top + edge && tlScroll.scrollTop > 0) vy = -speed((top + edge) - p.y);
    if (!vx && !vy) return;
    if (vx > 0) { const need = tlScroll.scrollLeft + tlScroll.clientWidth + vx + 200; if (need > tlInner.scrollWidth) tlInner.style.width = need + 'px'; }   // 끝 너머로도 갈 수 있게 자리를 넓힘
    if (vx) tlScroll.scrollLeft += vx;
    if (vy) { tlScroll.scrollTop += vy; tlHeads.scrollTop = tlScroll.scrollTop; }
    onTick();
  }, 30);
  return () => clearInterval(timer);
}
let selAnchor = null;   // Shift 범위 고르기 기준 클립 id (마지막으로 누른 것)
// 클립을 옮기는 동안: 진짜 클립 자리 = 놓일 자리 표시(점선), 마우스엔 떠다니는 복사본이 붙어 부드럽게 따라옴
const dragPh = new Set();
let dragFloat = null;   // { els: [[clone, left0, top0]], minDx }
function startClipDrag(e, c, mode) {
  const anc = selAnchor && clipById(selAnchor);
  if (e.shiftKey && !modKey(e) && anc && anc.track === c.track && anc !== c) {
    // Shift = 같은 줄에서 기준 클립부터 여기까지 전부 (2026-12-18)
    const lo = Math.min(anc.start, c.start), hi = Math.max(anc.start, c.start);
    const range = clipsOn(c.track).filter(x => x.start >= lo - 1e-6 && x.start <= hi + 1e-6 && !isLocked(x)).map(x => x.id);
    selection = [...new Set([...selection, ...range])];
  } else if (e.shiftKey || modKey(e)) {
    selection = selection.includes(c.id) ? selection.filter(i => i !== c.id) : [...selection, c.id];
    selAnchor = c.id;
  } else { if (!selection.includes(c.id)) selection = [c.id]; selAnchor = c.id; }
  renderSel(); renderInspector(); requestDraw();
  if (mode === 'move' && !selection.includes(c.id)) return;   // 눌러서 고르기를 푼 클립은 끌지 않음 (남은 것만 끌려다 오류가 났음)
  const before = snapshot();
  const x0 = e.clientX, y0 = e.clientY, sl0 = tlScroll.scrollLeft, st0 = tlScroll.scrollTop;
  let lastEv = null;
  const moving = mode === 'move' ? selClips() : [c];
  // 분리한 소리는 영상과 따로 움직임 (예전엔 linkId 로 같이 옮겼음 — 2026-12-20 사용자). linkId 는 어느 오디오를 뗐는지 표시로만 남김
  const orig = new Map(moving.map(m => [m.id, { start: m.start, dur: m.dur, in: m.in, sp: m.speed || 1, track: m.track, kfs: m.kfs ? clone(m.kfs) : null }]));
  const stretchCmp = (mode === 'l' || mode === 'r') && c.type === 'compound' && !c.tpl;   // 복합 클립 끝 = 안쪽을 같은 비율로 늘리고 줄임
  const cmpInner0 = stretchCmp ? clone(c.clips) : null;
  const ids = moving.map(m => m.id);
  // 여러 개를 고르고 끝을 끌면 나머지도 같은 만큼 늘리고 줄임 (2026-12-27 사용자). 같은 줄에서 다음 것과 딱 붙은 것은 그대로 — 틈이 생기거나 겹치지 않게
  const mates = mode !== 'l' && mode !== 'r' ? [] : selClips().filter(x => {
    if (x === c || isLocked(x)) return false;
    const row = clipsOn(x.track), at = mode === 'l' ? x.start : clipEnd(x);
    return !row.some(y => y !== x && selection.includes(y.id) && Math.abs((mode === 'l' ? clipEnd(y) : y.start) - at) < frame() / 2);
  }).map(x => ({ x, o: { start: x.start, dur: x.dur, in: x.in, kfs: x.kfs ? clone(x.kfs) : null }, inner: x.type === 'compound' && !x.tpl ? clone(x.clips) : null }));
  const mateFollow = () => {
    const grow = c.dur - orig.get(c.id).dur, left = mode === 'l' && !(rip && ripTr.magnet);   // 자석 메인은 왼끝을 끌어도 오른쪽으로 길어짐 → 나머지도 오른쪽으로
    for (const { x, o, inner } of mates) {
      const s0 = ripList.some(([y]) => y === x) ? x.start : o.start, e0 = s0 + o.dur, row = clipsOn(x.track).filter(y => y !== x), media = x.type === 'video' || x.type === 'audio', sp = x.speed || 1;
      let room;   // 더 늘어날 수 있는 길이: 옆 클립까지, 영상·소리는 원본이 남은 만큼
      if (left) { const prev = row.filter(y => clipEnd(y) <= s0 + 1e-6).pop(); room = Math.min(s0 - (prev ? clipEnd(prev) : 0), media ? (o.in || 0) / sp : Infinity); }
      else { const next = row.find(y => y.start >= e0 - 1e-6); room = Math.min(next ? next.start - e0 : Infinity, inner ? Infinity : maxDur(x) - o.dur); }
      const g = clamp(grow, Math.min(0, frame() - o.dur), Math.max(0, room)), nd = o.dur + g, k = nd / o.dur;
      if (Math.abs(g) > 1e-9 && x.autoFit) x.autoFit = false;
      x.dur = nd; x.start = left ? s0 - g : s0;
      if (inner) {   // 복합 클립 끝 = 안쪽을 같은 비율로
        x.clips = scaleInner(inner, k); if (o.in != null) x.in = o.in * k;
        if (o.kfs) x.kfs = Object.fromEntries(Object.entries(o.kfs).map(([a, l]) => [a, l.map(q => ({ ...q, t: Math.min(nd, q.t * k) }))]));
      } else if (left) { if (o.in != null) x.in = o.in - g * sp; if (o.kfs) x.kfs = mapKfs(o.kfs, t => t + g); }
    }
  };
  // 메인 트랙 컷 양끝 자르기 = 밀어내기 자르기: 앞뒤에 컷이 붙어 있어도 늘리고 줄일 수 있고,
  // 바뀐 길이만큼 뒤쪽 컷을 밀거나 당김. 뒤쪽 자막·소리는 「뒤쪽도 같이 당기기」가 켜져 있으면 같이 (잠긴 줄 빼고)
  const ripTr = trackById(c.track) || {};
  // 메인이 아닌 영상 줄(컷을 메인 말고 「영상」 줄에 깐 프로젝트)도 같음 — 뒤에 빈자리가 있으면 그만큼은 안 밂
  const rip = (mode === 'l' || mode === 'r') && (ripTr.main || c.type === 'video' || c.type === 'image');
  const oEnd0 = c.start + c.dur;
  const ripList = !rip ? [] : [
    ...clipsOn(c.track).filter(x => x !== c && x.start >= oEnd0 - 1e-4),
    ...(rippleOn() ? project.clips.filter(x => x !== c && x.track !== c.track && !(trackById(x.track) || {}).main && !isLocked(x) && x.start >= oEnd0 - 1e-4) : []),
  ].map(x => [x, x.start]);
  // 뒤에 빈자리가 있으면(자석 끔) 먼저 그 빈자리를 채우고, 넘치는 만큼만 밂. 줄일 때도 빈자리가 있었으면 안 당김 — 꽉 붙어 있을 때만 밀고 당김
  const nextMain = rip ? clipsOn(c.track).find(x => x !== c && x.start >= oEnd0 - 1e-4) : null;
  const gapAfter = nextMain ? nextMain.start - oEnd0 : Infinity;
  const applyRip = (raw) => {
    const delta = gapAfter > frame() / 2 ? Math.max(0, raw - gapAfter) : raw;
    for (const [x, s] of ripList) x.start = Math.max(0, s + delta);
  };
  // 화면 있는 클립의 끝을 끄는 동안은 미리보기에 그 끝 프레임을 보여 줌(캡컷·프리미어처럼), 놓으면 재생선은 원래 자리로
  const peek = mode !== 'move' && (c.type === 'video' || c.type === 'image' || c.type === 'compound');
  const time0 = time;
  if (peek && player.playing) player.pause();
  const pts = snapPoints(gapAfter > frame() / 2 ? [...ids, ...mates.map(m => m.x.id)] : [...ids, ...mates.map(m => m.x.id), ...ripList.map(([x]) => x.id)], c.type === 'text' && mode !== 'move' ? null : c.type);   // 꽉 붙어 같이 밀리는 클립 자리에는 안 붙음 (빈자리가 있으면 뒤 컷 시작에 붙음)
  const snapOn = $('#tSnap').checked;
  const rowRects = [...tlRows.children].map(r => r.getBoundingClientRect());
  const rowsTop0 = tlRows.getBoundingClientRect().top;
  const sameRow = mode === 'move' && moving.every(m => m.track === c.track);
  let insAt = null;
  let multi = null;   // 여러 줄 끌기: { d(줄 수), shifting, from(원래 줄 번호) }
  let changed = false;
  const snap = (t) => {
    if (!snapOn || (lastEv && modKey(lastEv))) return [alignT(t), null];   // ⌘ 누르는 동안은 안 붙음 — 재생선 끌기와 같게 (2026-12-24 사용자)
    let best = null, bd = SNAP_PX / pps;
    for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
    return best == null ? [alignT(t), null] : [best, best];
  };
  const mm = (ev) => {
    lastEv = ev;
    const dt = (ev.clientX - x0 + tlScroll.scrollLeft - sl0) / pps;   // 화면이 넘어간 만큼도 더함
    const slop = feelOn() ? 5 : 2;   // 이만큼은 움직여야 끌기
    if (Math.abs(ev.clientX - x0) < slop && Math.abs(ev.clientY - y0) < slop && !changed) return;
    if (!changed && mode === 'move') {
      const ir = tlInner.getBoundingClientRect();
      dragFloat = { els: [], minDx: -Math.min(...moving.map(m => orig.get(m.id).start)) * pps };
      for (const m of moving) {
        const el = tlRows.querySelector(`.clip[data-id="${m.id}"]`); if (!el) continue;
        const r = el.getBoundingClientRect(), cl = el.cloneNode(true);
        cl.classList.add('floating'); cl.classList.remove('ph');
        const l0 = r.left - ir.left, t0 = r.top - ir.top;
        Object.assign(cl.style, { left: l0 + 'px', top: t0 + 'px', width: r.width + 'px', height: r.height + 'px' });
        tlInner.appendChild(cl); dragFloat.els.push([cl, l0, t0]);
      }
      for (const m of moving) { dragPh.add(m.id); const el = tlRows.querySelector(`.clip[data-id="${m.id}"]`); if (el) el.classList.add('ph'); }   // 같은 줄에서만 움직여도 바로 흐린 자리 표시 (줄이 바뀔 때만 다시 그려져서 안 보였음, 2026-12-19)
    }
    changed = true;
    if (mode === 'move') {
      if (dragFloat) {   // 복사본은 붙기 없이 마우스 그대로
        const dx = Math.max(dragFloat.minDx, ev.clientX - x0 + tlScroll.scrollLeft - sl0), dy = ev.clientY - y0 + tlScroll.scrollTop - st0;
        for (const [cl, l0, t0] of dragFloat.els) cl.style.transform = `translate(${dx}px, ${dy}px)`;
      }
      let delta = dt;
      // 맨 앞 클립 기준으로 붙기
      const lead = c, o = orig.get(lead.id);
      let [s1, l1] = snap(o.start + delta), [s2, l2] = snap(o.start + o.dur + delta);
      let line = null;
      if (l1 != null) { delta = s1 - o.start; line = l1; } else if (l2 != null) { delta = s2 - o.start - o.dur; line = l2; } else delta = s1 - o.start;
      const minStart = Math.min(...moving.map(m => orig.get(m.id).start));
      delta = Math.max(delta, -minStart);
      for (const m of moving) m.start = orig.get(m.id).start + delta;
      showSnap(line);
      // 트랙 이동 (끄는 클립이 전부 한 줄에 있을 때) — 줄과 줄 사이·맨 위·맨 아래로 가면 새 줄 자리(파란 막대)
      if (sameRow && rowRects.length) {
        const vy = ev.clientY + (tlScroll.scrollTop - st0);   // 세로로 넘어간 만큼 (줄 위치는 시작 때 잰 값)
        const E = 5, last = rowRects[rowRects.length - 1];
        insAt = null;
        if (Math.abs(vy - y0) < 6) { /* 거의 가로로만 끄는 중: 줄 그대로 (줄 끝을 잡고 끌어도 새 줄이 안 생기게) */ }
        else if (vy < rowRects[0].top + E) insAt = 0;
        else if (vy >= last.bottom - E) insAt = rowRects.length;
        else for (let i = 1; i < rowRects.length; i++) if (Math.abs(vy - rowRects[i].top) < E) { insAt = i; break; }
        if (insAt != null) for (const m of moving) m.track = orig.get(m.id).track;
        else {
          let idx = rowRects.findIndex(r => vy < r.bottom);
          if (idx < 0) idx = rowRects.length - 1;
          const tr2 = project.tracks[clamp(idx, 0, project.tracks.length - 1)];
          const openMain = tr2.main && !tr2.magnet;   // 자석을 끈 메인 줄은 저절로 당겨지지 않으니 영상·이미지·복합 클립을 받음 (2026-12-24 사용자)
          const ok = !tr2.locked && moving.every(m => m.track === tr2.id || fitsTrack(typeOf(m), tr2) || (openMain && ['video', 'image', 'compound'].includes(typeOf(m))));   // 잠긴 줄·다른 종류 줄(글자↔영상 등)로는 안 들어감
          for (const m of moving) m.track = ok ? tr2.id : orig.get(m.id).track;
        }
        // 다른 클립과 겹치면 놓았을 때 실제로 갈 줄(resolveOverlap)을 끄는 동안 미리 보여 줌. 빈 줄이 없으면 새 줄 자리 막대 (2026-12-24 사용자)
        let barAt = insAt;
        if (insAt == null) { const l = nudgeToFit(moving, snapOn && !modKey(ev)); if (l != null) showSnap(l); }
        if (insAt == null) for (const m of moving) {
          const tr = trackById(m.track); if (tr.main && tr.magnet) continue;
          const at = project.tracks.indexOf(tr), to = overlapTrack(m, at);
          if (to) m.track = to.id; else if (to === null) barAt = Math.max(0, at);
        }
        showInsBar(barAt == null ? null : (barAt < rowRects.length ? rowRects[barAt].top : last.bottom) - rowsTop0);
      } else if (rowRects.length) {   // 여러 줄에 걸쳐 고른 클립: 줄 간격 그대로 같이 위·아래로 (새 줄 만들기는 없음, 묶여 따라온 소리는 줄 그대로)
        const vy = ev.clientY + (tlScroll.scrollTop - st0);
        const tIdx = (id) => project.tracks.findIndex(t => t.id === id);
        let idx = rowRects.findIndex(r => vy < r.bottom); if (idx < 0) idx = rowRects.length - 1;
        const sel = new Set(selection);
        const shifting = moving.filter(m => sel.has(m.id));
        const from = shifting.map(m => tIdx(orig.get(m.id).track));
        let d = Math.abs(vy - y0) < 6 ? 0 : idx - tIdx(orig.get(c.id).track);
        d = clamp(d, -Math.min(...from), project.tracks.length - 1 - Math.max(...from));
        const ok = shifting.every((m, i) => { const t = project.tracks[from[i] + d]; return t && !t.locked && (t.main || clipsOn(t.id).every(x => shifting.includes(x) || clipKind(typeOf(x)) === clipKind(typeOf(m)))); });
        shifting.forEach((m, i) => { m.track = ok ? project.tracks[from[i] + d].id : orig.get(m.id).track; });
        multi = ok && d ? { d, shifting, from } : null;
      }
    } else if (mode === 'sl' || mode === 'sr') {
      // 속도 손잡이: 원본 구간(dur×speed)은 그대로 두고 길이에 맞춰 속도를 바꿈
      const o = orig.get(c.id), srcLen = o.dur * (o.sp || 1), oEnd = o.start + o.dur;
      let nd, line;
      if (mode === 'sr') { let ne; [ne, line] = snap(oEnd + dt); nd = ne - o.start; }
      else { let ns; [ns, line] = snap(o.start + dt); nd = oEnd - ns; }
      const main = (trackById(c.track) || {}).main;
      let lo = Math.max(frame(), srcLen / SPEED_MAX), hi = srcLen / SPEED_MIN;
      if (mode === 'sl' && !main) { const prev = clipsOn(c.track).filter(x => x !== c && clipEnd(x) <= o.start + 1e-6).pop(); hi = Math.min(hi, oEnd - (prev ? clipEnd(prev) : 0)); }
      if (mode === 'sr' && !main) { const next = clipsOn(c.track).find(x => x !== c && x.start >= oEnd - 1e-6); if (next) hi = Math.min(hi, next.start - o.start); }
      nd = clamp(nd, lo, Math.max(lo, hi));
      showSnap(Math.abs((mode === 'sr' ? o.start + nd : oEnd - nd) - (line ?? NaN)) < 1e-6 ? line : null);
      if (Math.abs(nd - c.dur) > 1e-6) {
        if (mode === 'sl' && !main) c.start = oEnd - nd;
        changeLenWithRipple(c, () => setSpeed(c, srcLen / nd), true);
      }
      speedTip(ev, c.speed);
    } else if (stretchCmp) {
      if (c.autoFit) c.autoFit = false;
      const o = orig.get(c.id), oEnd = o.start + o.dur;
      let nd, line;
      if (mode === 'r') { let ne; [ne, line] = snap(oEnd + dt); nd = ne - o.start; }
      else { let ns; [ns, line] = snap(o.start + dt); nd = oEnd - ns; }
      let hi = 3600;
      if (!rip) {
        if (mode === 'l') { const prev = clipsOn(c.track).filter(x => x !== c && clipEnd(x) <= o.start + 1e-6).pop(); hi = oEnd - (prev ? clipEnd(prev) : 0); }
        else { const next = clipsOn(c.track).find(x => x !== c && x.start >= oEnd - 1e-6); if (next) hi = next.start - o.start; }
      } else if (mode === 'l' && !ripTr.magnet) hi = oEnd;
      nd = clamp(nd, frame(), Math.max(frame(), hi));
      showSnap(Math.abs((mode === 'r' ? o.start + nd : oEnd - nd) - (line ?? NaN)) < 1e-6 ? line : null);
      const k = nd / o.dur;
      c.clips = scaleInner(cmpInner0, k);
      c.in = (o.in || 0) * k;
      c.dur = nd;
      c.start = mode === 'l' && !(rip && ripTr.magnet) ? oEnd - nd : o.start;
      if (o.kfs) c.kfs = Object.fromEntries(Object.entries(o.kfs).map(([g, l]) => [g, l.map(q => ({ ...q, t: Math.min(nd, q.t * k) }))]));
      if (rip) applyRip(c.start + c.dur - oEnd0);
    } else if (mode === 'l') {
      if (c.autoFit) c.autoFit = false;
      const o = orig.get(c.id);
      let ns = o.start + dt; let line = null;
      if (!(rip && ripTr.magnet)) [ns, line] = snap(ns);   // 자석 메인은 왼끝이 제자리라 붙기 없음
      showSnap(line);
      const sp = c.speed || 1;
      const minS = c.type === 'video' || c.type === 'audio' ? o.start - o.in / sp : -Infinity;
      const prev = clipsOn(c.track).filter(x => x !== c && clipEnd(x) <= o.start + 1e-6).pop();
      const pin = prev ? clipEnd(prev) : 0;
      if (rip) {
        // 메인 트랙: 원본이 남아 있는 만큼 늘어남. 자석이면 왼끝은 그대로 두고 오른쪽으로 길어지며 뒤를 밂,
        // 자석이 꺼져 있으면 앞 빈자리까지는 왼쪽으로 늘고, 앞 컷에 닿으면 그 뒤로는 밀어내기
        ns = clamp(ns, Number.isFinite(minS) ? minS : o.start - 3600, o.start + o.dur - frame());
      } else ns = clamp(ns, Math.max(0, minS, pin), o.start + o.dur - frame());
      const d = ns - o.start;
      c.start = !rip ? ns : ripTr.magnet ? o.start : Math.max(ns, pin);
      c.dur = o.dur - d;
      if (rip) applyRip(c.start + c.dur - oEnd0);
      if (c.in != null) c.in = o.in + d * sp;
      if (o.kfs) c.kfs = mapKfs(o.kfs, t => t - d);
    } else {
      if (c.autoFit) c.autoFit = false;
      const o = orig.get(c.id);
      let ne = o.start + o.dur + dt; let line; [ne, line] = snap(ne); showSnap(line);
      const next = clipsOn(c.track).find(x => x !== c && x.start >= o.start + o.dur - 1e-6);
      const lim = Math.min(o.start + maxDur(c), next && !rip ? next.start : Infinity);
      c.dur = clamp(ne, o.start + frame(), lim) - o.start;
      if (rip) applyRip(c.start + c.dur - oEnd0);   // 메인: 뒤 컷(과 자막·소리)을 바뀐 만큼 밀거나 당김
    }
    if (mates.length) mateFollow();
    if (peek) time = (mode === 'l' || mode === 'sl') ? c.start : clipEnd(c);   // 끝에 대면 T()가 마지막 보이는 프레임을 줌
    renderTimelineFast(); requestDraw();
    if (mode === 'move' && moving.length === 1) {
      const tr = trackById(c.track), el = tlRows.querySelector(`.clip[data-id="${c.id}"]`);
      if (el && tr && tr.main && tr.magnet && insAt == null) {
        const others = clipsOn(tr.id).filter(x => x !== c);
        let i = others.findIndex(x => x.start + x.dur / 2 > c.start); if (i < 0) i = others.length;
        el.style.left = others.slice(0, i).reduce((t, x) => t + x.dur, 0) * pps + 'px';
      }
    }
  };
  const stopAuto = edgeAutoScroll(() => (changed && lastEv ? { x: lastEv.clientX, y: mode === 'move' ? lastEv.clientY : null } : null), () => lastEv && mm(lastEv));
  const mu = () => {
    stopAuto();
    window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu);
    showSnap(null); speedTip(null); showInsBar(null);
    if (peek && changed) time = time0;   // 아래 그리기에서 미리보기도 원래 재생선 자리로
    const from = mode === 'move' && changed ? clipRects() : null;
    dragPh.clear(); if (dragFloat) { for (const [cl] of dragFloat.els) { if (from) from.set(cl.dataset.id, cl.getBoundingClientRect()); cl.remove(); } dragFloat = null; }
    if (mode === 'move' && changed && insAt != null) {   // 새 줄을 만들어 거기로
      const nt = { id: 'tr' + uid(), name: audOnly(c) ? '오디오' : c.type === 'text' ? '글자' : '영상' };
      project.tracks.splice(insAt, 0, nt);
      for (const m of moving) m.track = nt.id;
    }
    if (mode === 'move' && changed && multi) {   // 여러 줄 끌기로 간 줄에 다른 클립이 있으면: 그 줄 위(올릴 때)·아래(내릴 때)에 새 줄을 만들어 블록째 끼움
      const { d, shifting, from } = multi, mv = new Set(moving);
      const hit = shifting.some(m => project.clips.some(x => !mv.has(x) && x.track === m.track && x.start < m.start + m.dur - 1e-6 && m.start < x.start + x.dur - 1e-6));
      if (hit) {
        const rows = [...new Set(from)].sort((a, b) => a - b);
        const srcIds = rows.map(i => project.tracks[i].id);
        const at = d < 0 ? Math.max(0, rows[0] + d) : Math.min(project.tracks.length, rows[rows.length - 1] + d + 1);
        const nts = srcIds.map(id => { const t0 = trackById(id); return { id: 'tr' + uid(), name: t0 ? t0.name : '글자' }; });
        project.tracks.splice(at, 0, ...nts);
        shifting.forEach((m, i) => { m.track = nts[rows.indexOf(from[i])].id; });
      }
    }
    if (!changed) { if (mode === 'move' && !e.shiftKey && !modKey(e)) { selection = [c.id]; renderSel(); renderInspector(); } return; }
    if (mode === 'r') for (const [m, d0] of [[c, orig.get(c.id).dur], ...mates.map(q => [q.x, q.o.dur])]) if (isSfxClip(m) && m.dur < d0 - 1e-3 && !m.fadeOut) m.fadeOut = +Math.min(0.2, m.dur / 2).toFixed(3);   // 효과음 꼬리는 뚝 자르지 않고 0.2초 페이드
    if (mode === 'move') {
      for (const m of moving) {
        const tr = trackById(m.track);
        if (tr.main && m.type !== 'video' && m.type !== 'image' && m.type !== 'compound') { m.track = orig.get(m.id).track; }
        if (tr.main && tr.magnet) {
          // 메인 트랙에서는 끼워 넣기: 놓은 위치 순서대로 재배열
          const others = clipsOn(tr.id).filter(x => x !== m);
          let idx = others.findIndex(x => x.start + x.dur / 2 > m.start);
          if (idx < 0) idx = others.length;
          let t = 0; others.splice(idx, 0, m);
          for (const x of others) { x.start = t; t += x.dur; }
        } else resolveOverlap(m, project.tracks.findIndex(t => t.id === m.track));
      }
    }
    compactMain();
    commit(before); renderTimeline(); if (from) glideClips(from); renderInspector(); requestDraw();
  };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
}
// 끌어서 새 줄을 만들 자리 표시 (y = 줄 영역 맨 위에서부터 px)
let insBarEl = null;
function showInsBar(y) {
  if (y == null) { if (insBarEl) insBarEl.remove(); insBarEl = null; return; }
  if (!insBarEl) { insBarEl = document.createElement('div'); insBarEl.className = 'insbar'; tlInner.appendChild(insBarEl); }
  insBarEl.style.top = (tlRows.offsetTop + y - 1) + 'px';
}
// 속도 손잡이를 끄는 동안 마우스 옆에 「속도 0.66x」
let speedTipEl = null;
function speedTip(ev, sp) {
  if (!ev) { if (speedTipEl) { speedTipEl.remove(); speedTipEl = null; } return; }
  if (!speedTipEl) { speedTipEl = document.createElement('div'); speedTipEl.className = 'speed-tip'; document.body.appendChild(speedTipEl); }
  speedTipEl.textContent = `속도 ${(+sp).toFixed(2)}x`;
  speedTipEl.style.left = ev.clientX + 'px'; speedTipEl.style.top = (ev.clientY - 34) + 'px';
}
// 끄는 중에는 클립 위치만 빠르게 갱신
function renderTimelineFast() {
  for (const row of tlRows.children) {
    const tid = row.dataset.track;
    const cs = visClipsOn(tid), want = cs.map(c => c.id).join();
    if (row.dataset.ids !== want) { row.dataset.ids = want; row.innerHTML = ''; for (const c of cs) row.appendChild(clipEl(c)); continue; }
    [...row.children].forEach((el, i) => {
      const c = cs[i]; if (!c) return; el.style.left = c.start * pps + 'px'; el.style.width = Math.max(4, c.dur * pps) + 'px'; const s = el.querySelector('.sub'); if (s) s.textContent = clipSub(c) + fmt(c.dur);
      // 끄는 중에 길이·시작 자리·속도가 바뀌면 그림·파형을 다시 그림 — 안 하면 옛 그림이 늘어나 보였음
      const cv = el.querySelector('canvas.lane'), lk = c.dur + '|' + (c.in || 0) + '|' + (c.speed || 1) + '|' + pps;
      if (cv && cv.dataset.lk !== lk) { cv.dataset.lk = lk; try { paintLane(cv, c, cv.height); } catch { } }
    });
  }
  transBadges();
}
// 값을 바꾸자마자 타임라인 마름모도 (2026-12-23 사용자): 고른 클립의 키프레임 시각이 바뀌었으면 그 클립 칸만 다시 만듦
const kfSig = (c) => selection.includes(c.id) ? kfTimes(c).join() : '';
const clipElOf = (id) => tlRows.querySelector(`.clip[data-id="${CSS.escape(id)}"]`);
function refreshClipEl(c) { const el = clipElOf(c.id); if (el) el.replaceWith(clipEl(c)); }
function syncKfDots(c) {
  if (!c) return;
  const el = clipElOf(c.id);
  if (el && el.dataset.kfs !== kfSig(c)) el.replaceWith(clipEl(c));
}
// 고른 표시만 바뀔 때: 타임라인 전체 말고 표시가 달라진 클립 칸만 다시 만듦 (2026-12-24 사용자)
function renderSel() {
  for (const el of tlRows.querySelectorAll('.clip')) {
    const c = clipById(el.dataset.id); if (!c) continue;
    if (el.classList.contains('sel') !== selection.includes(c.id) || el.classList.contains('spd') !== speedHandleOn(c) || el.dataset.kfs !== kfSig(c)) el.replaceWith(clipEl(c));
  }
  transBadges();
}
// 클립이 자리를 옮기면 순간이동 대신 옛 자리에서 짧게 미끄러져 옴 (2026-12-24 사용자)
const clipRects = () => new Map([...tlRows.querySelectorAll('.clip')].map(el => [el.dataset.id, el.getBoundingClientRect()]));
function glideClips(from) {
  const vr = tlScroll.getBoundingClientRect();
  for (const el of tlRows.querySelectorAll('.clip')) {
    const a = from.get(el.dataset.id); if (!a) continue;
    const b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 || b.left > vr.right && a.left > vr.right || b.right < vr.left && a.right < vr.left) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)`, zIndex: 5 }, { transform: 'none', zIndex: 5 }], { duration: 130, easing: 'ease-out' });
  }
}
// 재생선이 올라간 키프레임 마름모만 채워 보이기
function markKfDots() {
  const f = frame() / 2, now = T();
  for (const dot of tlRows.querySelectorAll('.clip .kfd')) {
    const c = clipById(dot.parentElement.dataset.id); if (!c) continue;
    dot.classList.toggle('on', Math.abs(now - (c.start + +dot.dataset.t)) < f);
  }
  for (const z of tlRows.querySelectorAll('.volz.kv')) if (!z.classList.contains('drag')) z._now();
}
document.querySelector('.tc').addEventListener('click', () => {
  localStorage.setItem('timeFmt', timeFrames() ? 'sec' : 'frames'); updatePlayheadUI();
  toast(timeFrames() ? '시간을 분:초:프레임으로 보여요 (끝 두 자리 = 프레임)' : '시간을 초로 보여요');
});
function updatePlayheadUI() {
  markKfDots();
  $('#tlPlayhead').style.left = time * pps + 'px';
  $('#timeNow').textContent = fmtClock(time);
  $('#timeTotal').textContent = fmtClock(R.projectDuration(project));
  if (player.playing && player.follow) {
    const x = time * pps, sl = tlScroll.scrollLeft, w = tlScroll.clientWidth;
    if (feelOn() && x >= sl && x <= sl + w) { if (x > sl + w * 0.7) { tlScroll.scrollLeft = sl + (x - w * 0.7 - sl) * 0.1; autoSL = tlScroll.scrollLeft; } }   // 한 화면씩 넘기지 않고 따라 흐름
    else if (x > sl + w - 60 || x < sl) { tlScroll.scrollLeft = x - 80; autoSL = tlScroll.scrollLeft; }
  }
}
// 클립 경계: 테두리 위나 바로 바깥 빈자리(EDGE_OUT px)에서도 길이 조절 — 전에는 안쪽 손잡이에서만 됐음 (2026-12-24 사용자)
// 재생선이 경계에 겹쳐 있어도(자른 직후) 경계가 먼저 — 재생선은 맨 위 손잡이·눈금·다른 줄에서 잡음. 이웃 클립 안쪽은 그 클립 손잡이가 맡음
const EDGE_OUT = 8, EDGE_IN = 4;
function clipEdgeAt(e) {
  const t = e.target, grab = t.classList && t.classList.contains('grab');
  if (!grab && !tlRows.contains(t)) return null;
  if (!grab && t.closest('.kfd, .h, .vol, .volz, .trb')) return null;   // .trb = 컷 경계 한가운데의 전환 표시 — 누르면 전환 고르기가 먼저
  if (grab && document.elementsFromPoint(e.clientX, e.clientY).some(el => el.closest('.trb'))) return null;   // 재생선이 전환 표시에 겹쳐 있으면 길이 조절 대신 재생선 끌기
  const row = [...tlRows.children].find(r => { const b = r.getBoundingClientRect(); return e.clientY >= b.top && e.clientY < b.bottom; });
  if (!row) return null;
  let best = null, bd = Infinity;
  for (const el of row.querySelectorAll('.clip')) {
    const r = el.getBoundingClientRect(); if (e.clientX < r.left - EDGE_OUT || e.clientX > r.right + EDGE_OUT) continue;
    const inside = e.clientX >= r.left && e.clientX < r.right, lim = inside ? Math.min(grab ? 12 : EDGE_IN, r.width / 4) : EDGE_OUT;
    for (const [mode, x] of [['l', r.left], ['r', r.right]]) {
      const d = Math.abs(e.clientX - x) + (inside ? 0 : 0.5);   // 맞붙은 경계에선 마우스가 올라가 있는 쪽 클립
      if (d <= lim + 0.5 && d < bd) { bd = d; best = { el, mode }; }
    }
  }
  const c = best && clipById(best.el.dataset.id);
  return c && !isLocked(c) ? { c, mode: best.mode } : null;
}
tlInner.addEventListener('mousemove', (e) => { if (!e.buttons) tlInner.classList.toggle('edge', !!clipEdgeAt(e)); });
tlInner.addEventListener('mouseleave', () => tlInner.classList.remove('edge'));
tlInner.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const h = clipEdgeAt(e); if (!h) return;
  e.preventDefault(); e.stopPropagation(); startClipDrag(e, h.c, h.mode);
}, true);
// 눈금/빈곳 누르면 재생 위치 이동
// 재생 위치(하얀 선) 끌기 — 눈금 줄·맨 위 손잡이·선 몸통 어디서든.
// 스냅 켜짐이면 컷 시작·끝에 붙음(Ctrl 누르면 안 붙음), 화면 양 끝으로 가면 타임라인이 저절로 넘어감
function rulerScrub(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  if (player.playing) player.pause();          // 직접 눌러 옮기면 재생은 멈춤
  SCRUB.begin();
  const pts = [];
  for (const c of project.clips) pts.push(c.start, clipEnd(c));
  let lastX = e.clientX, lastCtrl = modKey(e);
  const go = () => {
    let t = Math.max(0, (lastX - tlRows.getBoundingClientRect().left) / pps);
    let snapped = null;
    if ($('#tSnap').checked && !lastCtrl) {
      const tol = 8 / pps; let best = tol;
      for (const p of pts) { const d = Math.abs(p - t); if (d < best) { best = d; snapped = p; } }
      if (snapped != null) t = snapped;
    }
    showSnap(snapped); if (Math.abs(t - time) > 1e-6) SCRUB.move(); seek(t);
  };
  go();
  document.body.classList.add('ph-drag');
  // 끝에 대고 있으면 계속 넘어가게 (마우스를 안 움직여도)
  const timer = setInterval(() => {
    const r = tlScroll.getBoundingClientRect(), edge = 40;
    let v = 0;
    if (lastX > r.right - edge) v = Math.min(40, (lastX - (r.right - edge)) * 0.6 + 4);
    else if (lastX < r.left + edge && tlScroll.scrollLeft > 0) v = -Math.min(40, ((r.left + edge) - lastX) * 0.6 + 4);
    if (v) { tlScroll.scrollLeft += v; go(); }
  }, 30);
  const mm = (ev) => { lastX = ev.clientX; lastCtrl = modKey(ev); go(); };
  const mu = () => { clearInterval(timer); SCRUB.end(); showSnap(null); document.body.classList.remove('ph-drag'); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
}
tlRuler.addEventListener('mousedown', rulerScrub);
$('#tlPlayhead .knob').addEventListener('mousedown', (e) => { e.stopPropagation(); rulerScrub(e); });
$('#tlPlayhead .grab').addEventListener('mousedown', (e) => {   // 재생선: 좌우로 끌기. 뒤에 클립이 있으면 그 클립도 같이 골라 둠 (2026-12-20 사용자)
  e.stopPropagation();
  if (e.button === 0) {
    const under = document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest && el.closest('.clip[data-id]')).find(Boolean);
    const c = under && project.clips.find(x => x.id === under.dataset.id);
    if (c && !isLocked(c) && pickKey(e)) { e.preventDefault(); startMarquee(e, () => togglePick(c)); return; }
    if (c && !isLocked(c) && selection.length < 2 && selection[0] !== c.id) {   // 여러 개 골라 둔 건 그대로 (2026-12-24 사용자)
      selection = [c.id]; renderTimeline(); renderInspector(); requestDraw(); }
  }
  rulerScrub(e);
});
// 사각형으로 고르기 — 그냥 끌기 = 새로 고르기 · Shift+끌기 = 더하기
// Ctrl+끌기 = 상자 안을 보고 알아서: 안 골라진 게 하나라도 있으면 더하기, 전부 골라진 것이면 빼기 (끄는 동안 계속 다시 판단)
// onClick: 움직이지 않고 뗐을 때 할 일 (없으면 빈 곳 클릭 동작)
function startMarquee(e, onClick) {
  const x0 = e.clientX, y0 = e.clientY;
  const mode = modKey(e) && !e.shiftKey ? 'auto' : e.shiftKey ? 'add' : 'set';
  const base = mode === 'set' ? [] : [...selection];
  let box = null, lastEv = null;
  const ax0 = x0 - tlInner.getBoundingClientRect().left, ay0 = y0 - tlInner.getBoundingClientRect().top;   // 시작점을 타임라인 안 좌표로 (화면이 넘어가도 그 자리)
  const mm = (ev) => {
    lastEv = ev;
    if (!box && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
    if (!box) { box = document.createElement('div'); box.className = 'marquee'; tlInner.appendChild(box); }
    const ir = tlInner.getBoundingClientRect(), sx = ir.left + ax0, sy = ir.top + ay0;
    const rb = tlRows.getBoundingClientRect(), ey = Math.max(rb.top, Math.min(rb.bottom - 1, ev.clientY));   // 상자는 트랙 위·아래 끝 밖으로 안 늘어남
    const sy2 = Math.max(rb.top, Math.min(rb.bottom - 1, sy));   // 트랙 아래 빈 칸에서 시작했으면 맨 아래 트랙에서 시작한 것으로
    const L = Math.min(sx, ev.clientX), R2 = Math.max(sx, ev.clientX), T = Math.min(sy2, ey), B = Math.max(sy2, ey);
    Object.assign(box.style, { left: (L - ir.left) + 'px', top: (T - ir.top) + 'px', width: (R2 - L) + 'px', height: (B - T) + 'px' });
    const hit = [];
    tlRows.querySelectorAll('.clip').forEach(el => { const r = el.getBoundingClientRect(); if (r.right > L && r.left < R2 && r.bottom > T && r.top < B && !isLocked(clipById(el.dataset.id))) hit.push(el.dataset.id); });
    const sub = mode === 'auto' && hit.length > 0 && hit.every(id => base.includes(id));   // 상자 안이 전부 이미 골라진 것 → 빼기
    box.classList.toggle('sub', sub);
    selection = sub ? base.filter(id => !hit.includes(id)) : [...new Set([...base, ...hit])];
    tlRows.querySelectorAll('.clip').forEach(el => el.classList.toggle('sel', selection.includes(el.dataset.id)));
  };
  const stopAuto = edgeAutoScroll(() => (box && lastEv ? { x: lastEv.clientX, y: lastEv.clientY } : null), () => lastEv && mm(lastEv));
  const mu = () => {
    stopAuto();
    window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu);
    if (box) { box.remove(); renderTimeline(); renderInspector(); requestDraw(); return; }
    if (onClick) { onClick(); return; }
    if (!e.shiftKey && !modKey(e)) { selection = []; renderTimeline(); renderInspector(); requestDraw(); }
    if (player.playing) player.pause();
    seek((x0 - tlRows.getBoundingClientRect().left) / pps);
  };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
}
// 빈 곳: 클릭 = 선택 해제 + 재생 위치 이동 / 끌기 = 사각형 안 클립 고르기
// 트랙 아래 남는 빈 칸(효과음 줄 밑)에서 시작해도 됨
tlInner.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('.clip, #tlRuler, #tlPlayhead')) return;
  startMarquee(e);
});
// 빈 칸 우클릭: 그 줄만 빈틈 메우기 (다른 줄은 그대로)
tlInner.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.clip, #tlRuler, #tlPlayhead')) return;
  e.preventDefault();
  const row = [...tlRows.children].find(r => { const b = r.getBoundingClientRect(); return e.clientY >= b.top && e.clientY < b.bottom; });
  if (!row) return;
  const t = (e.clientX - tlRows.getBoundingClientRect().left) / pps;
  const g = lockedTrack(row.dataset.track) ? null : gapAt(row.dataset.track, t);
  popMenu([
    ['간격 삭제', '', !!g, () => closeGap(row.dataset.track, g.end, g.end - g.start)],
    ['재생선까지 당기기', '', !!(g && time >= g.start - 1e-6 && time < g.end - 1e-6), () => closeGap(row.dataset.track, g.end, g.end - time)],
    '-',
    ['붙여넣기', 'Ctrl+V', !!(clipboard && clipboard.length), pasteClips]
  ], e.clientX, e.clientY);
});
// t가 들어 있는 빈틈 {start, end} — 뒤에 클립이 없으면 null
function gapAt(tid, t) {
  const cs = clipsOn(tid).slice().sort((a, b) => a.start - b.start);
  let s = 0;
  for (const c of cs) {
    if (t < c.start) return c.start - s > 1e-3 ? { start: s, end: c.start } : null;
    s = Math.max(s, clipEnd(c));
  }
  return null;
}
// tid 줄에서 from 이후 클립을 전부 by만큼 앞으로
function closeGap(tid, from, by) {
  if (!(by > 1e-6)) return;
  const b = snapshot();
  for (const c of clipsOn(tid)) if (c.start >= from - 1e-6) c.start = Math.max(0, c.start - by);
  commit(b); renderTimeline(); renderInspector(); requestDraw();
  toast(`이 줄만 ${by.toFixed(2)}초 당겼어요`);
}
function popMenu(items, x, y) {
  const menu = $('#clipMenu');
  menu.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : `<button data-i="${i}" ${it[2] ? '' : 'disabled'}>${it[0]}${it[1] ? `<kbd>${it[1]}</kbd>` : ''}</button>`).join('');
  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  menu.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
  menu.querySelectorAll('button').forEach(b => b.onclick = () => { menu.classList.add('hidden'); items[+b.dataset.i][3](); });
}
let autoSL = 0;   // 재생 중 화면 따라가기가 마지막으로 맞춘 자리 — 사용자가 옮기면 그 재생 동안은 안 따라감
tlScroll.addEventListener('scroll', () => {
  if (player.playing && player.follow && Math.abs(tlScroll.scrollLeft - autoSL) > 1) player.follow = false;
  tlHeads.scrollTop = tlScroll.scrollTop;
  // 옆으로 많이 움직였으면 새로 보이는 클립·눈금을 그림
  const w = tlScroll.clientWidth || 1600, va = tlScroll.scrollLeft / pps, vb = (tlScroll.scrollLeft + w) / pps, pad = w * 0.25 / pps;
  if (!rulerRange || rulerRange[2] !== pps || (va < rulerRange[0] + pad && rulerRange[0] > 0) || vb > rulerRange[1] - pad) { renderRuler(); renderTimelineFast(); }
});
// 휠 확대 — 캡컷과 같은 단계식 (2026-12-18 캡컷 화면 녹화를 프레임마다 재서 맞춤):
//  · 단계 간격은 초당 px 로 일정한 덧셈. 25~62px/초 구간은 2.44씩, 62~155 구간은 6.1씩 — 구간마다 2.5배
//  · 휠 한 칸 = 1단계(WHEEL_STEPS), 여운 없이 바로 바꿈. 세게 굴려도 한 칸에 1단계 그대로
//  · 도는 동안엔 클립 위치·폭만 옮기고(썸네일·파형은 늘려서 보여 줌), 멈추면 한 번만 새로 그림
const wheelZoom = { acc: 0, steps: 0, x: 0, t: 0, cx: -1e9, at: 0, raf: 0, done: 0 };
const WHEEL_STEPS = 1;   // 휠 한 칸에 움직이는 단계 수 (2026-12-19 실제 마우스로 한 칸씩 비교: 캡컷 1.03배 ↔ 3단계 1.25배라 1단계로)
// 단계 표 (캡컷 녹화에서 잰 값): …40.41, 42.85 … 59.87 까지 2.44씩, 그 위로 65.97, 72.07 … 6.1씩.
// 기준 59.87 에서 위·아래 구간마다 간격 2.5배. 표의 칸을 오가므로 키웠다 줄이면 정확히 제자리
const ZOOM_LEVELS = (() => {
  const A = 59.87, up = [], down = [];
  for (let p = A, k = 1; p <= ZMAX * 1.01; ) { const top = A * Math.pow(2.5, k); p += 2.44 * Math.pow(2.5, k); if (p > top + 1e-9) k++; up.push(p); }
  for (let p = A, k = 0; p >= 0.015; ) { down.push(p); const bot = A * Math.pow(2.5, k - 1); p -= 2.44 * Math.pow(2.5, k); if (p < bot - 1e-9) k--; }
  return down.reverse().concat(up);
})();
function zoomLevelStep(p, dir) {
  // 지금 크기에서 가장 가까운 칸 → 한 칸 옆 (표 사이 값이면 그 방향 첫 칸)
  let i = 0; while (i < ZOOM_LEVELS.length - 1 && ZOOM_LEVELS[i + 1] <= p * (1 + 1e-6)) i++;
  const onLevel = Math.abs(ZOOM_LEVELS[i] - p) < p * 1e-6;
  const ni = dir > 0 ? i + 1 : (onLevel ? i - 1 : i);
  return clamp(ZOOM_LEVELS[clamp(ni, 0, ZOOM_LEVELS.length - 1)], zmin(), ZMAX);
}
function applyWheelZoom() {
  wheelZoom.raf = 0;
  if (!wheelZoom.steps) return;
  const dir = Math.sign(wheelZoom.steps); wheelZoom.steps -= dir;
  pps = zoomLevelStep(pps, dir); $('#tZoom').value = ppsToZ(pps);
  const dur = Math.max(R.projectDuration(project), 60);
  tlInner.style.width = (dur + 20) * pps + (tlScroll.clientWidth || 1200) + 'px';
  // 마우스 아래 시각(wheelZoom.t)은 굴리는 동안 고정 — 실제 스크롤 값(0.5px 반올림)에서 다시 재면 오차가 쌓여 조금씩 밀림
  // 가장 축소에 닿거나 끝(영상+20초)까지 한 화면에 다 들어오면, 어디를 보고 있었든 0초를 왼쪽 끝에 붙임 (캡컷처럼).
  // 그 뒤 다시 키울 땐 이 화면에서 마우스 아래 시각을 기준으로
  if (pps <= zmin() * (1 + 1e-6) || (dur + 20) * pps <= tlScroll.clientWidth) { tlScroll.scrollLeft = 0; wheelZoom.t = wheelZoom.x / pps; }
  else {   // 마우스 기준으로 키우되, 영상 끝 오른쪽에 빈 공간이 생기면 끝을 화면 오른쪽에 붙임 (그만큼 왼쪽으로 벌어짐)
    const endX = R.projectDuration(project) * pps + 40;
    tlScroll.scrollLeft = clamp(wheelZoom.t * pps - wheelZoom.x, 0, Math.max(0, endX - tlScroll.clientWidth));
  }
  renderRuler(dur); renderTimelineFast(); updatePlayheadUI();
  if (wheelZoom.steps) { wheelZoom.raf = requestAnimationFrame(applyWheelZoom); return; }
  clearTimeout(wheelZoom.done);
  wheelZoom.done = setTimeout(() => { const sl = tlScroll.scrollLeft; renderTimeline(); tlScroll.scrollLeft = sl; }, 120);
}
tlScroll.addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.metaKey) {   // 맥은 Command+휠 (트랙패드 벌리기는 ctrlKey 로 옴)
    e.preventDefault();
    // 세게 굴려도 빨라지지 않게: 휠 신호 크기(맥은 빨리 굴리면 델타가 커짐)는 안 보고 방향만 봄.
    // 신호 하나 = 3단계(한 프레임에 하나씩). 밀린 단계는 3을 넘지 않게 — 손을 떼면 바로 멈춤
    const dir = -Math.sign(e.deltaY); if (!dir) return;
    if (dir !== Math.sign(wheelZoom.acc)) wheelZoom.acc = 0;
    wheelZoom.acc += Math.abs(e.deltaY) * dir;
    if (Math.abs(wheelZoom.acc) < 4) return;   // 트랙패드처럼 아주 잘게 오면 조금 모아서
    wheelZoom.acc = 0;
    if (dir !== Math.sign(wheelZoom.steps)) wheelZoom.steps = 0;
    wheelZoom.steps = dir * WHEEL_STEPS;
    // 기준 = 마우스 아래 시각. 마우스가 움직였거나 잠깐 쉬었으면 새로 잼
    const ox = tlRows.getBoundingClientRect().left + tlScroll.scrollLeft;   // 0초 자리 (스크롤과 상관없는 화면 좌표)
    const x = e.clientX - ox, now = performance.now();
    if (Math.abs(e.clientX - wheelZoom.cx) > 2 || now - wheelZoom.at > 400) wheelZoom.t = (e.clientX - tlRows.getBoundingClientRect().left) / pps;
    wheelZoom.cx = e.clientX; wheelZoom.at = now; wheelZoom.x = x;
    clearTimeout(wheelZoom.done);
    if (!wheelZoom.raf) wheelZoom.raf = requestAnimationFrame(applyWheelZoom);
  } else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && tlScroll.scrollHeight <= tlScroll.clientHeight + 2) {
    e.preventDefault(); tlScroll.scrollLeft += e.deltaY;
  }
}, { passive: false });
$('#tZoom').addEventListener('input', (e) => {
  // 새 편집 손맛: 재생선(화면 밖이면 화면 가운데)이 제자리에 있고 양옆이 벌어지게
  const w = tlScroll.clientWidth, px = time * pps - tlScroll.scrollLeft, x = px >= 0 && px <= w ? px : w / 2, t = (tlScroll.scrollLeft + x) / pps;
  pps = zToPps(+e.target.value); renderTimeline();
  if (feelOn()) tlScroll.scrollLeft = t * pps - x;
});
$('#tZoom').value = ppsToZ(pps);

// ───────────────────────── 편집 동작 ─────────────────────────
// 「새 편집 손맛(시험)」 — 설정, 기본 꺼짐. 켜야만 아래 동작들이 바뀜 (2026-12-24 사용자: 켜 보고 정하기)
const feelOn = () => localStorage.getItem('feelNew') === '1';
const alignT = (t) => feelOn() ? Math.round(t * fps()) / fps() : t;   // 끌 때 프레임 칸에 맞춤
function splitAt() {
  let targets = selClips().filter(c => time > c.start + 1e-3 && time < clipEnd(c) - 1e-3);
  if (!selection.length) targets = project.clips.filter(c => { const tr = trackById(c.track); return tr && (tr.main || feelOn()) && !tr.locked && time > c.start + 1e-3 && time < clipEnd(c) - 1e-3; });
  if (!targets.length) { toast('재생 위치에 자를 클립이 없어요 (클립을 선택하거나 메인 영상 위에서)'); return; }
  const before = snapshot();
  const newSel = [];
  for (const c of targets) newSel.push(splitClip(c, time).id);
  selection = newSel;
  compactMain();
  commit(before); renderTimeline(); renderInspector(); requestDraw();
}
// ── 자른 컷 합치기: 같은 트랙에서 바로 붙어 있고, 같은 원본이 끊김 없이 이어지는 조각들을 하나로 ──
function mergeClips() {
  const cs = selClips().slice().sort((a, b) => a.start - b.start);
  if (cs.length < 2) { toast('합칠 조각을 두 개 이상 고르세요 (Shift·Ctrl로 여러 개)'); return; }
  if (cs.some(c => c.track !== cs[0].track)) { toast('같은 트랙에 있는 조각만 합칠 수 있어요'); return; }
  const f = 1 / fps(), eq = (a, b, k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null);
  for (let i = 1; i < cs.length; i++) {
    const a = cs[i - 1], b = cs[i];
    if (Math.abs(b.start - clipEnd(a)) > f * 1.5) { toast('조각 사이에 빈틈이나 다른 클립이 있어요 — 바로 붙은 조각만 합칠 수 있어요', 3500); return; }
    if (a.type !== b.type) { toast('종류가 같은 조각만 합칠 수 있어요'); return; }
    if (a.type === 'video' || a.type === 'audio') {
      const sp = a.speed || 1;
      if (a.mediaId !== b.mediaId) { toast('같은 영상(소리)에서 나온 조각만 합칠 수 있어요'); return; }
      if (Math.abs((b.speed || 1) - sp) > 1e-4) { toast('속도가 다른 조각은 합칠 수 없어요 — 속도를 같게 맞춘 뒤 합치세요', 3500); return; }
      if (Math.abs(b.in - (a.in + a.dur * sp)) > f * 1.5 * sp) { toast('원본이 이어지지 않아요 — 한 클립을 자른 조각처럼, 원본이 끊김 없이 이어질 때만 합칠 수 있어요', 4000); return; }
    } else if (a.type === 'image') { if (a.mediaId !== b.mediaId || !(isSticker(a) && isSticker(b) ? eq({ s: { ...a.shape, t0: 0 } }, { s: { ...b.shape, t0: 0 } }, 's') : eq(a, b, 'shape'))) { toast(a.shape || b.shape ? '똑같은 도형 조각만 합칠 수 있어요' : '같은 이미지 조각만 합칠 수 있어요'); return; } }
    else if (a.type === 'text') { if (a.text !== b.text) { toast('글자가 같은 자막 조각만 합칠 수 있어요'); return; } }
    else { toast('이 종류는 합칠 수 없어요'); return; }
  }
  const before = snapshot();
  const a = cs[0];
  let differ = false;
  for (const b of cs.slice(1)) {
    const off = b.start - a.start;
    for (const k of ['x', 'y', 'scale', 'rot', 'opacity', 'volume', 'muted', 'noAudio', 'flipX', 'masks', 'maskOff']) if (!eq(a, b, k)) differ = true;
    // 키프레임은 이어 붙임 (한쪽에만 있으면 다른 쪽은 그 순간 값으로 채움)
    if (a.kfs || b.kfs) {
      const ga = new Set(Object.keys(a.kfs || {})), gb = new Set(Object.keys(b.kfs || {}));
      const merged = {};
      for (const g of new Set([...ga, ...gb])) {
        const la = ga.has(g) ? a.kfs[g] : [{ t: 0, ...curValOf(a, g) }];
        const lb = (gb.has(g) ? b.kfs[g] : [{ t: 0, ...curValOf(b, g) }]).map(k => ({ ...k, t: k.t + off }));
        merged[g] = [...la, ...lb];
      }
      a.kfs = merged;
    }
    a.fadeOut = b.fadeOut || 0;
    a.dur = clipEnd(b) - a.start;
    project.clips = project.clips.filter(x => x !== b); remapTrans(project.clips, { [b.id]: a.id });
  }
  selection = [a.id]; compactMain();
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(differ ? `${cs.length}조각을 합쳤어요 — 위치·크기·소리 설정이 달라서 첫 조각 설정을 따랐어요 (Ctrl+Z로 되돌리기)` : `${cs.length}조각을 하나로 합쳤어요`, differ ? 5000 : 2500);
}
function curValOf(c, g) {   // 키프레임 없는 값의 기본값 (합칠 때 채우기용)
  if (g.startsWith('m:')) { const [, id, f] = g.split(':'), m = { ...R.MASK_DEF, ...(maskById(c, id) || {}) }; return f === 'pos' ? { x: m.x, y: m.y } : f === 'size' ? { w: m.w, h: m.h } : { v: m[f] }; }
  if (g === 'pos') return { x: c.x || 0, y: c.y || 0 };
  if (g === 'range') { const r = c.range && typeof c.range === 'object' ? c.range : {}; return { x: +r.x || 0, y: +r.y || 0, w: r.w == null ? 1 : +r.w, h: r.h == null ? 1 : +r.h }; }
  if (g === 'volume') return { v: c.volume == null ? 1 : c.volume };
  return { v: g === 'scale' ? (c.scale == null ? 1 : c.scale) : g === 'rot' ? (c.rot || 0) : (c.opacity == null ? 1 : c.opacity) };
}
// 클립 하나를 t(타임라인 초)에서 둘로 나눔. 뒤쪽 조각을 돌려줌
function splitClip(c, t) {
  {
    const lt = t - c.start;
    const b = clone(c); b.id = 'c' + uid();
    delete b.trans; remapTrans(project.clips, { [c.id]: b.id });   // 앞쪽 전환은 앞 조각에, 뒤쪽 전환은 뒤 조각에 이어지게
    b.start = t; b.dur = c.dur - lt;
    if (c.autoFit) { c.autoFit = false; b.autoFit = false; }   // 자른 사전 설정은 「영상 끝까지 자동으로」를 끔 — 안 끄면 한 조각을 지워도 남은 조각이 다시 늘어나 덮음
    if (c.in != null) b.in = c.in + lt * (c.speed || 1);
    if (isSticker(c)) b.shape.t0 = +((c.shape.t0 || 0) + lt).toFixed(4);   // 움직이는 그림: 뒤 조각이 처음부터 다시 나오지 않고 이어짐
    if (c.kfs) {
      const bk = {}, ck = {};
      for (const [g, list] of Object.entries(c.kfs)) {
        if (!list.length) continue;
        const ev = R.kfInterp(list, lt, R.kfKeys(g));
        bk[g] = [{ t: 0, ...ev }, ...list.filter(k => k.t > lt + 1e-6).map(k => ({ ...k, t: k.t - lt }))];
        ck[g] = [...list.filter(k => k.t < lt - 1e-6), { t: lt, ...ev }];
      }
      b.kfs = bk; c.kfs = ck;
    }
    if (c.fadeOut) { b.fadeOut = c.fadeOut; c.fadeOut = 0; }
    if (c.fadeIn) b.fadeIn = 0;
    c.dur = lt;
    project.clips.push(b);
    return b;
  }
}
// ── 장면 분할: 화면이 확 바뀌는 곳을 ffmpeg 로 찾아 그 자리마다 나눔 ──
let sceneBusy = false;
// 장면 바뀜 AI(scenenet.js, TransNetV2)를 앱과 같은 실행 파일로 따로 돌림 → 프레임마다 확률. 못 돌리면 null
function sceneNet(file, say) {
  return new Promise((resolve) => {
    const pr = spawn(process.execPath, [path.join(__dirname, 'scenenet.js'), file], { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    let out = '';
    pr.stdout.on('data', (d) => { out += d; const m = [...String(d).matchAll(/^p ([\d.]+)$/gm)].pop(); if (m) say(+m[1]); });
    pr.stderr.resume(); pr.on('error', () => resolve(null));
    pr.on('close', (code) => { try { resolve(code === 0 ? JSON.parse(out.trim().split('\n').pop()) : null); } catch { resolve(null); } });
  });
}
// 두 방법 합치기 (2026-12-28 사용자): 변화량으로 찾은 칸(found)은 AI 도 조금(0.2)은 컷으로 보거나 그 칸만 확 튈 때(앞뒤 0.17초의 6배) 남기고 — 팔 흔들림·손떨림은 이웃 칸도 같이 커서 걸러짐 —
// AI 가 확실하다(0.5 넘음)고 본 칸은 더함. AI 만 쓰면 같은 사람이 비슷한 구도로 이어지는 컷(드라마·먹방)을 많이 놓침. 0.25초 안에 둘이면 AI 확률이 높은 쪽
function mergeScene(found, p, pts, sc, win) {
  const near = (i) => Math.max(...p.slice(Math.max(0, i - 4), i + 3)), w = Math.max(4, Math.round(win * 0.17));
  const sharp = (i) => sc[i] >= 6 * Math.max(...sc.slice(Math.max(0, i - w), i), ...sc.slice(i + 1, i + w + 1));
  const all = found.filter(i => near(i) >= 0.2 || sharp(i)), out = [];
  for (let i = 0; i < p.length; i++) if (p[i] > 0.5) { let m = i; while (i < p.length && p[i] > 0.5) { if (p[i] > p[m]) m = i; i++; } if (m + 1 < pts.length) all.push(m + 1); }   // 확률은 바뀌기 바로 앞 칸에 나옴
  for (const i of all.sort((a, b) => a - b)) {
    const l = out[out.length - 1];
    if (l == null || pts[i] - pts[l] >= 0.25) out.push(i); else if (near(i) > near(l)) out[out.length - 1] = i;
  }
  return out;
}
async function sceneSplit(c) {
  c = c || selClips().find(x => x.type === 'video');
  if (!c || c.type !== 'video') { toast('장면 분할할 영상 클립을 고르세요'); return; }
  if (sceneBusy) { toast('장면을 찾는 중이에요'); return; }
  const m = mediaById(c.mediaId), p = m && resolveMediaPath(m);
  if (!p || !fs.existsSync(p)) { toast('원본 파일을 찾을 수 없어요'); return; }
  const sp = c.speed || 1, len = c.dur * sp;
  sceneBusy = true;
  // 장면 바뀜 찾기 (2026-12-17 바꿈): 고정 기준(장면 점수 0.3)은 같은 방에서 두 사람을 번갈아 비추는 컷(점수 0.19~0.29)을 놓쳐
  // 드라마 9분 실제 컷 167곳 중 103곳만 찾았음 → 「앞 1초 평소 변화량보다 확 튐」 + 번쩍임(2~3칸 뒤 원래 장면으로 돌아옴) 거르기로 167곳, 잘못 자른 곳 0
  // ffmpeg 한 번에 ① 프레임마다 장면 점수(192px, 파일로) ② 64×36 회색 그림(번쩍임 확인용, 최근 5장만 들고 있음)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-'));
  const sc = [], diff = [], back = [], ring = [];
  const G = 64 * 36;
  const md = (a, b) => { let s = 0; for (let k = 0; k < G; k++) s += Math.abs(a[k] - b[k]); return s / G / 255; };
  let pend = Buffer.alloc(0), nFr = 0;
  const onFrame = (f) => {
    ring.push(f); if (ring.length > 5) ring.shift();
    const i = nFr++, L = ring.length - 1;            // ring[L - k] = 프레임 i-k
    if (i >= 1) diff[i] = md(ring[L - 1], f);
    for (let q = 1; q <= 3; q++) {                    // 프레임 c = i-q 의 「바뀌기 전(c-1)과 c+1..c+3 중 가장 닮은 정도」
      const cc = i - q; if (cc < 1 || L < q + 1) continue;
      const v = md(ring[L - q - 1], f); back[cc] = Math.min(back[cc] ?? 1, v);
    }
  };
  const code = await new Promise((resolve) => {
    // -copyts -start_at_zero = 내보내기(ClipDecoder)와 같은 원본 시각 — 그래야 나눈 자리가 내보낸 영상에서도 정확히 장면 첫 칸
    const pr = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-ss', c.in.toFixed(4), '-t', len.toFixed(4), '-copyts', '-start_at_zero', '-i', p, '-an', '-sn', '-dn', '-threads', '0',
      '-filter_complex', "[0:v]split[v][w];[v]scale=192:-2,split[a][b];[a]select='gte(scene,0)',metadata=print:file=scores.txt,nullsink;[b]scale=64:36,format=gray[g];[w]scale=48:27,format=rgb24[n]",
      '-map', '[g]', '-f', 'rawvideo', 'pipe:1', '-map', '[n]', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'net.rgb'], { windowsHide: true, cwd: tmp });
    pr.stdout.on('data', (d) => { pend = Buffer.concat([pend, d]); while (pend.length >= G) { onFrame(pend.subarray(0, G)); pend = pend.subarray(G); } });
    let buf = '';
    pr.stderr.on('data', (d) => {
      buf += d.toString();
      let i; while ((i = buf.search(/[\r\n]/)) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const tm = line.match(/time=(\d+):(\d+):([\d.]+)/);
        if (tm) { const tt = (+tm[1]) * 3600 + (+tm[2]) * 60 + parseFloat(tm[3]); toast(`장면 바뀌는 곳 찾는 중… ${fmt(tt, false)} / ${fmt(len, false)}`, 4000); }
      }
    });
    pr.on('close', resolve); pr.on('error', () => resolve(-1));
  });
  let txt = ''; try { txt = fs.readFileSync(path.join(tmp, 'scores.txt'), 'utf8'); } catch { }
  const net = code === 0 && txt ? await sceneNet(path.join(tmp, 'net.rgb'), (k) => toast(`AI가 장면을 확인하는 중… ${Math.round(k * 100)}%`, 4000)) : null;
  sceneBusy = false;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  if (code !== 0 || !txt) { toast('장면을 찾지 못했어요'); return; }
  const pts = [];
  for (const blk of txt.split(/(?=frame:\s*\d+)/)) {
    const pm = blk.match(/pts_time:([\d.]+)/), sm = blk.match(/lavfi\.scene_score=([\d.]+)/);
    if (pm) { pts.push(+pm[1]); sc.push(sm ? +sm[1] : 0); }
  }
  const n = Math.min(sc.length, nFr), win = Math.max(1, Math.round(m.fps || 30)); let found = [];
  for (let i = 1; i < n; i++) {
    const prev = sc.slice(Math.max(0, i - win), i).sort((a, b) => a - b), base = prev.length ? prev[prev.length >> 1] : 0;
    if (sc[i] < 0.12 || sc[i] < base * 4 + 0.06) continue;
    if (sc[i] < sc[i - 1] || (i + 1 < n && sc[i] < sc[i + 1])) continue;          // 이웃 중 가장 높은 칸만
    if ((back[i] ?? 1) < (diff[i] || 0) * 0.35) continue;                          // 잠깐 바뀌었다 돌아옴 = 번쩍임
    if (found.length && pts[i] - pts[found[found.length - 1]] < 0.25) continue;
    found.push(i);
  }
  if (net) found = mergeScene(found, net, pts, sc, win);
  if (clipById(c.id) !== c) { toast('찾는 동안 클립이 바뀌어서 나누지 않았어요 — 다시 눌러 주세요'); return; }
  // 타임라인 시각으로 바꾸고, 끝자리·너무 붙은 곳은 뺌
  const cuts = [];
  for (const pt of found.map(i => pts[i])) {
    const t = c.start + (pt - c.in) / sp;   // pt = 원본 시각
    if (t < c.start + 0.2 || t > clipEnd(c) - 0.2) continue;
    if (cuts.length && t - cuts[cuts.length - 1] < 0.25) continue;
    cuts.push(+(Math.ceil(t * fps() - 1e-4) / fps()).toFixed(4));   // 타임라인 칸에 맞춤 — 올림이라야 새 조각 첫 칸이 새 장면(원본 23.976fps·타임라인 30fps 처럼 다를 때 반올림이면 옛 장면 한 칸이 끼었음)
  }
  if (!cuts.length) { toast('장면이 바뀌는 곳을 찾지 못했어요'); return; }
  const before = snapshot();
  let cur = c; const pieces = [c.id];
  for (const t of cuts) { if (t > cur.start + 1e-3 && t < clipEnd(cur) - 1e-3) { cur = splitClip(cur, t); pieces.push(cur.id); } }
  selection = pieces; compactMain();
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`장면 ${cuts.length}곳에서 나눴어요 (${pieces.length}조각)`);
}
// 타임라인 마름모를 누르면 그 키프레임을 「잡음」 — Delete 로 그 시각의 키프레임(모든 값·마스크 포함)을 지움
let selKf = null;   // { id: 클립 id, ts: [고른 키프레임 시각(클립 안)], a: Shift 기준 시각 }
function kfGrabbed(id, t) { return !!(selKf && selKf.id === id && selKf.ts.some(q => Math.abs(q - t) < frame() / 2)); }
window.addEventListener('mousedown', (e) => { if (selKf && !e.target.closest('.clip .kfd')) { selKf = null; tlRows.querySelectorAll('.clip .kfd.grab').forEach(d => d.classList.remove('grab')); } }, true);
function deleteGrabbedKf() {
  const c = selKf && clipById(selKf.id); if (!c || !c.kfs) { selKf = null; return false; }
  const f = frame() / 2, before = snapshot(), cnt = selKf.ts.length;
  let n = 0;
  for (const g of Object.keys(c.kfs)) {
    const list = c.kfs[g], hit = list.filter(k => selKf.ts.some(q => Math.abs(k.t - q) < f));
    if (!hit.length) continue;
    const val = curGroupVal(c, g);
    c.kfs[g] = list.filter(k => !hit.includes(k)); n += hit.length;
    if (!c.kfs[g].length) { delete c.kfs[g]; setGroupBase(c, g, val); }
  }
  if (!Object.keys(c.kfs).length) delete c.kfs;
  selKf = null;
  if (!n) return false;
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`키프레임${cnt > 1 ? ' ' + cnt + '개' : ''}를 지웠어요 (Ctrl+Z로 되돌리기)`);
  return true;
}
// ───────────────────────── 화면 전환 (그리기는 render.js 의 TRANS) ─────────────────────────
// 컷 사이 경계에 걸림. 앞 컷·뒤 컷 어느 쪽을 골라도 되고, 재생 위치에서 가까운 쪽 경계에 들어감. 여러 개를 고르면 고른 컷 사이마다
let selTrans = null;   // 타임라인에서 고른 전환 표시 (뒤 컷 id) — 이때 Delete 는 전환만 지움
window.addEventListener('mousedown', (e) => { if (selTrans && !e.target.closest('.trb') && !e.target.closest('#inspector') && !e.target.closest('#tab-trans')) selTrans = null; }, true);
const transOpen = () => !$('#tab-trans').classList.contains('hidden');   // 왼쪽 메뉴 「전환」 탭이 열려 있나
const transOf = (b) => { const a = b && b.trans && R.TRANS[b.trans.type] && R.prevCut(project, b); return a && (!b.trans.with || b.trans.with === a.id) ? b.trans : null; };
function remapTrans(clips, map) { for (const c of clips) if (c.trans && map[c.trans.with]) c.trans = { ...c.trans, with: map[c.trans.with] }; }
// 전환이 들어갈 경계들 — 뒤 컷 목록
function transTargets() {
  const cs = selClips().filter(R.transClip);
  if (!cs.length) {   // 고른 컷이 없으면 재생 위치에서 가장 가까운 경계 (같은 거리면 메인 줄 먼저)
    const far = (b) => Math.abs(time - b.start), main = (b) => (trackById(b.track) || {}).main ? 0 : 1;
    const b = project.clips.filter(c => R.transClip(c) && !isLocked(c) && !(trackById(c.track) || {}).hidden).sort((x, y) => far(x) - far(y) || main(x) - main(y)).find(c => R.prevCut(project, c));
    return b ? [b] : [];
  }
  if (cs.length > 1) return cs.filter(b => cs.includes(R.prevCut(project, b)));
  const c = cs[0], nx = project.clips.find(b => b !== c && R.transClip(b) && !isLocked(b) && R.prevCut(project, b) === c), out = [];
  if (R.prevCut(project, c)) out.push([Math.abs(time - c.start), c]);
  if (nx) out.push([Math.abs(time - nx.start), nx]);
  return out.sort((a, b) => a[0] - b[0]).slice(0, 1).map(x => x[1]);
}
const TRANS_DIRS = [['left', '←', '왼쪽으로'], ['right', '→', '오른쪽으로'], ['up', '↑', '위로'], ['down', '↓', '아래로']];   // 화면이 움직이는 쪽
// 전환마다 마지막으로 맞춘 길이를 이 컴퓨터에 기억 → 다음에 그 전환을 넣을 때 그 길이로 (2026-12-27 사용자)
function transDurs() { try { const o = JSON.parse(localStorage.getItem('transDurs') || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }
const transDur = (type) => { const v = +transDurs()[type]; return v >= 0.1 && v <= 2 ? v : R.TRANS[type].dur; };
function applyTrans(bs, type, dur, dir) {
  const before = snapshot();
  for (const b of bs) {
    const a = R.prevCut(project, b);
    const d = dir || (b.trans && b.trans.dir);   // 슬라이드 ↔ 휩 팬으로 바꿔도 고른 방향 그대로
    if (!type || !a) delete b.trans; else b.trans = { type, dur: dur || transDur(type), with: a.id, ...(R.TRANS[type].dir ? { dir: d || 'left' } : {}) };
  }
  commit(before); renderTimeline(); refreshTransPane(true); requestDraw();
}
let transPrevTimer = null;
function previewTrans(b) {   // 「전환 보기」: 그 경계만 한 번 재생하고 경계로 돌아옴
  clearTimeout(transPrevTimer);
  const p = R.transPairs(project).find(x => x.b === b); if (!p) return;
  const t0 = Math.max(0, p.cut - p.half - 0.4), t1 = Math.min(R.projectDuration(project) - frame(), p.cut + p.half + 0.4);
  seek(t0); player.play();
  transPrevTimer = setTimeout(() => { if (player.playing) { player.pause(); seek(p.cut); } }, (t1 - t0) * 1000 / player.rate);
}
const transKey = (bs) => bs.map(b => b.id + JSON.stringify(transOf(b)) + b.start).join('|') + selection.join();
function transPaneHtml() {
  const bs = transTargets(), multi = selClips().length > 1;
  const none = bs.length ? '' : (!selClips().some(R.transClip) ? '아직 서로 바로 붙은 컷이 없어요.' : multi ? '고른 컷 중에 서로 바로 붙은 컷이 없어요.' : '이 컷 앞뒤에 바로 붙은 컷이 없어요.') + ' 전환은 같은 줄에서 빈틈 없이 붙은 두 컷 사이에 들어가요.';
  const xs = bs.map(transOf), type = none ? null : xs.every(x => (x && x.type) === (xs[0] && xs[0].type)) ? (xs[0] ? xs[0].type : '') : null;
  const nm = (c) => escapeHtml(c.name || (mediaById(c.mediaId) || {}).name || '컷');
  const where = none ? '' : bs.length > 1 ? `고른 컷 사이 <b>${bs.length}곳</b>에 한 번에` : `<span class="tr-c" title="${nm(R.prevCut(project, bs[0]))}">${nm(R.prevCut(project, bs[0]))}</span><b>${fmtClock(bs[0].start)}</b><span class="tr-c" title="${nm(bs[0])}">${nm(bs[0])}</span>`;
  const tile = (k, name) => `<button class="an-tile ${type === k ? 'on' : ''}" data-tr="${k}"><span class="an-box tr-box tr-${k || 'none'}"><i></i><i></i></span><span class="an-nm">${name}</span></button>`;
  const first = xs.find(Boolean), eff = bs.length === 1 && first ? R.transPairs(project).find(p => p.b === bs[0]) : null;
  const dur = first ? +first.dur : 0, cut = eff && eff.half * 2 < dur - 1e-3;
  return `${none ? `<div class="mini" style="margin-top:10px">${none}</div>` : `<div class="tr-where">${where}</div>`}${bs.length === 1 && !multi ? '<div class="mini">재생 위치에서 가까운 쪽 경계예요. 다른 쪽에 넣으려면 재생 위치를 그쪽으로 옮겨요.</div>' : ''}
    <div class="an-grid">${tile('', '없음')}${Object.entries(R.TRANS).map(([k, x]) => tile(k, x.name)).join('')}</div>
    ${type ? `<div class="an-ctl">${R.TRANS[type].dir ? `<div class="prow inline"><div class="pl">방향</div><div class="pc"><div class="seg" style="flex:1">${TRANS_DIRS.map(([k, a, n]) => `<button data-trdir="${k}" title="화면이 ${n} 움직여요" class="${xs.every(x => (x.dir || 'left') === k) ? 'on' : ''}">${a}</button>`).join('')}</div></div></div>` : ''}<div class="prow inline"><div class="pl">길이</div><div class="pc"><input type="range" id="iTrDur" min="0.1" max="2" step="0.1" value="${dur}"><span class="an-v" id="iTrDurV">${dur.toFixed(1)}s</span></div></div>
      ${cut ? `<div class="mini">컷이 짧아서 ${(eff.half * 2).toFixed(1)}초로 걸려요.</div>` : ''}<div class="row-btns"><button id="iTrPlay">전환 보기</button></div></div>` : ''}`;
}
function bindTransPane() {
  const pane = $('#transPane');
  pane.dataset.key = transKey(transTargets());
  pane.querySelectorAll('[data-tr]').forEach(el => el.onclick = () => { const bs = transTargets(); if (bs.length) applyTrans(bs, el.dataset.tr); else toast('전환을 넣을 자리가 없어요. 같은 줄에 컷 두 개를 빈틈 없이 붙여 주세요'); });   // 넣기만 함 — 재생은 사용자가 (2026-12-19)
  pane.querySelectorAll('[data-trdir]').forEach(el => el.onclick = () => { const bs = transTargets().filter(transOf); if (bs.length) applyTrans(bs, bs[0].trans.type, +bs[0].trans.dur, el.dataset.trdir); });
  const d = pane.querySelector('#iTrDur');
  if (d) { d.oninput = () => { pane.querySelector('#iTrDurV').textContent = (+d.value).toFixed(1) + 's'; }; d.onchange = () => { const bs = transTargets().filter(transOf); if (!bs.length) return; const type = bs[0].trans.type; localStorage.setItem('transDurs', JSON.stringify({ ...transDurs(), [type]: +d.value })); applyTrans(bs, type, +d.value); }; }
  const pl = pane.querySelector('#iTrPlay'); if (pl) pl.onclick = () => previewTrans(transTargets()[0]);
  paintRanges(pane);
}
// 재생 위치가 바뀌어 들어갈 경계가 달라지면 칸과 타임라인 표시를 새로
function refreshTransPane(force) {
  const pane = $('#transPane'); if (!transOpen()) return;
  if (!force && pane.dataset.key === transKey(transTargets())) return;
  pane.innerHTML = transPaneHtml(); bindTransPane(); transBadges();
}
// 타임라인: 전환이 걸린 경계에 표시, 전환 탭이 열려 있으면 들어갈 경계도 흐리게 표시
function transBadges() {
  tlRows.querySelectorAll('.trb').forEach(e => e.remove());
  const tg = transOpen() ? transTargets() : [];
  const ps = new Map(R.transPairs(project).map(p => [p.b, p]));
  for (const row of tlRows.children) for (const b of clipsOn(row.dataset.track)) {
    const p = ps.get(b); if (!p && !tg.includes(b)) continue;
    const el = document.createElement('div'); el.className = 'trb' + (p ? '' : ' ghost') + (tg.includes(b) ? ' tgt' : '') + (selTrans === b.id ? ' on' : '');
    el.style.left = b.start * pps + 'px';
    if (p) { el.style.setProperty('--w', p.half * 2 * pps + 'px'); el.title = `${R.TRANS[p.type].name} ${(p.half * 2).toFixed(1)}초 — 눌러서 고치기, Delete 로 지우기`; } else el.title = '전환이 들어갈 자리';
    el.innerHTML = '<i></i>';
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return; e.stopPropagation(); e.preventDefault();
      if (isLocked(b)) return;
      if (player.playing) player.pause();
      selection = [b.id]; selTrans = p ? b.id : null; showLeftTab('trans');
      seek(b.start); renderTimeline(); renderInspector();
    });
    row.appendChild(el);
  }
}
function deleteSel() {
  if (selKf && deleteGrabbedKf()) return;
  if (selTrans && selection.length === 1 && selection[0] === selTrans && (clipById(selTrans) || {}).trans) { applyTrans([clipById(selTrans)], null); selTrans = null; return; }   // 전환 표시를 고른 채 Delete = 컷이 아니라 전환만 지움
  if (!selection.length) return;
  const before = snapshot(), from = clipRects();
  project.clips = project.clips.filter(c => !selection.includes(c.id));
  selection = [];
  compactMain();
  commit(before); renderTimeline(); glideClips(from); renderInspector(); requestDraw();
}
function detachAudio(slowMode) {
  const cs = selClips().filter(c => c.type === 'video');
  if (!cs.length) { toast('영상 클립을 선택해 주세요'); return; }
  const before = snapshot();
  const made = [];
  for (const c of cs) {
    const m = mediaById(c.mediaId);
    if (!m || !m.hasAudio) { toast('소리가 없는 영상이에요'); continue; }
    if (!slowMode && c.noAudio) { toast('이 클립의 소리는 이미 분리돼 있어요'); continue; }
    const wantSpeed = slowMode ? 1 : (c.speed || 1);
    const dupe = project.clips.find(x => x.type === 'audio' && x.mediaId === c.mediaId && Math.abs(x.start - c.start) < 1e-3 && Math.abs((x.in || 0) - (c.in || 0)) < 1e-3 && Math.abs((x.speed || 1) - wantSpeed) < 1e-4);
    if (dupe) { toast(slowMode ? '이 클립엔 원래 속도 소리가 이미 깔려 있어요' : '이 클립의 소리는 이미 추출돼 있어요'); continue; }
    const a = { id: 'c' + uid(), type: 'audio', mediaId: c.mediaId, start: c.start, in: c.in, speed: c.speed || 1, dur: c.dur, volume: c.volume == null ? 1 : c.volume };
    if (c.kfs && c.kfs.volume) a.kfs = { volume: clone(c.kfs.volume) };
    if (slowMode) {
      // 슬로 영상 길이만큼 원래 속도(1배) 소리를 깔기
      a.speed = 1; a.dur = Math.min(c.dur, (m.duration || Infinity) - c.in);
    }
    a.track = freeTrackFor('audio', a.start, a.dur);
    c.linkId = c.linkId || ('L' + uid()); a.linkId = c.linkId;
    project.clips.push(a); made.push(a.id);
    c.noAudio = true; c.muted = false;   // 소리는 떼어 낸 오디오 클립에만 남음
  }
  if (!made.length) return;
  for (const id of new Set(cs.map(c => c.mediaId))) ensureAudioOnly(mediaById(id));
  selection = made;
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(slowMode ? '원래 속도 소리를 깔고 영상 소리는 껐어요' : '소리를 떼어냈어요 (영상 소리는 꺼짐)');
}
// 오디오 복구: 분리했던 영상에 원래 소리를 다시 켬. 떼어 낸 오디오 클립은 그대로 둠 (2026-12-20 사용자 — 예전 「다시 합치기」는 오디오 클립을 지웠음)
function canReattach(cs) { return cs.some(c => c.type === 'video' && c.noAudio); }
function reattachAudio() {
  const vids = selClips().filter(c => c.type === 'video' && c.noAudio);
  if (!vids.length) { toast('소리를 분리한 영상 클립을 선택해 주세요'); return; }
  const before = snapshot();
  for (const v of vids) {
    delete v.noAudio;
    delete v.linkId;   // 떼어 낸 오디오와는 이제 따로
    const m = mediaById(v.mediaId);
    if (!m || !m.hasAudio) toast('이 영상은 원래 소리가 없어요');
  }
  selection = vids.map(v => v.id);
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast('영상 원래 소리를 다시 켰어요 (떼어 낸 오디오는 그대로)');
}
function fitShape(c) {   // 네모는 화면 전체, 나머지는 모양 비율 그대로 화면에 들어가는 가장 큰 크기
  const W = project.width, H = project.height, z = R.shapeSize(c.shape, W), f = Math.min(W / z.w, H / z.h);
  if (c.shape.kind === 'rect') Object.assign(c.shape, { w: 1, h: H / W }); else Object.assign(c.shape, { w: +(z.w * f / W).toFixed(4), h: +(z.h * f / W).toFixed(4) });
  setTf(c, { scale: 1, x: 0, y: 0 });
}
function fitSel(mode) {
  const cs = selClips().filter(c => c.type === 'video' || c.type === 'image');
  if (!cs.length) { toast('영상이나 이미지 클립을 선택해 주세요'); return; }
  const before = snapshot();
  for (const c of cs) {
    if (c.shape) { fitShape(c); continue; }
    const m = mediaById(c.mediaId); if (!m || !m.w) continue;
    const s = mode === 'contain' ? 1 : coverScale(m, c);
    setTf(c, { scale: s, x: 0, y: 0 });
  }
  commit(before); cs.forEach(syncKfDots); renderInspector(); requestDraw();
}
// 메인 트랙 클립 길이가 바뀌면, 그 뒤에 있던 클립(다른 트랙 포함)을 같은 만큼 당기거나 밂
const rippleOn = () => localStorage.getItem('ripple') !== '0';
const stretchSubsOn = () => localStorage.getItem('stretchSubs') !== '0';   // 속도를 바꾸면 컷 안쪽 자막도 같은 비율로
function changeLenWithRipple(c, fn, quiet) {
  const tr = trackById(c.track) || {}, oldEnd = clipEnd(c);
  const later = (tr.main && rippleOn()) ? project.clips.filter(x => x !== c && x.start >= oldEnd - 1e-4 && !(trackById(x.track) || {}).main && !isLocked(x)).map(x => [x, x.start]) : [];
  const laterMain = (tr.main && rippleOn() && !tr.magnet) ? clipsOn(tr.id).filter(x => x !== c && x.start >= oldEnd - 1e-4).map(x => [x, x.start]) : [];
  // 클립 「안쪽」에서 시작하는 자막은 빨라진/느려진 비율대로 시작·길이를 맞춤 (소리 클립은 그대로)
  const c0 = c.start, oldDur = c.dur;
  const inside = (tr.main && stretchSubsOn()) ? project.clips.filter(x => x !== c && x.type === 'text' && !(trackById(x.track) || {}).main && !isLocked(x) && x.start >= c0 - 1e-4 && x.start < oldEnd - 1e-4).map(x => [x, x.start, x.dur]) : [];
  fn();
  const ratio = c.dur / oldDur, delta = clipEnd(c) - oldEnd;
  for (const [x, s0, d0] of inside) {
    const e0 = s0 + d0, ns = c.start + (s0 - c0) * ratio;
    const ne = e0 <= oldEnd + 1e-4 ? c.start + (e0 - c0) * ratio : e0 + delta;   // 클립 밖까지 이어지는 자막은 끝을 뒤 클립과 같이
    x.start = ns; x.dur = Math.max(frame(), ne - ns);
  }
  if (Math.abs(delta) > 1e-6) for (const [x, s0] of [...later, ...laterMain]) x.start = Math.max(0, s0 + delta);
  // 메인 트랙 빈틈 알림
  if (tr.main && !tr.magnet) {
    const cs = clipsOn(tr.id); let gaps = 0;
    for (let i = 1; i < cs.length; i++) if (cs[i].start - clipEnd(cs[i - 1]) > 0.5 / fps()) gaps++;
    if (gaps && !quiet) toast(`메인 트랙에 빈틈이 ${gaps}곳 있어요 (검은 화면)`, 3500);
  }
  return delta;
}
function setSpeed(c, sp) {
  sp = clamp(+sp || 1, 0.1, 10);
  delete c.gsBase; delete c.gsMul;   // 따로 바꾼 배속 = 새 기준 (그룹 배속 칸은 1× 부터)
  const old = c.speed || 1;
  const srcLen = c.dur * old;
  let nd = srcLen / sp;
  const ratio = nd / c.dur;
  c.speed = sp; c.dur = nd;
  if (c.kfs) c.kfs = mapKfs(c.kfs, t => t * ratio);
  if (!trackById(c.track).main) resolveOverlap(c);
  compactMain();
}
// 배속을 바꾸며 뒤에 붙은 컷까지 밀고 당김 — 메인이 아닌 줄용 (메인은 changeLenWithRipple). 뒤에 빈자리가 있으면 거기까지만
function setSpeedPush(c, sp) {
  sp = clamp(+sp || 1, SPEED_MIN, SPEED_MAX);
  if ((trackById(c.track) || {}).main) { changeLenWithRipple(c, () => setSpeed(c, sp)); return; }
  const end0 = clipEnd(c), delta = c.dur * (c.speed || 1) / sp - c.dur;
  const next = clipsOn(c.track).filter(x => x !== c && x.start >= end0 - 1e-4).sort((a, b) => a.start - b.start);
  const steps = []; let end = end0, push = delta;
  for (const x of next) { const gap = x.start - end; if (gap > frame() / 2) push = Math.max(0, push - gap); steps.push([x, x.start, push]); end = clipEnd(x); }
  // 다른 줄의 자막·소리는 그 자리에 있던 컷과 같은 만큼
  const others = !rippleOn() ? [] : project.clips.filter(x => x.track !== c.track && !(trackById(x.track) || {}).main && !isLocked(x) && x.start >= end0 - 1e-4)
    .map(x => { const s = steps.filter(q => q[1] <= x.start + 1e-4).pop(); return [x, x.start, s ? s[2] : 0]; }).filter(q => q[2]);
  const shift = () => { for (const [x, s0, d] of [...steps, ...others]) x.start = Math.max(0, s0 + d); };
  if (delta > 0) shift();
  setSpeed(c, sp);
  if (delta <= 0) shift();
  for (const [x] of others) resolveOverlap(x);
}
// ── 구간 배속 (2026-12-27 사용자): 한 컷에서 고른 구간만 빠르게(느리게), 앞뒤는 원래 속도 그대로. 구간 앞뒤를 저절로 나누고 가운데만 배속 → 뒤를 당겨 붙임 ──
let spRange = null;   // { id, a, b } — a·b = 원본 시각(초)이라 컷을 옮겨도 그대로
const spRangeOf = (c) => spRange && spRange.id === c.id ? spRange : null;
const rangeSp = () => +localStorage.getItem('rangeSp') || 2;
function speedRangeHtml(c) {
  const r = spRangeOf(c) || {}, at = (v) => v == null ? '' : ' ' + fmtClock(c.start + clamp((v - c.in) / (c.speed || 1), 0, c.dur));
  return sec('sprange', '구간 배속', `<div class="row-btns"><button id="iRgA" class="${r.a != null ? 'on' : ''}">여기부터${at(r.a)}</button><button id="iRgB" class="${r.b != null ? 'on' : ''}">여기까지${at(r.b)}</button></div>
    <div class="prow"><div class="pl">구간 속도</div><div class="pc"><div class="nbox"><input class="num" id="iRgSp" value="${rangeSp()}"><span class="u">x</span></div><button id="iRgGo" class="accent" ${r.a != null && r.b != null ? '' : 'disabled'}>적용</button></div></div>
    <div class="mini">재생선을 옮기며 시작과 끝을 찍고 적용하면, 그 구간만 바뀌고 뒤는 원래 속도로 이어져요.</div>`);
}
function markSpeedRange(c, k) {
  const lt = time - c.start;
  if (lt < -1e-3 || lt > c.dur + 1e-3) { toast('재생선을 이 컷 위에 놓고 눌러 주세요'); return; }
  const r = spRangeOf(c) || { id: c.id, a: null, b: null };
  r[k] = c.in + clamp(lt, 0, c.dur) * (c.speed || 1);
  if (r.a != null && r.b != null && r.a > r.b) [r.a, r.b] = [r.b, r.a];   // 거꾸로 찍어도 됨
  spRange = r; renderTimeline(); renderInspector();
}
function applySpeedRange(c, mul) {
  const r = spRangeOf(c), sp0 = c.speed || 1, F = frame();
  if (!r || r.a == null || r.b == null) { toast('먼저 「여기부터」와 「여기까지」를 찍어 주세요'); return; }
  if (isLocked(c)) { toast('잠긴 줄이에요'); return; }
  const la = clamp((r.a - c.in) / sp0, 0, c.dur), lb = clamp((r.b - c.in) / sp0, 0, c.dur);
  if (lb - la < F * 1.5) { toast('구간이 너무 짧아요'); return; }
  const before = snapshot(), t0 = c.start;
  let mid = c;
  if (c.dur - lb > F / 2) splitClip(c, t0 + lb);
  if (la > F / 2) mid = splitClip(c, t0 + la);
  mid.spRange = true;   // 나중에 이 조각의 배속을 고쳐도 뒤 컷이 따라 붙게
  setSpeedPush(mid, sp0 * mul);
  spRange = null; selection = [mid.id];
  compactMain(); commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`고른 구간만 ${+mid.speed.toFixed(2)}x 로 바꿨어요`);
}
// 여러 클립 한 번에 배속 (2026-12-18): 고른 영상·소리 클립의 「지금 배속」에 k를 곱함(0.8배 컷에 1.2 → 0.96배) — 컷마다 원본 구간은 그대로, 길이만 모두 1/k.
// 줄어든(늘어난) 만큼 뒤쪽 클립을 모든 줄에서 당김(밂). 함께 막는 것: 고른 영상에서 떼어 낸 원본 소리(같은 원본·같은 시작)도 같이 배속,
// 컷 경계는 프레임에 맞춤, 걸친 자막은 같은 비율, 템플릿(사전 설정)은 줄어든 만큼 뒤에서 자름, 나레이션 겹침·배속 한계는 알림. 잠긴 줄은 그대로, 실행 취소 한 번
// (2026-12-18 바꿈) 숫자는 「기준 배속 × 숫자」 — 기준 = 그룹 배속을 처음 걸 때의 배속(c.gsBase). 1.2 다음 1.1 은 1.32 가 아니라 1.1, 1 이면 처음 그대로.
// 기준 길이는 저장하지 않고 늘 「지금 원본 구간 ÷ 기준 배속」으로 셈 → 배속 뒤에 끝을 자르거나 늘려도 맞음. 컷 길이는 기준에서 바로 프레임에 맞춰 계산해 오가도 안 어긋남.
// 클립 하나 배속을 따로 바꾸면(setSpeed) 기준이 지워짐 = 그 값이 새 기준.
const gsMul = (c) => c.gsBase ? (c.gsMul || 1) : 1;   // 건 숫자를 그대로 기억 (프레임에 맞추느라 배속이 아주 조금 달라져도 같은 숫자로 보이게)
function speedMany(m) {
  m = +m; if (!(m > 0)) return;
  const F = frame(), total0 = R.projectDuration(project);
  const tpl = (c) => isTemplateClip(c, total0) || (trackById(c.track) || {}).name === '템플릿';
  const contentEnd0 = Math.max(0, ...project.clips.filter(c => !tpl(c)).map(clipEnd));
  let cs = selClips().filter(c => (c.type === 'video' || c.type === 'audio') && !isLocked(c));
  if (!cs.length) { toast('영상이나 소리 클립을 골라 주세요'); return; }
  // 떼어 낸 원본 소리 — 안 고르고 영상만 빨리 하면 입과 말이 어긋남
  const vids = cs.filter(c => c.type === 'video'), picked0 = new Set(cs.map(c => c.id));
  const linked = project.clips.filter(a => a.type === 'audio' && !picked0.has(a.id) && !isLocked(a) && vids.some(v => v.mediaId === a.mediaId && Math.abs(a.start - v.start) < 0.05 && Math.abs((a.in || 0) - (v.in || 0)) < 0.05));
  cs = [...cs, ...linked].sort((a, b) => a.start - b.start);
  const before = snapshot();
  // 기준 맞추기: 컷(영상) 쪽에 걸린 배수(가장 많은 것)를 기준 배수로 — 다른 배수의 클립(예: 처음 고른 나레이션)은 그 배수가 걸려 있던 것으로 봄. 그래야 둘이 같은 방향으로 움직임
  const ref = cs.filter(c => c.type === 'video').length ? cs.filter(c => c.type === 'video') : cs;
  const cnt = new Map(); for (const c of ref) { const q = +gsMul(c).toFixed(3); cnt.set(q, (cnt.get(q) || 0) + 1); }
  const M = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
  let rebased = 0;
  for (const c of cs) { const q = gsMul(c); if (!c.gsBase || Math.abs(q - M) > 1e-3) { if (Math.abs(q - M) > 1e-3) rebased++; c.gsBase = (c.speed || 1) / M; c.gsMul = M; } }
  // 나레이션 등이 고르지 않은 컷에 걸쳐 있으면 그 컷은 그대로라 말 끝이 어긋남 → 알림만
  const baseTr = R.baseVideoTrack(project), pickedIds = new Set(cs.map(c => c.id));
  const straddle = baseTr ? cs.filter(c => c.type === 'audio' && c.track !== baseTr.id && project.clips.some(v => v.track === baseTr.id && !pickedIds.has(v.id) && v.start < clipEnd(c) - 0.02 && clipEnd(v) > c.start + 0.02)).length : 0;
  // 클립마다 새 배속(한계 안)과 새 길이(기준 길이 ÷ 숫자, 프레임에 맞춤). 그 비율로 시간 구간을 늘이고 줄임 — 겹친 클립은 한 구간, 비율은 가장 긴 클립 것
  const nsp = new Map(), ndur = new Map(); let capped = 0;
  for (const c of cs) {
    const want = c.gsBase * m, n = clamp(want, SPEED_MIN, SPEED_MAX); if (Math.abs(n - want) > 1e-6) capped++; nsp.set(c.id, n);
    ndur.set(c.id, Math.max(F, Math.round(c.dur * (c.speed || 1) / n / F) * F));
  }
  // 시간 구간은 컷(맨 아래 영상 줄의 고른 영상)으로만 정함 — 떼어 낸 소리·나레이션은 그 구간을 따라감(두 컷에 걸친 소리가 구간을 합쳐 버리지 않게)
  let segSrc = cs.filter(c => c.type === 'video' && baseTr && c.track === baseTr.id);
  if (!segSrc.length) segSrc = cs.filter(c => c.type === 'video');
  if (!segSrc.length) segSrc = cs;
  const segs = [];
  for (const c of segSrc) {
    const r = ndur.get(c.id) / c.dur, a = c.start, b = clipEnd(c), last = segs[segs.length - 1];
    if (last && a < last.b - 1e-6) { if (b - a > last.len) { last.r = r; last.len = b - a; } last.b = Math.max(last.b, b); }
    else segs.push({ a, b, r, len: b - a });
  }
  const warp = (t) => {   // 옛 시각 → 새 시각
    let shift = 0;
    for (const g of segs) {
      if (t <= g.a + 1e-9) break;
      if (t < g.b) return g.a + shift + (t - g.a) * g.r;
      shift += (g.b - g.a) * (g.r - 1);
    }
    return t + shift;
  };
  const snapF = (t) => Math.round(t / F) * F;
  const picked = new Set(cs.map(c => c.id));
  for (const c of project.clips) {
    if (isLocked(c)) continue;
    const s0 = c.start, e0 = clipEnd(c);
    if (picked.has(c.id)) {
      const src = c.dur * (c.speed || 1);
      c.start = snapF(warp(s0)); const ne = Math.max(c.start + F, snapF(warp(e0)));
      c.dur = ne - c.start; c.speed = +(src / c.dur).toFixed(6);    // 프레임에 맞춘 길이로 배속을 아주 조금 고침
      c.gsMul = m;
      if (c.kfs) { const ratio = c.dur / (e0 - s0); c.kfs = mapKfs(c.kfs, t => t * ratio); }
    } else if (tpl(c)) {
      c.start = warp(s0); if (e0 >= contentEnd0 - 0.05) c._tplEnd = true;   // 끝까지 덮던 템플릿 — 아래에서 새 내용 끝에 맞춰 자름
    } else if (c.type === 'text' && segs.some(g => s0 < g.b - 1e-6 && e0 > g.a + 1e-6)) {
      c.start = warp(s0); c.dur = Math.max(F, warp(e0) - c.start);    // 걸친 자막은 같은 비율로
    } else {
      c.start = Math.max(0, warp(s0));
      if (c.type === 'video' || c.type === 'image') c.start = snapF(c.start);
    }
  }
  compactMain();
  // 템플릿(사전 설정)은 뒤에서 잘라 새 내용 끝(템플릿 뺀 클립 중 가장 늦게 끝나는 것)에 맞춤 — 앞은 그대로.
  // 전엔 「줄어든 만큼」만 잘라서, 원래 내용보다 길게 덮여 있던 꼬리(빈 영상 창)가 그대로 남았음
  const contentEnd1 = Math.max(0, ...project.clips.filter(c => !tpl(c) && !c._tplEnd).map(clipEnd));
  for (const c of project.clips) if (c._tplEnd) {
    delete c._tplEnd; c.dur = Math.max(F, contentEnd1 - c.start);   // 줄면 자르고, 늘면(되돌릴 때) 다시 늘림
    if (c.type === 'compound') { const innerEnd = c.dur + (c.in || 0); for (const x of c.clips) if (x.start < 1e-4 && x.type !== 'audio') x.dur = Math.max(x.dur, innerEnd); c.dur = Math.min(c.dur, R.innerDuration(c) - (c.in || 0)); }
    else if (c.type === 'video' || c.type === 'audio') c.dur = Math.min(c.dur, maxDur(c));
  }
  // 나레이션 겹침 — 나레이션은 빨라지지 않고 자리만 당겨져서 서로 닿을 수 있음
  const narr = project.clips.filter(c => c.type === 'audio' && /나레이션/.test((trackById(c.track) || {}).name || '')).sort((a, b) => a.start - b.start);
  let over = 0; for (let i = 1; i < narr.length; i++) if (narr[i].start < clipEnd(narr[i - 1]) - 0.02) over++;
  const visEnd = Math.max(0, ...project.clips.filter(c => !tpl(c) && (c.type === 'video' || c.type === 'image' || c.type === 'compound')).map(clipEnd));
  const tailOver = contentEnd1 - visEnd;   // 빨라진 영상보다 나레이션·소리가 길게 남음 → 그동안 영상 창이 빔
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  const d = R.projectDuration(project) - total0;
  const extra = [tailOver > 0.05 ? `⚠ 마지막 컷 뒤로 소리·자막이 ${tailOver.toFixed(2)}초 남음(템플릿은 거기까지)` : '', linked.length ? `떼어 낸 소리 ${linked.length}개도 같이` : '', rebased ? `${rebased}개는 기준을 컷에 맞춤` : '', capped ? `${capped}개는 배속 한계(${SPEED_MIN}~${SPEED_MAX})에 걸림` : '', over ? `⚠ 나레이션 ${over}곳 겹침` : '', straddle ? `⚠ 나레이션 ${straddle}개가 고르지 않은 컷에 걸쳐 있어 말 끝이 어긋날 수 있음(그 컷도 같이 고르면 맞음)` : ''].filter(Boolean).join(' · ');
  toast(`${cs.length}개 클립 배속 기준×${+m.toFixed(3)} · 전체 ${Math.abs(d).toFixed(2)}초 ${d <= 0 ? '짧아짐' : '길어짐'}${extra ? ' · ' + extra : ''}`, extra ? 6000 : 3000);
  return { n: cs.length, linked: linked.length, capped, over, rebased, straddle, delta: d };
}
// ── 전체 배속 바꾸기 (2026-12-19): 쇼츠 빌드가 다 만든 뒤 건 전체 배속(root.x_speedup, 예 1.2)을 다른 값(1·1.1 …)으로.
// 클립 배속 = 전체 배속 × 컷편집 배속 → 모든 클립을 한 번에: 시각 ×(S1/S2), 배속 ×(S2/S1). 컷편집에서 건 배속(손으로 바꾼 것 포함)은 그 몫으로 남음.
// 한꺼번에 계산해 넣어 겹침·줄 밀림이 없고, 템플릿(복합) 안쪽까지 같이 늘이고 줄임. 영상·글자 경계는 원래 시각에서 바로 프레임에 맞추고
// 배속은 「원본 구간 ÷ 새 길이」(컷마다 ±1% 흔들림 없음). 소리는 프레임에 안 맞춤(빌드와 같음). 메인 줄 연동·뒤 클립 당기기는 안 거침. 실행 취소 한 번
const globalSpeedNow = () => +(root && root.x_speedup) || 1;
function applyGlobalSpeed(S2) {
  S2 = +S2; const S1 = globalSpeedNow();
  if (!(S2 >= 0.25 && S2 <= 4)) throw new Error('전체 배속은 0.25~4 사이로 주세요');
  if (Math.abs(S2 - S1) < 1e-9) return { from: S1, to: S2, n: 0, capped: 0 };
  const k = S1 / S2, F = frame(), snapF = (t) => Math.round(t / F) * F;
  let n = 0, capped = 0;
  const one = (c) => {
    const s0 = c.start, e0 = c.start + c.dur, src = c.dur * (c.speed || 1);
    if (c.type === 'audio') { c.start = s0 * k; c.dur = c.dur * k; }
    else { c.start = snapF(s0 * k); c.dur = Math.max(F, snapF(e0 * k) - c.start); }
    const r = c.dur / (e0 - s0);
    if (c.type === 'video' || c.type === 'audio') {
      c.speed = +(src / c.dur).toFixed(6);
      if (c.speed < SPEED_MIN - 1e-9 || c.speed > SPEED_MAX + 1e-9) capped++;
      if (c.gsBase) c.gsBase = +(c.gsBase / k).toFixed(6);   // 그룹 배속 기준도 같은 비율 — 그룹 배속 숫자는 그대로
    }
    if (c.kfs) {   // 글자의 등장 효과(크기·흔들림)는 길이 그대로, 움직임(위치)만 같이 — 빌드와 같음
      if (c.type === 'text') { if (c.kfs.pos) c.kfs = { ...c.kfs, pos: c.kfs.pos.map(q => ({ ...q, t: q.t * r })) }; }
      else c.kfs = mapKfs(c.kfs, t => t * r);
    }
    if (c.type === 'compound') { if (c.in) c.in = c.in * k; for (const x of c.clips || []) one(x); }
    n++;
  };
  for (const c of root.clips) one(c);
  for (const nt of root.notes || []) nt.t = +(nt.t * k).toFixed(3);   // 메모 자리도 같이
  if (Math.abs(S2 - 1) < 1e-9) delete root.x_speedup; else root.x_speedup = +S2.toFixed(4);
  return { from: S1, to: S2, n, capped };
}
function globalSpeed(S2) {
  if (scopePath.length) { toast('복합 클립 안에서 나와서 바꿔 주세요'); return; }
  const before = snapshot(), total0 = R.projectDuration(root);
  let r; try { r = applyGlobalSpeed(S2); } catch (e) { toast(e.message); return; }
  if (!r.n) { toast(`이미 전체 ${r.to}배예요`); return; }
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  const t1 = R.projectDuration(root);
  toast(`전체 배속 ${r.from}× → ${r.to}× · ${total0.toFixed(2)}초 → ${t1.toFixed(2)}초 (컷편집 배속은 그대로)${r.capped ? ` · ⚠ ${r.capped}개는 배속 한계(${SPEED_MIN}~${SPEED_MAX}) 밖` : ''}`, 4500);
  return r;
}
function globalSpeedDialog() {
  if (!root) return;
  const S1 = globalSpeedNow();
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="modal-box"><h2>전체 배속 바꾸기</h2>
    <div class="mini">지금 전체 <b>${S1}×</b> · 길이 ${R.projectDuration(root).toFixed(2)}초. 컷편집에서 건 배속은 그대로 두고 전체 배속만 바꿔요 (Ctrl+Z 한 번에 되돌아감)</div>
    <div class="row" style="margin:12px 0 4px;gap:6px;display:flex;align-items:center">
      ${[1, 1.1, 1.2].map(v => `<button class="gsChip${Math.abs(v - S1) < 1e-9 ? ' accent' : ''}" data-v="${v}">${v}×</button>`).join('')}
      <input id="gsNum" type="number" step="0.05" min="0.25" max="4" value="${S1}" style="width:72px;margin-left:8px"> ×
    </div>
    <div class="btns"><button class="c">취소</button><button class="accent o">바꾸기</button></div></div>`;
  document.body.appendChild(m);
  const close = () => m.remove(), num = m.querySelector('#gsNum');
  m.querySelector('.c').onclick = close;
  m.addEventListener('mousedown', (e) => { if (e.target === m) close(); });
  m.querySelectorAll('.gsChip').forEach(b => b.onclick = () => { num.value = b.dataset.v; m.querySelectorAll('.gsChip').forEach(x => x.classList.toggle('accent', x === b)); });
  num.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') m.querySelector('.o').click(); if (e.key === 'Escape') close(); });
  m.querySelector('.o').onclick = () => { const v = parseFloat(num.value); if (!(v > 0)) return; close(); globalSpeed(v); };
  num.focus(); num.select();
}
function matchLength() {
  const cs = selClips();
  const v = cs.find(c => c.type === 'video'), a = cs.find(c => c.type === 'audio' || c.type === 'text');
  if (!v || !a) { toast('영상 클립 하나와 오디오(나레이션) 클립 하나를 Shift로 함께 선택해 주세요', 3500); return; }
  const before = snapshot();
  const srcLen = v.dur * (v.speed || 1);
  // 나레이션이 클립 안에서 시작하면 클립 끝을 나레이션 끝에 맞춤 (아니면 길이를 같게)
  const target = (a.start > v.start + 1e-3 && a.start < clipEnd(v)) ? clipEnd(a) - v.start : a.dur;
  changeLenWithRipple(v, () => setSpeed(v, srcLen / target));
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`영상 속도를 ×${v.speed.toFixed(3)} 로 맞췄어요`);
}
// ── 특성 복사·붙여넣기: 클립 하나의 꾸밈(위치·마스크·글자 모양 등)만 다른 클립들에 옮김 — 내용·길이·속도는 그대로 ──
const ATTR_GROUPS = [
  { id: 'pos', name: '위치·크기·회전·뒤집기', keys: ['x', 'y', 'scale', 'scaleY', 'rot', 'flipX'], types: ['video', 'image', 'text', 'compound'] },
  { id: 'opacity', name: '투명도', keys: ['opacity'], types: ['video', 'image', 'text', 'compound'] },
  { id: 'mask', name: '마스크', keys: ['masks', 'mask', 'maskOff'], types: ['video', 'image', 'compound'] },
  { id: 'adj', name: '조정 (밝기·색)', keys: ['adj'], types: ['video', 'image', 'compound'] },
  { id: 'crop', name: '자르기', keys: ['crop'], types: ['video', 'image'] },
  { id: 'bgblur', name: '배경 흐림 채우기', keys: ['bgBlur'], types: ['video', 'image'] },
  { id: 'text', name: '글자 모양 (글꼴·색·테두리·그림자·간격·정렬)', keys: ['font', 'size', 'color', 'italic', 'bold', 'underline', 'letterSpacing', 'lineSpacing', 'maxWidth', 'align', 'stroke', 'shadow', 'bg', 'glow', 'tone2', 'special', 'fitWidth', 'noFit'], types: ['text'] },
  { id: 'anim', name: '애니메이션·글자 효과', keys: ['anim', 'fx', 'vfx'], types: ['text'] },
  { id: 'kfs', name: '키프레임', keys: ['kfs'], types: ['video', 'image', 'text', 'compound', 'audio'] },
  { id: 'audio', name: '음량·음소거·페이드', keys: ['volume', 'muted', 'fadeIn', 'fadeOut'], types: ['video', 'audio', 'compound'] }
];
let attrClip = null;
const attrPick = () => { const d = { pos: true, opacity: true, mask: true, adj: true, crop: true, bgblur: true, text: true, anim: true, kfs: false, audio: true }; try { return { ...d, ...JSON.parse(localStorage.getItem('attrPick') || '{}') }; } catch { return d; } };
function copyAttrs() {
  const cs = selClips(); if (cs.length !== 1) { toast('특성 복사는 클립 하나를 골라야 해요'); return; }
  attrClip = clone(cs[0]); toast('특성 복사 — 다른 클립을 고르고 Ctrl+Alt+V', 2000);
}
// 붙일 수 있는 묶음: 복사한 클립과 고른 클립 중 하나라도 같이 가진 것
const attrGroupsFor = (cs) => attrClip ? ATTR_GROUPS.filter(g => g.types.includes(attrClip.type) && cs.some(c => g.types.includes(c.type))) : [];
function pasteAttrs(pick) {
  if (!attrClip) { toast('먼저 클립 하나에서 특성 복사 (Ctrl+Alt+C)'); return; }
  const cs = selClips().filter(c => !isLocked(c) && c.id !== attrClip.id); if (!cs.length) { toast('특성을 붙일 클립을 골라 주세요'); return; }
  pick = pick || attrPick();
  const gs = attrGroupsFor(cs).filter(g => pick[g.id]); if (!gs.length) { toast('붙일 특성이 없어요 — Ctrl+Alt+Shift+V 로 골라 주세요'); return; }
  const before = snapshot(); let n = 0;
  for (const c of cs) {
    let did = false;
    for (const g of gs) {
      if (!g.types.includes(c.type)) continue;
      if (g.id === 'kfs') {   // 클립 시작 기준 — 붙일 클립 끝을 넘는 건 버림
        const k = attrClip.kfs ? clone(attrClip.kfs) : null;
        if (k) for (const p of Object.keys(k)) { if (Array.isArray(k[p])) { k[p] = k[p].filter(x => !(x.t > c.dur + 1e-6)); if (!k[p].length) delete k[p]; } }
        if (k && Object.keys(k).length) c.kfs = k; else delete c.kfs;
      } else for (const key of g.keys) { if (attrClip[key] === undefined) delete c[key]; else c[key] = clone(attrClip[key]); }
      did = true;
    }
    if (did) n++;
  }
  if (!n) { toast('붙일 수 있는 특성이 없어요'); return; }
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`클립 ${n}개에 특성 붙여넣기 (${gs.map(g => g.name.split(' (')[0]).join(', ')})`, 2500);
}
function pasteAttrsDialog() {
  if (!attrClip) { toast('먼저 클립 하나에서 특성 복사 (Ctrl+Alt+C)'); return; }
  const cs = selClips().filter(c => !isLocked(c) && c.id !== attrClip.id); if (!cs.length) { toast('특성을 붙일 클립을 골라 주세요'); return; }
  const gs = attrGroupsFor(cs), pick = attrPick();
  if (!gs.length) { toast('이 클립에는 붙일 수 있는 특성이 없어요'); return; }
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="modal-box"><h2>특성 붙여넣기 — 클립 ${cs.length}개</h2>
    ${gs.map(g => `<label class="attr-row"><input type="checkbox" data-g="${g.id}" ${pick[g.id] ? 'checked' : ''}> ${g.name}</label>`).join('')}
    <div class="mini" style="margin-top:8px">고른 대로 기억해서 다음 Ctrl+Alt+V 는 창 없이 바로 붙여요.</div>
    <div class="btns"><button class="c">취소</button><button class="accent o">붙여넣기</button></div></div>`;
  document.body.appendChild(m);
  const close = () => m.remove();
  m.querySelector('.c').onclick = close;
  m.addEventListener('mousedown', (e) => { if (e.target === m) close(); });
  m.querySelector('.o').onclick = () => {
    const p = attrPick(); m.querySelectorAll('[data-g]').forEach(x => { p[x.dataset.g] = x.checked; });
    localStorage.setItem('attrPick', JSON.stringify(p)); close(); pasteAttrs(p);
  };
}
function copySel() { if (selection.length) { clipboard = clone(selClips()); toast(selection.length + '개 복사'); } }
function pasteClips() {
  if (!clipboard || !clipboard.length) return;
  const before = snapshot();
  const t0 = Math.min(...clipboard.map(c => c.start));
  const made = [], ids = {};
  for (const src of clipboard) {
    const c = clone(src); c.id = ids[src.id] = 'c' + uid(); c.start = time + (src.start - t0);
    if (!trackById(c.track)) c.track = freeTrackFor(c.type, c.start, c.dur);
    if (trackById(c.track).main) c.track = freeTrackFor(c.type, c.start, c.dur);
    project.clips.push(c); resolveOverlap(c); made.push(c.id);
  }
  remapTrans(project.clips.filter(c => made.includes(c.id)), ids);
  selection = made; compactMain();
  commit(before); renderTimeline(); renderInspector(); requestDraw();
}

// ───────────────────────── 복합 클립 ─────────────────────────
// root = 저장되는 전체 프로젝트, project = 지금 편집 중인 범위(맨 바깥 또는 복합 클립 안)
// 규칙(2026-12-14 사용자): 사전 설정(템플릿) 트랙은 언제나 맨 위 — 자막 트랙들보다 위. 열기·새로 만들기·가져오기·명령줄 내보내기 모두.
// 템플릿 = tpl 표시가 있거나, 이름이 「사전 설정·템플릿」이거나, 영상 처음부터 거의 끝까지 덮는 복합 클립
function isTemplateClip(c, total) {
  if (c.type !== 'compound') return false;
  if (c.tpl || /사전 설정|템플릿|preset/i.test(c.name || '')) return true;
  return total > 0 && c.start < 0.5 && c.start + c.dur >= total * 0.9;
}
function templatesOnTop(p) {
  if (!p || !Array.isArray(p.tracks) || !Array.isArray(p.clips)) return false;
  const total = R.projectDuration(p);
  const tplIds = new Set(p.tracks.filter(t => { const cs = p.clips.filter(c => c.track === t.id); return cs.length && cs.every(c => isTemplateClip(c, total)) || t.name === '템플릿' && cs.length; }).map(t => t.id));
  if (!tplIds.size) return false;
  const order = [...p.tracks.filter(t => tplIds.has(t.id)), ...p.tracks.filter(t => !tplIds.has(t.id))];
  if (order.every((t, i) => t === p.tracks[i])) return false;
  p.tracks = order; return true;
}
// tplTop: 새로 만들거나 가져올 때만 템플릿 줄을 맨 위로 — 저장된 프로젝트를 열 땐 사용자가 둔 줄 순서 그대로
function setRoot(p, tplTop) { if (tplTop) { try { templatesOnTop(p); } catch (e) { console.warn(e); } } root = p; scopePath = []; project = root; updateScopeBar(); }
function scopeChain() {
  const chain = []; let obj = root;
  for (const id of scopePath) {
    const c = obj.clips.find(x => x.id === id && x.type === 'compound');
    if (!c) return null;
    chain.push(c); obj = c;
  }
  return chain;
}
function makeScope(comp) {
  return {
    comp,
    get version() { return root.version; }, get name() { return root.name; }, set name(v) { root.name = v; },
    get width() { return root.width; }, get height() { return root.height; }, get fps() { return root.fps; },
    get media() { return root.media; }, set media(v) { root.media = v; },
    get tracks() { return comp.tracks; }, set tracks(v) { comp.tracks = v; },
    get clips() { return comp.clips; }, set clips(v) { comp.clips = v; }
  };
}
function applyScope() {
  const chain = scopeChain();
  if (!chain) scopePath = [];
  project = chain && chain.length ? makeScope(chain[chain.length - 1]) : root;
  updateScopeBar();
}
function updateScopeBar() {
  const bar = $('#scopeBar'); if (!bar) return;
  const chain = root ? scopeChain() : null;
  bar.classList.toggle('hidden', !(chain && chain.length) || !!presetEdit);   // 사전 설정 수정 중엔 막대 없음 — 마우스 뒤로가기로 나가며 저장할지 물어봄 (2026-12-19 사용자)
  if (chain && chain.length) $('#scopeName').textContent = (presetEdit ? '사전 설정 수정: ' : '') + chain.map(c => c.name).join(' › ');
  let sv = $('#presetSave');
  if (!sv) { sv = document.createElement('button'); sv.id = 'presetSave'; sv.className = 'accent'; sv.textContent = '수정 저장'; sv.title = '고친 내용을 사전 설정에 저장하고 나가기'; sv.onclick = () => finishPresetEdit(true); bar.appendChild(sv); }
  sv.classList.toggle('hidden', !presetEdit);
}
function compoundCount() {
  let n = 0;
  const walk = (cs) => { for (const c of cs) if (c.type === 'compound') { n++; walk(c.clips); } };
  walk(root.clips); return n;
}
// 들어갈 때 바깥 타임라인 화면(스크롤·확대)을 기억했다가 나올 때 되돌림 — 나와서 편집하던 복합 클립을 다시 찾지 않게
const scopeView = new Map();
function enterCompound(c) {
  if (!c || c.type !== 'compound') return;
  player.pause(); player.resetAll();
  const in0 = c.in || 0;
  // 재생 위치가 클립 위면 그 자리, 아니면 클립의 보이는 첫 프레임
  const t = clamp(T() - c.start + in0, in0, Math.max(in0, Math.min(R.innerDuration(c), in0 + c.dur - 1e-3)));
  scopeView.set(c.id, { sl: tlScroll.scrollLeft, pps });
  scopePath.push(c.id); applyScope();
  selection = []; time = t;
  renderTimeline(); renderInspector(); requestDraw(); updatePlayheadUI();
  // 안쪽을 바깥에서 클립이 있던 자리에 그대로 겹쳐 보이게 (안쪽 0초 = 바깥 c.start - in)
  tlScroll.scrollLeft = Math.max(0, scopeView.get(c.id).sl - (c.start - in0) * pps);
}
function exitCompound() {
  if (!scopePath.length) return;
  if (presetEdit && scopePath.length === 1) { leavePresetEdit(); return; }   // 사전 설정 수정 중 나가기 → 바뀌었으면 저장할지 물어봄
  player.pause(); player.resetAll();
  const comp = project.comp, before = snapshot();
  const t = time;
  scopePath.pop(); applyScope();
  // 안쪽이 짧아져서 지금 길이만큼 내용이 없을 때만 줄임 (들어갔다 나오기만 해서 길이가 바뀌면 안 됨 — 가져온 템플릿은 안쪽이 더 긺)
  const avail = Math.max(frame(), R.innerDuration(comp) - (comp.in || 0));
  const len = Math.min(comp.dur, avail);
  if (Math.abs(len - comp.dur) > 1e-6) { comp.dur = len; if (!(trackById(comp.track) || {}).main) resolveOverlap(comp); compactMain(); commit(before); }
  selection = [comp.id];
  time = clamp(comp.start + t - (comp.in || 0), comp.start, comp.start + comp.dur - 1e-3);
  renderTimeline(); renderInspector(); requestDraw(); updatePlayheadUI();
  const v = scopeView.get(comp.id); scopeView.delete(comp.id);
  if (v) tlScroll.scrollLeft = v.sl * pps / v.pps;
  else tlScroll.scrollLeft = Math.max(0, comp.start * pps - tlScroll.clientWidth / 3);
  // 되돌린 화면 밖에 재생 위치가 있으면 보이게
  const x = time * pps;
  if (x < tlScroll.scrollLeft || x > tlScroll.scrollLeft + tlScroll.clientWidth - 20) tlScroll.scrollLeft = Math.max(0, x - tlScroll.clientWidth / 3);
}
function exitAllCompounds() { if (presetEdit) { finishPresetEdit(false); return; } while (scopePath.length) exitCompound(); }   // 사전 설정 수정 중이면 그냥 끝냄 — 안 그러면 저장할지 묻는 동안 끝없이 돌아 멈춤
// ── 사전 설정 수정 (2026-12-19 사용자) ──
// 「나의 사전 설정」 카드를 더블클릭 → 잠깐 타임라인에 깔고 복합 클립처럼 안으로 들어감 → 「수정 저장」 누르면 사전 설정에 덮어씀.
// 저장하든 그냥 나오든 프로젝트는 들어가기 전 그대로 되돌림 (되돌리기 기록도 안 남김)
// 버튼 여러 개 고르는 창 → 누른 번호 (Esc·바깥 = -1)
function choose2(title, msg, buttons) {
  return new Promise((resolve) => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="modal-box"><h2>${title}</h2>${msg ? `<p class="dim" style="margin:6px 0 14px">${msg}</p>` : ''}<div class="btns">${buttons.map((b, i) => `<button data-i="${i}" class="${i === 0 ? 'accent' : ''}">${b}</button>`).join('')}</div></div>`;
    document.body.appendChild(m);
    const done = (v) => { m.remove(); window.removeEventListener('keydown', kd, true); resolve(v); };
    const kd = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); done(-1); } else if (e.key === 'Enter') { e.stopImmediatePropagation(); done(0); } };
    window.addEventListener('keydown', kd, true);
    m.querySelectorAll('[data-i]').forEach(b => b.onclick = () => done(+b.dataset.i));
    m.onclick = (e) => { if (e.target === m) done(-1); };
    m.querySelector('.accent').focus();
  });
}
// 사전 설정이 들어 있는 개인 파일 이름 (앱에 딸린 기본 템플릿이면 '' = 못 지움)
function presetFile(tp) {
  if (!MINE.has(tp)) return tp.cc ? 'capcut-presets.json' : '';
  return tp.cc ? 'my-cc-presets.json' : 'my-templates.json';
}
// 사전 설정 지우기 (카드의 휴지통 · 우클릭 → 삭제). 그 사전 설정이 든 개인 파일에서 뺌 (캡컷 원본은 그대로)
async function deletePreset(tp) {
  const i = await choose2(`「${tp.name}」 사전 설정을 지울까요?`, MINE.has(tp) ? '되돌릴 수 없어요. 이미 타임라인에 깐 것은 그대로 남아요.' : '캡컷에서 가져온 사본만 지워요. 캡컷 원본은 그대로예요.', ['삭제', '취소']);
  if (i !== 0) return;
  const file = path.join(PATHS.userData, presetFile(tp));
  let list = []; try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { }
  list = list.filter(x => tplKey(x) !== tplKey(tp)); fs.writeFileSync(file, JSON.stringify(list, null, 1));
  if (tp.thumb && tp.thumb.startsWith(path.join(PATHS.userData, 'preset-thumbs') + path.sep)) try { fs.unlinkSync(tp.thumb); } catch { }
  loadTemplates(); renderTemplates(); toast(`「${tp.name}」 사전 설정을 지웠어요`);
}
// 수정 중 뒤로 가기: 바뀐 게 있으면 저장할지 물어봄
async function leavePresetEdit() {
  const E = presetEdit; if (!E || E.asking) return;
  if (snapshot() === E.entered) return finishPresetEdit(false);
  E.asking = true;
  const i = await choose2('고친 내용을 저장할까요?', `「${E.tp.name}」 사전 설정`, ['저장', '저장 안 함', '계속 고치기']);
  E.asking = false;
  if (i === 0) await finishPresetEdit(true); else if (i === 1) await finishPresetEdit(false);
}
var presetEdit = null;   // var: 위쪽 updateScopeBar 가 먼저 불려도 안 터지게
function editPreset(tp) {
  if (presetEdit) { toast('이미 사전 설정을 고치는 중이에요 — 마우스 뒤로가기(또는 Esc)로 먼저 나가세요', 3000); return; }
  exitAllCompounds();
  const before = snapshot(), undoLen = undoStack.length, time0 = time;
  applyTemplate(tp, 0);
  const c = selClips()[0];
  if (!c || c.type !== 'compound') { root = JSON.parse(before); undoStack.length = undoLen; applyScope(); afterLoad(); toast('이 사전 설정은 수정할 수 없어요'); return; }
  c.name = tp.name;
  presetEdit = { tp, before, undoLen, time0, compId: c.id };
  enterCompound(c); presetEdit.entered = snapshot(); updateScopeBar();
  toast('고친 뒤 마우스 뒤로가기(또는 Esc)로 나가면 저장할지 물어봐요', 3500);
}
function presetFromCompound(c, id, name) {   // 복합 클립 → 사전 설정 (캡컷 것과 같은 모양)
  const used = new Set(), walk = (cs) => cs.forEach(x => { if (x.mediaId) used.add(x.mediaId); if (x.clips) walk(x.clips); }); walk([c]);
  const media = [...used].map(i => mediaById(i)).filter(Boolean).map(m => clone(m));
  const clip = Object.assign(clone(c), { start: 0, track: 't1' }); delete clip.kfs; delete clip.kf;
  return { id, name, cc: true, media, tracks: [{ id: 't1', name: '메인 영상' }], clips: [clip] };
}
async function presetThumb(c, id) {   // 복합 클립 가운데 시점 그림 → userData/preset-thumbs/id.jpg
  const dir = path.join(PATHS.userData, 'preset-thumbs'), f = path.join(dir, id + '-' + Date.now().toString(36) + '.jpg');
  try {
    time = c.start + c.dur / 2; requestDraw(); await new Promise(r => setTimeout(r, 500));
    const cv = document.createElement('canvas'); cv.width = 270; cv.height = 480;
    R.renderFrame(cv.getContext('2d'), { width: project.width, height: project.height, tracks: [{ id: 't' }], clips: [Object.assign({}, c, { track: 't' })] }, time, sourceFor, { scale: 0.25 });
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, Buffer.from(cv.toDataURL('image/jpeg', 0.85).split(',')[1], 'base64'));
    return f;
  } catch { return undefined; }
}
async function finishPresetEdit(save) {
  const E = presetEdit; if (!E) return;
  presetEdit = null;
  while (scopePath.length) exitCompound();
  if (save) {
    const c = project.clips.find(x => x.id === E.compId);
    if (c) {
      const P = presetFromCompound(c, E.tp.id, E.tp.name), thumb = await presetThumb(c, E.tp.id);
      P.thumb = thumb || E.tp.thumb;
      const file = path.join(PATHS.userData, MINE.has(E.tp) ? 'my-cc-presets.json' : 'capcut-presets.json');
      let list = []; try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { }
      const i = list.findIndex(x => x.id === E.tp.id);
      if (i >= 0) list[i] = Object.assign({}, list[i], P); else list.push(P);
      fs.writeFileSync(file, JSON.stringify(list, null, 1));
      loadTemplates(); renderTemplates();
      toast(`「${E.tp.name}」 사전 설정을 고쳤어요`);
    }
  } else toast('사전 설정 수정을 취소했어요');
  root = JSON.parse(E.before); undoStack.length = E.undoLen; applyScope(); afterLoad(); time = E.time0;
  renderTimeline(); renderInspector(); requestDraw(); updatePlayheadUI(); updateScopeBar();
}

function makeCompound() {
  const cs = selClips();
  if (!cs.length) { toast('묶을 클립을 고르세요 (Shift·Ctrl로 여러 개)'); return; }
  const before = snapshot();
  const t0 = Math.min(...cs.map(c => c.start)), t1 = Math.max(...cs.map(clipEnd));
  const used = project.tracks.filter(t => cs.some(c => c.track === t.id));
  const comp = {
    id: 'c' + uid(), type: 'compound', name: '복합 클립' + (compoundCount() + 1),
    start: t0, dur: t1 - t0, in: 0, x: 0, y: 0, scale: 1, rot: 0, opacity: 1, volume: 1,
    tracks: used.map(t => ({ id: t.id, name: t.name })),
    clips: cs.map(c => Object.assign(clone(c), { start: c.start - t0 }))
  };
  project.clips = project.clips.filter(c => !cs.includes(c));
  // 놓을 트랙: 고른 클립이 있던 트랙 중 위에서부터 비어 있는 곳
  const spot = used.find(t => !overlaps(comp, t.id, t0, comp.dur) && !(t.main && t.magnet && cs.some(c => c.track === t.id && c.type === 'text')));
  comp.track = spot ? spot.id : freeTrackFor(audOnly(comp) ? 'audio' : 'video', t0, comp.dur);
  project.clips.push(comp);
  // 묶느라 비어 버린 트랙은 지움 (메인 트랙은 남김)
  project.tracks = project.tracks.filter(t => t.main || !used.includes(t) || project.clips.some(c => c.track === t.id));
  compactMain();
  selection = [comp.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw(); renderMediaList();
  toast(`「${comp.name}」을(를) 만들었어요. 두 번 누르면 안으로 들어가요.`);
}
// 복합 클립 풀기: 안쪽 클립을 바깥으로 꺼냄 (복합 클립의 위치·크기·회전·불투명도·음량을 안쪽에 합침)
function unwrapCompound(c) {
  c = c || selClips().find(x => x.type === 'compound');
  if (!c || c.type !== 'compound') { toast('복합 클립을 고르세요'); return; }
  const before = snapshot();
  const W = project.width, H = project.height;
  const ctf = { x: c.x || 0, y: c.y || 0, s: c.scale == null ? 1 : c.scale, r: c.rot || 0, o: c.opacity == null ? 1 : c.opacity, v: c.volume == null ? 1 : c.volume };
  const ident = !c.kfs && ctf.x === 0 && ctf.y === 0 && ctf.s === 1 && ctf.r === 0 && ctf.o === 1;
  const a = ctf.r * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const mapPosBy = (x, y, f) => {   // f = 복합 클립의 { x, y, scale, rot }
    const ar = f.rot * Math.PI / 180, co = Math.cos(ar), si = Math.sin(ar);
    const px = (x * W / 2) * f.scale, py = (-y * H / 2) * f.scale;        // 화면 가운데 기준 px (아래 +)
    const rx = px * co - py * si, ry = px * si + py * co;
    return [(rx + f.x * W / 2) / (W / 2), -(ry - f.y * H / 2) / (H / 2)];
  };
  const mapPos = (x, y) => mapPosBy(x, y, { x: ctf.x, y: ctf.y, scale: ctf.s, rot: ctf.r });
  // 복합 클립에 화면 키프레임(트래킹 등)이 있으면 안쪽 클립마다 키프레임으로 구워 넣음 (2026-12-18)
  const SCR = ['pos', 'scale', 'rot', 'opacity'];
  const cAnim = !!(c.kfs && SCR.some(g => c.kfs[g] && c.kfs[g].length));
  const F = 1 / (project.fps || 30);
  const bake = (v) => {
    const vk = v.kfs || {}, ts = new Set([0, v.dur]);
    for (const g of SCR) { for (const k of (c.kfs[g] || [])) ts.add(k.t + c.start - v.start); for (const k of (vk[g] || [])) ts.add(k.t); }
    // 둘 다 움직이면 키 사이도 곱해져 곧은 줄이 아니라서 3칸마다 더 찍음
    const cMove = (c.kfs.scale && c.kfs.scale.length > 1) || (c.kfs.rot && c.kfs.rot.length > 1);
    const vMove = (vk.pos && vk.pos.length > 1) || (vk.scale && vk.scale.length > 1);
    if (cMove && vMove) for (let t = 0; t < v.dur; t += 3 * F) ts.add(t);
    const T = [...ts].filter(t => t >= -1e-6 && t <= v.dur + 1e-6).map(t => Math.min(v.dur, Math.max(0, +t.toFixed(4)))).sort((x, y) => x - y)
      .filter((t, i, arr) => i === 0 || t - arr[i - 1] > 1e-4);
    const pos = [], sc = [], rot = [], op = [];
    for (const t of T) {
      const it = R.transformAt(v, v.start + t), ct = R.transformAt(c, v.start + t);
      const [x, y] = mapPosBy(it.x, it.y, ct);
      pos.push({ t, x, y }); sc.push({ t, v: it.scale * ct.scale }); rot.push({ t, v: it.rot + ct.rot }); op.push({ t, v: it.opacity * ct.opacity });
    }
    const same = (l, ks) => l.every(k => ks.every(n => Math.abs(k[n] - l[0][n]) < 1e-6));
    const nk = { ...vk };
    if (same(pos, ['x', 'y'])) { delete nk.pos; } else nk.pos = pos;
    if (same(sc, ['v'])) { delete nk.scale; } else nk.scale = sc;
    if (same(rot, ['v'])) { delete nk.rot; } else nk.rot = rot;
    if (same(op, ['v'])) { delete nk.opacity; } else nk.opacity = op;
    v.x = pos[0].x; v.y = pos[0].y; v.scale = sc[0].v; v.rot = rot[0].v; v.opacity = op[0].v;
    v.kfs = Object.keys(nk).length ? nk : undefined; if (!v.kfs) delete v.kfs;
  };
  const ti = Math.max(0, project.tracks.findIndex(t => t.id === c.track));
  const newTracks = c.tracks.map(t => ({ id: 'tr' + uid(), name: t.name }));
  const tmap = new Map(c.tracks.map((t, i) => [t.id, newTracks[i].id]));
  const off = c.start - (c.in || 0), made = [], tids = {};
  for (const ic of c.clips) {
    const v = R.trimToWindow(Object.assign(clone(ic), { start: ic.start + off }), c.start, c.start + c.dur);
    if (!v) continue;
    v.id = tids[ic.id] = 'c' + uid(); v.track = tmap.get(ic.track) || newTracks[0].id;
    if (cAnim && v.type !== 'audio') bake(v);
    else if (!ident && v.type !== 'audio') {
      [v.x, v.y] = mapPos(v.x || 0, v.y || 0);
      v.scale = (v.scale == null ? 1 : v.scale) * ctf.s; v.rot = (v.rot || 0) + ctf.r; v.opacity = (v.opacity == null ? 1 : v.opacity) * ctf.o;
      if (v.kfs) {
        if (v.kfs.pos) v.kfs.pos = v.kfs.pos.map(k => { const [x, y] = mapPos(k.x, k.y); return { ...k, x, y }; });
        if (v.kfs.scale) v.kfs.scale = v.kfs.scale.map(k => ({ ...k, v: k.v * ctf.s }));
        if (v.kfs.rot) v.kfs.rot = v.kfs.rot.map(k => ({ ...k, v: k.v + ctf.r }));
        if (v.kfs.opacity) v.kfs.opacity = v.kfs.opacity.map(k => ({ ...k, v: k.v * ctf.o }));
      }
    }
    if (ctf.v !== 1 && (v.type === 'audio' || v.type === 'video' || v.type === 'compound')) { v.volume = (v.volume == null ? 1 : v.volume) * ctf.v; if (v.kfs && v.kfs.volume) v.kfs.volume = v.kfs.volume.map(k => ({ ...k, v: k.v * ctf.v })); }
    made.push(v);
  }
  project.clips = project.clips.filter(x => x !== c);
  // 꺼낸 클립을 바깥에 이미 있는 줄로 돌려보냄 (2026-12-18) — 풀 때마다 줄이 늘어나지 않게.
  // 안쪽 줄마다: 이름이 같은 바깥 줄 → (영상 줄이면) 복합 클립이 있던 줄 순서로, 그 구간이 비어 있으면 거기에 둠. 못 둔 것만 새 줄.
  const origTr = trackById(c.track);
  const baseIn = R.baseVideoTrack({ tracks: c.tracks, clips: c.clips });
  const fits = (tid, group) => group.every(v => ![...project.clips, ...made].some(o => o !== v && !group.includes(o) && o.track === tid && v.start < clipEnd(o) - 1e-6 && clipEnd(v) > o.start + 1e-6));
  c.tracks.forEach((it, i) => {
    const group = made.filter(v => v.track === newTracks[i].id); if (!group.length) return;
    const cands = project.tracks.filter(t => t.name === it.name && t.name !== '템플릿');
    if (origTr && baseIn && baseIn.id === it.id && !cands.includes(origTr)) cands.push(origTr);
    if (origTr && cands.includes(origTr)) { cands.splice(cands.indexOf(origTr), 1); cands.unshift(origTr); }
    const home = cands.find(t => fits(t.id, group));
    if (home) group.forEach(v => { v.track = home.id; });
  });
  project.tracks.splice(ti, 0, ...newTracks);
  for (const v of made) { project.clips.push(v); }
  remapTrans(made, tids);
  // 원래 트랙이 비었으면 거기로 (메인 영상 자리 유지)
  if (origTr && !project.clips.some(x => x.track === origTr.id && !made.includes(x))) {
    const vis = made.filter(v => v.type !== 'audio' && v.type !== 'text' && newTracks.some(t => t.id === v.track));
    if (vis.length && vis.every(v => v.track === vis[0].track) && fits(origTr.id, vis)) for (const v of vis) v.track = origTr.id;
  }
  project.tracks = project.tracks.filter(t => !newTracks.includes(t) || project.clips.some(x => x.track === t.id));
  compactMain();
  selection = made.map(v => v.id);
  commit(before); renderTimeline(); renderInspector(); requestDraw(); renderMediaList();
  toast('복합 클립을 풀었어요');
}

// ── 클립별 음량 맞추기 (캡컷 「음량 노멀라이즈」): 고른 클립마다 그 구간의 크기를 재서 −14 LUFS 로 볼륨을 맞춤 ──
async function normalizeClips(list) {
  const cs = (list || selClips()).filter(c => c.type === 'audio' || (c.type === 'video' && !c.noAudio));
  if (!cs.length) { toast('소리 있는 영상·오디오 클립을 고르세요'); return; }
  const before = snapshot(); const res = []; let clipped = 0, silent = 0;
  for (const [i, c] of cs.entries()) {
    const m = mediaById(c.mediaId), p = m && resolveMediaPath(m);
    if (!p || !fs.existsSync(p) || !m.hasAudio) { silent++; continue; }
    toast(`음량 재는 중… ${i + 1}/${cs.length}`, 3000);
    const r = await run(['-hide_banner', '-nostats', '-ss', (c.in || 0).toFixed(3), '-t', (c.dur * (c.speed || 1)).toFixed(3), '-i', p, '-map', '0:a:0', '-vn', '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-']);
    const js = (r.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/) || [])[0];
    let I = -Infinity; try { I = +JSON.parse(js).input_i; } catch { }
    if (!isFinite(I) || I < -60) { silent++; continue; }
    let g = Math.pow(10, (-14 - I) / 20);
    if (g > 2) { g = 2; clipped++; }
    const old = c.volume == null ? 1 : c.volume;
    if (c.kfs && c.kfs.volume) c.kfs.volume = c.kfs.volume.map(k => ({ ...k, v: clamp(k.v * g / old, 0, 2) }));
    c.volume = +g.toFixed(4); c.muted = false;
    res.push(I);
  }
  if (!res.length) { toast('잴 수 있는 소리가 없었어요 (조용하거나 소리 없음)'); return; }
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`${res.length}개 클립 음량을 맞췄어요 (−14 LUFS 기준)${clipped ? ` · ${clipped}개는 너무 작아 최대(+6dB)까지만` : ''}${silent ? ` · ${silent}개는 소리가 없어 건너뜀` : ''}`, 5000);
}
// ── Ctrl+PrintScreen: 지금 미리보기 화면을 원본 해상도 PNG 로 — 썸네일용, 이 프로젝트 내보내기 폴더에 저장 ──
let lastSnap = 0;
async function saveSnapshot() {
  if (homeOpen || Date.now() - lastSnap < 700) return; lastSnap = Date.now();
  const W = project.width, H = project.height, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  R.renderFrame(cv.getContext('2d'), project, time, sourceFor, { scale: 1 });
  const tc = fmtTC(time).replace(/:/g, '-');
  const dir = exportDirFor().dir;
  const base = `${safeName(root.exportName || root.name) || '화면'} 썸네일 ${tc}`;
  let f = path.join(dir, base + '.png');
  for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${base} (${i}).png`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, Buffer.from(cv.toDataURL('image/png').split(',')[1], 'base64'));
    toast('썸네일을 저장했어요: ' + f, 4000);
    return f;
  } catch (e) { toast('화면을 저장하지 못했어요: ' + e.message, 5000); }
}
ipcRenderer.on('snapshot', saveSnapshot);
window.addEventListener('keyup', (e) => { if (e.key === 'PrintScreen' && e.ctrlKey) saveSnapshot(); });
// 맥 전용 (메뉴를 꺼 둬서 맥이 알아서 해 주던 것들이 안 됨 → 여기서):
//  · 글자 칸에서 ⌘C·⌘V·⌘X·⌘A·⌘Z·⌘⇧Z  · ⌘Q 끄기  · ⌘⇧P 화면을 PNG로 (맥엔 PrtSc 키가 없음)
if (IS_MAC) window.addEventListener('keydown', (e) => {
  if (!e.metaKey || e.ctrlKey) return;
  if (e.code === 'KeyQ') { e.preventDefault(); window.close(); return; }
  if (e.code === 'KeyP' && e.shiftKey && !homeOpen) { e.preventDefault(); saveSnapshot(); return; }
  const t = e.target, tag = (t.tagName || '').toLowerCase();
  const editable = t.isContentEditable || tag === 'textarea' || (tag === 'input' && !['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes(t.type));
  if (!editable && e.code === 'KeyC' && !e.shiftKey) {   // 끌어 고른 글자(프로젝트 이름 등)가 있으면 ⌘C 는 그 글자 복사 (2026-12-19)
    const sel = window.getSelection(), txt = sel ? sel.toString() : '', n = sel && sel.anchorNode;
    const el = n && (n.nodeType === 1 ? n : n.parentElement);
    if (txt && el && el.closest('.sel-text')) { e.preventDefault(); e.stopImmediatePropagation(); ipcRenderer.send('clip-write', txt); toast('복사: ' + txt.slice(0, 40)); return; }
  }
  if (!editable) return;
  const cmd = { KeyC: 'copy', KeyV: 'paste', KeyX: 'cut', KeyA: 'selectAll', KeyZ: e.shiftKey ? 'redo' : 'undo' }[e.code];
  if (cmd) { e.preventDefault(); e.stopImmediatePropagation(); ipcRenderer.send('edit-cmd', cmd); }
}, true);
// ── 클립 우클릭 메뉴 ──
function openClipMenu(x, y) {
  const cs = selClips(); if (!cs.length) return;
  const one = cs.length === 1 ? cs[0] : null;
  const has = (t) => cs.some(c => c.type === t);
  const onPlayhead = cs.some(c => time > c.start + 1e-3 && time < clipEnd(c) - 1e-3);
  const items = [
    ['복사', 'Ctrl+C', true, copySel],
    ['잘라내기', 'Ctrl+X', true, () => { copySel(); deleteSel(); }],
    ['붙여넣기', 'Ctrl+V', !!(clipboard && clipboard.length), pasteClips],
    ['특성 복사', 'Ctrl+Alt+C', !!one, copyAttrs],
    ['특성 붙여넣기', 'Ctrl+Alt+V', !!attrClip, () => pasteAttrs()],
    ['특성 골라 붙여넣기…', 'Ctrl+Alt+Shift+V', !!attrClip, pasteAttrsDialog],
    ['삭제', 'Delete', true, deleteSel],
    '-',
    ['분할', 'S', onPlayhead, splitAt],
    ['합치기', '', cs.length >= 2, mergeClips],
    ['장면 분할', '', !!(one && one.type === 'video') && !sceneBusy, () => sceneSplit(one)],
    ['음량 맞추기 (−14 LUFS)', '', cs.some(c => c.type === 'audio' || (c.type === 'video' && !c.noAudio)), () => normalizeClips(cs)],
    ['자막 효과 넣기 (등장 + 「!」)', '', cs.some(c => c.type === 'text'), () => applyTextFx(cs)],
    ['내 자막 프리셋으로 저장…', '', !!(one && one.type === 'text'), () => saveTextPreset(one)],
    ['효과음으로 음량 맞추기', '', cs.some(c => c.type === 'audio'), () => normalizeSfx(cs)],
    ['BGM 보관함에 저장…', '', cs.some(c => c.type === 'audio' || c.type === 'compound' || (c.type === 'video' && !c.noAudio)), () => clipsToBgm(cs)],
    ['오디오 분리', '', cs.some(c => c.type === 'video' && !c.noAudio), () => detachAudio(false)],
    ['오디오 복구', '', canReattach(cs), reattachAudio],
    ['슬로+원래 소리', '', has('video'), () => detachAudio(true)],
    '-',
    ['복합 클립 만들기', 'Alt+G', true, makeCompound],
    ['복합 클립 풀기', 'Alt+Shift+G', !!(one && one.type === 'compound'), () => unwrapCompound(one)],
    ['사전 설정으로 저장…', '', !!(one && one.type === 'compound'), () => saveCompoundPreset(one)],
    ['복합 클립 안으로 들어가기', '', !!(one && one.type === 'compound'), () => enterCompound(one)],
    '-',
    [cs.every(c => c.muted) ? '소리 켜기' : '소리 끄기', '', cs.some(c => (c.type === 'video' && !c.noAudio) || c.type === 'audio' || c.type === 'compound'), () => { const b = snapshot(); const v = !cs.every(c => c.muted); cs.forEach(c => { if (c.type !== 'text' && c.type !== 'image' && !c.noAudio) c.muted = v; }); commit(b); renderTimeline(); renderInspector(); requestDraw(); }],
    ['화면 꽉 채우기', 'F', has('video') || has('image'), () => fitSel('cover')],
    ['키프레임 넣기/빼기', 'K', !!(one && one.type !== 'audio' && R.isActive(one, T())) || !!(one && one.type === 'audio'), () => toggleKeyframe(one)],
    ['영상 속도를 나레이션 길이에 맞추기', '', has('video') && (has('audio') || has('text')) && cs.length >= 2, matchLength]
  ];
  for (const it of items) { const mk = menuKey(it[0]); if (mk !== null) it[1] = keyText(mk); }   // 지금 단축키로 표시
  const menu = $('#clipMenu');
  menu.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : `<button data-i="${i}" ${it[2] ? '' : 'disabled'}>${it[0]}${it[1] ? `<kbd>${it[1]}</kbd>` : ''}</button>`).join('');
  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  menu.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
  menu.querySelectorAll('button').forEach(b => b.onclick = () => { menu.classList.add('hidden'); items[+b.dataset.i][3](); });
}
window.addEventListener('mousedown', (e) => { if (!e.target.closest('#clipMenu')) $('#clipMenu').classList.add('hidden'); });
window.addEventListener('blur', () => $('#clipMenu').classList.add('hidden'));

// ───────────────────────── 속성 패널 ─────────────────────────
const insp = $('#inspector');
// ── 속성 값 정의: 화면에 보이는 단위 ↔ 저장 값 ──
const W2 = () => project.width / 2, H2 = () => project.height / 2;
const P = {
  scale: { min: 1, max: 600, step: 1, unit: '%', dec: 0, tf: 1, v: m => m * 100, m: v => v / 100 },
  x: { step: 1, dec: 0, tf: 1, v: m => m * W2(), m: v => v / W2() },
  y: { step: 1, dec: 0, tf: 1, v: m => m * H2(), m: v => v / H2() },
  rot: { min: -360, max: 360, step: 1, unit: '°', dec: 2, tf: 1, v: m => m, m: v => v },
  opacity: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  bgBlurAmt: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  bgBlurDim: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  blur: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },   // 흐리게 (CapCut 편집 효과, 2026-12-19)
  volume: { min: -60, max: 20, step: 0.1, unit: 'dB', dec: 1, v: m => m <= 0.001 ? -60 : 20 * Math.log10(m), m: v => v <= -59.95 ? 0 : Math.pow(10, v / 20) },
  fadeIn: { min: 0, max: 3, step: 0.1, unit: 's', dec: 1, v: m => m, m: v => v },
  fadeOut: { min: 0, max: 3, step: 0.1, unit: 's', dec: 1, v: m => m, m: v => v },
  size: { min: 2, max: 40, step: 0.1, dec: 1, v: m => m, m: v => v },
  letterSpacing: { min: -0.3, max: 0.5, step: 0.01, dec: 2, v: m => m, m: v => v },
  scaleY: { min: 0.5, max: 2, step: 0.01, dec: 2, v: m => m, m: v => v },
  lineSpacing: { min: -0.3, max: 1, step: 0.01, dec: 2, v: m => m, m: v => v },
  strokeW: { min: 0, max: 0.3, step: 0.005, dec: 3, v: m => m, m: v => v },
  st2W: { min: 0, max: 0.3, step: 0.005, dec: 3, v: m => m, m: v => v },
  st2Blur: { min: 0, max: 0.3, step: 0.005, dec: 3, v: m => m, m: v => v },
  ryAlpha: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  ryW: { min: 0.5, max: 4, step: 0.05, dec: 2, v: m => m, m: v => v },
  ryH: { min: 0.5, max: 8, step: 0.1, dec: 1, v: m => m, m: v => v },
  ryLen: { min: 0.2, max: 3, step: 0.05, dec: 2, v: m => m, m: v => v },
  ryAngle: { min: -90, max: 90, step: 1, unit: '°', dec: 0, v: m => m, m: v => v },
  ryGlow: { min: 0, max: 1, step: 0.05, dec: 2, v: m => m, m: v => v },
  // 배경(clip.bg) — 캡컷 칸처럼 %: 높이·너비 = 여백(글자 크기 배수×100), 오프셋 50% = 가운데(±1 글자 크기)
  bgAlpha: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  bgRadius: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  bgPadY: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  bgPadX: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  bgOffY: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 50 + 50, m: v => (v - 50) / 50 },
  bgOffX: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 50 + 50, m: v => (v - 50) / 50 },
  bgLineW: { min: 0, max: 50, step: 1, dec: 0, v: m => m * 100, m: v => v / 100 },   // 배경 테두리 두께 (0 = 없음)
  bgTail: { min: 10, max: 200, step: 5, unit: '%', dec: 0, v: m => m * 100, m: v => clamp(v, 5, 400) / 100 },   // 말꼬리 크기 (글자 크기 배수×100)
  // 그림자(clip.shadow) — 캡컷 칸: 흐림 15% = blur 0.047 (diffuse), 거리·각도는 캡컷 값 그대로
  shAlpha: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  shBlur: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m / 0.3125 * 100, m: v => v / 100 * 0.3125 },
  shDist: { min: 0, max: 100, step: 1, dec: 0, v: m => m, m: v => v },
  shAngle: { min: -180, max: 180, step: 1, unit: '°', dec: 0, v: m => m, m: v => v },
  // 글로우(clip.glow) — 캡컷 칸 그대로(0~100, 오프셋 -100~100)
  glStrength: { min: 0, max: 100, step: 1, dec: 0, v: m => m, m: v => v },
  glRange: { min: 0, max: 100, step: 1, dec: 0, v: m => m, m: v => v },
  glOffY: { min: -100, max: 100, step: 1, dec: 0, v: m => m, m: v => v },
  glOffX: { min: -100, max: 100, step: 1, dec: 0, v: m => m, m: v => v },
  cropL: { min: 0, max: 90, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  cropR: { min: 0, max: 90, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  cropT: { min: 0, max: 90, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  cropB: { min: 0, max: 90, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  maskX: { step: 1, dec: 0, v: m => m * MB.w / 2, m: v => v / (MB.w / 2) },
  maskY: { step: 1, dec: 0, v: m => m * MB.h / 2, m: v => v / (MB.h / 2) },
  maskW: { min: 1, step: 1, dec: 0, v: m => m * MB.w, m: v => Math.max(1, v) / MB.w },
  maskH: { min: 1, step: 1, dec: 0, v: m => m * MB.h, m: v => Math.max(1, v) / MB.h },
  maskRot: { min: -360, max: 360, step: 1, unit: '°', dec: 1, v: m => m, m: v => v },
  maskFeather: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 },
  spW: { min: 10, max: 1920, step: 1, unit: 'px', dec: 0, v: m => m * project.width, m: v => clamp(v, 5, 8000) / project.width },
  spH: { min: 10, max: 1920, step: 1, unit: 'px', dec: 0, v: m => m * project.width, m: v => clamp(v, 5, 8000) / project.width },
  spRound: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => clamp(v, 0, 100) / 100 },
  spPoints: { min: 3, max: 20, step: 1, unit: '개', dec: 0, v: m => m, m: v => clamp(Math.round(v), 3, 20) },
  spInner: { min: 5, max: 95, step: 1, unit: '%', dec: 0, v: m => (1 - m) * 100, m: v => +(1 - clamp(v, 5, 95) / 100).toFixed(4) },
  spLine: { min: 1, max: 100, step: 1, unit: 'px', dec: 0, v: m => m * project.width, m: v => clamp(v, 1, 1000) / project.width },
  spSpeed: { min: 0.3, max: 3, step: 0.05, unit: 'x', dec: 2, v: m => m, m: v => +clamp(v, 0.1, 5).toFixed(2) },
  maskRound: { min: 0, max: 100, step: 1, unit: '%', dec: 0, v: m => m * 100, m: v => v / 100 }
};
for (const [k, a] of Object.entries(R.ADJ)) P['adj_' + k] = { min: a.min ?? -100, max: a.max ?? 100, step: 1, unit: a.max === 180 ? '°' : '', dec: 0, v: m => m, m: v => clamp(Math.round(v), a.min ?? -100, a.max ?? 100) };
// 배경·그림자·글로우 칸: 속성 키 → [clip 안 객체, 값 이름]. 기본값은 캡컷 기본값
const SUB_K = { bgAlpha: ['bg', 'alpha'], bgRadius: ['bg', 'radius'], bgPadY: ['bg', 'padY'], bgPadX: ['bg', 'padX'], bgOffY: ['bg', 'oy'], bgOffX: ['bg', 'ox'], bgLineW: ['bg', 'lineW'], bgTail: ['bg', 'tailSize'],
  shAlpha: ['shadow', 'alpha'], shBlur: ['shadow', 'blur'], shDist: ['shadow', 'dist'], shAngle: ['shadow', 'angle'],
  spW: ['shape', 'w'], spH: ['shape', 'h'], spRound: ['shape', 'round'], spPoints: ['shape', 'points'], spInner: ['shape', 'inner'], spLine: ['shape', 'line'], spSpeed: ['shape', 'speed'],
  st2W: ['stroke2', 'w'], st2Blur: ['stroke2', 'blur'], ryAlpha: ['rays', 'alpha'], ryW: ['rays', 'w'], ryH: ['rays', 'h'], ryLen: ['rays', 'len'], ryAngle: ['rays', 'angle'], ryGlow: ['rays', 'glow'],
  glStrength: ['glow', 'strength'], glRange: ['glow', 'range'], glOffY: ['glow', 'oy'], glOffX: ['glow', 'ox'] };
const SUB_DEF = {
  shape: R.SHAPE_DEF,
  bg: { color: '#000000', alpha: 1, radius: 0, padY: 0.14, padX: 0.14, oy: 0, ox: 0, mode: 'block', lineW: 0, lineColor: '#ffffff', tail: '', tailSize: 0.5 },
  shadow: { color: '#000000', alpha: 0.53, blur: 0.047, dist: 8, angle: 0 },   // 사용자 기본값 (2026-12-19): 53% · 흐림 15% · 거리 8 · 0°
  glow: { color: '#a8a8a8', strength: 30, range: 20, oy: 0, ox: 0 },
  stroke2: { color: '#bdbdbd', w: 0.03, blur: 0 },   // 바깥 테두리 (blur = 흐림, 글자 크기 배수)
  rays: { color: '#ffffff', alpha: 0.9, w: 1.6, h: 3.4, angle: -22, density: 1, glow: 0.45, len: 1.1 },   // 빗살 빛 (len = 글자 모양 따라 뻗는 길이)
};
const subv = (c, o, f) => c[o] && c[o][f] != null ? c[o][f] : SUB_DEF[o][f];
const bgv = (c, f) => subv(c, 'bg', f);
const fmtV = (k, m) => (+P[k].v(m)).toFixed(P[k].dec);
// 효과 클립 값 막대: 효과(개인 파일 my-effects.js)가 ui 로 알려 준 값마다 P['ef_<key>'] 를 그때그때 만듦
function efProp(u) {
  const k = 'ef_' + u.key;
  P[k] = { min: u.min, max: u.max, step: u.step || 1, unit: u.unit || '', dec: u.dec ?? 0, v: u.pct ? (m => m * 100) : (m => m), m: u.pct ? (v => v / 100) : u.int ? (v => Math.round(v)) : (v => v) };
  return k;
}
const SPEED_MIN = 0.1, SPEED_MAX = 10;
const spToPos = (s) => (Math.log10(clamp(s, SPEED_MIN, SPEED_MAX)) + 1) / 2 * 1000;
const posToSp = (p) => +Math.pow(10, p / 1000 * 2 - 1).toFixed(2);
let inspTab = { video: 'video', audio: 'audio', text: 'text', image: 'video' };
const collapsed = new Set(), unfolded = new Set();   // 손으로 접은 구역 · 처음엔 접혀 있는 구역 중 손으로 편 것
let blendUsed = null;   // 혼합 값을 쓴 클립 — 끌다가 원래 값이 돼도 손 밑에서 접히지 않게

function nbox(k, m, opts = {}) {
  const p = P[k];
  return `<div class="nbox ${opts.cls || ''}">${opts.pre ? `<span class="pre">${opts.pre}</span>` : ''}<input class="num" data-k="${k}" value="${fmtV(k, m)}"><span class="u">${p.unit || ''}</span><div class="stp"><button data-step="${k}" data-d="1">${icon('down', 'up')}</button><button data-step="${k}" data-d="-1">${icon('down')}</button></div></div>`;
}
function kfNav(c, groups) {
  const gs = [].concat(groups);
  return `<span class="kfn" data-g="${gs.join(',')}">${kfNavInner(c, gs)}</span>`;
}
function kfNavInner(c, gs) {
  const lt = T() - c.start, ts = kfTimes(c, gs);
  const on = gs.every(g => hasKfAt(c, g)), some = gs.some(g => hasKfAt(c, g));
  const prev = ts.some(t => t < lt - 1e-3), next = ts.some(t => t > lt + 1e-3);
  return `<button class="kfp" title="이전 키프레임" ${prev ? '' : 'disabled'}>‹</button><button class="kfd ${on ? 'on' : some ? 'part' : ''}" title="${on ? '키프레임 빼기' : '키프레임 넣기'} (재생 위치)">${icon('key')}</button><button class="kfx" title="다음 키프레임" ${next ? '' : 'disabled'}>›</button>`;
}
// 이름 위, 아래에 슬라이더 + 숫자 칸 (캡컷식 한 줄)
function prop(label, k, m, kf) {
  const p = P[k], v = +P[k].v(m);
  return `<div class="prow"><div class="pl">${label}</div><div class="pc"><input type="range" data-k="${k}" min="${p.min}" max="${p.max}" step="${p.step}" value="${v}">${nbox(k, m)}${kf || '<span class="kfn"></span>'}</div></div>`;
}
function sec(id, title, body, opts = {}) {
  const off = opts.check === false;   // 체크 칸이 꺼져 있으면 펼칠 게 없음 → 접기 화살표 안 보임
  const shut = collapsed.has(id) || !!opts.fold && !unfolded.has(id);
  return `<div class="sec ${shut ? 'shut' : ''} ${off ? 'off' : ''}" data-sec="${id}"><div class="sh">${opts.check != null ? `<label class="ck"><input type="checkbox" data-check="${id}" ${opts.check ? 'checked' : ''}></label>` : ''}<span class="st">${title}</span><span class="caret"></span><span class="spacer"></span>${opts.reset ? `<button class="rst" data-reset="${id}" title="초기화">↺</button>` : ''}${opts.kf || ''}</div><div class="sb">${body}</div></div>`;
}
const segSel = {};
// ── 조정 칸 (그리기는 render.js 의 ADJ). 0 인 값은 안 적고, 전부 0 이면 adj 자체가 없음 ──
const adjVal = (c, k) => +((c.adj || {})[k]) || 0;
const canAdj = (c) => c.type === 'video' || (c.type === 'image' && !c.shape) || (c.type === 'compound' && !audOnly(c));   // 도형은 색을 도형 칸에서 바로 고름
function setAdj(c, k, v) { const a = { ...(c.adj || {}) }; if (v) a[k] = v; else delete a[k]; if (Object.keys(a).length) c.adj = a; else delete c.adj; }
const putAdj = (c, a) => { if (a) c.adj = clone(a); else delete c.adj; };
// 원본 보기: 고른 클립의 조정을 미리보기에서만 잠깐 끔 (2026-12-28 사용자). 클립은 안 건드려서 저장·되돌리기·내보내기에 안 섞임.
// 켤 때의 「고른 것 + 조정값」을 적어 두고, 다른 클립을 고르거나 값을 바꾸면 저절로 꺼짐
let adjOff = null;
const adjOffKey = () => JSON.stringify(selClips().map(c => [c.id, c.adj || 0]));
const ADJ_OFF_TX = ['원본 보기', '조정한 화면 보기'];
function setAdjOff(on) {
  adjOff = on ? adjOffKey() : null;
  const b = document.getElementById('iAdjOrig'); if (b) { b.classList.toggle('on', on); b.textContent = ADJ_OFF_TX[+on]; }
  requestDraw();
}
function adjOffProject(p) {
  const ids = new Set(selection);
  return { ...p, clips: p.clips.map(c => { if (!ids.has(c.id) || !c.adj) return c; const k = { ...c }; delete k.adj; return k; }) };
}
let adjClip;   // 복사해 둔 조정값 (undefined = 아직 안 함, null = 원본 그대로)
// 조정 사전 설정: userData/my-adj-presets.json = [{ name, adj, part? }] · part 'detail' = 세부(선명도·노이즈 제거)만 넣고 색은 안 건드림 (저장소 밖 개인 파일). 그때그때 읽어서 앱을 안 껐다 켜도 바뀐 게 보임 (2026-12-20 사용자)
const adjPresetFile = () => path.join(PATHS.userData, 'my-adj-presets.json');
function adjPresets() { try { const a = JSON.parse(fs.readFileSync(adjPresetFile(), 'utf8')); return Array.isArray(a) ? a.filter(p => p && p.name && p.adj && typeof p.adj === 'object') : []; } catch { return []; } }
const saveAdjPresets = (a) => { try { fs.writeFileSync(adjPresetFile(), JSON.stringify(a, null, 1)); return true; } catch (e) { toast('사전 설정을 저장하지 못했어요: ' + e.message, 5000); return false; } };
const ADJ_DETAIL = ['sharp', 'noise'];   // 비네트는 화면 색이 바뀌므로 「세부만」에 안 넣음
function putAdjPreset(c, p) {
  const keep = p.part === 'detail' ? Object.keys(R.ADJ).filter(k => !ADJ_DETAIL.includes(k)) : ADJ_DETAIL.some(k => +p.adj[k]) ? [] : ADJ_DETAIL;   // 세부 값이 없는 색 설정은 넣어 둔 노이즈 제거·선명도를 안 지움
  const a = { ...(c.adj || {}) };
  for (const k of Object.keys(R.ADJ)) if (!keep.includes(k)) { if (+p.adj[k]) a[k] = p.adj[k]; else delete a[k]; }
  if (!keep.includes('lut')) { if (+p.adj.lut && p.adj.lutFile) a.lutFile = p.adj.lutFile; else delete a.lutFile; }   // LUT 세기는 파일과 한 벌
  putAdj(c, Object.keys(a).length ? a : null);
}
function adjPaneHtml(c) {
  const ks = Object.keys(R.ADJ), gs = [...new Set(ks.map(k => R.ADJ[k].g))];
  const lutRow = () => { const f = (c.adj || {}).lutFile; return `<div class="row-btns"><button id="iLutPick" title="${f ? escapeHtml(f) : ''}">${f ? escapeHtml(path.basename(f)) : 'LUT 파일 고르기 (.cube)'}</button>${f ? '<button id="iLutClear">빼기</button>' : ''}</div>`; };
  const mine = sec('adjp', '내 사전 설정', `<div class="row-btns">${adjPresets().map((p, i) => `<button data-adjp="${i}" title="${p.part === 'detail' ? '누르면 선명도·노이즈 제거만 들어가고 색은 그대로예요' : '누르면 고른 클립에 이 값이 들어가요'}. 오른쪽 클릭 = 지우기">${escapeHtml(p.name)}${p.part === 'detail' ? ' <span class="adj-part">세부만</span>' : ''}</button>`).join('')}<button id="iAdjSave" title="지금 조정값을 이름 붙여 저장해요">+ 지금 값 저장</button><button id="iAdjSaveD" title="선명도·노이즈 제거만 저장해요. 다른 클립에 넣어도 그 클립의 색은 안 바뀌어요">+ 세부만 저장</button></div>`, { kf: `<button id="iAdjOrig" class="${adjOff ? 'on' : ''}" title="조정하기 전 원본을 잠깐 보여줘요. 한 번 더 누르면 조정한 화면으로 돌아와요. 넣어 둔 값은 안 지워지고, 내보낸 영상에는 조정이 그대로 들어가요">${ADJ_OFF_TX[+!!adjOff]}</button>` });
  return mine + gs.map((g, i) => sec('adj' + i, g, (g === 'LUT' ? lutRow() : '') + ks.filter(k => R.ADJ[k].g === g).map(k => prop(`<span class="adj-l" data-adj0="${k}" title="두 번 누르면 0으로">${R.ADJ[k].name}</span>`, 'adj_' + k, adjVal(c, k))).join(''), { reset: true })).join('') +
    `<div class="row-btns"><button id="iAdjCopy">조정 복사</button><button id="iAdjPaste" ${adjClip === undefined ? 'disabled' : ''}>조정 붙여넣기</button><button id="iAdjClear">모두 초기화</button></div>
    <div class="row-btns"><button id="iAdjTrack" title="같은 줄에 있는 영상·사진 전부를 지금 값과 똑같이 맞춰요">같은 줄 전체에 적용</button></div>
    <div class="mini">이름을 두 번 누르면 그 값만 0으로 돌아가요.</div>`;
}
// ── 마스크 칸 ──
let MB = { w: 1080, h: 1920 };   // 마스크 값을 px 로 보일 때 기준 (원본 크기)
const maskSel = {};               // 클립 id → 고른 마스크 id
const MASK_TYPES = [['split', '분할'], ['film', '필름 스트립'], ['circle', '원'], ['rect', '직사각형'], ['star', '별'], ['heart', '하트'], ['text', '텍스트']];
const MASK_NAME = Object.fromEntries(MASK_TYPES);
const MASK_ICON = {
  split: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="12" x2="21" y2="12"/>',
  film: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="8.5" x2="21" y2="8.5"/><line x1="3" y1="15.5" x2="21" y2="15.5"/>',
  circle: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="5.2"/>',
  rect: '<rect x="3" y="3" width="18" height="18" rx="2"/><rect x="7.5" y="7.5" width="9" height="9" rx="0.8"/>',
  star: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 6.6l1.6 3.4 3.7.4-2.8 2.5.8 3.7-3.3-1.9-3.3 1.9.8-3.7-2.8-2.5 3.7-.4z"/>',
  heart: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 16.8s-4.8-2.9-4.8-6.1A2.6 2.6 0 0112 9.2a2.6 2.6 0 014.8 1.5c0 3.2-4.8 6.1-4.8 6.1z"/>',
  text: '<path d="M6 6.5h12M12 6.5v11"/>'
};
function maskBaseOf(c) {
  if (c.type === 'compound') return { w: project.width, h: project.height };
  const m = c.shape ? R.shapeSize(c.shape, project.width) : mediaById(c.mediaId), cr = R.cropOf(c);
  if (!m || !m.w) return { w: project.width, h: project.height };
  return { w: m.w * (cr ? 1 - cr.l - cr.r : 1), h: m.h * (cr ? 1 - cr.t - cr.b : 1) };
}
function newMask(c, type) {
  const B = maskBaseOf(c), sq = B.w / B.h;   // 원·별·하트는 화면에서 정사각형이 되게
  const m = { ...R.MASK_DEF, id: 'm' + uid(), type, link: ['circle', 'star', 'heart'].includes(type) };
  if (type === 'film') m.h = 0.3;
  else if (type === 'text') { m.w = 0.8; m.h = 0.8 * sq * 0.3; m.text = '텍스트'; }
  else if (type !== 'split') { m.w = 0.5; m.h = 0.5 * sq; }
  return m;
}
function fitMaskToScreen(c, m) {   // 직사각형 마스크를 화면(캔버스)에 보이는 영상 부분에 딱 맞게 — 클립이 돌아가 있으면 그대로
  const tf = R.transformAt(c, T()), b = clipBox(c, tf); if (!b || Math.abs(Math.sin(tf.rot * Math.PI / 180)) > 0.0001) return;
  const bw = Math.abs(b.w), bh = Math.abs(b.h); if (!bw || !bh) return;
  const l = Math.max(0, b.cx - bw / 2), r = Math.min(project.width, b.cx + bw / 2), t = Math.max(0, b.cy - bh / 2), bt = Math.min(project.height, b.cy + bh / 2);
  if (r <= l || bt <= t) return;
  const ux = Math.cos(tf.rot * Math.PI / 180) < 0 ? -1 : 1, fx = c.flipX ? -1 : 1;
  Object.assign(m, { x: fx * ux * ((l + r) / 2 - b.cx) * 2 / bw, y: -ux * ((t + bt) / 2 - b.cy) * 2 / bh, w: (r - l) / bw, h: (bt - t) / bh, rot: 0, link: false });
  if (c.kfs) for (const f of ['pos', 'size', 'rot']) delete c.kfs[maskG(m, f)];
}
const activeMask = (c) => maskById(c, maskSel[mkKey(c)]) || (c.masks || [])[0] || null;
function maskPaneHtml(c, KN) {
  MB = maskBaseOf(c);
  const ms = c.masks || [], am = activeMask(c);
  if (am) maskSel[mkKey(c)] = am.id;
  const ico = (t) => `<svg viewBox="0 0 24 24">${MASK_ICON[t]}</svg>`;
  let h = `<div class="mk-chips mk-mask">${ms.map((m, i) => `<button class="mk-chip ${m === am ? 'on' : ''}" data-mkid="${m.id}">마스크${i + 1} ${MASK_NAME[m.type] || ''}${m === am ? `<span class="mk-x" data-mkdel="${m.id}" title="이 마스크 지우기">×</span>` : ''}</button>`).join('')}<button class="mk-add" id="iMaskAdd" title="마스크 더하기 (여러 개면 보이는 곳을 합쳐요)">+</button></div>
    <div class="mk-shapes">${MASK_TYPES.map(([t, n]) => `<button class="mk-sh ${am && am.type === t ? 'on' : ''}" data-mkshape="${t}" title="${n}"><span class="mk-ib">${ico(t)}</span><span class="mk-n">${n}</span></button>`).join('')}</div>`;
  if (!am) return h + '<div class="mini" style="margin-top:10px">모양을 고르면 마스크가 생겨요. 여러 개를 더하면 보이는 곳을 합쳐요.</div>';
  const v = maskNow(c, am), G = (f) => maskG(am, f), all = ['pos', 'size', 'rot', 'feather', 'round'].map(G);
  const t = am.type;
  const rows = `
    <div class="prow inline"><div class="pl">반전</div><div class="pc"><button class="kswrow" id="iMaskInv" style="margin:0"><span class="ksw ${am.invert ? 'on' : ''}"></span>${am.invert ? '모양 바깥이 보여요' : '모양 안쪽이 보여요'}</button><span class="spacer"></span>${KN(all)}</div></div>
    <div class="prow inline"><div class="pl">위치</div><div class="pc">${nbox('maskX', v.x, { pre: 'X', cls: 'half' })}${nbox('maskY', v.y, { pre: 'Y', cls: 'half' })}<span class="spacer"></span>${KN(G('pos'))}</div></div>
    <div class="prow inline"><div class="pl">회전</div><div class="pc">${nbox('maskRot', v.rot, { cls: 'half' })}<span class="spacer"></span>${KN(G('rot'))}</div></div>
    ${t === 'split' ? '' : t === 'film'
      ? `<div class="prow inline"><div class="pl">높이</div><div class="pc">${nbox('maskH', v.h, { cls: 'half' })}<span class="spacer"></span>${KN(G('size'))}</div></div>`
      : `<div class="prow inline"><div class="pl">크기</div><div class="pc">${nbox('maskW', v.w, { pre: '↔', cls: 'half' })}<button class="mk-link ${am.link ? 'on' : ''}" id="iMaskLink" title="가로·세로 비율 잠그기">${am.link ? '🔗' : '⛓'}</button>${nbox('maskH', v.h, { pre: '↕', cls: 'half' })}<span class="spacer"></span>${KN(G('size'))}</div></div>`}
    ${prop('페더', 'maskFeather', v.feather, KN(G('feather')))}
    ${t === 'rect' || t === 'star' ? prop('둥근 모서리', 'maskRound', v.round, KN(G('round'))) : `<div class="mk-dis" title="둥근 모서리는 직사각형·별 마스크에서만 써요">${prop('둥근 모서리', 'maskRound', 0, '<span class="kfn"></span>').replace(/data-(k|step)="maskRound"/g, 'disabled tabindex="-1"')}<div class="mini">직사각형·별 마스크에서만 둥글어져요 — 위에서 직사각형이나 별을 고르세요.</div></div>`}
    ${t === 'text' ? `<div class="prow"><div class="pl">글자</div><textarea id="iMaskText" class="txt" rows="2">${escapeHtml(am.text || '')}</textarea></div>` : ''}
    <div class="mini">${t === 'split' ? '선 아래쪽이 보여요. ' : t === 'film' ? '가로 띠 안쪽이 보여요. ' : ''}미리보기의 청록 점선을 끌면 옮겨지고, 점을 끌면 크기·회전이 바뀌어요.</div>`;
  return h + sec('mask', '마스크 설정', rows, { reset: true });
}
// ── 영상에 건 효과 칸 (동영상 탭 「효과」) — 이 클립에만 걸림 ──
function cfProp(u) { const k = efProp(u); P['cf_' + u.key] = P[k]; return 'cf_' + u.key; }
function clipFxPaneHtml(c, KN) {
  const list = c.fxs || [], cur = clipFxOf(c);
  if (cur) fxSel[c.id] = cur.id;
  let h = list.length ? `<div class="mk-chips">${list.map(e => { const E = R.EFFECTS[e.fx]; return `<button class="mk-chip ${e === cur ? 'on' : ''}${e.off ? ' off' : ''}" data-cfx="${e.id}">${escapeHtml((E && E.name) || e.fx)}${e === cur ? `<span class="mk-x" data-cfxdel="${e.id}" title="이 효과 빼기">×</span>` : ''}</button>`; }).join('')}</div>` : '';
  h += sec('cfxadd', '효과 더하기', `<div class="row-btns cfx-add">${Object.entries(R.EFFECTS).map(([k, E]) => `<button data-cfxadd="${k}">${escapeHtml(E.name)}</button>`).join('')}</div>
    <div class="mini">여기서 넣은 효과는 이 클립에만 걸려요. 효과 칸을 타임라인의 이 클립 위로 끌어다 놓아도 돼요. 여러 개면 순서대로 겹쳐 걸려요. (효과 줄에 놓으면 그 아래 줄 전부에 걸려요)</div>`);
  if (!cur) return h;
  const E = R.EFFECTS[cur.fx];
  if (!E) return h + `<p class="mini">이 컴퓨터에는 「${escapeHtml(cur.fx)}」 효과가 없어서 아무것도 안 그려져요.</p>`;
  const ui = E.ui && E.ui.length ? E.ui : [{ title: '값', props: Object.keys(E.def || {}).map(key => ({ key, label: key, min: 0, max: 1, step: 0.01, dec: 2 })) }];
  h += ui.map((g, gi) => sec('cfx' + gi, gi ? g.title : E.name + ' — ' + g.title, g.props.map(u => prop(escapeHtml(u.label), cfProp(u), efNow(c, 'f:' + cur.id + ':' + u.key), KN('f:' + cur.id + ':' + u.key))).join(''))).join('');
  h += `<div class="row-btns"><button id="iCfxReset">기본값으로</button><button id="iCfxOff">${cur.off ? '효과 켜기' : '효과 잠깐 끄기'}</button></div>`;
  return h + `<div class="cfx-mask">${maskPaneHtml(fxMaskView(c, cur), KN)}<div class="mini">마스크를 넣으면 「${escapeHtml(E.name)}」이 그 모양 안에만 걸려요.</div></div>`;
}
// ── 도형 칸 (그리기는 render.js shapeCanvas) ──
function shapeSec(c) {
  const s = (f) => subv(c, 'shape', f), kind = c.shape.kind;
  if (kind === 'sticker') {
    const S = R.STICKERS[c.shape.key]; if (!S) return '';
    const now = R.stickerColors(c.shape), changed = c.shape.color || c.shape.color2;
    return sec('shape', S.name, S.colors.map(([l], i) => `<div class="prow inline"><div class="pl">${l}</div><div class="pc">${colorBtn('iStk' + i, now[i])}</div></div>`).join('') +
      (changed ? '<div class="row-btns"><button id="iStkReset">원래 색으로</button></div>' : '') + prop('움직임 빠르기', 'spSpeed', c.shape.speed || 1));
  }
  return sec('shape', R.SHAPES[kind] || '도형', `${prop('가로', 'spW', s('w'))}${prop('세로', 'spH', s('h'))}
      ${kind === 'rect' ? prop('모서리 둥글게', 'spRound', s('round')) : ''}
      ${kind === 'star' ? prop('꼭짓점 수', 'spPoints', s('points')) + prop('뾰족하게', 'spInner', s('inner')) + prop('끝 둥글게', 'spRound', s('round')) : ''}`) +
    sec('spFill', '채우기', c.shape.noFill ? '' : `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iSpFill', s('fill'))}</div></div>`, { check: !c.shape.noFill }) +
    sec('spLine', '테두리', c.shape.line > 0 ? `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iSpLine', s('lineColor'))}</div></div>${prop('굵기', 'spLine', s('line'))}` : '', { check: c.shape.line > 0 });
}
function segBar(items, on) { return `<div class="seg">${items.map((s, i) => `<button data-segi="${i}" class="${i === on ? 'on' : ''}">${s}</button>`).join('')}</div>`; }
// ── 효과 범위: 메인 영상 칸(기본) · 화면 전체 · 직접 정하기 (render.js effectRect)
function effectRangeSec(c) {
  const r = c.range, mode = r === 'full' ? 'full' : r && typeof r === 'object' ? 'custom' : 'main';
  const o = (v, l) => `<option value="${v}" ${mode === v ? 'selected' : ''}>${l}</option>`;
  let body = `<div class="prow inline"><div class="pl">걸리는 곳</div><div class="pc"><select id="iRange">${o('main', '메인 영상 칸')}${o('full', '화면 전체')}${o('custom', '직접 정하기')}</select></div></div>`;
  if (mode === 'custom') {
    const v0 = rangeNow(c);
    const sl = (k, l, mn, mx, v) => `<div class="prow"><div class="pl">${l}</div><div class="pc"><input type="range" data-rg="${k}" min="${mn}" max="${mx}" step="0.005" value="${v}"><span class="an-v" data-rgv="${k}">${Math.round(v * 100)}%</span></div></div>`;
    body += `<div class="prow inline"><div class="pl">키프레임</div><div class="pc">${kfNav(c, 'range')}</div></div>`;
    body += sl('x', '가로 위치', -2, 2, v0.x) + sl('y', '세로 위치', -2, 2, v0.y) + sl('w', '폭', 0.05, 2, v0.w) + sl('h', '높이', 0.05, 2, v0.h);
  }
  body += `<div class="mini">${mode === 'main' ? '메인 영상 칸에만 걸려요. 템플릿(영상 창 틀)이 있으면 그 창 안으로만 — 템플릿 테두리·제목은 그대로예요.' : mode === 'full' ? '효과 줄보다 아래 줄 화면 전체에 걸려요.' : '정한 칸 안에만 걸려요. ◇로 재생 위치에 칸 키프레임을 넣으면 칸이 시간에 따라 움직여요(손에 든 물건 따라가기).'} 미리보기 점선 칸을 끌면 옮겨지고, 가장자리·모서리를 끌면 크기가 바뀌어요(끌면 「직접 정하기」로).</div>`;
  return sec('efrange', '범위', body);
}
function bindEffectRange(c) {
  const sel = insp.querySelector('#iRange'); if (!sel) return;
  sel.onchange = () => {
    const b = snapshot(), v = sel.value;
    if (v === 'main') delete c.range; else if (v === 'full') c.range = 'full';
    else { const W = project.width, H = project.height, er = R.effectRect({ ...c, range: undefined }, project, T(), sourceFor, W, H) || { x: 0, y: 0, w: W, h: H };
      c.range = { x: +(((er.x + er.w / 2) - W / 2) / (W / 2)).toFixed(3), y: +((H / 2 - (er.y + er.h / 2)) / (H / 2)).toFixed(3), w: +(er.w / W).toFixed(3), h: +(er.h / H).toFixed(3) }; }   // 직접: 지금 메인 영상 칸에서 시작
    commit(b); renderInspector(); requestDraw();
  };
  let before = null;
  insp.querySelectorAll('[data-rg]').forEach(inp => {
    inp.oninput = () => { if (!before) before = snapshot(); setRangeVal(c, { [inp.dataset.rg]: +inp.value }); insp.querySelector(`[data-rgv="${inp.dataset.rg}"]`).textContent = Math.round(inp.value * 100) + '%'; requestDraw(); };
    inp.onchange = () => { if (before) { commit(before); before = null; } };
  });
}
// ── 글자 애니메이션 탭 (인·아웃) — 그리는 건 render.js(TEXT_ANIMS), 개인 파일이 registerTextAnim 으로 더 넣을 수 있음(내 전용 표시)
let animSide = 'in', animTileRaf = 0, animPrevTimer = 0;
const ANIM_TILE = { w: 144, h: 96, sample: '이거 실화', loop: 2.6, dur: 1.2 };
// 애니메이션마다 고정한 길이: userData/my-anim-durs.json = { 'in:키': 초, 'out:키': 초 } (저장소 밖 개인 파일). 고를 때 그 길이로 들어감 (2026-12-21 사용자)
const animPinFile = () => path.join(PATHS.userData, 'my-anim-durs.json');
function animPins() { try { const o = JSON.parse(fs.readFileSync(animPinFile(), 'utf8')); return Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => typeof v === 'number' && v > 0)); } catch { return {}; } }
function setAnimPin(k, v) { const o = animPins(); if (v == null) delete o[k]; else o[k] = v; try { fs.writeFileSync(animPinFile(), JSON.stringify(o, null, 1)); return true; } catch (e) { toast('길이를 저장하지 못했어요: ' + e.message, 5000); return false; } }
const fmtAnLen = (v) => v >= R.ANIM_FULL ? '끝까지' : v.toFixed(2) + '초';
function animPinHtml(key, len) {
  const p = animPins()[key], off = p != null && Math.abs(p - len) > 0.004;
  return `<label class="chkrow" title="다음부터 이 애니메이션을 고르면 이 길이로 들어가요. 이미 넣은 자막은 그대로예요"><input type="checkbox" id="iAnPin" ${p != null ? 'checked' : ''}> ${p != null ? (p >= R.ANIM_FULL ? '끝까지 고정됨' : p.toFixed(2) + '초로 고정됨') : '이 길이로 고정'}</label>${off ? `<button id="iAnPinSet">${len >= R.ANIM_FULL ? '끝까지로' : len.toFixed(2) + '초로'} 바꾸기</button>` : ''}`;
}
function animPaneHtml(c) {
  const side = animSide, a = c.anim || {}, cur = a[side] || '';
  const list = Object.entries(R.TEXT_ANIMS).filter(([, s]) => s.side === side || s.side === 'both');
  const none = '<svg class="ic" viewBox="0 0 24 24" style="width:22px;height:22px;color:#8a8a90"><circle cx="12" cy="12" r="8"/><path d="M6.4 6.4l11.2 11.2"/></svg>';
  const tiles = [['', { name: '없음' }], ...list].map(([k, s]) => `<button class="an-tile ${k === cur ? 'on' : ''}" data-an="${k}" title="${escapeHtml(s.name)}${s.mine ? ' — 내 전용(개인 파일 my-effects.js)' : ''}"><div class="an-box">${k ? '<canvas></canvas>' : none}${s.mine ? '<span class="an-mine">내 전용</span>' : ''}</div><div class="an-nm">${escapeHtml(s.name)}</div></button>`).join('');
  const spec = cur && R.TEXT_ANIMS[cur];
  const dk = side === 'in' ? 'inDur' : 'outDur', dv = R.animLen(a, side);
  const curCh = a.cursor == null ? R.ANIM_DEF.cursor : a.cursor;
  let ctl = '';
  if (spec) {
    ctl += `<div class="prow"><div class="pl">길이</div><div class="pc"><input type="range" id="iAnDur" min="0.1" max="${Math.max(0.2, Math.min(5, c.dur)).toFixed(2)}" step="0.05" value="${dv}"><span class="an-v" id="iAnDurV">${fmtAnLen(dv)}</span></div></div><div class="an-pin" id="iAnPinRow">${animPinHtml(side + ':' + cur, dv)}</div>`;
    if (spec.cursor) ctl += `<div class="prow inline"><div class="pl">커서</div><div class="pc"><select id="iAnCur"><option value="_" ${curCh === '_' ? 'selected' : ''}>_</option><option value="|" ${curCh === '|' ? 'selected' : ''}>|</option><option value="" ${curCh === '' ? 'selected' : ''}>없음</option></select><label class="chkrow" style="margin:0 0 0 12px"><input type="checkbox" id="iAnBlink" ${a.blink !== false ? 'checked' : ''}> 다 친 뒤 깜박임</label></div></div>`;
    ctl += `<div class="mini">글꼴·색·테두리는 「텍스트」 탭 값 그대로 따라가요.${spec.mine ? ' 이 애니메이션은 개인 파일에 있어서 이 컴퓨터에서만 보여요.' : ''}</div>`;
  }
  return segBar(['인', '아웃'], side === 'in' ? 0 : 1).replace(/data-segi=/g, 'data-anside=') + `<div class="an-grid">${tiles}</div>${ctl ? `<div class="an-ctl">${ctl}</div>` : ''}`;
}
function animDurs(c) {
  const a = c.anim || {}, I = a.in && R.TEXT_ANIMS[a.in], O = a.out && R.TEXT_ANIMS[a.out];
  let i = I ? R.animLen(a, 'in', c.dur) : 0, o = O ? R.animLen(a, 'out', c.dur) : 0;
  if (i + o > c.dur && c.dur > 0) { const r = c.dur / (i + o); i *= r; o *= r; }
  return { i, o };
}
// 고르면 그 부분만 한 번 재생해서 보여 줌
function previewAnim(c, side) {
  clearTimeout(animPrevTimer);
  const { i, o } = animDurs(c);
  if (side === 'in' ? !i : !o) return;
  const t0 = side === 'in' ? c.start : Math.max(c.start, c.start + c.dur - o - 0.3), t1 = side === 'in' ? Math.min(c.start + c.dur, c.start + i + 0.5) : c.start + c.dur - frame();
  seek(t0); player.play();
  animPrevTimer = setTimeout(() => { if (player.playing) { player.pause(); seek(t1); } }, Math.max(100, (t1 - t0) * 1000));
}
function bindAnimPane(c) {
  const commit = (b, force) => { mirrorMulti(b, force); commitRoot(b); };
  const pane = insp.querySelector('[data-pane="anim"]'); if (!pane) return;
  pane.querySelectorAll('[data-anside]').forEach(b => b.onclick = () => { animSide = +b.dataset.anside ? 'out' : 'in'; renderInspector(); });
  const setAnim = (fn, preview, force) => {
    const before = snapshot(); c.anim = Object.assign({}, c.anim || {}); fn(c.anim);
    for (const k of Object.keys(c.anim)) if (c.anim[k] == null) delete c.anim[k];
    if (!c.anim.in && !c.anim.out) delete c.anim;
    commit(before, force); renderInspector(); requestDraw();
    if (preview) previewAnim(c, animSide);
  };
  pane.querySelectorAll('.an-tile').forEach(b => b.onclick = () => {
    const key = b.dataset.an || null, dk = animSide + 'Dur', pins = animPins(), pin = key ? pins[animSide + ':' + key] : null;
    setAnim(a => {
      const old = pins[animSide + ':' + a[animSide]];
      a[animSide] = key;
      if (pin != null) a[dk] = pin; else if (a[dk] >= R.ANIM_FULL || (old != null && a[dk] === old)) a[dk] = null;   // 전 애니메이션의 고정 길이가 딴 애니메이션에 남지 않게
    }, !!key, pin != null ? [['anim', animSide], ['anim', dk]] : []);   // 여러 개 골랐을 때 길이가 저마다 달랐어도 모두 고정 길이로
  });
  const dur = pane.querySelector('#iAnDur');
  if (dur) {
    const dk = animSide === 'in' ? 'inDur' : 'outDur', pinKey = animSide + ':' + c.anim[animSide], row = pane.querySelector('#iAnPinRow');
    const full = (R.TEXT_ANIMS[c.anim[animSide]] || {})[dk] >= R.ANIM_FULL;   // 계속되는 애니메이션은 막대 맨 끝 = 자막 끝까지
    const bindPin = () => {
      const redo = () => { row.innerHTML = animPinHtml(pinKey, R.animLen(c.anim, animSide)); bindPin(); }, len = () => Math.round(R.animLen(c.anim, animSide) * 1000) / 1000;
      const cb = row.querySelector('#iAnPin'), set = row.querySelector('#iAnPinSet');
      cb.onchange = () => { setAnimPin(pinKey, cb.checked ? len() : null); redo(); };
      if (set) set.onclick = () => { setAnimPin(pinKey, len()); redo(); };
      dur.redoPin = redo;
    };
    bindPin();
    let before = null;
    dur.oninput = () => { if (!before) before = snapshot(); c.anim[dk] = full && +dur.value >= +dur.max - 0.001 ? R.ANIM_FULL : +dur.value; pane.querySelector('#iAnDurV').textContent = fmtAnLen(c.anim[dk]); requestDraw(); };
    dur.onchange = () => { if (before) { commit(before); before = null; } dur.redoPin(); previewAnim(c, animSide); };
  }
  const cs = pane.querySelector('#iAnCur'); if (cs) cs.onchange = () => setAnim(a => { a.cursor = cs.value; });
  const bl = pane.querySelector('#iAnBlink'); if (bl) bl.onchange = () => setAnim(a => { a.blink = bl.checked ? null : false; });
  startAnimTiles(c, pane);
}
// 탭 칸 미리보기: 탭이 보이는 동안 전부 계속 움직임 (고른 자막의 글꼴·색 그대로)
function startAnimTiles(c, pane) {
  cancelAnimationFrame(animTileRaf);
  const cvs = [...pane.querySelectorAll('.an-tile canvas')];
  if (!cvs.length) return;
  const T_ = ANIM_TILE, VW = 1080, VH = VW * T_.h / T_.w, side = animSide, a = c.anim || {};
  const tf = { x: 0, y: 0, scale: 1, rot: 0, opacity: 1 };
  const base = { type: 'text', id: 'antile', text: T_.sample, font: c.font, color: c.color, stroke: c.stroke, shadow: c.shadow, bold: c.bold, italic: c.italic, letterSpacing: c.letterSpacing, underline: c.underline, maxWidth: 3, size: 10, dur: T_.loop };
  const m = document.createElement('canvas').getContext('2d'), b = R.textBounds(m, base, tf, VW, VH);
  base.size = Math.min(10 * VW * 0.78 / Math.max(1, b.w), 10 * VH * 0.5 / Math.max(1, b.h));
  const items = cvs.map(cv => { cv.width = T_.w; cv.height = T_.h; const k = cv.closest('.an-tile').dataset.an;
    return { g: cv.getContext('2d'), clip: { ...base, anim: side === 'in' ? { in: k, inDur: T_.dur, cursor: a.cursor, blink: a.blink } : { out: k, outDur: T_.dur, cursor: a.cursor, blink: a.blink } } }; });
  const t0 = performance.now();
  const loop = (now) => {
    if (!pane.isConnected) return;
    if (!pane.classList.contains('hidden')) {
      const t = ((now - t0) / 1000) % T_.loop;
      for (const it of items) {
        it.g.setTransform(1, 0, 0, 1, 0, 0); it.g.clearRect(0, 0, T_.w, T_.h); it.g.setTransform(T_.w / VW, 0, 0, T_.w / VW, 0, 0);
        try { R.drawText(it.g, it.clip, tf, VW, VH, t); } catch (e) { }
      }
    }
    animTileRaf = requestAnimationFrame(loop);
  };
  animTileRaf = requestAnimationFrame(loop);
}
function seg(items) { return `<div class="seg">${items.map((s, i) => `<button class="${i === 0 ? 'on' : ''}">${s}</button>`).join('')}</div>`; }

function projectPane() {
  const d = R.projectDuration(project);
  const hasTts = typeof ttsBlockHtml === 'function', tab = hasTts && localStorage.getItem('projTab') === 'tts' ? 'tts' : 'proj';
  return `<div class="itabs"><button data-ptab="proj" class="${tab === 'proj' ? 'on' : ''}">프로젝트</button>${hasTts ? `<button data-ptab="tts" class="${tab === 'tts' ? 'on' : ''}">TTS</button>` : ''}</div>
    <div class="ibody">${hasTts ? `<div class="ipane ${tab === 'tts' ? '' : 'hidden'}" data-ppane="tts">${ttsBlockHtml(null)}</div>` : ''}<div class="ipane ${tab === 'proj' ? '' : 'hidden'}" data-ppane="proj"><div class="empty-proj">
      <h3 class="sel-text" title="끌어서 골라 ⌘C로 복사">${escapeHtml(root.name)}</h3>
      <div class="kv">
        <span class="k">비율</span><span>${project.width > project.height ? '16:9 (가로)' : '9:16'}</span>
        <span class="k">해상도</span><span>${project.width} × ${project.height}</span>
        <span class="k">프레임 속도</span><span>${project.fps}fps</span>
        <span class="k">길이</span><span>${d ? d.toFixed(2) + '초' : '-'}</span>
        <span class="k">클립</span><span>${project.clips.length}개 · 트랙 ${project.tracks.length}개</span>
        <span class="k">저장</span><span>편집하면 자동으로 저장돼요</span>
      </div>
      <h3>한 번에</h3>
      <div class="row-btns" style="margin-bottom:16px"><button id="pFxAll">모든 자막에 등장 효과·「!」 떨림</button><button id="pSfxAll">효과음 음량 맞추기</button><button id="pPrune">빈 트랙 정리</button><button id="pGSpeed">전체 배속 바꾸기 (지금 ${globalSpeedNow()}×)</button></div>
      <h3 class="keys-h">단축키 <input type="text" class="km-q" id="keysQ" placeholder="검색 (예: 정렬, 자르기, ⌘Z)" value="${typeof keysQ === 'string' ? escapeHtml(keysQ) : ''}"></h3>
      <div class="keys">
        ${typeof keysHelpHtml === "function" ? keysHelpHtml() : ""}
      </div>
      <p class="mini" style="margin-top:14px">미리보기에서 끌면 위치, 모서리 손잡이는 크기, 아래 동그라미는 회전이에요. 휠은 크기, Shift+휠은 회전.</p>
    </div></div></div>`;
}

// 여러 클립 배속(지금 배속에 곱하기) 칸 — 섞어 고른 「여러 클립」 창과, 영상끼리·소리끼리 고른 창 맨 위에 같이 씀
function multiSpeedSec(cs) {
        const av = cs.filter(c => c.type === 'video' || c.type === 'audio'); if (!av.length) return '';
        const sps = [...new Set(av.map(c => +(c.speed || 1).toFixed(2)))];
        const muls = [...new Set(av.map(c => +gsMul(c).toFixed(2)))], one = muls.length === 1 ? muls[0] : null;
        return sec('mspeed', `배속 (영상·소리 ${av.length}개)`, `<div class="prow"><div class="pl">기준 배속에 곱하기</div><div class="pc"><div class="nbox"><input class="num" id="iMSpeed" value="${one == null ? '' : one}" placeholder="여러 값"><span class="u">×</span></div></div></div>
          <div class="prow"><div class="pl">자주 쓰는 배속</div><div class="chips">${speedChipsHtml('msp', one)}</div></div>
          <div class="mini">지금 배속: ${sps.slice(0, 6).map(x => x + 'x').join(' · ')}${sps.length > 6 ? ' …' : ''}. 숫자는 늘 기준(그룹 배속 걸기 전 배속) × 숫자예요 — 0.8배 컷에 1.2 → 0.96배, 다시 1.1 → 0.88배, 1 → 0.8배로 돌아와요. 컷 길이가 같은 비율로 바뀌고 뒤쪽 클립·템플릿 끝이 따라가요. 떼어 낸 원본 소리도 같이, 음 높이는 그대로예요.</div>`);
}
function bindMultiSpeed() {
  const mi = $('#iMSpeed'); if (!mi) return;
  mi.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') mi.blur(); }); mi.addEventListener('focus', () => mi.select()); mi.addEventListener('change', () => { const v = parseFloat(mi.value); if (v > 0) speedMany(v); else renderInspector(); });
  bindSpeedChips('msp', speedMany);
}
// 속성 창을 다시 그려도(체크·버튼·값 바꾸기) 같은 클립·같은 탭이면 스크롤 자리 그대로 — 안 그러면 누를 때마다 맨 위로 튐
let inspKey = '';
function renderInspector() {
  if (textSel && (selection.length !== 1 || selection[0] !== textSel.id)) textSel = null;
  const body0 = insp.querySelector('.ibody'), st = body0 ? body0.scrollTop : 0;
  const tabKey = () => { const t = insp.querySelector('.itabs .on'); return selection.join(',') + '|' + (t ? t.textContent : ''); };
  const k0 = inspKey;
  renderInspectorInner(); refreshTransPane(true);
  inspKey = tabKey();
  const b = insp.querySelector('.ibody');
  if (b && inspKey === k0) b.scrollTop = st;
}
function renderInspectorInner() {
  const cs = selClips();
  if (!cs.length) {
    insp.innerHTML = projectPane();
    $('#pFxAll').onclick = () => applyTextFx(allTexts());
    $('#pSfxAll').onclick = () => normalizeSfx([]);
    $('#pGSpeed').onclick = globalSpeedDialog;
    $('#pPrune').onclick = () => { const b = snapshot(); const n = pruneEmptyTracks(); if (n) { commit(b); renderTimeline(); } toast(n ? `빈 트랙 ${n}개를 지웠어요` : '빈 트랙이 없어요'); };
    insp.querySelectorAll('[data-ptab]').forEach(b => b.onclick = () => { localStorage.setItem('projTab', b.dataset.ptab); insp.querySelectorAll('[data-ptab]').forEach(x => x.classList.toggle('on', x === b)); insp.querySelectorAll('[data-ppane]').forEach(x => x.classList.toggle('hidden', x.dataset.ppane !== b.dataset.ptab)); });
    if (typeof ttsBind === 'function') ttsBind(null);
    return;
  }
  const sameKind = cs.length > 1 && ['text', 'video', 'audio', 'image'].includes(cs[0].type) && cs.every(x => x.type === cs[0].type && !x.shape === !cs[0].shape);
  multiCtx = sameKind ? { pid: cs[0].id, ids: cs.map(x => x.id) } : null;
  if (cs.length > 1 && !sameKind) {
    insp.innerHTML = `<div class="itabs"><button class="on">${cs.length}개 선택</button></div>
      <div class="ibody">${sec('multi', '여러 클립', `<div class="row-btns"><button id="iMatch">${icon('match', 'sm')} 영상 속도를 나레이션 길이에 맞추기</button><button id="iNormAll">고른 클립 음량 맞추기</button><button id="iSfxAll">고른 소리를 효과음으로 맞추기</button><button id="iFxAll">고른 자막에 효과</button></div><p class="mini">여러 개를 한 번에 옮기거나 지울 수 있어요.</p>`)}${multiSpeedSec(cs)}</div>`;
    bindMultiSpeed();
    $('#iMatch').onclick = matchLength; $('#iNormAll').onclick = () => normalizeClips(); $('#iSfxAll').onclick = () => normalizeSfx(); $('#iFxAll').onclick = () => applyTextFx(); return;
  }
  const c = cs[0];
  const panes = [];
  const tf = R.transformAt(c, T());
  const hasKf = TF_GROUPS.some(g => kfList(c, g).length);
  const KN = (g) => kfNav(c, g);
  const transformSec = () => sec('tf', '변형', `
      ${prop('확대', 'scale', tf.scale, KN('scale'))}
      <div class="prow inline"><div class="pl">위치</div><div class="pc">${nbox('x', tf.x, { pre: 'X', cls: 'half' })}${nbox('y', tf.y, { pre: 'Y', cls: 'half' })}<span class="spacer"></span>${KN('pos')}</div></div>
      ${kfList(c, 'pos').length ? `<button class="kswrow" id="iMoveAll" title="미리보기에서 끌 때 위치 키프레임을 전부 같은 만큼 옮겨요 (흔들림 모양은 그대로, 자리만). 꺼져 있으면 재생 위치의 키프레임 하나만 바뀌어요. Alt를 누르고 끌면 그때만 반대로. 설정 창의 같은 항목과 같아요."><span class="ksw ${localStorage.getItem('moveAllKf') === '1' ? 'on' : ''}"></span>끌 때 모두 함께 옮기기 <span class="mini">(Alt = 반대)</span></button>` : ''}
      <div class="prow inline"><div class="pl">회전</div><div class="pc">${nbox('rot', tf.rot, { cls: 'half' })}<span class="spacer"></span>${KN('rot')}</div></div>
      <div class="align">
        <button data-al2="left" title="왼쪽 맞춤">${alignIcon('left')}</button><button data-al2="hc" title="가로 가운데">${alignIcon('hc')}</button><button data-al2="right" title="오른쪽 맞춤">${alignIcon('right')}</button>
        <button data-al2="top" title="위 맞춤">${alignIcon('top')}</button><button data-al2="vc" title="세로 가운데">${alignIcon('vc')}</button><button data-al2="bottom" title="아래 맞춤">${alignIcon('bottom')}</button>
      </div>
      ${isSticker(c) ? `<div class="row-btns"><button id="iFlip">좌우 반전</button></div>` : c.shape ? `<div class="row-btns"><button id="iShapeFit">화면에 꽉 차게</button></div>` : c.type === 'video' || c.type === 'image' ? `<div class="row-btns"><button id="iCover">꽉 채우기</button><button id="iContain">맞추기</button><button id="iFlip">좌우 반전</button></div>` : ''}
      ${hasKf ? `<div class="mini">키프레임 ${kfTimes(c, TF_GROUPS).length}곳 · 키프레임이 있는 값은 바꾸면 재생 위치에 키프레임이 생겨요 <button class="kf-btn" id="iKfClear">모두 지우기</button></div>` : ''}`,
    { reset: true, kf: kfNav(c, TF_GROUPS) });
  if (tf.opacity !== 1 || c.blur || kfList(c, 'opacity').length) blendUsed = c.id;
  const blendSec = () => sec('blend', '혼합', prop('불투명도', 'opacity', tf.opacity, KN('opacity')) + prop('흐리게', 'blur', c.blur || 0), { reset: true, kf: KN('opacity'), fold: blendUsed !== c.id });   // 안 쓰면 접어 둠 (2026-12-30 사용자)

  if (c.type === 'text') {
    const fonts = [...fontFiles.keys()].sort((a, b) => (/Gmarket/.test(b) - /Gmarket/.test(a)) || (/[가-힣]/.test(fontLabel(b)) - /[가-힣]/.test(fontLabel(a))) || fontLabel(a).localeCompare(fontLabel(b), 'ko'));
    if (!fonts.includes(c.font)) fonts.unshift(c.font);
    panes.push(['text', '텍스트', seg(['기본']) +
      sec('txt', '텍스트', `<textarea class="txt" id="iText">${escapeHtml(c.text || '')}</textarea><div class="mini hidden" id="iPartHint"></div>
        <div class="prow inline"><div class="pl">글꼴</div><div class="pc"><button id="iFont" class="fontpick" data-fonts="${escapeHtml(JSON.stringify(fonts))}" title="${escapeHtml(path.basename(fontFiles.get(c.font) || c.font || ''))}"><span>${escapeHtml(fontLabel(c.font))}${fontFiles.has(c.font) ? '' : ' (이 PC에 없음)'}</span><svg class="ic"><use href="#i-chevdown"/></svg></button><button id="iFontAdd" class="kf-btn" title="ttf·otf 글꼴 파일을 골라 추가 (창에 끌어다 놓아도 됨)">+ 추가</button></div></div>
        ${prop('글자 크기', 'size', c.size)}
        <div class="prow inline"><div class="pl">패턴</div><div class="pc"><button id="iBold" class="tgl ${c.bold > 0 ? 'on' : ''}" title="굵게"><b>B</b></button><button id="iItalic" class="tgl ${c.italic ? 'on' : ''}" title="기울임"><i>I</i></button><button id="iUnder" class="tgl ${c.underline ? 'on' : ''}" title="밑줄 (글자 색 · 빛 번짐도 같이 받음, 강냉컷 전용)"><u>U</u></button>
          <span class="spacer"></span><button data-al="left" class="tgl ${c.align === 'left' ? 'on' : ''}">왼쪽</button><button data-al="center" class="tgl ${!c.align || c.align === 'center' ? 'on' : ''}">가운데</button><button data-al="right" class="tgl ${c.align === 'right' ? 'on' : ''}">오른쪽</button></div></div>
        <div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iColor', c.color || '#ffffff', '색 고르기 — 글자 일부를 드래그로 골라 두면 그 부분만 바뀌어요 (스포이드·내 색상)')}</div></div>
        ${prop('세로 늘리기', 'scaleY', c.scaleY == null ? 1 : c.scaleY)}
        ${prop('자간', 'letterSpacing', c.letterSpacing || 0)}
        ${prop('줄 간격', 'lineSpacing', c.lineSpacing || 0)}`) +
      transformSec() +
      sec('fx', '자막 효과', `<div class="row-btns"><button id="iFxPop">등장 효과</button><button id="iFxBang">등장 + 「!」 떨림</button><button id="iFxOff">효과 빼기</button></div>
        <div class="mini">쇼츠 도구(add_text_motion)와 같은 값: 등장 0.8배 → 1.08배(0.05초) → 제 크기(0.083초). 「!」가 있으면(분홍 빼고) 0.5초 한 바퀴 위치 떨림을 끝까지 반복.</div>
        <label class="chkrow"><input type="checkbox" id="iFitW" ${c.fitWidth ? 'checked' : ''}> 제목 폭 맞추기 — 가장 긴 줄이 화면 폭 95%가 되게 글자 크기 자동</label>`) +
      sec('stroke', '테두리', c.stroke ? `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iStrokeC', c.stroke.color || '#000000')}</div></div>${prop('굵기', 'strokeW', c.stroke.w)}` : '', { check: !!c.stroke }) +
      sec('stroke2', '바깥 테두리', c.stroke2 ? `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iSt2C', subv(c, 'stroke2', 'color'))}</div></div>${prop('굵기', 'st2W', subv(c, 'stroke2', 'w'))}${prop('흐림', 'st2Blur', subv(c, 'stroke2', 'blur'))}<div class="mini">첫 테두리 바깥에 한 겹 더</div>` : '', { check: !!c.stroke2 }) +
      sec('rays', '빗살 빛', c.rays ? `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iRyC', subv(c, 'rays', 'color'))}</div></div>${prop('불투명도', 'ryAlpha', subv(c, 'rays', 'alpha'))}<label class="chkrow"><input type="checkbox" id="iRyGlyph" ${c.rays.shape === 'glyph' ? 'checked' : ''}> 글자 모양 따라 뻗기</label>${c.rays.shape === 'glyph' ? prop('길이', 'ryLen', subv(c, 'rays', 'len')) : prop('가로', 'ryW', subv(c, 'rays', 'w')) + prop('세로', 'ryH', subv(c, 'rays', 'h'))}${prop('각도', 'ryAngle', subv(c, 'rays', 'angle'))}${prop('빛 번짐', 'ryGlow', subv(c, 'rays', 'glow'))}<div class="mini">글자 뒤 만화식 빗살</div>` : '', { check: !!c.rays }) +
      sec('shadow', '그림자', c.shadow ? `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iShC', subv(c, 'shadow', 'color'))}</div></div>
        ${prop('불투명도', 'shAlpha', subv(c, 'shadow', 'alpha'))}${prop('흐림', 'shBlur', subv(c, 'shadow', 'blur'))}${prop('거리', 'shDist', subv(c, 'shadow', 'dist'))}${prop('각도', 'shAngle', subv(c, 'shadow', 'angle'))}` : '', { check: !!c.shadow }) +
      sec('glow', '글로우', c.glow ? `<div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iGlC', subv(c, 'glow', 'color'))}</div></div>
        ${prop('채도', 'glStrength', subv(c, 'glow', 'strength'))}${prop('범위', 'glRange', subv(c, 'glow', 'range'))}${prop('Y-오프셋', 'glOffY', subv(c, 'glow', 'oy'))}${prop('X-오프셋', 'glOffX', subv(c, 'glow', 'ox'))}` : '', { check: !!c.glow }) +
      sec('bg', '배경', c.bg ? `<div class="bgmodes"><button data-bgmode="block" class="${bgv(c, 'mode') !== 'lines' ? 'on' : ''}" title="글자 전체를 한 상자로"><span class="bgm-ico blk">ABC<br>AB</span></button><button data-bgmode="lines" class="${bgv(c, 'mode') === 'lines' ? 'on' : ''}" title="줄마다 글자 폭에 맞춰"><span class="bgm-ico">ABC<br><i>AB</i></span></button></div>
        <div class="prow inline"><div class="pl">색상</div><div class="pc">${colorBtn('iBgC', bgv(c, 'color'))}</div></div>
        ${prop('불투명도', 'bgAlpha', bgv(c, 'alpha'))}${prop('둥근 직사각형', 'bgRadius', bgv(c, 'radius'))}${prop('높이', 'bgPadY', bgv(c, 'padY'))}${prop('너비', 'bgPadX', bgv(c, 'padX'))}${prop('Y-오프셋', 'bgOffY', bgv(c, 'oy'))}${prop('X-오프셋', 'bgOffX', bgv(c, 'ox'))}
        <div class="prow inline"><div class="pl">테두리 색</div><div class="pc">${colorBtn('iBgLC', bgv(c, 'lineColor'))}</div></div>${prop('테두리 두께', 'bgLineW', bgv(c, 'lineW'))}
        <div class="prow inline"><div class="pl">말꼬리</div><div class="pc bgtails">${[['', '없음'], ['left', '왼쪽 아래'], ['right', '오른쪽 아래'], ['sideL', '왼쪽 옆'], ['sideR', '오른쪽 옆']].map(([v, n]) => `<button data-bgtail="${v}" class="tgl ${bgv(c, 'tail') === v ? 'on' : ''}">${n}</button>`).join('')}</div></div>${bgv(c, 'tail') ? prop('말꼬리 크기', 'bgTail', bgv(c, 'tailSize')) : ''}` : '', { check: !!c.bg }) +
      sec('tone2', '두 가지 색 (위·아래)', c.tone2 ? `<div class="prow inline"><div class="pl">다른 색</div><div class="pc">${colorBtn('iT2Color', c.tone2.color || '#ffffff')} <select id="iT2Side"><option value="bottom" ${c.tone2.side !== 'top' ? 'selected' : ''}>아래쪽에</option><option value="top" ${c.tone2.side === 'top' ? 'selected' : ''}>위쪽에</option></select></div></div>
        <div class="prow inline"><div class="pl">경계 위치</div><div class="pc"><input type="range" id="iT2Line" ${c.tone2.em ? 'min="-0.6" max="0.6" step="0.01"' : 'min="-0.06" max="0.06" step="0.002"'} value="${c.tone2.line || 0}"></div></div>
        <div class="prow inline"><div class="pl">흐림</div><div class="pc"><input type="range" id="iT2Feather" ${c.tone2.em ? 'min="0" max="3" step="0.05"' : 'min="0" max="0.5" step="0.01"'} value="${c.tone2.feather || 0}"></div></div>
        <div class="mini">글자 가운데를 지나는 선 한쪽을 다른 색으로 — 테두리·그림자도 그쪽 모양으로 바꾸려면 프리셋에서 가져오세요.</div>` : '', { check: !!c.tone2 })]);
    panes.push(['anim', '애니메이션', animPaneHtml(c)]);
  } else if (c.type === 'video' || c.type === 'image' || (c.type === 'compound' && !audOnly(c))) {
    const segIdx = segSel[c.type] || 0;
    const maskPane = segIdx === 2 ? maskPaneHtml(c, KN) : '';   // 마스크 칸은 한 번에 하나만 (클립 마스크 · 효과 마스크 — 같은 단추 id)
    const cr = c.crop || {};
    const cropPane = c.type === 'compound' ? '<div class="mini" style="margin-top:10px">복합 클립은 자르기를 못 해요.</div>' : sec('crop', '자르기', `${prop('왼쪽', 'cropL', cr.l || 0)}${prop('오른쪽', 'cropR', cr.r || 0)}${prop('위', 'cropT', cr.t || 0)}${prop('아래', 'cropB', cr.b || 0)}
        <div class="row-btns"><button id="iCropCover">자른 화면으로 꽉 채우기</button></div><div class="mini">원본에서 잘라 낸 부분은 안 보이고, 남은 화면이 클립 크기가 돼요.</div>`, { reset: true });
    panes.push(['video', isSticker(c) ? '애니메이션' : c.shape ? '도형' : c.type === 'image' ? '이미지' : '동영상', segBar(['기본', '자르기', '마스크', '효과'], segIdx) +
      `<div class="segpane ${segIdx === 0 ? '' : 'hidden'}" data-segpane="0">` + (c.shape ? shapeSec(c) : '') + transformSec() + blendSec() +
      (c.type !== 'compound' && !c.shape ? sec('bgblur', '배경 흐림 채우기', c.bgBlur ? `${prop('흐림', 'bgBlurAmt', c.bgBlur.amt == null ? 0.5 : c.bgBlur.amt)}${prop('어둡게', 'bgBlurDim', c.bgBlur.dim == null ? 0.15 : c.bgBlur.dim)}<div class="mini">같은 장면을 화면에 꽉 차게 키워 흐리게 뒤에 깔아요 — 영상을 억지로 늘리지 않고 빈칸을 채울 때. 클립 크기·위치는 그대로.</div>` : '<div class="mini">켜면 빈칸(검은 부분)을 같은 장면을 흐리게 키워 채워요.</div>', { check: !!c.bgBlur }) : '') +
      (c.type === 'compound' ? sec('cmp', '복합 클립', `<div class="row-btns"><button id="iEnter">안으로 들어가기</button><button id="iUnwrap">복합 클립 풀기</button><button id="iFitEnd">끝까지 늘리기</button></div>
        ${!scopePath.length ? `<label class="chkrow"><input type="checkbox" id="iAutoFit" ${c.autoFit ? 'checked' : ''}> 영상 길이에 자동으로 맞추기</label>` : ''}<div class="mini">안쪽 클립 ${c.clips.length}개 · 두 번 눌러도 들어가요 · 단축키 Alt+G 만들기, Alt+Shift+G 풀기</div>`) : '') +
      (c.type === 'image' && !c.shape ? sec('img', '이미지', `<div class="row-btns"><button id="iReplace">이미지 바꾸기</button></div><div class="mini">템플릿의 「작품 로고」 자리는 여기서 작품마다 바꿔 넣으세요.</div>`) : '') +
      `</div><div class="segpane ${segIdx === 1 ? '' : 'hidden'}" data-segpane="1">${cropPane}</div><div class="segpane ${segIdx === 2 ? '' : 'hidden'}" data-segpane="2">${maskPane}</div><div class="segpane ${segIdx === FX_SEG ? '' : 'hidden'}" data-segpane="3">${segIdx === FX_SEG ? clipFxPaneHtml(c, KN) : ''}</div>`]);
  }
  if (canAdj(c)) panes.push(['adj', '조정', adjPaneHtml(c)]);
  if (c.type === 'compound') {
    panes.push(['audio', '오디오', seg(['기본']) + sec('aud', '기본', prop('볼륨', 'volume', R.volumeAt(c, T()), KN('volume')), { reset: true, kf: KN('volume') }) +
      sec('audact', '작업', `<div class="row-btns"><button id="iMute">${c.muted ? '소리 켜기' : '소리 끄기'}</button></div>`) +
      (audOnly(c) ? sec('cmp', '복합 클립', `<div class="row-btns"><button id="iEnter">안으로 들어가기</button><button id="iUnwrap">복합 클립 풀기</button></div><div class="mini">안쪽 소리 ${c.clips.length}개 · 두 번 눌러도 들어가요</div>`) : '')]);
  }
  if (c.type === 'video' && c.noAudio) {
    panes.push(['audio', '오디오', seg(['기본']) + sec('audact', '오디오 분리됨', `<div class="mini" style="line-height:1.7">이 영상의 소리는 떼어 내서 <b>오디오 트랙의 클립</b>으로 옮겼어요. 이 컷에는 소리가 없어요.<br>볼륨·페이드는 그 오디오 클립을 골라서 조절하세요.</div><div class="row-btns"><button id="iReattach">오디오 복구</button><button id="iSlowA">슬로+원래 소리</button></div>`)]);
  }
  if ((c.type === 'video' && !c.noAudio) || c.type === 'audio') {
    const fmax = Math.max(0.1, +(c.dur / 2).toFixed(1));
    panes.push(['audio', '오디오', seg(['기본']) +
      sec('aud', '기본', `${prop('볼륨', 'volume', R.volumeAt(c, T()), KN('volume'))}
        ${prop('페이드 인', 'fadeIn', c.fadeIn || 0).replace('max="3"', `max="${fmax}"`)}
        ${prop('페이드 아웃', 'fadeOut', c.fadeOut || 0).replace('max="3"', `max="${fmax}"`)}
        <div class="row-btns"><button id="iNorm" title="이 클립 소리 크기를 재서 −14 LUFS 로 볼륨을 맞춰요. 여러 클립을 함께 고르면 서로 같은 크기가 돼요.">음량 맞추기</button>${c.type === 'audio' ? '<button id="iSfx" title="효과음 최대 순간 음량을 대사 평균 음량 −3dB 로 맞춰요 (쇼츠 add_sfx 규칙)">효과음으로 맞추기</button>' : ''}</div>`, { reset: true, kf: KN('volume') }) +
      sec('audact', '작업', `<div class="row-btns"><button id="iMute">${c.muted ? '소리 켜기' : '소리 끄기'}</button>${c.type === 'video' ? '<button id="iDetach">오디오 분리</button><button id="iSlowA">슬로+원래 소리</button>' : ''}</div>${c.muted ? '<div class="mini">이 클립은 소리가 꺼져 있어요.</div>' : ''}`)
      + (c.type === 'audio' && typeof ttsBlockHtml === 'function' ? sec('tts', '나레이션 고치기 (ElevenLabs)', ttsBlockHtml(c)) : '')]);
  }
  if (c.type === 'video' || c.type === 'audio') {
    const sp = c.speed || 1, srcLen = c.dur * sp;
    const ticks = [0.25, 0.5, 1, 2, 4].map(s => `<i style="left:${spToPos(s) / 10}%" title="${s}x"></i>`).join('');
    panes.push(['speed', '속도', seg(['표준']) +
      `<div class="prow"><div class="pl">속도</div><div class="pc"><div class="ticks">${ticks}<input type="range" id="iSpeedR" min="0" max="1000" step="1" value="${spToPos(sp)}"></div>
        <div class="nbox"><input class="num" id="iSpeed" value="${sp.toFixed(2)}"><span class="u">x</span><div class="stp"><button data-sstep="1">${icon('down', 'up')}</button><button data-sstep="-1">${icon('down')}</button></div></div></div></div>
      <div class="prow"><div class="pl">기간</div><div class="pc dur"><span>${srcLen.toFixed(1)}s</span><span class="arrow"></span>
        <div class="nbox"><input class="num" id="iDur" value="${c.dur.toFixed(1)}"><span class="u">s</span><div class="stp"><button data-dstep="1">${icon('down', 'up')}</button><button data-dstep="-1">${icon('down')}</button></div></div></div></div>
      <div class="prow"><div class="pl">자주 쓰는 배속</div><div class="chips">${speedChipsHtml('sp', sp)}</div></div>
      <div class="mini">음 높이는 그대로 두고 빠르기만 바뀌어요.</div>
      ${speedRangeHtml(c)}
      ${(trackById(c.track) || {}).main ? `<label class="chkrow" style="margin-top:12px"><input type="checkbox" id="iRipple" ${rippleOn() ? 'checked' : ''}> 길이가 바뀌면 뒤쪽 자막·소리도 같이 당기기 <span class="mini">(메인 트랙)</span></label><label class="chkrow"><input type="checkbox" id="iStretch" ${stretchSubsOn() ? 'checked' : ''}> 컷 안쪽 자막도 같은 비율로 늘리기·줄이기</label>` : ''}`]);
  }
  if (c.type === 'effect') {
    const E = R.EFFECTS[c.fx], fxName = (E && E.name) || c.fx || '효과', trName = escapeHtml((trackById(c.track) || {}).name || '효과');
    const tail = `<div class="row-btns"><button id="iEfReset">기본값으로</button></div>
        <p class="mini">${E && E.note ? escapeHtml(E.note) + ' ' : ''}「${trName}」 줄보다 <b>아래 줄</b>에만 걸려요. 자막 줄을 위에 두면 자막은 그대로예요.</p>`;
    if (!E) panes.push(['effect', '효과', seg(['기본']) + sec('efnone', fxName, `<p class="mini">이 컴퓨터에는 「${escapeHtml(c.fx || '')}」 효과가 없어서 아무것도 안 그려져요. (효과는 개인 파일 my-effects.js 에 있어요)</p>`)]);
    else {
      const ui = E.ui && E.ui.length ? E.ui : [{ title: '값', props: Object.keys(E.def || {}).map(key => ({ key, label: key, min: 0, max: 1, step: 0.01, dec: 2 })) }];
      const si = segSel.effect || 0;   // 기본 · 마스크(효과가 걸릴 모양)
      panes.push(['effect', '효과', segBar(['기본', '마스크'], si) + `<div class="segpane ${si === 0 ? '' : 'hidden'}" data-segpane="0">` + effectRangeSec(c) + ui.map((g, gi) => sec('ef' + gi, gi ? g.title : fxName + ' — ' + g.title, g.props.map(u => prop(escapeHtml(u.label), efProp(u), efNow(c, 'e:' + u.key), KN('e:' + u.key))).join('') + (gi === ui.length - 1 ? tail : ''))).join('') +
        `</div><div class="segpane ${si === 1 ? '' : 'hidden'}" data-segpane="1">${si === 1 ? maskPaneHtml(c, KN) + '<div class="mini">마스크를 넣으면 효과가 범위 칸 안의 그 모양에만 걸려요.</div>' : ''}</div>`]);
    }
  }
  let cur = inspTab[c.type];
  if (!panes.some(p => p[0] === cur)) cur = panes[0][0];
  insp.innerHTML = `<div class="itabs">${panes.map(([k, l]) => `<button data-it="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="ibody">${panes.map(([k, , html]) => `<div class="ipane ${k === cur ? '' : 'hidden'}" data-pane="${k}">${html}</div>`).join('')}</div>`;
  insp.querySelectorAll('[data-it]').forEach(b => b.onclick = () => {
    inspTab[c.type] = b.dataset.it;
    insp.querySelectorAll('[data-it]').forEach(x => x.classList.toggle('on', x === b));
    insp.querySelectorAll('[data-pane]').forEach(x => x.classList.toggle('hidden', x.dataset.pane !== b.dataset.it));
    renderTimeline();   // 속도 탭이면 컷 양 끝이 속도 손잡이로 바뀜
  });
  if (multiCtx) {   // 같은 종류 여러 개: 맨 위에 안내 + 여러 클립 버튼
    const kind = isSticker(c) ? '애니메이션' : c.shape ? '도형' : { text: '자막', video: '영상', audio: '소리', image: '그림' }[c.type];
    const btns = c.type === 'text' ? '<button id="iFxAll">고른 자막에 효과</button>' : c.type === 'image' ? '' : '<button id="iNormAll">고른 클립 음량 맞추기</button><button id="iSfxAll">고른 소리를 효과음으로 맞추기</button>';
    insp.querySelector('.ibody').insertAdjacentHTML('afterbegin', `<div class="multi-bar"><b>${kind} ${cs.length}개 선택</b> · 바꾼 칸만 전부에 들어가요 (나머지 값은 각자 그대로)${c.type === 'audio' ? '' : '. 위치는 움직인 만큼 다 같이'}${btns ? `<div class="row-btns">${btns}</div>` : ''}</div>${multiSpeedSec(cs)}`);
    bindMultiSpeed();
    const fa = $('#iFxAll'); if (fa) fa.onclick = () => applyTextFx();
    const na = $('#iNormAll'); if (na) na.onclick = () => normalizeClips();
    const sa = $('#iSfxAll'); if (sa) sa.onclick = () => normalizeSfx();
  }
  bindInspector(c);
  if (c.type === 'text') bindAnimPane(c);
  if (c.type === 'effect') bindEffectRange(c);
  { const r = insp.querySelector('#iEfReset'); if (r) r.onclick = () => { const b = snapshot(); delete c.eff; if (c.kfs) { for (const g of Object.keys(c.kfs)) if (g.startsWith('e:')) delete c.kfs[g]; if (!Object.keys(c.kfs).length) delete c.kfs; } commit(b); renderInspector(); requestDraw(); }; }
  if (c.type === 'audio' && typeof ttsBind === 'function') ttsBind(c);
  paintRanges(insp);
  if (multiCtx) markMixed(cs);
}
// 슬라이더 채움 표시 (--p)
function paintRange(r) { const mn = +r.min || 0, mx = +r.max || 100; r.style.setProperty('--p', ((+r.value - mn) / (mx - mn) * 100) + '%'); }
const paintRanges = (root = document) => root.querySelectorAll('input[type=range]').forEach(paintRange);
document.addEventListener('input', (e) => { if (e.target.type === 'range') paintRange(e.target); });
function alignIcon(k) {
  const d = { left: 'M5 4v16M8 8h10M8 16h6', hc: 'M12 4v16M6 8h12M8 16h8', right: 'M19 4v16M6 8h10M10 16h6', top: 'M4 5h16M8 8v10M16 8v6', vc: 'M4 12h16M8 6v12M16 8v8', bottom: 'M4 19h16M8 6v10M16 10v6' }[k];
  return `<svg class="ic" viewBox="0 0 24 24"><path d="${d}"/></svg>`;
}
// 화면 맞춤: 클립의 가장자리를 화면 가장자리에 붙임
function alignClip(c, how, whole) {   // whole = 위치 키프레임까지 통째로 (여러 개 맞출 때)
  const tf = R.transformAt(c, whole ? clamp(T(), c.start, Math.max(c.start, clipEnd(c) - frame())) : T()), b = clipBox(c, tf); if (!b) return;
  const a = Math.abs(tf.rot * Math.PI / 180), bw = b.w * Math.abs(Math.cos(a)) + b.h * Math.abs(Math.sin(a)), bh = b.w * Math.abs(Math.sin(a)) + b.h * Math.abs(Math.cos(a));
  const W = project.width, H = project.height;
  let cx = b.cx, cy = b.cy;
  if (how === 'left') cx = bw / 2; if (how === 'right') cx = W - bw / 2; if (how === 'hc') cx = W / 2;
  if (how === 'top') cy = bh / 2; if (how === 'bottom') cy = H - bh / 2; if (how === 'vc') cy = H / 2;
  const x = (cx - W / 2) / (W / 2), y = (H / 2 - cy) / (H / 2);
  if (whole) shiftPos(c, x - tf.x, y - tf.y); else setTf(c, { x, y });
}
function defaultScale(c) { const m = mediaById(c.mediaId); return c.type === 'video' && m && m.w ? coverScale(m) : 1; }

function bindInspector(c) {
  // 여러 개 고른 경우: 바뀐 칸 + 직접 고른 칸(force)을 나머지에도. 직접 고른 칸은 처음 고른 클립이 이미 그 값이어도 들어감
  let forced = [];
  const force = (...paths) => { if (multiCtx) forced.push(...paths); };
  const commit = (b) => { mirrorMulti(b, forced); forced = []; if (multiCtx) multiCtx.ownPos = multiCtx.ownAll = false; commitRoot(b); };
  const kPath = (k) => k.startsWith('cf_') ? null : k === 'strokeW' ? ['stroke', 'w'] : SUB_K[k] ? SUB_K[k] : k.startsWith('bgBlur') ? ['bgBlur'] : k.startsWith('ef_') ? ['eff', k.slice(3)] : k.startsWith('crop') ? ['crop'] : k.startsWith('mask') ? null
    : GROUP_OF[k] ? (kfList(c, GROUP_OF[k]).length ? null : [k]) : [k];   // 키프레임이 있는 값은 클립마다 따로
  { const mv = document.querySelector('#iMoveAll'); if (mv) mv.onclick = () => { const on = localStorage.getItem('moveAllKf') !== '1'; localStorage.setItem('moveAllKf', on ? '1' : '0'); mv.querySelector('.ksw').classList.toggle('on', on); toast(on ? '끌면 위치 키프레임이 모두 함께 옮겨져요' : '끌면 재생 위치의 키프레임만 바뀌어요'); }; }
  let before = null;
  const begin = () => { if (!before) before = snapshot(); };
  const end = () => { if (before) { commit(before); before = null; renderTimelineFast(); } };
  const q = (s) => insp.querySelector(s);
  const mc = maskTarget(c);   // 마스크 칸이 다룰 것 (클립, 또는 「효과」 칸에서 고른 클립 효과)
  const setVal = (k, mv) => {
    if (multiCtx && (k === 'x' || k === 'y')) {   // 여러 개: 보이는 클립 값과의 차이만큼 전부 (값을 똑같이 맞추지 않음)
      const d = mv - R.transformAt(clipById(multiCtx.ref) || c, T())[k];
      multiCtx.ownPos = true;
      for (const o of selClips()) shiftPos(o, k === 'x' ? d : 0, k === 'y' ? d : 0);
      requestDraw(); return;
    }
    if (GROUP_OF[k]) {
      if (feelOn() && multiCtx && kfList(c, GROUP_OF[k]).length) for (const o of selClips()) if (o !== c && o.type === c.type && !isLocked(o) && R.isActive(o, T())) { setProp(o, { [k]: mv }); syncKfDots(o); }   // 키프레임이 있는 값도 고른 것 전부
      setProp(c, { [k]: mv });
    }
    else if (k === 'strokeW') { if (c.stroke) c.stroke.w = mv; }
    else if (SUB_K[k]) { const [o, f] = SUB_K[k]; if (c[o]) c[o][f] = mv; }
    else if (k.startsWith('ef_')) setEfVal(c, 'e:' + k.slice(3), mv);
    else if (k.startsWith('adj_')) { for (const o of multiCtx ? selClips().filter(o => o === c || !isLocked(o)) : [c]) setAdj(o, k.slice(4), mv); requestDraw(); return; }   // 여러 개: 바꾼 막대만 전부에
    else if (k.startsWith('bgBlur')) { c.bgBlur = c.bgBlur || { amt: 0.5, dim: 0.15 }; c.bgBlur[k === 'bgBlurAmt' ? 'amt' : 'dim'] = clamp(mv, 0, 1); }
    else if (k.startsWith('crop')) { c.crop = c.crop || { l: 0, r: 0, t: 0, b: 0 }; const f = { cropL: 'l', cropR: 'r', cropT: 't', cropB: 'b' }[k], other = { l: 'r', r: 'l', t: 'b', b: 't' }[f]; c.crop[f] = clamp(mv, 0, 0.95 - (c.crop[other] || 0)); }
    else if (k.startsWith('cf_')) { const e = clipFxOf(c); if (e) setEfVal(c, 'f:' + e.id + ':' + k.slice(3), mv); }
    else if (k.startsWith('mask')) {
      const m = activeMask(mc);
      if (m) {
        if ((k === 'maskW' || k === 'maskH') && m.link) {   // 비율 잠금: 다른 쪽도 같은 배율로
          const cur = maskNow(mc, m), r = k === 'maskW' ? mv / (cur.w || 1) : mv / (cur.h || 1);
          setMaskVal(mc, m, 'maskW', cur.w * r); setMaskVal(mc, m, 'maskH', cur.h * r);
        } else setMaskVal(mc, m, k, mv);
      }
    }
    else c[k] = mv;
    if (k === 'fadeIn' || k === 'fadeOut') c[k] = clamp(mv, 0, c.dur / 2);
    if (multiCtx && before) { const kp = kPath(k); mirrorMulti(before, kp ? [kp] : []); if (kp) force(kp); }   // 끄는 동안에도 나머지가 같이, 놓을 때도 확실히
    if (k === 'volume') (multiCtx ? selClips() : [c]).forEach(refreshClipEl);   // 음량 선·파형 높이도 바로 (2026-12-24 사용자)
    syncKfDots(c); requestDraw();
  };
  const sync = (k, mv, except) => insp.querySelectorAll(`[data-k="${k}"]`).forEach(o => { if (o !== except) { o.value = o.type === 'range' ? +P[k].v(mv) : fmtV(k, mv); if (o.type === 'range') paintRange(o); } });
  // 슬라이더
  insp.querySelectorAll('input[type=range][data-k]').forEach(inp => {
    const k = inp.dataset.k;
    inp.addEventListener('input', () => { begin(); const mv = P[k].m(+inp.value); setVal(k, mv); sync(k, mv, inp); });
    inp.addEventListener('change', () => { end(); if (GROUP_OF[k] || k.startsWith('mask')) renderInspector(); });
  });
  // 숫자 칸 (Enter·포커스 이동으로 적용, 위아래 화살표·휠로 조절)
  insp.querySelectorAll('input.num[data-k]').forEach(inp => {
    const k = inp.dataset.k;
    const apply = () => { const v = parseFloat(inp.value); if (isNaN(v)) { renderInspector(); return; } begin(); const mv = P[k].m(v); setVal(k, mv); end(); sync(k, mv); if (GROUP_OF[k] || k.startsWith('mask')) renderInspector(); };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { apply(); inp.blur(); }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); inp.value = (+(parseFloat(inp.value) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * P[k].step * (e.shiftKey ? 10 : 1)).toFixed(P[k].dec); apply(); inp.focus(); }
    });
    inp.addEventListener('change', apply);
    inp.addEventListener('focus', () => inp.select());
  });
  insp.querySelectorAll('[data-step]').forEach(b => b.onclick = () => {
    const k = b.dataset.step, inp = q(`input.num[data-k="${k}"]`);
    const v = clamp((parseFloat(inp.value) || 0) + (+b.dataset.d) * P[k].step, P[k].min ?? -1e9, P[k].max ?? 1e9);
    begin(); const mv = P[k].m(v); setVal(k, mv); end(); sync(k, mv); if (GROUP_OF[k] || k.startsWith('mask')) renderInspector();
  });
  // 접기 · 체크 · 초기화
  insp.querySelectorAll('.sh .st, .sh .caret').forEach(el => el.onclick = () => { const s = el.closest('.sec'); if (s.classList.contains('off')) return; const id = s.dataset.sec; if (s.classList.toggle('shut')) { collapsed.add(id); unfolded.delete(id); } else { collapsed.delete(id); unfolded.add(id); } });
  insp.querySelectorAll('.nbox').forEach(el => el.addEventListener('mousedown', (e) => { if (e.target.closest('input, button')) return; e.preventDefault(); el.querySelector('input').focus(); }));   // 숫자 옆 빈 자리를 눌러도 입력
  const act = (sel, fn) => insp.querySelectorAll(sel).forEach(el => el.onclick = () => { const b = snapshot(); fn(el); commit(b); renderInspector(); renderTimeline(); requestDraw(); });
  const eachSel = (fn) => { if (!multiCtx) return fn(c); multiCtx.ownAll = true; selClips().filter(o => !isLocked(o)).forEach(fn); };   // 여러 개: 저마다 자기 값으로
  act('[data-reset="tf"]', () => eachSel((c) => { if (c.kfs) { TF_GROUPS.forEach(g => delete c.kfs[g]); if (!Object.keys(c.kfs).length) delete c.kfs; } Object.assign(c, { x: 0, y: c.type === 'text' ? c.y : 0, rot: 0, scale: c.type === 'text' ? c.scale : defaultScale(c) }); }));
  insp.querySelectorAll('[data-segi]').forEach(b => b.onclick = () => { const was = segSel[c.type] || 0; segSel[c.type] = +b.dataset.segi; if (c.type === 'effect' || [2, FX_SEG].includes(was) || [2, FX_SEG].includes(+b.dataset.segi)) { renderInspector(); requestDraw(); return; } const pane = b.closest('.ipane'); pane.querySelectorAll('[data-segi]').forEach(x => x.classList.toggle('on', x === b)); pane.querySelectorAll('[data-segpane]').forEach(x => x.classList.toggle('hidden', x.dataset.segpane !== b.dataset.segi)); transBadges(); requestDraw(); });
  // 마스크
  insp.querySelectorAll('[data-mkid]').forEach(el => el.onclick = (e) => {
    if (e.target.dataset.mkdel) {
      const b = snapshot(), id = e.target.dataset.mkdel;
      mc.masks = mc.masks.filter(m => m.id !== id); if (!mc.masks.length) { delete mc.masks; delete mc.maskOff; }
      if (mc.kfs) { for (const g of Object.keys(mc.kfs)) if (g.startsWith('m:' + id + ':')) delete mc.kfs[g]; if (!Object.keys(mc.kfs).length) delete mc.kfs; }
      delete maskSel[mkKey(mc)]; commit(b); renderInspector(); renderTimeline(); requestDraw(); return;
    }
    maskSel[mkKey(mc)] = el.dataset.mkid; renderInspector(); requestDraw();
  });
  act('#iMaskAdd', () => { const m = newMask(mc, 'rect'); mc.masks = [...(mc.masks || []), m]; maskSel[mkKey(mc)] = m.id; delete mc.maskOff; });
  act('[data-mkshape]', (el) => {
    const t = el.dataset.mkshape, am = activeMask(mc);
    if (!am) { const m = newMask(mc, t); if (t === 'rect') fitMaskToScreen(mc, m); mc.masks = [m]; maskSel[mkKey(mc)] = m.id; delete mc.maskOff; return; }
    if (t === 'rect') { am.type = t; am.link = false; fitMaskToScreen(mc, am); return; }   // 직사각형 누르면 화면에 맞춘 직사각형
    if (am.type === t) return;
    const was = am.type, d = newMask(mc, t);
    am.type = t; am.link = d.link;
    if (was === 'split' || was === 'film' || t === 'text' || was === 'text') { am.w = d.w; am.h = d.h; if (mc.kfs) delete mc.kfs[maskG(am, 'size')]; }
    if (t === 'text' && !am.text) am.text = d.text;
  });
  act('#iMaskInv', () => { const m = activeMask(mc); if (m) m.invert = !m.invert; });
  act('#iMaskLink', () => { const m = activeMask(mc); if (m) m.link = !m.link; });
  if (q('#iMaskText')) { const ta = q('#iMaskText'); let tb = null; ta.addEventListener('keydown', (e) => e.stopPropagation()); ta.addEventListener('input', () => { if (!tb) tb = snapshot(); const m = activeMask(mc); if (m) m.text = ta.value; requestDraw(); }); ta.addEventListener('change', () => { if (tb) { commit(tb); tb = null; } }); }
  act('[data-reset="crop"]', () => { delete c.crop; });
  act('#iCropCover', () => { const m = mediaById(c.mediaId); if (m && m.w) setTf(c, { scale: coverScale(m, c), x: 0, y: 0 }); });
  act('[data-reset="mask"]', () => { const m = activeMask(mc); if (!m) return; const d = newMask(mc, m.type); Object.assign(m, { x: 0, y: 0, rot: 0, feather: 0, round: 0, invert: false, w: d.w, h: d.h }); if (mc.kfs) { for (const g of Object.keys(mc.kfs)) if (g.startsWith('m:' + m.id + ':')) delete mc.kfs[g]; if (!Object.keys(mc.kfs).length) delete mc.kfs; } });
  // 영상에 건 효과
  insp.querySelectorAll('[data-cfx]').forEach(el => el.onclick = (ev) => {
    if (ev.target.dataset.cfxdel) {
      const b = snapshot(), id = ev.target.dataset.cfxdel, x = (c.fxs || []).find(f => f.id === id);
      c.fxs = (c.fxs || []).filter(f => f.id !== id); if (!c.fxs.length) delete c.fxs;
      if (x && x.masks && c.kfs) { for (const m of x.masks) for (const g of Object.keys(c.kfs)) if (g.startsWith('m:' + m.id + ':')) delete c.kfs[g]; if (!Object.keys(c.kfs).length) delete c.kfs; }
      if (c.kfs) { for (const g of Object.keys(c.kfs)) if (g.startsWith('f:' + id + ':')) delete c.kfs[g]; if (!Object.keys(c.kfs).length) delete c.kfs; }   // 그 효과 값 키프레임
      delete fxSel[c.id]; commit(b); renderInspector(); renderTimeline(); requestDraw(); return;
    }
    fxSel[c.id] = el.dataset.cfx; renderInspector(); requestDraw();
  });
  act('[data-cfxadd]', (el) => { addClipFx(c, el.dataset.cfxadd); });
  act('#iCfxReset', () => { const e = clipFxOf(c); if (e) { delete e.eff; if (c.kfs) { for (const g of Object.keys(c.kfs)) if (g.startsWith('f:' + e.id + ':')) delete c.kfs[g]; if (!Object.keys(c.kfs).length) delete c.kfs; } } });
  act('#iCfxOff', () => { const e = clipFxOf(c); if (e) { if (e.off) delete e.off; else e.off = true; } });
  // 조정
  const adjCs = () => multiCtx ? selClips().filter(o => o === c || !isLocked(o)) : [c];
  const adjAct = (cs, fn) => { const b = snapshot(); cs.forEach(fn); if (snapshot() === b) return false; commit(b); renderInspector(); renderTimelineFast(); requestDraw(); return true; };
  insp.querySelectorAll('[data-adj0]').forEach(el => el.ondblclick = () => adjAct(adjCs(), o => setAdj(o, el.dataset.adj0, 0)));
  [...new Set(Object.values(R.ADJ).map(a => a.g))].forEach((g, i) => { const el = q(`[data-reset="adj${i}"]`); if (el) el.onclick = () => adjAct(adjCs(), o => Object.keys(R.ADJ).filter(k => R.ADJ[k].g === g).forEach(k => setAdj(o, k, 0))); });
  if (q('#iLutPick')) q('#iLutPick').onclick = async () => {
    const [f] = await ipcRenderer.invoke('open-files', { title: 'LUT 고르기', properties: ['openFile'], filters: [{ name: '3D LUT (.cube)', extensions: ['cube'] }] }); if (!f) return;
    R.lutCache.delete(f);
    if (!R.lutOf(f)) { toast('이 파일은 3D LUT(.cube)로 읽을 수 없어요'); return; }
    adjAct(adjCs(), o => { setAdj(o, 'lutFile', f); if (!adjVal(o, 'lut')) setAdj(o, 'lut', 100); });
  };
  if (q('#iLutClear')) q('#iLutClear').onclick = () => adjAct(adjCs(), o => { setAdj(o, 'lutFile', 0); setAdj(o, 'lut', 0); });
  if (q('#iAdjOrig')) q('#iAdjOrig').onclick = () => {
    if (!adjOff && !selClips().some(o => o.adj)) { toast('조정한 값이 없어요 — 지금 화면이 원본이에요'); return; }
    setAdjOff(!adjOff);
  };
  if (q('#iAdjCopy')) {
    q('#iAdjCopy').onclick = () => { adjClip = c.adj ? clone(c.adj) : null; q('#iAdjPaste').disabled = false; toast('조정값 복사 — 다른 클립을 고르고 「조정 붙여넣기」', 2000); };
    q('#iAdjPaste').onclick = () => { adjAct(adjCs(), o => putAdj(o, adjClip)); };
    q('#iAdjClear').onclick = () => { adjAct(adjCs(), o => putAdj(o, null)); };
    insp.querySelectorAll('[data-adjp]').forEach(el => {
      const p = adjPresets()[+el.dataset.adjp]; if (!p) return;
      el.onclick = () => { const cs = adjCs(); toast(adjAct(cs, o => putAdjPreset(o, p)) ? `「${p.name}」 넣었어요${cs.length > 1 ? ` (클립 ${cs.length}개)` : ''}` : '이미 같은 값이에요'); };
      el.oncontextmenu = async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (await choose2(`「${escapeHtml(p.name)}」 사전 설정을 지울까요?`, '이미 넣은 클립의 색은 그대로예요.', ['지우기', '취소']) !== 0) return;
        if (saveAdjPresets(adjPresets().filter(o => o.name !== p.name))) renderInspector();
      };
    });
    const saveAdj = async (detail) => {
      const adj = Object.fromEntries(Object.entries(c.adj || {}).filter(([k, v]) => +v && (!detail || ADJ_DETAIL.includes(k))));
      if (adj.lut && c.adj.lutFile) adj.lutFile = c.adj.lutFile;
      if (!Object.keys(adj).length) { toast(detail ? '선명도와 노이즈 제거가 모두 0이에요 — 먼저 막대를 움직여 주세요' : '조정값이 모두 0이에요 — 먼저 막대를 움직여 주세요'); return; }
      const n = await prompt2(detail ? '세부 사전 설정 이름 (선명도·노이즈 제거만)' : '조정 사전 설정 이름', (detail ? '노이즈 제거 ' : '내 색 ') + (adjPresets().length + 1));
      if (!n) return;
      const a = adjPresets(), same = a.find(p => p.name === n);
      if (same && await choose2(`「${escapeHtml(n)}」이(가) 이미 있어요`, '지금 값으로 바꿀까요?', ['바꾸기', '취소']) !== 0) return;
      const p = { name: n, adj, ...(detail ? { part: 'detail' } : {}) };
      if (same) a[a.indexOf(same)] = p; else a.push(p);
      if (saveAdjPresets(a)) { renderInspector(); toast(`「${n}」 조정 사전 설정으로 저장했어요`); }
    };
    q('#iAdjSave').onclick = () => saveAdj(false); q('#iAdjSaveD').onclick = () => saveAdj(true);
    q('#iAdjTrack').onclick = () => {
      const cs = clipsOn(c.track).filter(o => o.type === 'video' || (o.type === 'image' && !o.shape));
      if (!cs.length) { toast('같은 줄에 영상이나 사진이 없어요'); return; }
      const a = c.adj; toast(adjAct(cs, o => putAdj(o, a)) ? `같은 줄 클립 ${cs.length}개를 같은 조정값으로 맞췄어요` : '이미 모두 같은 값이에요');
    };
  }
  act('[data-reset="blend"]', () => { if (c.kfs) delete c.kfs.opacity; c.opacity = 1; });
  act('[data-reset="aud"]', () => { if (c.kfs) delete c.kfs.volume; c.volume = 1; c.fadeIn = 0; c.fadeOut = 0; });
  insp.querySelectorAll('[data-check]').forEach(cb => cb.onchange = () => {
    const b = snapshot(), id = cb.dataset.check;
    if (cb.checked) collapsed.delete(id);   // 켜면 바로 설정이 펼쳐짐
    if (id === 'stroke') c.stroke = cb.checked ? { color: '#000000', w: 0.06 } : null;
    if (id === 'spFill') { if (cb.checked) delete c.shape.noFill; else { c.shape.noFill = true; if (!(c.shape.line > 0)) c.shape.line = 0.012; } force(['shape', 'noFill'], ['shape', 'line']); }   // 속을 끄면 테두리라도 보이게
    if (id === 'spLine') { c.shape.line = cb.checked ? 0.012 : 0; if (!cb.checked) delete c.shape.noFill; force(['shape', 'line'], ['shape', 'noFill']); }
    if (id === 'shadow') c.shadow = cb.checked ? { ...SUB_DEF.shadow } : null;
    if (id === 'glow') c.glow = cb.checked ? { ...SUB_DEF.glow } : null;
    if (id === 'stroke2') c.stroke2 = cb.checked ? { ...SUB_DEF.stroke2 } : null;
    if (id === 'rays') c.rays = cb.checked ? { ...SUB_DEF.rays } : null;
    if (id === 'bg') c.bg = cb.checked ? { ...SUB_DEF.bg } : null;
    if (id === 'bgblur') { if (cb.checked) c.bgBlur = { amt: 0.5, dim: 0.15 }; else delete c.bgBlur; }
    if (id === 'tone2') c.tone2 = cb.checked ? { color: '#0066c5', side: 'bottom', line: 0, feather: 1.2, em: true } : null;
    commit(b); renderInspector(); requestDraw();
  });
  // 키프레임 (변형 값 넷을 한 묶음으로 저장)
  const nav = (gs, dir) => { const lt = T() - c.start; const ks = kfTimes(c, gs); const t = dir > 0 ? ks.find(k => k > lt + 1e-3) : ks.reverse().find(k => k < lt - 1e-3); if (t != null) seek(c.start + t + 1e-4); };
  insp.querySelectorAll('.kfn[data-g]').forEach(n => {
    const gs = n.dataset.g.split(',');
    n.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.classList.contains('kfd')) toggleKeyframe(c, gs);
      if (b.classList.contains('kfp')) nav(gs, -1);
      if (b.classList.contains('kfx')) nav(gs, 1);
    });
  });
  act('#iKfClear', () => eachSel((o) => clearKf(o, TF_GROUPS)));
  act('[data-al2]', (el) => { if (multiCtx) { multiCtx.ownPos = true; selClips().forEach(o => alignClip(o, el.dataset.al2, true)); } else alignClip(c, el.dataset.al2); });   // 여러 개: 저마다 자기 크기로 맞춤
  if (q('#iRipple')) q('#iRipple').onchange = (e) => localStorage.setItem('ripple', e.target.checked ? '1' : '0');
  if (q('#iStretch')) q('#iStretch').onchange = (e) => localStorage.setItem('stretchSubs', e.target.checked ? '1' : '0');
  act('#iShapeFit', () => eachSel(fitShape));
  // 움직이는 그림의 색
  ['color', 'color2'].forEach((f, i) => { const el = q('#iStk' + i); if (el) el.onclick = (e) => { const b = snapshot(); openColorPicker(e.currentTarget, R.stickerColors(c.shape)[i], { input: (col) => { c.shape[f] = col; requestDraw(); }, done: (ch) => { if (ch) { force(['shape', f]); commit(b); renderInspector(); renderTimeline(); requestDraw(); } } }); }; });
  { const el = q('#iStkReset'); if (el) el.onclick = () => { const b = snapshot(); delete c.shape.color; delete c.shape.color2; force(['shape', 'color'], ['shape', 'color2']); commit(b); renderInspector(); renderTimeline(); requestDraw(); }; }
  for (const [sel, f] of [['#iSpFill', 'fill'], ['#iSpLine', 'lineColor']]) {
    const el = q(sel); if (el) el.onclick = (e) => { const b = snapshot(); openColorPicker(e.currentTarget, subv(c, 'shape', f), { input: (col) => { c.shape[f] = col; requestDraw(); }, done: (ch) => { if (ch) { force(['shape', f]); commit(b); renderInspector(); renderTimeline(); } } }); };
  }
  act('#iCover', () => { const m = mediaById(c.mediaId); if (m && m.w) setTf(c, { scale: coverScale(m, c), x: 0, y: 0 }); });
  act('#iContain', () => setTf(c, { scale: 1, x: 0, y: 0 }));
  act('#iFlip', () => c.flipX = !c.flipX);
  // 글자
  if (c.type === 'text') {
    const ta = q('#iText');
    let tb = null, oldText = c.text;
    ta.addEventListener('input', () => { if (!tb) tb = snapshot(); c.spans = adjustSpans(c.spans || [], oldText, ta.value); if (c.fontSpans) c.fontSpans = adjustSpans(c.fontSpans, oldText, ta.value); c.text = ta.value; oldText = ta.value; if (c.fitWidth) fitTextWidth(c); const nm = (clipElOf(c.id) || insp).querySelector('.clip .nm'); if (nm) nm.textContent = c.text.replace(/\n/g, ' '); requestDraw(); });
    ta.addEventListener('change', () => { if (tb) { commit(tb); tb = null; renderTimeline(); } });
    ta.addEventListener('keydown', (e) => e.stopPropagation());
    // 글자 일부 고르기: 칸이 새로 그려져도 고른 자리를 기억 → 색 다음에 글꼴처럼 이어서 바꿀 수 있음 (textSel)
    const showPart = () => {
      if (multiCtx) return;
      const s = ta.selectionStart, e = ta.selectionEnd, part = e > s && !(s === 0 && e === ta.value.length);
      textSel = part ? { id: c.id, s, e } : null;
      const h = q('#iPartHint'); h.classList.toggle('hidden', !part);
      if (part) { const t = ta.value.slice(s, e).replace(/\n/g, ' '); h.textContent = `고른 글자 「${t.length > 14 ? t.slice(0, 14) + '…' : t}」만 색·글꼴이 바뀌어요. 전체를 바꾸려면 글 칸을 한 번 눌러요.`; }
      const sw = q('#iColor .cbtn-sw'); if (sw && !pickerClose) sw.style.background = colorAt(c, part ? s : -1);
      const fs = part ? fontsIn(c, s, e) : [c.font], sp = q('#iFont span'); if (sp) sp.textContent = fs.length > 1 ? '여러 글꼴' : fontLabel(fs[0]) + (fontFiles.has(fs[0]) ? '' : ' (이 PC에 없음)');
    };
    if (textSel && textSel.id === c.id && !multiCtx && textSel.e <= ta.value.length) ta.setSelectionRange(textSel.s, textSel.e);
    showPart();
    ['select', 'keyup', 'input'].forEach(n => ta.addEventListener(n, showPart));
    ta.addEventListener('mouseup', () => setTimeout(() => { if (ta.isConnected) showPart(); }));
    // 다른 색: 고르는 동안 바로 보이고, 창을 닫을 때 되돌리기 한 번으로
    q('#iColor').onclick = (e) => {
      const s0 = ta.selectionStart, e0 = ta.selectionEnd, b = snapshot(), spans0 = clone(c.spans || []), col0 = c.color;
      openColorPicker(e.currentTarget, colorAt(c, e0 > s0 && !multiCtx ? s0 : -1), {
        input: (col) => { c.spans = clone(spans0); c.color = col0; paintTextColor(c, s0, e0, ta.value.length, col); requestDraw(); },
        done: (changed) => { if (changed) { if (s0 === e0) force(['color'], ['spans']); commit(b); renderInspector(); } }   // 여러 개면 글 칸이 잠겨 늘 전체 색
      });
    };
    q('#iFont').onclick = (e) => {
      const btn = e.currentTarget, s0 = ta.selectionStart, e0 = ta.selectionEnd, len = ta.value.length, part = !multiCtx && e0 > s0 && !(s0 === 0 && e0 === len);
      const fs = multiCtx ? selClips().flatMap(fontsOfClip) : part ? fontsIn(c, s0, e0) : fontsOfClip(c), mixedF = new Set(fs).size > 1;
      openFontPicker(btn, JSON.parse(btn.dataset.fonts), mixedF ? null : fs[0], async (f) => { const b = snapshot(); paintTextFont(c, part ? s0 : 0, part ? e0 : 0, len, f); if (!part) force(['font'], ['fontSpans']); if (c.fitWidth) { await ensureFont(f); fitTextWidth(c); } await ensureFont(f); commit(b); renderInspector(); requestDraw(); },
        (f) => setFontPrev(multiCtx ? selClips().filter(x => x.type === 'text') : [c], part ? s0 : 0, part ? e0 : 0, len, f));
    };
    q('#iFontAdd').onclick = async () => { const got = await pickFonts(); if (!got.length) return; const b = snapshot(); const s0 = ta.selectionStart, e0 = ta.selectionEnd; if (!multiCtx) paintTextFont(c, s0, e0, ta.value.length, got[0]); else for (const x of selClips().filter(x => x.type === 'text')) paintTextFont(x, 0, 0, 0, got[0]); commit(b); renderInspector(); requestDraw(); };
    act('#iItalic', () => c.italic = !c.italic);
    act('#iUnder', () => { if (c.underline) delete c.underline; else c.underline = { w: 0.04, gap: 0.64 }; });
    act('#iBold', () => { c.bold = c.bold > 0 ? 0 : 0.008; });
    const fxList = () => multiCtx ? selClips() : [c];
    q('#iFxPop').onclick = () => applyTextFx(fxList(), { pop: true, bang: false });
    q('#iFxBang').onclick = () => applyTextFx(fxList(), { pop: true, bang: true });
    q('#iFxOff').onclick = () => removeTextFx(fxList());
    q('#iFitW').onchange = (e) => { const b = snapshot(); if (e.target.checked) { c.fitWidth = 0.95; fitTextWidth(c); } else delete c.fitWidth; commit(b); renderInspector(); requestDraw(); };
    act('[data-al]', (el) => { c.align = el.dataset.al; force(['align']); });
    const rg = q('#iRyGlyph'); if (rg) rg.onchange = () => { const b = snapshot(); if (rg.checked) c.rays.shape = 'glyph'; else delete c.rays.shape; force(['rays', 'shape']); commit(b); renderInspector(); requestDraw(); };
    const sc = q('#iStrokeC'); if (sc) sc.onclick = (e) => { const b = snapshot(); openColorPicker(e.currentTarget, c.stroke.color || '#000000', { input: (col) => { c.stroke.color = col; requestDraw(); }, done: (ch) => { if (ch) { force(['stroke', 'color']); commit(b); renderInspector(); } } }); };
    const t2 = q('#iT2Color'); if (t2) t2.onclick = (e) => { const b = snapshot(); openColorPicker(e.currentTarget, c.tone2.color || '#ffffff', { input: (col) => { c.tone2.color = col; requestDraw(); }, done: (ch) => { if (ch) { force(['tone2', 'color']); commit(b); renderInspector(); } } }); };
    for (const [sel, o, f = 'color'] of [['#iBgC', 'bg'], ['#iBgLC', 'bg', 'lineColor'], ['#iShC', 'shadow'], ['#iGlC', 'glow'], ['#iSt2C', 'stroke2'], ['#iRyC', 'rays']]) {
      const el = q(sel); if (el) el.onclick = (e) => { const b = snapshot(); openColorPicker(e.currentTarget, subv(c, o, f), { input: (col) => { c[o][f] = col; if (f === 'color') delete c[o].grad; requestDraw(); }, done: (ch) => { if (ch) { force([o, f]); commit(b); renderInspector(); } } }); };
    }
    act('[data-bgtail]', (el) => { if (c.bg) { c.bg.tail = el.dataset.bgtail; force(['bg', 'tail']); } });
    act('[data-bgmode]', (el) => { if (c.bg) { c.bg.mode = el.dataset.bgmode; force(['bg', 'mode']); } });
    for (const [sel, key, num] of [['#iT2Side', 'side', false], ['#iT2Line', 'line', true], ['#iT2Feather', 'feather', true]]) {
      const el = q(sel); if (!el) continue; let b0 = null;
      el.addEventListener('input', () => { if (!b0) b0 = snapshot(); c.tone2[key] = num ? +el.value : el.value; requestDraw(); });
      el.addEventListener('change', () => { if (!b0) b0 = snapshot(); c.tone2[key] = num ? +el.value : el.value; force(['tone2', key]); commit(b0); b0 = null; requestDraw(); });
    }
  }
  // 속도
  const spr = q('#iSpeedR'), spi = q('#iSpeed'), dui = q('#iDur');
  const applySpeed = (s) => { const b = snapshot(); if (c.spRange) setSpeedPush(c, s); else changeLenWithRipple(c, () => setSpeed(c, clamp(s, SPEED_MIN, SPEED_MAX))); force(['speed']); commit(b); renderInspector(); renderTimeline(); requestDraw(); };
  if (spr) {
    spr.oninput = () => { spi.value = posToSp(+spr.value).toFixed(2); };
    spr.onchange = () => applySpeed(posToSp(+spr.value));
    const keyNum = (inp, fn) => { inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); }); inp.addEventListener('change', fn); inp.addEventListener('focus', () => inp.select()); };
    keyNum(spi, () => { const v = parseFloat(spi.value); if (v > 0) applySpeed(v); else renderInspector(); });
    keyNum(dui, () => { const v = parseFloat(dui.value); if (v > 0) applySpeed(c.dur * (c.speed || 1) / v); else renderInspector(); });
    insp.querySelectorAll('[data-sstep]').forEach(b => b.onclick = () => applySpeed(+((c.speed || 1) + 0.01 * b.dataset.sstep).toFixed(2)));
    insp.querySelectorAll('[data-dstep]').forEach(b => b.onclick = () => { const nd = Math.max(0.1, c.dur + 0.1 * b.dataset.dstep); applySpeed(c.dur * (c.speed || 1) / nd); });
    bindSpeedChips('sp', applySpeed);
    q('#iRgA').onclick = () => markSpeedRange(c, 'a'); q('#iRgB').onclick = () => markSpeedRange(c, 'b');
    const rgs = q('#iRgSp'); keyNum(rgs, () => { const v = parseFloat(rgs.value); if (v > 0) localStorage.setItem('rangeSp', +clamp(v, SPEED_MIN, SPEED_MAX).toFixed(3)); rgs.value = rangeSp(); });
    q('#iRgGo').onclick = () => applySpeedRange(c, rangeSp());
  }
  // 오디오 · 이미지
  act('#iMute', () => c.muted = !c.muted);
  if (q('#iNorm')) q('#iNorm').onclick = () => normalizeClips([c]);
  if (q('#iSfx')) q('#iSfx').onclick = () => normalizeSfx([c]);
  if (q('#iEnter')) q('#iEnter').onclick = () => enterCompound(c);
  act('#iFitEnd', () => { if (!fitCompoundToEnd(c)) toast('이미 끝까지예요 (늘릴 안쪽 내용이 모자라면 템플릿만 늘어나요)'); });
  if (q('#iAutoFit')) q('#iAutoFit').onchange = (e) => { const b = snapshot(); c.autoFit = e.target.checked; commit(b); renderTimeline(); renderInspector(); requestDraw(); };
  if (q('#iUnwrap')) q('#iUnwrap').onclick = () => unwrapCompound(c);
  if (q('#iDetach')) q('#iDetach').onclick = () => detachAudio(false);
  if (q('#iSlowA')) q('#iSlowA').onclick = () => detachAudio(true);
  if (q('#iReattach')) q('#iReattach').onclick = reattachAudio;
  if (q('#iReplace')) q('#iReplace').onclick = async () => {
    const [p] = await ipcRenderer.invoke('open-files', { properties: ['openFile'], filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] });
    if (!p) return;
    const b = snapshot();
    let m = project.media.find(x => x.path === p);
    if (!m) { m = { id: 'm' + uid(), path: p, name: path.basename(p), type: 'image' }; [m.w, m.h] = await mediaDims(m); m.thumb = fileUrl(p); project.media.push(m); }
    c.mediaId = m.id; c.name = m.name; fillSlot(c, m);
    commit(b); renderMediaList(); renderInspector(); renderTimeline(); requestDraw();
  };
}
// 사진 칸(slot: { w, h, ay }) — 화면 폭·높이의 몇 배 칸인지. 어떤 비율의 사진을 넣어도 칸을 꽉 채우게 자름 (ay 세로로 어디를 남길지 0 위 ~ 1 아래). 가로 템플릿, 2026-12-22
function fillSlot(c, m) {
  if (!c.slot || !(m.w > 0 && m.h > 0)) return;
  const a = c.slot.w * project.width / (c.slot.h * project.height), r = m.w / m.h, ay = c.slot.ay == null ? 0.5 : c.slot.ay;
  if (r > a) { const x = (1 - a / r) / 2; c.crop = { l: x, r: x, t: 0, b: 0 }; } else { const y = 1 - r / a; c.crop = { l: 0, r: 0, t: y * ay, b: y * (1 - ay) }; }
  c.scale = Math.max(c.slot.w, c.slot.h);
}
// 재생 위치가 바뀌면 변형 값·키프레임 표시만 새로 고침
function refreshInspectorKf() {
  if (!player.playing) refreshTransPane();
  const c = selClips()[0];
  const ae = document.activeElement;
  if (c && multiCtx && selection.length > 1) { if (!(ae && insp.contains(ae) && ae.classList.contains('num'))) showMultiPos(selClips()); return; }
  if (!c || selection.length !== 1) return;
  syncKfDots(c);
  if (ae && insp.contains(ae) && (ae.type === 'range' || ae.classList.contains('num'))) return;
  const tf = R.transformAt(c, T()), cur = { ...tf, volume: R.volumeAt(c, T()) };
  for (const k of ['scale', 'x', 'y', 'rot', 'opacity', 'volume']) insp.querySelectorAll(`[data-k="${k}"]`).forEach(i => { i.value = i.type === 'range' ? +P[k].v(cur[k]) : fmtV(k, cur[k]); });
  const am = activeMask(c);
  if (am && insp.querySelector('[data-k="maskX"]')) { const v = maskNow(c, am), mv = { maskX: v.x, maskY: v.y, maskW: v.w, maskH: v.h, maskRot: v.rot, maskFeather: v.feather, maskRound: v.round }; for (const k in mv) insp.querySelectorAll(`[data-k="${k}"]`).forEach(i => { i.value = i.type === 'range' ? +P[k].v(mv[k]) : fmtV(k, mv[k]); }); }
  insp.querySelectorAll('input[data-k^="ef_"], input[data-k^="cf_"]').forEach(i => {   // 효과 값: 재생 위치 값으로
    const k = i.dataset.k, e = k.startsWith('cf_') ? clipFxOf(c) : null; if (k.startsWith('cf_') && !e) return;
    const v = efNow(c, k.startsWith('ef_') ? 'e:' + k.slice(3) : 'f:' + e.id + ':' + k.slice(3));
    i.value = i.type === 'range' ? +P[k].v(v) : fmtV(k, v);
  });
  insp.querySelectorAll('.kfn[data-g]').forEach(n => { n.innerHTML = kfNavInner(c, n.dataset.g.split(',')); });
  paintRanges(insp);
}
// ───────── 색 고르기 창 (캡컷식: 판 · 색상 띠 · 스포이드 · Hex · 내 색상) ─────────
const colorBtn = (id, col, title = '색 고르기 (스포이드·내 색상)') => `<button class="cbtn" id="${id}" title="${title}"><span class="cbtn-sw" style="background:${col}"></span><svg class="ic"><use href="#i-chevdown"/></svg></button>`;
const PICK_PRESETS = ['#000000', '#ffffff', '#7f7f7f', '#c3c3c3', '#fe0400', '#ff8e25', '#f9fe02', '#f4c70f', '#7dff6a', '#00b050', '#3ad7ff', '#0070c0', '#002060', '#7030a0', '#ff7ab8', '#ff2d95',
  '#ffd1dc', '#ffe5b4', '#fff2a8', '#d9f2d0', '#cfe8ff', '#e3d5ff', '#8b4513', '#b22222', '#ff6347', '#ffa07a', '#ffdab9', '#40e0d0', '#1e90ff', '#9370db', '#2f2f2f', '#555555'];
const hex2rgb = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(x => x + x).join(''); const n = parseInt(h, 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgb2hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
function rgb2hsv(r, g, b) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0; if (d) { h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; if (h < 0) h += 360; } return [h, mx ? d / mx : 0, mx]; }
function hsv2rgb(h, s, v) { const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5) * 255, f(3) * 255, f(1) * 255]; }
const myColors = () => { try { return JSON.parse(localStorage.getItem('myColors') || '[]'); } catch { return []; } };
let pickerClose = null, pickerAnchor = null;
function openColorPicker(anchor, initial, { input, done }) {
  if (pickerClose) { const same = pickerAnchor === anchor; pickerClose(); if (same) return; }   // 같은 단추를 다시 누르면 닫기
  pickerAnchor = anchor;
  const start = (initial || '#ffffff').toLowerCase();
  let [h, sv, v] = rgb2hsv(...hex2rgb(start)), cur = start;
  const el = document.createElement('div'); el.className = 'cpick';
  el.innerHTML = `<div class="cp-sv"><div class="cp-svdot"></div></div>
    <div class="cp-row"><button class="cp-drop" title="스포이드 — 화면 어디서든 색을 찍어 와요 (Esc = 취소)"><svg viewBox="0 0 24 24"><path d="M20.7 5.6l-2.3-2.3a1 1 0 0 0-1.4 0l-3.1 3.1-1.4-1.4-1.4 1.4 1.4 1.4L4 16.3V20h3.7l8.5-8.5 1.4 1.4 1.4-1.4-1.4-1.4 3.1-3.1a1 1 0 0 0 0-1.4zM6.9 18H6v-.9l8-8 .9.9z"/></svg></button><div class="cp-hue"><div class="cp-huedot"></div></div></div>
    <div class="cp-row"><span class="cp-lab">Hex</span><input class="cp-hex" maxlength="7" spellcheck="false"></div>
    <div class="cp-sep"></div>
    <div class="cp-title">내 색상 <span class="mini">(우클릭 = 빼기)</span></div>
    <div class="cp-grid cp-mine"></div>
    <div class="cp-title">기본 색</div>
    <div class="cp-grid cp-pre">${PICK_PRESETS.map(col => `<button class="cp-c" data-c="${col}" style="background:${col}" title="${col}"></button>`).join('')}</div>`;
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect(), pr = el.getBoundingClientRect();
  el.style.left = clamp(r.right - pr.width, 6, innerWidth - pr.width - 6) + 'px';
  el.style.top = (r.bottom + 6 + pr.height > innerHeight ? Math.max(6, r.top - pr.height - 6) : r.bottom + 6) + 'px';
  const svEl = el.querySelector('.cp-sv'), svDot = el.querySelector('.cp-svdot'), hueEl = el.querySelector('.cp-hue'), hueDot = el.querySelector('.cp-huedot'), hexEl = el.querySelector('.cp-hex');
  const paint = (fromHex) => {
    svEl.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h}, 100%, 50%))`;
    svDot.style.left = sv * 100 + '%'; svDot.style.top = (1 - v) * 100 + '%'; svDot.style.background = cur;
    hueDot.style.left = h / 360 * 100 + '%'; hueDot.style.background = `hsl(${h}, 100%, 50%)`;
    if (!fromHex && document.activeElement !== hexEl) hexEl.value = cur.slice(1).toUpperCase();
    const sw = anchor.querySelector('.cbtn-sw'); if (sw) sw.style.background = cur;
  };
  const set = (col, fromHex) => { col = col.toLowerCase(); if (col === cur && !fromHex) { paint(); return; } cur = col; paint(fromHex); input(cur); };
  const fromHsv = () => set(rgb2hex(...hsv2rgb(h, sv, v)));
  const setHex = (col) => { [h, sv, v] = rgb2hsv(...hex2rgb(col)); set(col); };
  const drag = (area, fn) => area.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const go = (ev) => { const b = area.getBoundingClientRect(); fn(clamp((ev.clientX - b.left) / b.width, 0, 1), clamp((ev.clientY - b.top) / b.height, 0, 1)); };
    go(e);
    const up = () => { window.removeEventListener('mousemove', go); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', go); window.addEventListener('mouseup', up);
  });
  drag(svEl, (x, y) => { sv = x; v = 1 - y; fromHsv(); });
  drag(hueEl, (x) => { h = x * 360; fromHsv(); });
  hexEl.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') hexEl.blur(); if (e.key === 'Escape') close(); });
  hexEl.addEventListener('input', () => { const t = hexEl.value.replace(/[^0-9a-f]/gi, ''); if (t.length === 6 || t.length === 3) { const col = '#' + (t.length === 3 ? t.split('').map(x => x + x).join('') : t); [h, sv, v] = rgb2hsv(...hex2rgb(col)); set(rgb2hex(...hex2rgb(col)), true); } });
  hexEl.addEventListener('focus', () => hexEl.select());
  el.querySelector('.cp-drop').onclick = async () => {
    if (!window.EyeDropper) { toast('이 판에서는 스포이드를 쓸 수 없어요'); return; }
    try { el.classList.add('picking'); const r2 = await new EyeDropper().open(); setHex(r2.sRGBHex.length === 7 ? r2.sRGBHex : rgb2hex(...(r2.sRGBHex.match(/\d+/g) || [0, 0, 0]).map(Number))); }
    catch { } finally { el.classList.remove('picking'); }
  };
  const mineEl = el.querySelector('.cp-mine');
  const renderMine = () => {
    const list = myColors();
    mineEl.innerHTML = `<button class="cp-add" title="지금 색을 내 색상에 넣기">+</button>` + list.map(col => `<button class="cp-c" data-c="${col}" style="background:${col}" title="${col}"></button>`).join('');
    mineEl.querySelector('.cp-add').onclick = () => { const l = myColors().filter(x => x !== cur); l.unshift(cur); localStorage.setItem('myColors', JSON.stringify(l.slice(0, 40))); renderMine(); };
    mineEl.querySelectorAll('.cp-c').forEach(b => b.oncontextmenu = (e) => { e.preventDefault(); localStorage.setItem('myColors', JSON.stringify(myColors().filter(x => x !== b.dataset.c))); renderMine(); });
  };
  renderMine();
  el.addEventListener('click', (e) => { const b = e.target.closest('.cp-c'); if (b) setHex(b.dataset.c); });
  const outside = (e) => {
    if (el.contains(e.target) || anchor.contains(e.target)) return;
    // 글 칸에서 다른 글자를 끌기 시작한 것: 지금 닫으면 칸이 새로 그려져 고르던 게 풀림 → 손을 뗀 뒤에 닫음
    if (e.target.id === 'iText') { window.removeEventListener('mousedown', outside, true); window.addEventListener('mouseup', () => setTimeout(close, 30), { once: true, capture: true }); return; }
    close();
  };
  const esc = (e) => { if (e.key === 'Escape' && !el.classList.contains('picking')) { e.stopImmediatePropagation(); e.preventDefault(); close(); } };   // 편집 단축키(Esc = 선택 풀기)까지 안 가게
  function close() {
    if (!el.isConnected) return;
    el.remove(); window.removeEventListener('mousedown', outside, true); window.removeEventListener('keydown', esc, true); pickerClose = null; pickerAnchor = null;
    done(cur !== start);
  }
  setTimeout(() => { window.addEventListener('mousedown', outside, true); window.addEventListener('keydown', esc, true); });
  pickerClose = close;
  paint();
  return close;
}
let textSel = null;   // 글 칸에서 드래그로 고른 부분 { id, s, e }
const colorAt = (c, i) => { let col = c.color || '#ffffff'; if (i >= 0) for (const sp of c.spans || []) if (i >= sp.s && i < sp.e) col = sp.color; return col; };
const fontsIn = (c, s, e) => { const r = new Set(); for (let i = s; i < e; i++) { let f = c.font; for (const sp of c.fontSpans || []) if (i >= sp.s && i < sp.e) f = sp.font; r.add(f); } return [...r]; };
function paintTextFont(c, s, e, len, f) {   // 고른 부분만(없으면 전체) 글꼴 바꾸기
  if (s === e || (s === 0 && e === len)) { c.font = f; delete c.fontSpans; return; }
  const out = [];
  for (const sp of c.fontSpans || []) {
    if (sp.e <= s || sp.s >= e) out.push(sp);
    else { if (sp.s < s) out.push({ ...sp, e: s }); if (sp.e > e) out.push({ ...sp, s: e }); }
  }
  if (f !== c.font) out.push({ s, e, font: f });
  if (out.length) c.fontSpans = out.sort((a, b) => a.s - b.s); else delete c.fontSpans;
}
function paintTextColor(c, s, e, len, col) {   // 고른 부분만(없으면 전체) 색 바꾸기
  if (s === e || (s === 0 && e === len)) { c.color = col; c.spans = []; return; }
  let spans = [];
  for (const sp of c.spans || []) {
    if (sp.e <= s || sp.s >= e) spans.push(sp);
    else { if (sp.s < s) spans.push({ ...sp, e: s }); if (sp.e > e) spans.push({ ...sp, s: e }); }
  }
  if (col.toLowerCase() !== (c.color || '#ffffff').toLowerCase()) spans.push({ s, e, color: col });
  c.spans = spans.sort((a, b) => a.s - b.s);
}
// 글자를 고치면 색 구간도 따라 움직이게
function adjustSpans(spans, oldT, newT) {
  let p = 0; while (p < oldT.length && p < newT.length && oldT[p] === newT[p]) p++;
  let s = 0; while (s < oldT.length - p && s < newT.length - p && oldT[oldT.length - 1 - s] === newT[newT.length - 1 - s]) s++;
  const oldEnd = oldT.length - s, delta = newT.length - oldT.length;
  return spans.map(sp => {
    const mv = (i) => i <= p ? i : i >= oldEnd ? i + delta : p + (newT.length - s - p);
    return { ...sp, s: mv(sp.s), e: mv(sp.e) };
  }).filter(sp => sp.e > sp.s);
}

// ───────────────────────── 저장 / 열기 ─────────────────────────
function serialize() {
  const p = clone(root);
  for (const m of p.media) { delete m.thumbCache; if (m.builtin) delete m.path; }
  return JSON.stringify(p, null, 1);
}
function deserialize(txt) {
  const p = JSON.parse(txt.replace(/^\uFEFF/, ""));
  try { moveThumbsOut(p); } catch { }
  const walkMig = (cs) => (cs || []).forEach(c => { R.migrateKf(c); migrateMask(c); migrateBox(c); if (c.clips) walkMig(c.clips); });
  walkMig(p.clips);
  if (!p.format) p.format = 'shorts-studio-ssp';
  if (!p.version || p.version < 2) p.version = 2;
  if (p.version > 2) toast(`이 프로젝트는 더 새 형식(v${p.version})이에요. 일부가 안 보일 수 있어요.`, 5000);
  for (const m of p.media) if (m.builtin) m.path = path.join(ASSETS, 'presets', m.builtin);
  return p;
}
// ───────────────────────── CapCut 프로젝트 가져오기 ─────────────────────────
// 사용자 본인의 CapCut 프로젝트(draft_content.json)를 읽기만 해서 강냉컷 프로젝트로 옮김. CapCut 파일은 건드리지 않음.
// (쇼츠 도구 capcut_to_ssp.py 를 옮긴 것)
// 맥: ~/Movies/CapCut/User Data/Projects/com.lveditor.draft · SHORTS_CAPCUT_DIR 로 다른 폴더(시험용 사본) 지정 가능
const capcutDir = () => process.env.SHORTS_CAPCUT_DIR || (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Movies', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft')
  : path.join(process.env.LOCALAPPDATA || '', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft'));
// 윈도 CapCut = draft_content.json · 맥 CapCut = draft_info.json (내용 형식은 같음)
const ccDraftFile = (folder) => ['draft_content.json', 'draft_info.json'].map(n => path.join(folder, n)).find(p => fs.existsSync(p)) || null;
function listCapcutDrafts() {
  const dir = capcutDir(); if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const n of fs.readdirSync(dir)) {
    const f = path.join(dir, n);
    if (!ccDraftFile(f)) continue;
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(f, 'draft_meta_info.json'), 'utf8')); } catch { }
    const cover = path.join(f, 'draft_cover.jpg');
    out.push({ folder: f, name: meta.draft_name || n, duration: (meta.tm_duration || 0) / 1e6, modified: meta.tm_draft_modified ? meta.tm_draft_modified / 1000 : fs.statSync(f).mtimeMs, cover: fs.existsSync(cover) ? cover : null });
  }
  return out.sort((a, b) => b.modified - a.modified);
}
async function convertCapcut(folder, onStep) {
  const US = 1e6, IMG = /\.(png|jpe?g|webp|bmp|gif)$/i;
  const d = JSON.parse(fs.readFileSync(ccDraftFile(folder), 'utf8').replace(/^﻿/, ''));
  const hexc = (c) => '#' + c.slice(0, 3).map(v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('');
  const media = new Map(), warn = new Set();
  let n = 0; const nid = (p) => p + (++n);
  const mediaFor = async (p, label) => {
    p = path.normalize(p);
    if (media.has(p)) return media.get(p).id;
    onStep && onStep('파일 확인 중: ' + path.basename(p));
    const pr = await probe(p);
    const type = IMG.test(p) ? 'image' : pr.hasVideo ? 'video' : 'audio';
    const m = { id: nid('m'), path: p, name: label || path.basename(p), type, duration: pr.duration, w: pr.w, h: pr.h, hasAudio: pr.hasAudio && type !== 'image', audioCodec: pr.audioCodec };
    if (type === 'video') { if (!m.w) [m.w, m.h] = await mediaDims(m); m.thumb = await thumbOf(p, Math.min(1, (m.duration || 2) / 2)); }
    else if (type === 'image') { [m.w, m.h] = await mediaDims(m); m.thumb = fileUrl(p); }
    media.set(p, m);
    return m.id;
  };
  const kfsOf = (seg) => {
    const g = {};
    for (const k of seg.common_keyframes || []) g[k.property_type] = (k.keyframe_list || []).map(kk => [kk.time_offset / US, kk.values[0]]);
    const out = {};
    if (g.KFTypePositionX || g.KFTypePositionY) {
      const xs = new Map(g.KFTypePositionX || []), ys = new Map(g.KFTypePositionY || []), tr = (seg.clip || {}).transform || { x: 0, y: 0 };
      out.pos = [...new Set([...xs.keys(), ...ys.keys()])].sort((a, b) => a - b).map(t => ({ t, x: xs.has(t) ? xs.get(t) : tr.x, y: ys.has(t) ? ys.get(t) : tr.y }));
    }
    if (g.KFTypeScaleX) out.scale = g.KFTypeScaleX.map(([t, v]) => ({ t, v }));
    if (g.KFTypeRotation) out.rot = g.KFTypeRotation.map(([t, v]) => ({ t, v }));
    if (g.KFTypeAlpha) out.opacity = g.KFTypeAlpha.map(([t, v]) => ({ t, v }));
    if (g.KFTypeVolume) out.volume = g.KFTypeVolume.map(([t, v]) => ({ t, v }));
    for (const k of Object.keys(g)) if (!['KFTypePositionX', 'KFTypePositionY', 'KFTypeScaleX', 'KFTypeScaleY', 'KFTypeRotation', 'KFTypeAlpha', 'KFTypeVolume'].includes(k)) warn.add('못 옮긴 키프레임 ' + k);
    return Object.keys(out).length ? out : null;
  };
  const scope = async (draft, top) => {
    const mats = new Map();
    for (const [k, v] of Object.entries(draft.materials || {})) if (Array.isArray(v)) for (const x of v) if (x && x.id) mats.set(x.id, [k, x]);
    const tracks = [], clips = [], order = [];
    let firstVideo = null;
    for (const [ti, tr] of (draft.tracks || []).entries()) {
      const segs = tr.segments || []; if (!segs.length) continue;
      const tid = nid('t'), z = Math.max(...segs.map(s => s.render_index || 0));
      order.push([tr.type === 'audio' ? -1e9 : z, ti, tid]);
      const kindName = { video: '영상', audio: '오디오', text: '글자', sticker: '스티커', effect: '효과' }[tr.type] || tr.type;
      const t = { id: tid, name: `${kindName} ${tracks.filter(x => x._kind === tr.type).length + 1}`, _kind: tr.type };
      tracks.push(t);
      if (top && tr.type === 'video' && (firstVideo == null || z < firstVideo.z)) firstVideo = { t, z };
      for (const s of segs) {
        const [k, x] = mats.get(s.material_id) || [null, {}];
        const tt = s.target_timerange || {}, st = s.source_timerange || {};
        const c = { id: nid('c'), track: tid, start: (tt.start || 0) / US, dur: (tt.duration || 0) / US };
        const cl = s.clip;
        if (cl) { Object.assign(c, { x: cl.transform.x, y: cl.transform.y, scale: cl.scale.x, rot: cl.rotation || 0, opacity: cl.alpha == null ? 1 : cl.alpha }); if (cl.flip && cl.flip.horizontal) c.flipX = true; }
        const refs = (s.extra_material_refs || []).map(r => mats.get(r) || [null, {}]);
        const dref = refs.filter(([rk]) => rk === 'drafts').map(([, rx]) => rx);
        if (dref.length) {
          const inner = await scope(dref[0].draft, false);
          Object.assign(c, { type: 'compound', name: dref[0].name || '복합 클립', tracks: inner[0], clips: inner[1], in: (st.start || 0) / US, volume: s.volume == null ? 1 : s.volume });
        } else if (k === 'videos' || k === 'audios') {
          let p = x.path || '';
          // 프로젝트는 폴더 안 Resources, 캡컷 사전 설정은 몇 단계 위 Combination/Resources 에 파일이 있음
          for (let dd = folder, i = 0; i < 4 && !fs.existsSync(p); i++, dd = path.dirname(dd)) { const alt = path.join(dd, 'Resources', path.basename(p)); if (fs.existsSync(alt)) p = alt; }
          if (!fs.existsSync(p)) { warn.add('파일 없음: ' + path.basename(p)); continue; }
          c.mediaId = await mediaFor(p, x.material_name || x.name || '');
          const mt = media.get(path.normalize(p)).type;
          Object.assign(c, { type: k === 'audios' ? 'audio' : mt, in: (st.start || 0) / US, speed: s.speed || 1, volume: s.volume == null ? 1 : s.volume });
          if (s.volume === 0) c.muted = true;
          // CapCut에서 「오디오 분리」한 영상: 소리는 따로 떼어 낸 오디오 클립에만 있음 → 영상 쪽은 소리 없음 (안 읽으면 두 번 겹쳐 남)
          if (k === 'videos' && x.has_sound_separated) { c.noAudio = true; c.muted = false; }
          for (const [rk, rx] of refs) if (rk === 'audio_fades') { c.fadeIn = (rx.fade_in_duration || 0) / US; c.fadeOut = (rx.fade_out_duration || 0) / US; }
        } else if (k === 'texts') {
          const cj = JSON.parse(x.content), sts = cj.styles || [], s0 = sts[0] || {};
          const colOf = (sty) => hexc((((sty.fill || {}).content || {}).solid || {}).color || [1, 1, 1]);
          const base = colOf(s0);
          const spans = sts.filter(sty => colOf(sty) !== base).map(sty => ({ s: sty.range[0], e: sty.range[1], color: colOf(sty) }));
          Object.assign(c, { type: 'text', text: cj.text, font: path.basename((s0.font || {}).path || 'GmarketSansTTFMedium.ttf').replace(/\.[^.]+$/, ''), size: s0.size || 10, color: base, spans, italic: !!s0.italic,
            letterSpacing: x.letter_spacing || 0, lineSpacing: x.line_spacing || 0, align: 'center', stroke: null, shadow: null,
            // 캡컷은 force_apply_line_max_width 가 꺼져 있으면 0.82 폭에서 안 꺾음 (0811 제목: 배율 빼면 화면 폭의 93% 인데 한 줄) → 화면 폭에서만 꺾음
            maxWidth: x.force_apply_line_max_width ? (x.line_max_width || 0.82) : Math.max(1, x.line_max_width || 0) });
          if (s0.strokes && s0.strokes.length) { const sk = s0.strokes[0]; c.stroke = { color: hexc(sk.content.solid.color), w: sk.width }; }
          if (s0.shadows && s0.shadows.length) { const sh = s0.shadows[0]; c.shadow = { color: hexc(sh.content.solid.color), alpha: sh.alpha, dist: sh.distance, blur: sh.diffuse, angle: sh.angle }; }
          else if (x.has_shadow) c.shadow = { color: x.shadow_color || '#000000', alpha: x.shadow_alpha ?? 0.9, dist: x.shadow_distance ?? 5, blur: 0.025 * (x.shadow_smoothing ?? 0.45) / 0.45, angle: x.shadow_angle ?? -45 };
          if (s0.bold) c.bold = x.bold_width || 0.008;
          // 글자 배경 (캡컷 「배경」 칸): style 1 = 한 덩어리, 2 = 줄마다. 높이·너비 0 은 캡컷 기본 14%
          if (x.background_style && x.background_color && (x.background_alpha ?? 1) > 0)
            // 여백·둥글기는 0811 캡컷 표지와 픽셀로 맞춘 값 (저장값 0 = 위아래 0.21·좌우 0.31 글자 크기, 둥글기는 캡컷 값 × 0.75)
            c.bg = { color: x.background_color, alpha: x.background_alpha ?? 1, radius: (x.background_round_radius || 0) * 0.75, padY: x.background_height || 0.21, padX: x.background_width || 0.31,
              oy: x.background_vertical_offset || 0, ox: x.background_horizontal_offset || 0, mode: x.background_style === 2 ? 'lines' : 'block' };
          if (new Set(sts.map(sty => JSON.stringify(Object.fromEntries(Object.entries(sty).filter(([kk]) => kk !== 'range' && kk !== 'fill').sort())))).size > 1) warn.add('글자 일부만 다른 모양(색 말고)은 첫 모양만 옮김');
        } else { warn.add('못 옮긴 재료: ' + k); continue; }
        const kf = kfsOf(s); if (kf) c.kfs = kf;
        clips.push(c);
      }
    }
    order.sort((a, b) => (b[0] - a[0]) || (b[1] - a[1]));
    const rank = new Map(order.map(([, , tid], i) => [tid, i]));
    tracks.sort((a, b) => rank.get(a.id) - rank.get(b.id));
    if (firstVideo) { firstVideo.t.main = true; firstVideo.t.magnet = false; firstVideo.t.name = '메인 영상'; }   // 자석은 꺼 둠 (가져온 시간 그대로)
    for (const t of tracks) delete t._kind;
    return [tracks, clips];
  };
  const [tracks, clips] = await scope(d, true);
  const cc = d.canvas_config || {};
  const proj = { version: 1, name: '', width: cc.width || 1080, height: cc.height || 1920, fps: Math.round(d.fps || 30), media: [...media.values()], tracks, clips };
  return { proj, warn: [...warn] };
}
function showCapcutPicker() {
  const list = listCapcutDrafts();
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="modal-box cc-box"><h2>CapCut 프로젝트 가져오기</h2>
    <div class="mini" style="margin:-8px 0 10px">CapCut 파일은 읽기만 하고 바꾸지 않아요. 가져온 건 새 강냉컷 프로젝트가 돼요.</div>
    <div class="search" style="margin-bottom:10px"><svg class="ic sm"><use href="#i-search"/></svg><input id="ccSearch" placeholder="CapCut 프로젝트 이름 검색"></div>
    <div class="cc-list" id="ccList"></div>
    <div id="ccMsg" class="mini" style="min-height:16px;margin-top:8px"></div>
    <div class="btns"><button id="ccFolder">다른 폴더 고르기</button><span class="spacer"></span><button id="ccClose">닫기</button></div></div>`;
  document.body.appendChild(m);
  const close = () => m.remove();
  m.querySelector('#ccClose').onclick = close;
  const draw = () => {
    const q = m.querySelector('#ccSearch').value.trim().toLowerCase(), box = m.querySelector('#ccList');
    box.innerHTML = list.length ? '' : '<div class="mini" style="padding:20px">CapCut 프로젝트 폴더를 찾지 못했어요. 「다른 폴더 고르기」로 직접 골라 주세요.</div>';
    for (const p of list) {
      if (q && !p.name.toLowerCase().includes(q)) continue;
      const d = new Date(p.modified), el = document.createElement('button'); el.className = 'cc-item';
      el.innerHTML = `<div class="cc-thumb" style="${p.cover ? `background-image:url('${fileUrl(p.cover)}')` : ''}"></div><div class="cc-name">${escapeHtml(p.name)}</div><div class="mini">${fmt(p.duration, false)} · ${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}</div>`;
      el.onclick = () => doImport(p.folder, p.name);
      box.appendChild(el);
    }
  };
  m.querySelector('#ccSearch').addEventListener('input', draw);
  m.querySelector('#ccSearch').addEventListener('keydown', (e) => e.stopPropagation());
  m.querySelector('#ccFolder').onclick = async () => {
    const [f] = await ipcRenderer.invoke('open-files', { title: 'CapCut 프로젝트 폴더 (draft_content.json · 맥은 draft_info.json 이 있는 폴더)', properties: ['openDirectory'], defaultPath: capcutDir() });
    if (!f) return;
    if (!ccDraftFile(f)) { m.querySelector('#ccMsg').textContent = '그 폴더엔 draft_content.json(맥: draft_info.json) 이 없어요.'; return; }
    doImport(f, path.basename(f));
  };
  let busy = false;
  const doImport = async (folder, name) => {
    if (busy) return; busy = true;
    const msg = m.querySelector('#ccMsg');
    m.querySelectorAll('button').forEach(b => b.disabled = true);
    try {
      const { proj, warn } = await convertCapcut(folder, (t) => { msg.textContent = t; });
      msg.textContent = '프로젝트 만드는 중…';
      proj.capcutSource = folder;
      const p = createProject(proj, name + ' (CapCut)');
      close();
      await openProjectFolder(p);
      const n = (t) => proj.clips.filter(c => c.type === t).length;
      toast(`가져왔어요 — 영상 ${n('video')} · 글자 ${n('text')} · 소리 ${n('audio')}${n('compound') ? ' · 복합 ' + n('compound') : ''}${warn.length ? ' · 못 옮긴 것: ' + warn.slice(0, 3).join(', ') : ''}`, 6000);
      if (warn.length) console.warn('CapCut 가져오기:', warn);
    } catch (e) {
      console.error(e); msg.textContent = '가져오지 못했어요: ' + (e.message || e);
      m.querySelectorAll('button').forEach(b => b.disabled = false); busy = false;
    }
  };
  draw();
}

// ── 예상 못 한 오류: 화면에 알리고 userData/logs/errors.log 에 남김 ──
let lastErrToast = 0;
function reportError(kind, err) {
  const msg = (err && (err.stack || err.message)) || String(err);
  try { const dir = path.join(PATHS.userData, 'logs'); fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, 'errors.log'), `[${new Date().toISOString()}] ${kind}\n${msg}\n\n`); } catch { }
  if (Date.now() - lastErrToast > 5000) { lastErrToast = Date.now(); toast('문제가 생겼어요: ' + String((err && err.message) || err).slice(0, 80) + ' — 작업은 자동 저장돼 있어요', 6000); }
}
window.addEventListener('error', (e) => reportError('error', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));
ipcRenderer.on('second-instance', () => toast('강냉컷은 이미 켜져 있어요 — 두 개를 같이 켜면 프로젝트가 서로 덮어써져서 하나만 열어요', 5000));

// ───────────────────────── CapCut 프로젝트로 내보내기 ─────────────────────────
// 방법(shorts-work/tools/build_from_template.py 와 같음): 사용자의 CapCut 프로젝트 하나를 바탕으로 복사해 새 프로젝트를 만들고,
// 바탕 프로젝트의 클립·재료를 견본으로 복제해 강냉컷 내용으로 채운다. 기존 CapCut 프로젝트는 건드리지 않는다. CapCut 은 꺼 둬야 한다.
const { execSync } = require('child_process');
const crypto = require('crypto');
const ccUuid = () => crypto.randomUUID().toUpperCase();
const US = 1e6, usOf = (t) => Math.round(t * US);
function capcutRunning() {
  if (process.platform === 'darwin') { try { execSync('pgrep -x CapCut', { stdio: 'ignore' }); return true; } catch { return false; } }   // pgrep: 없으면 끝 코드 1
  try { return /CapCut\.exe/i.test(execSync('tasklist /FI "IMAGENAME eq CapCut.exe" /NH', { encoding: 'utf8', windowsHide: true })); } catch { return false; }
}
// 바탕 프로젝트의 견본 모으기 (안쪽 복합 클립 초안까지)
function collectExemplars(d) {
  const ex = {};
  const walk = (dd) => {
    const byid = new Map();
    for (const [k, v] of Object.entries(dd.materials || {})) if (Array.isArray(v)) for (const x of v) if (x && x.id) byid.set(x.id, [k, x]);
    for (const t of dd.tracks || []) for (const s of t.segments || []) {
      const [k, m] = byid.get(s.material_id) || [];
      if (!m) continue;
      const refs = (s.extra_material_refs || []).map(r => byid.get(r)).filter(Boolean);
      if (refs.some(([rk]) => rk === 'drafts')) continue;          // 복합 클립 견본은 안 씀
      let kind = k === 'texts' ? 'text' : k === 'audios' ? 'audio' : k === 'videos' ? (m.type === 'photo' ? 'photo' : (m.path ? 'video' : null)) : null;
      if (kind && !ex[kind]) ex[kind] = { seg: s, mat: m, refs, track: t };
      for (const [rk, rx] of refs) if (rk === 'audio_fades' && !ex.fade) ex.fade = rx;
    }
    for (const dm of (dd.materials || {}).drafts || []) if (dm.draft) walk(dm.draft);
  };
  walk(d);
  return ex;
}
function pickCapcutBase(prefer) {
  const list = listCapcutDrafts();
  const order = prefer ? [...list.filter(p => p.folder === prefer), ...list.filter(p => p.folder !== prefer)] : list;
  for (const p of order.slice(0, 25)) {
    try {
      const d = JSON.parse(fs.readFileSync(ccDraftFile(p.folder), 'utf8').replace(/^﻿/, ''));
      const ex = collectExemplars(d);
      if (ex.video && ex.audio && ex.text) return { ...p, d, ex };
    } catch { }
  }
  return null;
}
// 복합 클립을 풀어서 평평한 트랙들로 (위치·크기·회전·불투명도·음량을 안쪽에 합침)
function flattenForCapcut(scope, W, H, warn) {
  const tracks = [], clips = [];
  for (const tr of scope.tracks) {
    const own = scope.clips.filter(c => c.track === tr.id);
    const comps = own.filter(c => c.type === 'compound'), rest = own.filter(c => c.type !== 'compound');
    if (comps.length) {
      for (const comp of comps) {
        if (comp.kfs && Object.keys(comp.kfs).some(g => g !== 'volume')) warn.add('복합 클립의 화면 키프레임');
        const inner = flattenForCapcut(comp, W, H, warn);
        const s = comp.scale == null ? 1 : comp.scale, r = comp.rot || 0, a = r * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
        const o = comp.opacity == null ? 1 : comp.opacity, vol = comp.muted ? 0 : (comp.volume == null ? 1 : comp.volume);
        const mapPos = (x, y) => { const px = x * W / 2 * s, py = -y * H / 2 * s, rx = px * cos - py * sin, ry = px * sin + py * cos; return [(rx + (comp.x || 0) * W / 2) / (W / 2), -(ry - (comp.y || 0) * H / 2) / (H / 2)]; };
        const off = comp.start - (comp.in || 0);
        const tmap = new Map(inner.tracks.map(t => [t.id, { id: 'x' + uid(), name: t.name }]));
        tracks.push(...tmap.values());
        for (const ic of inner.clips) {
          const v = R.trimToWindow(Object.assign(clone(ic), { start: ic.start + off }), comp.start, comp.start + comp.dur);
          if (!v) continue;
          v.track = tmap.get(ic.track).id;
          if (v.type !== 'audio') {
            [v.x, v.y] = mapPos(v.x || 0, v.y || 0);
            v.scale = (v.scale == null ? 1 : v.scale) * s; v.rot = (v.rot || 0) + r; v.opacity = (v.opacity == null ? 1 : v.opacity) * o;
            if (v.kfs) {
              if (v.kfs.pos) v.kfs.pos = v.kfs.pos.map(k => { const [x, y] = mapPos(k.x, k.y); return { ...k, x, y }; });
              if (v.kfs.scale) v.kfs.scale = v.kfs.scale.map(k => ({ ...k, v: k.v * s }));
              if (v.kfs.rot) v.kfs.rot = v.kfs.rot.map(k => ({ ...k, v: k.v + r }));
              if (v.kfs.opacity) v.kfs.opacity = v.kfs.opacity.map(k => ({ ...k, v: k.v * o }));
            }
          }
          if (v.type === 'audio' || v.type === 'video') { v.volume = (v.volume == null ? 1 : v.volume) * vol; if (v.kfs && v.kfs.volume) v.kfs.volume = v.kfs.volume.map(k => ({ ...k, v: k.v * vol })); }
          clips.push(v);
        }
      }
      if (rest.length) { tracks.push(tr); clips.push(...rest); }
    } else { tracks.push(tr); clips.push(...own); }
  }
  return { tracks, clips };
}
const hexToRgb01 = (h) => { h = (h || '#ffffff').replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); const n = parseInt(h, 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map(v => +v.toFixed(4)); };
const slash = (p) => String(p || '').replace(/\\/g, '/');
function buildCapcutDraft(proj, base) {
  const warn = new Set(), ex = base.ex, W = proj.width, H = proj.height;
  const nd = clone(base.d);
  nd.id = ccUuid();
  for (const k of Object.keys(nd.materials)) if (Array.isArray(nd.materials[k])) nd.materials[k] = [];
  nd.tracks = [];
  if (nd.canvas_config) Object.assign(nd.canvas_config, { width: W, height: H, ratio: W < H ? '9:16' : '16:9' });
  nd.fps = proj.fps || 30;
  const add = (k, m) => { (nd.materials[k] = nd.materials[k] || []).push(m); return m.id; };
  const { tracks, clips } = flattenForCapcut(proj, W, H, warn);
  const mediaOf = (id) => proj.media.find(m => m.id === id);
  // 화면 순서: 강냉컷 트랙 배열 앞쪽이 위 → 아래부터 render_index 를 올려 줌. 소리는 0
  const vis = tracks.filter(t => clips.some(c => c.track === t.id && c.type !== 'audio')).reverse();
  let textSeen = false;
  const riBase = new Map();
  vis.forEach((t, i) => { const isText = clips.filter(c => c.track === t.id).every(c => c.type === 'text'); if (isText) textSeen = true; riBase.set(t.id, textSeen ? 15000 + i * 1000 : i + 1); });
  const ordered = [...vis, ...tracks.filter(t => !vis.includes(t))];
  const kfEntry = (prop, list, f) => ({ id: ccUuid(), material_id: '', property_type: prop, keyframe_list: list.map(k => ({ id: ccUuid(), curveType: 'Line', time_offset: usOf(k.t), left_control: { x: 0, y: 0 }, right_control: { x: 0, y: 0 }, values: [f(k)], string_value: '', graphID: '' })) });
  let total = 0;
  for (const tr of ordered) {
    if (clips.some(c => c.track === tr.id && c.shape && !isSticker(c))) warn.add('도형 (CapCut에서 다시 넣어 주세요)');
    if (clips.some(c => c.track === tr.id && isSticker(c))) warn.add('애니메이션 그림 (느낌표·전구 등)');
    const cs = clips.filter(c => c.track === tr.id && !c.shape).sort((a, b) => a.start - b.start);
    if (!cs.length) continue;
    const kind0 = cs[0].type === 'text' ? 'text' : cs[0].type === 'audio' ? 'audio' : 'video';
    const exTrack = (ex[kind0] || ex.video).track;
    const t = clone(exTrack); t.id = ccUuid(); t.segments = []; if ('name' in t) t.name = '';
    nd.tracks.push(t);
    const tri = nd.tracks.length - 1;
    cs.forEach((c, si) => {
      const kind = c.type === 'image' ? 'photo' : c.type;
      const e = ex[kind] || (kind === 'photo' ? ex.video : null);
      if (!e) { warn.add('견본 없는 종류: ' + c.type); return; }
      const s = clone(e.seg); s.id = ccUuid();
      const mat = clone(e.mat); mat.id = ccUuid();
      s.material_id = mat.id;
      s.target_timerange = { start: usOf(c.start), duration: usOf(c.dur) };
      total = Math.max(total, c.start + c.dur);
      s.common_keyframes = []; s.keyframe_refs = [];
      const refs = [];
      for (const [rk, rx] of e.refs) {
        if (rk === 'audio_fades') continue;
        const r2 = clone(rx); r2.id = ccUuid();
        if (rk === 'speeds') r2.speed = c.speed || 1;
        refs.push(add(rk, r2));
      }
      if ((c.fadeIn || c.fadeOut) && (c.type === 'audio' || c.type === 'video')) {
        if (ex.fade) { const f = clone(ex.fade); f.id = ccUuid(); f.fade_in_duration = usOf(c.fadeIn || 0); f.fade_out_duration = usOf(c.fadeOut || 0); refs.push(add('audio_fades', f)); }
        else warn.add('페이드(바탕 프로젝트에 견본 없음)');
      }
      s.extra_material_refs = refs;
      if (c.type === 'video' || c.type === 'audio' || c.type === 'image') {
        const m = mediaOf(c.mediaId), p = m ? slash(resolveMediaPath(m)) : '';
        if (!m || !fs.existsSync(resolveMediaPath(m))) warn.add('원본 파일 없음: ' + (m ? m.name : '?'));
        if (c.type === 'audio') Object.assign(mat, { path: p, name: m ? m.name : '', duration: usOf(m ? m.duration : c.dur), wave_points: [], video_id: '' });
        else Object.assign(mat, { path: p, media_path: '', material_name: m ? m.name : '', width: m ? m.w : W, height: m ? m.h : H, type: c.type === 'image' ? 'photo' : 'video',
          duration: c.type === 'image' ? 10800000000 : usOf(m ? m.duration : c.dur), has_audio: c.type === 'video' ? !!(m && m.hasAudio) : false, has_sound_separated: c.type === 'video' && !!c.noAudio });
        const sp = c.speed || 1;
        s.source_timerange = { start: usOf(c.in || 0), duration: usOf(c.dur * sp) };
        s.speed = sp;
        const vol = (c.muted || c.noAudio) ? 0 : (c.volume == null ? 1 : c.volume);
        s.volume = vol; s.last_nonzero_volume = vol || 1;
        add(c.type === 'audio' ? 'audios' : 'videos', mat);
      } else if (c.type === 'text') {
        const len = (c.text || '').length;
        const cuts = new Set([0, len]); for (const sp of c.spans || []) { cuts.add(clamp(sp.s, 0, len)); cuts.add(clamp(sp.e, 0, len)); }
        for (const sp of c.fontSpans || []) { cuts.add(clamp(sp.s, 0, len)); cuts.add(clamp(sp.e, 0, len)); }
        const pts = [...cuts].sort((a, b) => a - b);
        const fontPath = slash(fontFiles.get(c.font) || '');
        if (!fontPath) warn.add('PC에 없는 글꼴: ' + c.font);
        const baseStyle = (() => { try { return JSON.parse(e.mat.content).styles[0]; } catch { return {}; } })();
        const styles = [];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1]; if (b <= a) continue;
          const span = (c.spans || []).find(sp => sp.s <= a && sp.e >= b);
          const st = clone(baseStyle);
          st.fill = { content: { render_type: 'solid', solid: { color: hexToRgb01(span ? span.color : c.color) } } };
          const fsp = (c.fontSpans || []).find(sp => sp.s <= a && sp.e >= b), fsPath = fsp && slash(fontFiles.get(fsp.font) || '');
          st.font = { id: '', path: fsPath || fontPath || (baseStyle.font || {}).path || '' };
          st.italic = !!c.italic; st.range = [a, b]; st.size = c.size;
          if (c.stroke) st.strokes = [{ content: { render_type: 'solid', solid: { color: hexToRgb01(c.stroke.color) } }, mode: 0, width: c.stroke.w }]; else delete st.strokes;
          if (c.shadow) st.shadows = [{ content: { render_type: 'solid', solid: { color: hexToRgb01(c.shadow.color) } }, alpha: c.shadow.alpha, angle: c.shadow.angle, diffuse: c.shadow.blur, distance: c.shadow.dist }]; else delete st.shadows;
          st.useLetterColor = true;
          styles.push(st);
        }
        if (!styles.length) { const st = clone(baseStyle); st.range = [0, 0]; styles.push(st); }
        Object.assign(mat, { content: JSON.stringify({ styles, text: c.text || '' }), letter_spacing: c.letterSpacing || 0, line_spacing: c.lineSpacing || 0, line_max_width: c.maxWidth || 0.82,
          font_size: c.size, text_color: c.color || '#ffffff', font_path: fontPath || mat.font_path, alignment: c.align === 'left' ? 0 : c.align === 'right' ? 2 : 1,
          border_width: c.stroke ? c.stroke.w : 0, border_color: c.stroke ? c.stroke.color : mat.border_color, has_shadow: !!c.shadow, italic_degree: c.italic ? (mat.italic_degree || 10) : 0 });
        if (c.shadow) Object.assign(mat, { shadow_color: c.shadow.color, shadow_alpha: c.shadow.alpha, shadow_distance: c.shadow.dist, shadow_angle: c.shadow.angle, shadow_smoothing: c.shadow.blur });
        add('texts', mat);
        delete s.source_timerange;
        if (e.seg.source_timerange !== undefined) s.source_timerange = e.seg.source_timerange === null ? null : { start: 0, duration: usOf(c.dur) };
      }
      if (c.type !== 'audio' && s.clip) {
        s.clip = clone(s.clip);
        s.clip.scale = { x: c.scale == null ? 1 : c.scale, y: c.scale == null ? 1 : c.scale };
        s.clip.rotation = c.rot || 0;
        s.clip.transform = { x: c.x || 0, y: c.y || 0 };
        s.clip.flip = { vertical: false, horizontal: !!c.flipX };
        s.clip.alpha = c.opacity == null ? 1 : c.opacity;
      }
      if (c.masks && c.masks.length) warn.add('마스크 (CapCut에서 다시 넣어 주세요)');
      if (R.cropOf(c)) warn.add('화면 자르기 (CapCut에서 다시 해 주세요)');
      if (c.bgBlur) warn.add('배경 흐림 채우기 (CapCut 「배경 → 흐림」으로 다시 해 주세요)');
      const k = c.kfs || {};
      if (k.pos) { s.common_keyframes.push(kfEntry('KFTypePositionX', k.pos, q => q.x)); s.common_keyframes.push(kfEntry('KFTypePositionY', k.pos, q => q.y)); }
      if (k.scale) { s.common_keyframes.push(kfEntry('KFTypeScaleX', k.scale, q => q.v)); s.common_keyframes.push(kfEntry('KFTypeScaleY', k.scale, q => q.v)); }
      if (k.rot) s.common_keyframes.push(kfEntry('KFTypeRotation', k.rot, q => q.v));
      if (k.opacity) s.common_keyframes.push(kfEntry('KFTypeAlpha', k.opacity, q => q.v));
      if (k.volume && (c.type === 'audio' || c.type === 'video')) s.common_keyframes.push(kfEntry('KFTypeVolume', k.volume, q => q.v));
      s.render_index = c.type === 'audio' ? 0 : (riBase.get(tr.id) || 1) + (riBase.get(tr.id) >= 15000 ? si : 0);
      s.track_render_index = tri;
      t.segments.push(s);
    });
  }
  nd.duration = usOf(total);
  return { draft: nd, warn: [...warn] };
}
async function exportToCapcut() {
  if (capcutRunning()) { toast('CapCut이 켜져 있어요 — 끄고 다시 해 주세요 (켜져 있으면 CapCut이 목록을 덮어써요)', 6000); return; }
  exitAllCompounds();
  if (projFolder) writeProjectFiles(true);
  const base = pickCapcutBase(root.capcutSource);
  if (!base) { toast('바탕으로 쓸 CapCut 프로젝트(영상·소리·자막이 다 있는 것)를 찾지 못했어요', 6000); return; }
  const DRAFTS = capcutDir();
  let name = (root.name || '강냉컷').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s*\(CapCut\)$/, '') + ' (강냉컷)';
  for (let i = 2; fs.existsSync(path.join(DRAFTS, name)); i++) name = name.replace(/( \(\d+\))?$/, '') + ` (${i})`;
  const N = path.join(DRAFTS, name);
  let built;
  try { built = buildCapcutDraft(root, base); } catch (e) { reportError('capcut-build', e); toast('CapCut 파일을 만들지 못했어요: ' + e.message, 6000); return; }
  try {
    // 1) 바탕 폴더 복사 (영상·백업·표지·잠금 빼고)
    fs.cpSync(base.folder, N, { recursive: true, filter: (src) => !/\.before_|\.locked$|draft_cover\.jpg$|\.(mkv|mp4|mov)$/i.test(path.basename(src)) && !/(^|[\\/])subdraft([\\/]|$)/i.test(path.relative(base.folder, src)) });
    const meta0 = JSON.parse(fs.readFileSync(path.join(N, 'draft_meta_info.json'), 'utf8'));
    const oldId = meta0.draft_id, newId = ccUuid(), oldFold = slash(base.folder), newFold = slash(N);
    // 2) 경로·id 바꾸기
    const walkFiles = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkFiles(path.join(d, e.name)) : [path.join(d, e.name)]);
    for (const f of walkFiles(N)) {
      if (!/\.(json|bak)$/i.test(f)) continue;
      let s; try { s = fs.readFileSync(f, 'utf8'); } catch { continue; }
      const s2 = s.split(oldFold).join(newFold).split(oldId).join(newId);
      if (s2 !== s) fs.writeFileSync(f, s2);
    }
    // 3) 새 초안 쓰기 (Timelines 안 사본까지)
    // 초안 id = Timelines/project.json 의 main_timeline_id 여야 맥 CapCut(9.x)이 엶 — 다르면 목록엔 뜨는데 안 열림 (2026-12-20)
    try { const tid = JSON.parse(fs.readFileSync(path.join(N, 'Timelines', 'project.json'), 'utf8').replace(/^﻿/, '')).main_timeline_id; if (tid) built.draft.id = tid; } catch { }
    const txt = JSON.stringify(built.draft);
    for (const f of walkFiles(N)) if (/[\\/]draft_(content|info)\.json(\.bak)?$/i.test(f)) fs.writeFileSync(f, txt);   // 맥은 draft_info.json
    // 4) 프로젝트 정보
    const now = Date.now() * 1000;
    const meta = JSON.parse(fs.readFileSync(path.join(N, 'draft_meta_info.json'), 'utf8'));
    Object.assign(meta, { draft_id: newId, draft_name: name, draft_fold_path: newFold, tm_draft_create: now, tm_draft_modified: now, tm_duration: built.draft.duration, draft_cover: 'draft_cover.jpg' });
    for (const g of meta.draft_materials || []) {
      if (g.type === 0 && g.value && g.value.length) {
        const tpl = g.value[0];
        const used = [...new Set(R.leafClips(root).map(c => c.mediaId))].map(id => root.media.find(m => m.id === id)).filter(m => m && !m.builtin);
        g.value = used.map(m => Object.assign(clone(tpl), { id: crypto.randomUUID(), file_Path: slash(resolveMediaPath(m)), extra_info: m.name, duration: usOf(m.duration || 0), width: m.w || 0, height: m.h || 0, metetype: m.type === 'audio' ? 'music' : m.type === 'image' ? 'photo' : 'video' }));
      } else if (g.type === 18) g.value = [];
    }
    fs.writeFileSync(path.join(N, 'draft_meta_info.json'), JSON.stringify(meta));
    // 표지 = 지금 미리보기 화면
    try { const c = document.createElement('canvas'); c.width = 270; c.height = 480; c.getContext('2d').drawImage(stage, 0, 0, 270, 480); fs.writeFileSync(path.join(N, 'draft_cover.jpg'), Buffer.from(c.toDataURL('image/jpeg', 0.85).split(',')[1], 'base64')); } catch { }
    // 5) CapCut 목록에 넣기 (원래 목록은 백업)
    const rp = path.join(DRAFTS, 'root_meta_info.json');
    if (fs.existsSync(rp)) {
      fs.copyFileSync(rp, rp + '.before_jjapcut_' + Date.now());
      const r = JSON.parse(fs.readFileSync(rp, 'utf8').replace(/^﻿/, ''));
      const tpl = clone((r.all_draft_store || []).find(x => x.draft_name === base.name) || (r.all_draft_store || [])[0] || {});
      Object.assign(tpl, { draft_fold_path: newFold, draft_id: newId, draft_json_file: newFold + '/' + path.basename(ccDraftFile(N)), draft_name: name, draft_cover: newFold + '/draft_cover.jpg', tm_draft_create: now, tm_draft_modified: now, tm_duration: built.draft.duration });
      (r.all_draft_store = r.all_draft_store || []).unshift(tpl);
      if (typeof r.draft_ids === 'number') r.draft_ids += 1;
      fs.writeFileSync(rp, JSON.stringify(r));
    }
  } catch (e) {
    reportError('capcut-write', e);
    try { fs.rmSync(N, { recursive: true, force: true }); } catch { }
    toast('CapCut 프로젝트를 쓰지 못했어요: ' + e.message, 6000); return;
  }
  toast(`CapCut에 「${name}」을(를) 만들었어요 (바탕: ${base.name}).${built.warn.length ? ' 못 옮긴 것: ' + built.warn.slice(0, 3).join(', ') : ''} CapCut을 켜면 목록 맨 앞에 있어요.`, 8000);
  return { name, folder: N, warn: built.warn };
}

// ── 자막 효과 (쇼츠 기준): 등장 = 0.8배 → 1.08배 → 제 크기(0.083초), 「!」 자막(분홍 빼고) = 0.5초마다 ×0.85 출렁임 ──
const isPinkColor = (hex) => { const [r, g, b] = hexToRgb01(hex || '#ffffff'); return r > 0.9 && g < 0.65 && b > 0.6; };
// add_text_motion.py(쇼츠 도구, 원더풀스 실측)와 같은 값:
//  등장 = 0ms 0.8배 → 50ms 1.08배 → 83ms 1.0배 (위아래 이동 없음)
//  「!」(분홍 빼고) = 등장 뒤 0.5초 한 바퀴 위치 떨림(1/60초마다 30점, 실측 px × 0.85)을 자막 끝까지 반복
const PUNCH = [[0, 0.8], [0.05, 1.08], [0.083, 1.0]];
const WOBBLE_X = [545.5, 550.5, 557, 557.3, 551, 546, 543.5, 543, 546, 552, 555.5, 556, 553.5, 550, 547.6, 547, 550, 553, 556.1, 556.5, 553, 549, 549, 552, 555, 555, 551.2, 545, 546, 546];
const WOBBLE_Y = [1311, 1310.5, 1320, 1331, 1338, 1337.9, 1332.3, 1324, 1317.5, 1317.5, 1325.5, 1337, 1345, 1345.5, 1339, 1331, 1327, 1326.5, 1332, 1341, 1346.5, 1346.5, 1343, 1339.5, 1342.5, 1353.5, 1360.5, 1360, 1348.5, 1325.5];
const WMX = WOBBLE_X.reduce((a, b) => a + b) / 30, WMY = WOBBLE_Y.reduce((a, b) => a + b) / 30, WOBBLE_AMP = 0.85;
function textFxFor(c, opts) {
  const b = c.scale == null ? 1 : c.scale, x0 = c.x || 0, y0 = c.y || 0;
  const scale = opts.pop ? PUNCH.map(([t, k]) => ({ t, v: b * k })) : [];
  const bang = opts.bang && /[!！]/.test(c.text || '') && !isPinkColor(c.color) && !(c.spans || []).some(sp => isPinkColor(sp.color)) && !(c.kfs && c.kfs.pos && c.fx !== 'bang');
  let pos = null;
  if (bang) {
    pos = PUNCH.map(([t]) => ({ t, x: x0, y: y0 }));
    const t0 = 0.083 + 0.017;
    for (let i = 0; t0 + i / 60 < c.dur - 1e-4; i++) {
      const j = i % 30;
      pos.push({ t: +(t0 + i / 60).toFixed(4), x: +(x0 + (WOBBLE_X[j] - WMX) * WOBBLE_AMP / 540).toFixed(5), y: +(y0 - (WOBBLE_Y[j] - WMY) * WOBBLE_AMP / 960).toFixed(5) });
    }
  }
  return { scale: scale.filter(k => k.t <= c.dur + 1e-6), pos };
}
function applyTextFx(list, opts = { pop: true, bang: true }) {
  const cs = (list || selClips()).filter(c => c.type === 'text');
  if (!cs.length) { toast('자막(글자) 클립을 고르세요'); return 0; }
  const before = snapshot(); let n = 0, nb = 0;
  for (const c of cs) {
    stripTextFx(c);
    const fx = textFxFor(c, opts);
    if (fx.scale.length || fx.pos) {
      c.kfs = c.kfs || {};
      if (fx.scale.length) c.kfs.scale = fx.scale;
      if (fx.pos) { c.kfs.pos = fx.pos; nb++; }
      c.fx = fx.pos ? 'bang' : 'pop'; n++;
    }
  }
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`${n}개 자막에 등장 효과${nb ? `, 그중 ${nb}개에 「!」 떨림` : ''}을 넣었어요`);
  return n;
}
// 효과로 넣은 키프레임만 뺌 (특수 자막 따라가기 같은 다른 위치 키프레임은 그대로)
function stripTextFx(c) {
  if (!c.kfs) { delete c.fx; return; }
  if (c.kfs.scale) { c.scale = R.transformAt({ ...c, kfs: { scale: c.kfs.scale } }, c.start + c.dur).scale; delete c.kfs.scale; }
  if (c.fx === 'bang' && c.kfs.pos) { c.x = c.kfs.pos[0].x; c.y = c.kfs.pos[0].y; delete c.kfs.pos; }
  if (!Object.keys(c.kfs).length) delete c.kfs;
  delete c.fx;
}
function removeTextFx(list) {
  const cs = (list || selClips()).filter(c => c.type === 'text' && (c.fx || (c.kfs && c.kfs.scale)));
  if (!cs.length) return;
  const before = snapshot();
  for (const c of cs) stripTextFx(c);
  commit(before); renderTimeline(); renderInspector(); requestDraw();
}
const isSpecialText = (c) => c.special || /floats|특수/i.test((trackById(c.track) || {}).name || '');
// 제목·특수 자막은 빼고 (add_floats: 특수 자막은 등장 효과 예외). 템플릿(사전 설정) 복합 클립 안의 글자도 뺌 — 캡컷 템플릿 제목은 fitWidth 가 없어 걸리던 것 (2026-12-20 사용자)
const allTexts = () => {
  const total = R.projectDuration(root), out = [];
  const walk = (cs) => { for (const c of cs) { if (c.type === 'compound') { if (!isTemplateClip(c, total)) walk(c.clips || []); } else if (c.type === 'text' && !c.fitWidth && !isSpecialText(c)) out.push(c); } };
  walk(root.clips);
  return out;
};
// ── 효과음 음량 맞추기 (쇼츠 add_sfx 규칙): 효과음 최대 순간 음량 = 대사 평균 음량 − 3dB ──
const isSfxClip = (c) => c.type === 'audio' && (c.sfx || /효과음|sfx/i.test(((trackById(c.track) || {}).name || '') + ' ' + ((mediaById(c.mediaId) || {}).path || '')));
async function loudMax(p, ss, t) {
  const r = await run(['-hide_banner', '-nostats', '-ss', ss.toFixed(3), '-t', t.toFixed(3), '-i', p, '-map', '0:a:0', '-vn', '-af', 'apad=pad_dur=0.4,ebur128', '-f', 'null', '-']);
  const m = [...r.stderr.matchAll(/ M:\s*(-?[\d.]+)/g)].map(x => +x[1]);
  return m.length ? Math.max(...m) : -70;
}
// 대사 평균 음량 = 메인 트랙(클립이 가장 많은 영상 트랙) 첫 컷의 원본 영상 「전체」 평균 LUFS — 쇼츠 sfx_level.dialog_lufs 와 같음. 파일마다 한 번 재고 저장
async function dialogLoudness() {
  const vt = project.tracks.filter(t => project.clips.some(c => c.track === t.id && c.type === 'video'));
  const main = project.tracks.find(t => t.main && project.clips.some(c => c.track === t.id && c.type === 'video')) || vt.sort((a, b) => clipsOn(b.id).length - clipsOn(a.id).length)[0];
  const first = main && clipsOn(main.id).find(c => c.type === 'video');
  const m = first && mediaById(first.mediaId), p = m && resolveMediaPath(m);
  if (!p || !m.hasAudio || !fs.existsSync(p)) return null;
  const cf = cacheFile(p, '.loudI');
  if (fs.existsSync(cf)) { const v = +fs.readFileSync(cf, 'utf8'); if (isFinite(v)) return v; }
  toast(`대사 기준 음량 재는 중 (「${m.name}」 전체, 처음 한 번만)…`, 8000);
  const r = await run(['-hide_banner', '-nostats', '-i', p, '-vn', '-af', 'ebur128', '-f', 'null', '-']);
  const I = +(([...r.stderr.matchAll(/I:\s*(-?[\d.]+) LUFS/g)].pop() || [])[1]);
  if (!isFinite(I)) return null;
  try { fs.mkdirSync(path.dirname(cf), { recursive: true }); fs.writeFileSync(cf, String(I)); } catch { }
  return I;
}
async function normalizeSfx(list) {
  let cs = (list || selClips()).filter(c => c.type === 'audio');
  if (!cs.length) cs = allClipsDeep(project.clips).filter(isSfxClip);
  if (!cs.length) { toast('효과음 클립을 고르세요 (또는 트랙 이름에 「효과음」)'); return; }
  toast('대사 평균 음량 재는 중…', 5000);
  const D = await dialogLoudness();
  if (D == null) { toast('대사(메인 영상) 소리를 못 찾아서 기준을 못 정했어요'); return; }
  const before = snapshot(); let n = 0, capped = 0;
  for (const [i, c] of cs.entries()) {
    const m = mediaById(c.mediaId), p = m && resolveMediaPath(m); if (!p || !fs.existsSync(p)) continue;
    toast(`효과음 음량 맞추는 중… ${i + 1}/${cs.length}`, 3000);
    const M = await loudMax(p, c.in || 0, c.dur * (c.speed || 1));
    if (M <= -69) continue;
    let v = Math.pow(10, (D - 3 - M) / 20);
    if (v > 3) { v = 3; capped++; }   // sfx_level.measure 와 같이 최대 3배
    c.volume = +v.toFixed(4); c.sfx = true; c.muted = false; n++;
  }
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  toast(`효과음 ${n}개 음량을 맞췄어요 — 대사 평균 ${D.toFixed(1)} LUFS, 효과음 최대 순간 ${(D - 3).toFixed(1)}${capped ? ` · ${capped}개는 최대(3배)까지만` : ''}`, 6000);
}
// ── 제목 글자 폭 맞추기 (쇼츠 set_title 규칙): 가장 긴 줄이 화면 폭 × fitWidth(0.95)가 되게 글자 크기(size)를 바꿈.
//    크기는 fitMax(기본 13)보다 키우지 않음. 줄바꿈은 직접 넣은 것만 (자동 줄바꿈 폭을 넉넉히).
function fitTextWidth(c) {
  if (!c || c.type !== 'text' || !c.fitWidth || !(c.text || '').trim()) return false;
  const W = project.width, H = project.height, sc = c.scale == null ? 1 : c.scale;
  const b = R.textBounds(sctx, { ...c, maxWidth: 100 }, { x: 0, y: 0, scale: sc, rot: 0, opacity: 1 }, W, H);
  if (!b || !b.w) return false;
  const size = +Math.min(c.fitMax || 13, c.size * c.fitWidth * W / b.w).toFixed(2);
  const mw = +((c.fitWidth + 0.03) / sc).toFixed(4);
  // fitHeight: 글자 칸 높이(em)를 화면 높이 × 이 값으로 — 글 길이가 달라도 줄 높이가 같게 세로로 늘리거나 줄임 (가로 화면, 2026-12-22)
  const sy = c.fitHeight > 0 ? +(c.fitHeight * H / (R.fontPxOf({ size }, W) * sc)).toFixed(4) : c.scaleY;
  if (Math.abs(size - c.size) < 0.01 && Math.abs(mw - c.maxWidth) < 1e-3 && (sy == null || Math.abs(sy - (c.scaleY || 1)) < 1e-3)) return false;
  c.size = size; c.maxWidth = mw; if (c.fitHeight > 0) c.scaleY = sy;
  return true;
}
const fitAllTitles = () => { let n = 0; for (const c of allClipsDeep(root.clips)) if (fitTextWidth(c)) n++; if (n) requestDraw(); return n; };

// ── 명령줄 / 다른 프로그램에서 넘겨받기 ──
async function handleCli(a) {
  if (!a) return;
  try {
    if (a.open) { await openProject(a.open); return; }
    if (a.new) { if (!homeOpen) await goHome(); createProject(null, a.newName); showEditor(); afterLoad(); updateTitle(); }
  } catch (e) { reportError('cli', e); }
}
ipcRenderer.on('cli', (_e, a) => handleCli(a));
// 창 없이 .ssp → mp4
async function runHeadlessExport(a) {
  const log = (m) => console.log('[export] ' + m);
  const resFile = a.exportOut + '.result.json', t0 = Date.now();
  const done = (ok, extra) => { try { fs.writeFileSync(resFile, JSON.stringify({ ok, input: a.exportIn, output: a.exportOut, sec: +((Date.now() - t0) / 1000).toFixed(1), ...extra }, null, 1)); } catch { } ipcRenderer.send('export-done', ok ? 0 : 1); };
  try {
    log('열기: ' + a.exportIn);
    const data = deserialize(fs.readFileSync(a.exportIn, 'utf8'));
    setRoot(data); projFolder = null; homeOpen = true;
    await ensureAllFonts(); fitAllTitles();
    const missing = [...new Set(R.leafClips(root).map(c => mediaById(c.mediaId)).filter(m => m && !m.builtin && !fs.existsSync(resolveMediaPath(m))).map(m => m.path))];
    if (missing.length) log('없는 파일(검게 나옴): ' + missing.join(', '));
    let lastLog = 0;
    const cliRate = a.fps === 'auto' ? (await sourceRate()).rate : (a.fps || root.fps || 30);
    const xo = { scale: a.res || 1, fps: cliRate, crf: a.crf || 18, encoder: a.encoder === 'classic' ? 'auto' : a.encoder || 'auto', fast: a.encoder !== 'classic', loudness: !a.noLoud, speed: a.speed || 1 };
    const r = await exportVideo(a.exportOut, xo,
      (p, msg) => { if (Date.now() - lastLog > 1000) { lastLog = Date.now(); log(Math.round(p * 100) + '% ' + msg); } });
    if (r === 'ok') recordExport(root.name, a.exportOut);
    log(r === 'ok' ? '완료: ' + a.exportOut : '취소됨');
    done(r === 'ok', { used: xo.used, fellBack: xo.fellBack, missing, duration: R.projectDuration(root) / (a.speed || 1) });
  } catch (e) { log('실패: ' + (e.message || e)); done(false, { error: String(e.message || e) }); }
}

// ───────────────────────── 프로젝트 관리 (홈 화면) ─────────────────────────
// 프로젝트마다 폴더 하나: userData/projects/<id>/ project.ssp · meta.json · thumb.jpg
// 편집하는 동안 바뀌면 몇 초 뒤 알아서 저장 (캡컷처럼 저장 버튼이 필요 없음)
const projDir = () => path.join(PATHS.userData, 'projects');
let projFolder = null;           // 지금 열린 프로젝트 폴더
let homeOpen = true;
const pad2 = (n) => String(n).padStart(2, '0');
function defaultProjectName() {
  const d = new Date(), base = pad2(d.getMonth() + 1) + pad2(d.getDate());
  const names = new Set(listProjects().map(p => p.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} (${i})`)) return `${base} (${i})`;
}
function listProjects() {
  const dir = projDir(); if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const id of fs.readdirSync(dir)) {
    const f = path.join(dir, id, 'project.ssp'); if (!fs.existsSync(f)) continue;
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(dir, id, 'meta.json'), 'utf8')); } catch { }
    const st = fs.statSync(f);
    const created = meta.created || fs.statSync(path.join(dir, id)).birthtimeMs || st.birthtimeMs;   // 만든 시각: meta 에 없으면 폴더가 생긴 시각
    if (meta.notesTotal === undefined || meta.reqOpen === undefined) {   // 옛 meta(또는 바깥 도구가 넣은 프로젝트) — 시킨 일 한 줄·메모 수를 한 번 재서 meta 에 적어 둠
      try { const d = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); Object.assign(meta, briefMeta(d)); fs.writeFileSync(path.join(dir, id, 'meta.json'), JSON.stringify(meta)); } catch { }
    }
    out.push({ id, folder: path.join(dir, id), file: f, source: meta.source || null, imported: !!meta.imported, name: meta.name || id, duration: meta.duration || 0, modified: meta.modified || st.mtimeMs, created, thumb: fs.existsSync(path.join(dir, id, 'thumb.jpg')) ? path.join(dir, id, 'thumb.jpg') : null,
      brief: meta.brief || '', notesOpen: meta.notesOpen || 0, notesTotal: meta.notesTotal || 0, reqOpen: meta.reqOpen || 0 });
  }
  return out.sort((a, b) => b.modified - a.modified);
}
// 홈 카드용: 시킨 일 한 줄(brief.summary) · 메모 수 (2026-12-21 사용자 「프로젝트만 보고 무슨 일을 시켰는지 떠올리게」)
function briefMeta(d) {
  const ns = (Array.isArray(d && d.notes) ? d.notes : []).filter(n => n.kind !== 'brief');   // 시킨 일 핀은 할 일이 아니라 안내라 안 셈
  return { brief: (d && d.brief && (d.brief.summary || '').trim()) || undefined, notesOpen: ns.filter(n => !n.done).length, notesTotal: ns.length, reqOpen: ns.filter(n => !n.done && memoSideOf(n) === 'req').length };   // reqOpen = 요청 칸 남은 메모(홈 「요청 남은」 모아 보기)
}
function captureThumb(folder) {
  try {
    const c = document.createElement('canvas'); c.width = 270; c.height = 480;
    if (stage.width > stage.height) { const g = c.getContext('2d'), h = Math.round(270 * stage.height / stage.width); g.fillStyle = '#000'; g.fillRect(0, 0, 270, 480); g.drawImage(stage, 0, Math.round((480 - h) / 2), 270, h); } else c.getContext('2d').drawImage(stage, 0, 0, 270, 480);
    fs.writeFileSync(path.join(folder, 'thumb.jpg'), Buffer.from(c.toDataURL('image/jpeg', 0.8).split(',')[1], 'base64'));
  } catch { }
}
function writeProjectFiles(withThumb) {
  if (!projFolder) return;
  fs.mkdirSync(projFolder, { recursive: true });
  const f = path.join(projFolder, 'project.ssp'), tmp = f + '.tmp';
  fs.writeFileSync(tmp, serialize()); fs.renameSync(tmp, f);          // 도중에 꺼져도 깨지지 않게
  let oldMeta = {}; try { oldMeta = JSON.parse(fs.readFileSync(path.join(projFolder, 'meta.json'), 'utf8')); } catch { }
  fs.writeFileSync(path.join(projFolder, 'meta.json'), JSON.stringify({ name: root.name, duration: R.projectDuration(root), modified: Date.now(), created: oldMeta.created || undefined, imported: oldMeta.imported || undefined, source: root.sourceSsp || undefined, ...briefMeta(root) }));   // created(만든 시각)는 저장해도 유지
  if (withThumb) captureThumb(projFolder);
  filePath = f; dirty = false; updateTitle();
}
// as = true: 프로젝트 파일 사본을 다른 곳에 저장 (보관·옮기기용)
async function saveProject(as) {
  if (as) {
    const f = await ipcRenderer.invoke('save-file', { title: '프로젝트 사본 저장', defaultPath: path.join(PATHS.videos, (root.name || '프로젝트') + '.ssp'), filters: [{ name: '강냉컷 프로젝트', extensions: ['ssp'] }] });
    if (!f) return false;
    fs.writeFileSync(f, serialize()); toast('사본을 저장했어요'); return true;
  }
  if (!projFolder) return false;
  writeProjectFiles(true); toast('저장했어요');
  return true;
}
// 다른 이름으로 저장: 지금 상태를 새 프로젝트(새 이름)로 만들고 그쪽에서 계속 편집. 원래 프로젝트는 저장된 그대로 남음.
// 같은 폴더(작품)에 들어가고, 되돌리기 기록도 이어짐
async function saveAsNewProject() {
  if (homeOpen || !projFolder) return false;
  const n = await prompt2('다른 이름으로 저장 — 새 프로젝트 이름', (root.name || '프로젝트') + ' (2)'); if (!n) return false;
  try { writeProjectFiles(true); } catch (e) { console.warn(e); }          // 원래 것은 지금 상태로 저장해 둠
  const oldId = path.basename(projFolder), fd = loadFolders(), inFold = fd.map[oldId];
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  root.name = n; projFolder = path.join(projDir(), id);
  delete root.sourceSsp;                                                     // 바깥 .ssp 와의 연결은 원래 것에만
  writeProjectFiles(true);
  if (inFold) putInFolder(id, inFold);
  updateTitle(); toast(`「${n}」(으)로 저장했어요 — 이제 이 프로젝트를 편집하고 있어요 (원래 것은 그대로)`, 4000);
  return true;
}
let saveFailToast = 0;
setInterval(() => {
  if (dirty && projFolder && !homeOpen && !exporting) {
    try { writeProjectFiles(false); }
    catch (e) { console.warn(e); if (Date.now() - saveFailToast > 60000) { saveFailToast = Date.now(); toast('자동 저장이 안 되고 있어요: ' + (e.code === 'ENOSPC' ? '디스크 공간이 모자라요' : e.message).slice(0, 80) + ' — 공간을 비우거나 메뉴 > 사본을 파일로 저장', 8000); } }
  }
}, 4000);
// 백업: 열려 있는 동안 5분마다 + 홈으로 나갈 때, 프로젝트 폴더 backups/ 에 최근 10개
let lastBackup = 0;
function backupProject(force) {
  if (!projFolder || (!force && Date.now() - lastBackup < 5 * 60000)) return;
  try {
    const f = path.join(projFolder, 'project.ssp'); if (!fs.existsSync(f)) return;
    const dir = path.join(projFolder, 'backups'); fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
    fs.copyFileSync(f, path.join(dir, stamp + '.ssp'));
    const all = fs.readdirSync(dir).filter(n => n.endsWith('.ssp')).sort();
    for (const n of all.slice(0, Math.max(0, all.length - 10))) fs.unlinkSync(path.join(dir, n));
    lastBackup = Date.now();
  } catch (e) { console.warn('backup', e); }
}
setInterval(() => { if (!homeOpen) backupProject(false); }, 60000);

function resetEditorState() { dirty = false; undoStack.length = 0; redoStack.length = 0; selection = []; time = 0; player.pause(); player.resetAll(); }
async function openProjectFolder(p, viaClaude) {
  // 한 프로젝트는 한 창에서만 (두 창이 같은 파일을 서로 덮어쓰지 않게) — 다른 창에 열려 있으면 그 창을 앞으로
  const other = typeof otherWindowWith === 'function' && otherWindowWith(p.folder);
  if (other) { ipcRenderer.send('focus-window', other.win); toast('「' + p.name + '」은(는) 다른 창에 열려 있어요 — 그 창을 앞으로 가져왔어요', 4000); return false; }
  if (!viaClaude) claudeFolder = null;
  let data;
  try { data = deserialize(fs.readFileSync(p.file, 'utf8')); } catch (e) { toast('프로젝트를 열 수 없어요'); return; }
  data.name = p.name;
  setRoot(data); projFolder = p.folder; filePath = p.file; resetEditorState();
  try { localStorage.setItem('lastProj', path.basename(p.folder)); } catch { }   // 다시 켤 때 이 프로젝트가 든 폴더로
  showEditor();
  await ensureAllFonts();
  afterLoad(); updateTitle();
  zoomFit();   // 열 때 전체 길이가 한 화면에 보이게
  memoSel = memoEdit = null; memoList = 'open'; memoFilter = 'all'; memoSide = root.brief && (root.notes || []).some(n => !n.done && n.kind !== 'brief' && memoSideOf(n) === 'rep') ? 'rep' : 'req'; showBrief(!!root.brief);   // Claude가 만든 프로젝트면 「보고」부터   // 시킨 일이 적힌 프로젝트면 메모 탭부터
  const missing = project.media.filter(m => !m.builtin && !fs.existsSync(m.path));
  if (missing.length) toast(`찾을 수 없는 파일 ${missing.length}개가 있어요. 미디어 목록의 빨간 항목을 눌러 다시 연결하세요.`, 5000);
}
function createProject(data, name) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const folder = path.join(projDir(), id);
  setRoot(data || newProject(), true); root.name = name || defaultProjectName();
  projFolder = folder; resetEditorState();
  writeProjectFiles(false);
  try { const f = folderForName(root.name, homeOpen ? homeFolder : null); if (f) putInFolder(id, f); } catch { }   // 이름이 「드라마 …」면 드라마 폴더, 아니면 보고 있던 폴더로
  return { id, folder, file: path.join(folder, 'project.ssp'), name: root.name };
}
async function newProjectFromHome() { createProject(); showEditor(); afterLoad(); updateTitle(); }
// 다른 곳의 .ssp 를 목록으로 가져와 열기. 같은 .ssp 를 또 넘기면(쇼츠 도구가 다시 짠 것) 그 프로젝트를 새 내용으로 바꿈 (전 내용은 백업)
async function openProject(f) {
  if (!f) { [f] = await ipcRenderer.invoke('open-files', { properties: ['openFile'], filters: [{ name: '강냉컷 프로젝트', extensions: ['ssp'] }] }); if (!f) return; }
  let data; try { data = deserialize(fs.readFileSync(f, 'utf8')); } catch (e) { toast('프로젝트를 열 수 없어요: ' + e.message, 5000); return; }
  if (!homeOpen && dirty && projFolder) writeProjectFiles(true);
  const src = path.resolve(f);
  pruneEmptyTracks(data);
  data.sourceSsp = src;
  const same = listProjects().find(p => p.source && p.source.toLowerCase() === src.toLowerCase());
  if (same && typeof otherWindowWith === 'function' && otherWindowWith(same.folder)) { ipcRenderer.send('focus-window', otherWindowWith(same.folder).win); toast('그 프로젝트는 다른 창에 열려 있어요 — 그 창을 닫거나 홈으로 간 뒤 다시 해 주세요', 5000); return; }
  if (same) {
    projFolder = same.folder; backupProject(true);
    setRoot(data, true); if (!root.name || root.name === '새 프로젝트') root.name = same.name;
    projFolder = same.folder; writeProjectFiles(false);
    await openProjectFolder(listProjects().find(p => p.folder === same.folder));
    toast(`「${root.name}」을(를) 새 내용으로 바꿨어요 (전 내용은 백업에 있어요)`, 4000);
  } else {
    const p = createProject(data, data.name && data.name !== '새 프로젝트' ? data.name : path.basename(f, '.ssp'));
    await openProjectFolder(p);
  }
}
async function confirmDiscard() { if (!homeOpen && dirty && projFolder) writeProjectFiles(true); return true; }
async function goHome() {
  if (exporting) { toast('내보내는 중이에요'); return; }
  if (presetEdit) { await leavePresetEdit(); if (presetEdit) return; }   // 사전 설정 수정 중 홈으로 → 저장할지 묻고 끝낸 뒤 (계속 고치기면 안 감)
  exitAllCompounds();
  if (projFolder) { writeProjectFiles(true); backupProject(true); }
  player.pause(); player.resetAll();
  projFolder = null; showHome();
}
// 메모 탭 (2026-12-21 사용자 「미디어·텍스트·효과 옆에 메모 탭」) — 왼쪽 패널. 위: 시킨 일(.ssp brief — 한 줄·내가 한 말·항목·기록 파일),
// 아래: 남은 메모 · 접힌 「완료 N개」. 핀이나 목록을 누르면 그 메모가 강조되고 그 자리에서 완료·고치기·지우기 (창을 안 띄움).
// M 키 = 목록 맨 위에 새 메모 글 칸. 탭 안에서 Ctrl+휠 = 글씨 80~200%(이 컴퓨터에 기억). 처음엔 플레이어 위 칸이었다가 옮김
const MEMO_Z = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const MEMO_KIND = { brief: '시킨 일', fix: '확인 필요', decision: 'Claude' };
// 요청 · 보고 (2026-12-21 사용자 「클로드 쪽과 사용자 쪽을 분리」): 요청 = 내가 Claude에게(시킨 일 + 내 메모), 보고 = Claude가 나에게(요약·까닭·기록 파일 + 확인 필요·Claude 메모)
const memoSideOf = (n) => (n.by === 'claude' || n.kind === 'fix' || n.kind === 'decision') ? 'rep' : 'req';
let memoSide = 'req';
const memoReplyOpen = new Set();   // 처리 메모를 펼친 메모 id (기본은 한 줄로 접힘 — 답이 길면 목록이 너무 늘어나서, 2026-12-21 사용자)
let memoNewT2 = null;   // 구간 메모 끝 (Shift+끌기)
let memoSel = null, memoEdit = null, memoNewT = 0, memoEdArea = 'plan', memoFilter = 'all', memoList = 'open';   // memoList = 'open' 남은 메모 | 'done' 완료 칸
// 메모 항목(area, 2026-12-21 사용자) — 무엇을 고칠 메모인지. 핀 색(kind = 누가 왜)과 따로. Alt+숫자 순서 그대로
// 항목 3가지 (2026-12-21 사용자 「자막 소리 화면을 하나로 묶고 2 나레이션 3 전체 지시 — 기타는 필요 없어」) — Claude가 처리하는 방법·비용이 달라서 나눔.
// 옛 값: sub·sound·screen → edit, etc·없음 → plan (데이터는 그대로 두고 읽을 때 묶음)
const MEMO_AREA = [['edit', '자막·소리·화면', '강냉컷 안에서 바로 고치는 것(자막 시각·글자, 효과음·음량, 컷·위치·확대·배속) — Claude가 문서 없이 처리해서 가장 싸고 빨라요'],
  ['narr', '나레이션', '나레이션을 새로 쓰거나 다시 뽑는 것 — Claude가 나레이션 규칙을 읽고 ElevenLabs로 만들어 넣어요'],
  ['plan', '전체 지시', '제목·구성·토의처럼 편 전체를 보는 것 — Claude가 이 편 설계 기록과 기획 문서를 읽고 맨 마지막에 처리해요(가장 많이 들어요)']];
const areaOf = (n) => { const a = n && n.area; return a === 'narr' ? 'narr' : (a === 'sub' || a === 'sound' || a === 'screen' || a === 'edit') ? 'edit' : 'plan'; };
const areaName = (a) => (MEMO_AREA.find(x => x[0] === a) || MEMO_AREA[2])[1];
const areaHelp = (a) => (MEMO_AREA.find(x => x[0] === a) || MEMO_AREA[2])[2];
// 새 메모 항목 = 고른 클립으로 (자막 → 자막, 나레이션 줄 소리 → 나레이션, 다른 소리 → 소리, 영상·사진·복합 → 화면). 안 골랐으면 기타 — 재생선 밑 것으로는 짐작 안 함(거의 늘 여러 개가 겹쳐서)
function guessArea() {   // 고른 클립으로: 나레이션 줄 소리 → 나레이션, 그 밖의 클립 → 자막·소리·화면, 안 골랐으면 전체 지시
  const c = selection.length && clipById(selection[0]); if (!c) return 'plan';
  if (c.type === 'audio' && /나레|narr/i.test((trackById(c.track) || {}).name || '')) return 'narr';
  return 'edit';
}
function areaChips(cur) { return `<div class="memo-areas">${MEMO_AREA.map(([k, l, h], i) => `<button class="ma-chip${k === cur ? ' on' : ''}" data-area="${k}" title="${h}
(Alt+${i + 1})"><b>${i + 1}</b>${l}</button>`).join('')}</div>`; }
// 글씨 크기는 위 칸(시킨 일)·아래 칸(요청·보고와 메모) 따로 — 그 칸 위에서 Ctrl+휠 (2026-12-21 사용자)
const memoZ = (part) => +localStorage.getItem(part === 'top' ? 'memoZoomTop' : 'memoZoomBot') || +localStorage.getItem('memoZoom') || 1;
const zBtn = (part, z) => Math.abs(z - 1) > 1e-3 ? `<button class="ghost-btn brief-zb" data-zpart="${part}" title="이 칸 글씨 크기 — 누르면 100% (이 칸 위에서 Ctrl+휠로 바꿈)">${Math.round(z * 100)}%</button>` : '';
function openMemoTab() { const b = document.querySelector('.tabs [data-tab="memo"]'); if (b && !b.classList.contains('on')) b.click(); }
function showBrief(open) { if (open) openMemoTab(); renderMemoPane(); }   // 예전 이름 — 열 때 시킨 일이 있으면 메모 탭부터
function memoCommit(fn) { const before = snapshot(); fn(); commit(before); renderTimeline(); renderMemoPane(); }
function renderMemoPane(scrollSel) {
  const box = $('#memoPane'), badge = $('#memoBadge'); if (!box) return;
  document.documentElement.classList.toggle('nomemo', !memoOn && !(root && ((root.notes || []).length || root.brief)));   // 꺼 뒀어도 메모가 든 프로젝트에선 보임(Claude 가 남긴 「확인 필요」를 놓치지 않게)
  const notes = (!homeOpen && root && Array.isArray(root.notes)) ? root.notes : [];
  for (const id of [...memoReplyOpen]) if (id !== memoSel) memoReplyOpen.delete(id);   // 고른 게 풀리거나 다른 메모를 고르면 처리 메모는 다시 접힘 (2026-12-21 사용자)
  const real = notes.filter(n => n.kind !== 'brief');
  const nReq = real.filter(n => !n.done && memoSideOf(n) === 'req').length, nRep = real.filter(n => !n.done && memoSideOf(n) === 'rep').length;
  if (badge) { badge.textContent = nReq && nRep ? `${nReq}·${nRep}` : String(nReq + nRep); badge.title = `요청 ${nReq} · 보고 ${nRep} 남음`; badge.classList.toggle('hidden', !(nReq + nRep)); }
  if (memoEdit === 'new') memoSide = 'req';
  const mine = real.filter(n => memoSideOf(n) === memoSide);
  const open = mine.filter(n => !n.done), done = mine.filter(n => n.done);
  if (homeOpen || !root) { box.innerHTML = ''; return; }
  // 글을 쓰는 중에 다시 그려도(걸러 보기·타임라인 바뀜) 쓰던 글·커서를 그대로 옮김 — 전엔 아예 안 그려서 걸러 보기가 안 먹었음 (2026-12-21)
  const ta0 = box.querySelector('.memo-ed'), draft = ta0 && box._ed === memoEdit ? { v: ta0.value, a: ta0.selectionStart, b: ta0.selectionEnd, f: document.activeElement === ta0 } : null;
  box._ed = memoEdit;
  const b = root.brief, zt = memoZ('top'), zbo = memoZ('bot');
  const items = b && Array.isArray(b.items) ? b.items.filter(x => Array.isArray(x) && x.length >= 2) : [];
  // 고른 메모: 단추는 박스 오른쪽 (2026-12-21 사용자). 남은 메모 = 완료·고치기, 완료한 메모 = 다시 할 일로·지우기
  // (완료 = 「완료」에 남고 핀 초록 · Claude도 처리된 걸 앎 / 지우기 = 아예 없앰 — 둘이 같아 보여서 지우기는 완료한 것에만)
  const row = (n) => {
    const sel = n.id === memoSel, ed = n.id === memoEdit, rp = memoEdit === 'rp:' + n.id;   // rp = 보고 메모에 답 쓰는 중
    // 오른쪽 세로 단추 두 개, 자리·크기 고정 (2026-12-21 사용자): 남은 메모 = 위 고치기·아래 완료 / 고치는 중 = 위 저장·아래 취소 / 완료 칸 = 위 되돌리기·아래 지우기
    const np = typeof notePatches === 'function' ? notePatches(n.id).length : 0;   // 이 메모로 Claude가 바꾼 것 (control.js)
    // 보고 메모(남은 것) = 위 답하기·아래 완료 (2026-12-21 사용자 「보고 메모에 답하기」 — 답은 요청 칸 새 메모로, 다음 맡기기 때 같이 감)
    const side = ed ? memoSideEd('저장') : rp ? memoSideEd('답 남기기') : sel && !n.done && memoSideOf(n) === 'rep' ? '<div class="memo-side"><button class="ms-b" data-a="reply" title="이 보고에 답하기 — 답은 요청 칸에 새 메모로 남고 다음에 맡길 때 같이 가요">↪ 답하기</button><button class="ms-b pri" data-a="done">✓ 완료</button></div>' : sel ? `<div class="memo-side">${n.done ? `${np ? `<button class="ms-b pri" data-a="revert" title="이 메모를 처리하며 Claude가 바꾼 것만 되돌리고 메모는 남은 메모로 (Ctrl+Z 로 다시)">↶ 바뀐 것 되돌리기</button>` : ''}<button class="ms-b" data-a="done" title="다시 남은 메모로">↩ 다시 할 일로</button><button class="ms-b" data-a="del" title="아예 지우기 (Ctrl+Z 로 되돌리기)">✕ 지우기</button>` : '<button class="ms-b" data-a="edit">✎ 고치기</button><button class="ms-b pri" data-a="done">✓ 완료</button>'}</div>` : '';
    return `<div class="brief-note memo-n k-${n.kind || 'user'}${sel ? ' sel' : ''}${n.done ? ' done' : ''}" data-id="${n.id}">${memoSideOf(n) === 'req' && !n.done && !ed ? `<button class="memo-chk${n.ask ? ' on' : ''}" data-chk="${n.id}" title="이번에 Claude에게 맡길 것 (아무것도 안 고르면 전부)">${n.ask ? '✓' : ''}</button>` : ''}<div class="memo-body"><span class="bn-t" title="${fmtTC(n.t)}${n.t2 > n.t ? ' ~ ' + fmtTC(n.t2) : ''}">${memoT(n.t)}${n.t2 > n.t ? `<span class="bn-t2">~${memoT(n.t2)}</span>` : ''}</span>${MEMO_KIND[n.kind] || n.by === 'claude' ? `<span class="bn-k">${MEMO_KIND[n.kind] || 'Claude'}</span>` : ''}${ed ? '' : `<button class="memo-area" data-id="${n.id}" title="${areaHelp(areaOf(n))}
(누르면 항목 바꾸기)">${areaName(areaOf(n))}</button><span class="memo-txt">${escapeHtml(n.text)}</span>${n.re ? memoReLine(n.re) : ''}`}${n.reply && !ed ? `<div class="memo-reply${memoReplyOpen.has(n.id) ? ' open' : ''}" data-rid="${n.id}" title="누르면 ${memoReplyOpen.has(n.id) ? '접기' : '펴기'}"><span class="mr-tw">${memoReplyOpen.has(n.id) ? '▾' : '▸'}</span>${escapeHtml(n.reply)}${sel ? `<button class="mr-x" data-rx="${n.id}" title="이 답 지우기 — 다시 물어볼 때 (Ctrl+Z 로 되돌리기)">✕</button>` : ''}</div>` : ''}${ed ? `${areaChips(memoEdArea)}<textarea class="memo-ed" rows="3">${escapeHtml(n.text)}</textarea>` : ''}${rp ? `${areaChips(memoEdArea)}<textarea class="memo-ed" rows="3" placeholder="이 보고에 답 — 예: 응 그렇게 해 / 아니, 앞 컷으로"></textarea>` : ''}</div>${side}</div>`;
  };
  if (memoEdit === 'new') memoList = 'open';
  const cur = memoList === 'done' ? done : open;
  if (memoFilter !== 'all' && !cur.some(n => areaOf(n) === memoFilter)) memoFilter = 'all';
  const shown = cur.filter(n => memoFilter === 'all' || areaOf(n) === memoFilter);
  box.style.fontSize = '12px';
  const zbtn = zBtn('top', zt);
  // 맨 위 = 시킨 일 한 덩어리(예전 모양, 기록 파일·「적음」 줄은 뺌 — 2026-12-21 사용자). 요청·보고 전환은 메모 목록 바로 위 (A안 알약 묶음)
  const briefBlock = b ? `<div class="memo-brief memo-top" style="font-size:${12 * zt}px">
      <div class="brief-h"><b>이 프로젝트에서 시킨 일</b>${zbtn}</div>
      ${b.summary ? `<div class="brief-sum">${escapeHtml(b.summary)}</div>` : ''}
      ${b.asked ? `<div class="brief-l">내가 한 말</div><div class="brief-asked">${escapeHtml(b.asked)}</div>` : ''}
      ${items.length ? `<table class="brief-t">${items.map(([k, v]) => `<tr><td>${escapeHtml(String(k))}</td><td>${escapeHtml(String(v))}</td></tr>`).join('')}</table>` : ''}
    </div>` : '';
  const seg = `<div class="memo-seg"><button class="sg-b${memoSide === 'req' ? ' on' : ''}" data-side="req" title="내가 Claude에게 — 내 메모 (「메모 처리해」에서 Claude가 읽는 칸)">요청<span class="sg-n">${nReq}</span></button><button class="sg-b${memoSide === 'rep' ? ' on' : ''}" data-side="rep" title="Claude가 나에게 — 확인 필요·Claude 메모">보고<span class="sg-n">${nRep}</span></button></div>`;
  const topH = +localStorage.getItem('memoTopH') || 0;
  // 다시 그려도 보던 자리 그대로 (2026-12-28) — 요청·보고, 남은·완료, 항목마다 따로 기억. 새 메모 쓰는 칸은 맨 위에서 열고, 다 쓰면 보던 자리로
  const sc = box._sc = box._sc || {}, sk = [projFolder || '', memoSide, memoList, memoFilter, memoEdit === 'new' ? 'new' : ''].join('|');
  const keepSc = () => { for (const [q, k] of [['.memo-bot', box._sk], ['.memo-top', 'top|' + box._sf]]) { const el = box.querySelector(q); if (el && el.clientHeight && box._sk) sc[k] = el.scrollTop; } };   // 숨은 탭은 0으로 읽혀서 안 적음
  keepSc(); if (memoEdit === 'new' && box._sk !== sk) sc[sk] = 0;
  box._sk = sk; box._sf = projFolder || '';
  box.innerHTML = `${briefBlock ? briefBlock.replace('<div class="memo-brief memo-top" style="', `<div class="memo-brief memo-top" style="${topH ? `height:${topH}px;` : ''}`) + '<div class="memo-split" title="끌어서 위·아래 칸 높이 바꾸기 (두 번 누르면 자동)"></div>' : ''}<div class="memo-bot" style="font-size:${12 * zbo}px">${seg}
    <div class="memo-head"><div class="memo-lists"><button class="ml-b${memoList === 'open' ? ' on' : ''}" data-list="open">남은 ${open.length}</button><button class="ml-b${memoList === 'done' ? ' on' : ''}" data-list="done" title="완료로 표시한 메모 — 다시 꺼내 볼 수 있어요">완료 ${done.length}</button></div><span class="memo-head-r">${zBtn('bot', zbo)}${memoSide === 'req' ? '<button class="ghost-btn memo-add" title="지금 재생선 자리에 메모 (M)">+ 메모 (M)</button>' : ''}</span></div>
    ${memoEdit === 'new' ? `<div class="brief-note memo-n sel"><div class="memo-body"><span class="bn-t" title="${fmtTC(memoNewT)}">${memoT(memoNewT)}${memoNewT2 ? `<span class="bn-t2">~${memoT(memoNewT2)}</span>` : ''}</span>${areaChips(memoEdArea)}<textarea class="memo-ed" rows="3" placeholder="예: 여기 말끝 잘림 / 이 컷 빼 / 자막 늦음"></textarea></div>${memoSideEd('남기기')}</div>` : ''}
    ${cur.length ? `<div class="memo-filter">${[['all', '전부', '모든 항목']].concat(MEMO_AREA).map(([k, l, h]) => { const c = k === 'all' ? cur.length : cur.filter(n => areaOf(n) === k).length; return c || k === 'all' || memoFilter === k ? `<button class="ma-chip${memoFilter === k ? ' on' : ''}" data-filter="${k}" title="${h}">${l} ${c}</button>` : ''; }).join('')}</div>` : ''}
    ${shown.map(row).join('') || (memoEdit === 'new' ? '' : cur.length ? '<div class="mini memo-empty">이 항목엔 메모가 없어요.</div>' : memoList === 'done' ? '<div class="mini memo-empty">완료한 메모가 없어요.</div>' : (memoSide === 'rep' ? '<div class="mini memo-empty">Claude가 남긴 확인 필요·메모가 없어요.</div>' : '<div class="mini memo-empty">남은 메모가 없어요. 영상을 보다가 M 키로 남기면 여기 모여요.</div>'))}
    ${memoSide === 'req' && memoList === 'open' ? askBar(open) : ''}</div>`;
  box._scBack = () => { for (const [q, k] of [['.memo-bot', sk], ['.memo-top', 'top|' + box._sf]]) { const el = box.querySelector(q); if (!el) continue; el.scrollTop = sc[k] || 0; el.onscroll = () => { if (el.clientHeight) sc[k] = el.scrollTop; }; } };
  box._scBack();
  // 손잡이
  // 위·아래 칸 경계 끌기 — 위 칸 높이(이 컴퓨터에 기억)
  const sp = box.querySelector('.memo-split'), top = box.querySelector('.memo-top');
  if (sp && top) {
    sp.onmousedown = (e) => {
      e.preventDefault(); const y0 = e.clientY, h0 = top.getBoundingClientRect().height, H = box.getBoundingClientRect().height;
      const mv = (ev) => { const h = clamp(h0 + ev.clientY - y0, 40, H - 80); top.style.height = h + 'px'; localStorage.setItem('memoTopH', String(Math.round(h))); };
      const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.style.cursor = ''; };
      addEventListener('mousemove', mv); addEventListener('mouseup', up); document.body.style.cursor = 'row-resize';
    };
    sp.ondblclick = () => { localStorage.removeItem('memoTopH'); top.style.height = ''; };
  }
  box.querySelectorAll('.brief-zb').forEach(zb => zb.onclick = () => { localStorage.setItem(zb.dataset.zpart === 'top' ? 'memoZoomTop' : 'memoZoomBot', '1'); renderMemoPane(); });
  const ad = box.querySelector('.memo-add'); if (ad) ad.onclick = () => addNoteHere();
  box.querySelectorAll('[data-side]').forEach(c => c.onclick = () => { memoSide = c.dataset.side; memoList = 'open'; memoFilter = 'all'; memoEdit = null; renderMemoPane(); });
  box.querySelectorAll('[data-list]').forEach(c => c.onclick = () => { memoList = c.dataset.list; memoFilter = 'all'; memoEdit = null; renderMemoPane(); });
  box.querySelectorAll('[data-filter]').forEach(c => c.onclick = () => { memoFilter = c.dataset.filter; renderMemoPane(); });
  box.querySelectorAll('.ma-chip[data-area]').forEach(c => c.onclick = (e) => { e.stopPropagation(); setEdArea(c.dataset.area); const t = box.querySelector('.memo-ed'); if (t) t.focus(); });
  box.querySelectorAll('.memo-area').forEach(btn => btn.onclick = (e) => {   // 항목 바꾸기 (1~6 목록)
    e.stopPropagation();
    const n = notes.find(x => x.id === btn.dataset.id); if (!n) return;
    const menu = $('#projMenu'), r = btn.getBoundingClientRect();
    menu.innerHTML = MEMO_AREA.map(([k, l, h], i) => `<button data-k="${k}" title="${h}">${areaOf(n) === k ? '✓ ' : ''}${i + 1}  ${l}</button>`).join('');
    menu.style.left = Math.min(r.left, innerWidth - 160) + 'px'; menu.style.top = Math.min(r.bottom + 2, innerHeight - 230) + 'px'; menu.classList.remove('hidden');
    menu.querySelectorAll('button').forEach(b2 => b2.onclick = () => { menu.classList.add('hidden'); if (areaOf(n) !== b2.dataset.k || n.area !== b2.dataset.k) memoCommit(() => { n.area = b2.dataset.k; }); });
  });
  box.querySelectorAll('[data-chk]').forEach(c => c.onclick = (e) => { e.stopPropagation(); const n = notes.find(x => x.id === c.dataset.chk); if (n) memoCommit(() => { if (n.ask) delete n.ask; else n.ask = true; }); });
  const ab = box.querySelector('.memo-askbtn'); if (ab) ab.onclick = () => askClaude();
  const ms = box.querySelector('.memo-model'); if (ms) { ms.onclick = (e) => e.stopPropagation(); ms.onchange = () => { localStorage.setItem('claudeModel', ms.value); }; }
  const as = box.querySelector('.memo-askstop'); if (as) as.onclick = () => stopClaude();
  box.querySelectorAll('[data-rx]').forEach(x => x.onclick = (e) => {   // Claude 답 지우기 (2026-12-21 사용자 「이미 답해서 완료됐는데 다시 묻고 싶어질 수도」)
    e.stopPropagation(); const n = notes.find(y => y.id === x.dataset.rx); if (!n) return;
    memoReplyOpen.delete(n.id); memoCommit(() => { delete n.reply; }); toast('답을 지웠어요 — 다시 맡기려면 「다시 할 일로」 (Ctrl+Z 로 되돌리기)', 3500);
  });
  box.querySelectorAll('.memo-reply[data-rid]').forEach(r => r.onclick = (e) => {   // 처리 메모 접고 펴기
    e.stopPropagation(); const id = r.dataset.rid;
    if (memoSel !== id) {   // 안 고른 메모면 고르면서 펼침 (전엔 펴기만 하고 안 골라졌음 — 2026-12-21 사용자)
      const n = notes.find(x => x.id === id); if (!n) return;
      if (player.playing) player.pause(); seek(n.t); memoSel = id; memoEdit = null; memoReplyOpen.add(id); revealTime(n.t); markPins(); renderMemoPane(); return;
    }
    memoReplyOpen.has(id) ? memoReplyOpen.delete(id) : memoReplyOpen.add(id); renderMemoPane();
  });
  box.querySelectorAll('.memo-n[data-id]').forEach(d => d.onclick = (e) => {
    if (e.target.closest('button, textarea')) return;
    const n = notes.find(x => x.id === d.dataset.id); if (!n) return;
    if (player.playing) player.pause(); seek(n.t); memoSel = n.id; memoEdit = null; revealTime(n.t); markPins(); renderMemoPane();
  });
  box.querySelectorAll('.memo-side button').forEach(btn => btn.onclick = (e) => {
    e.stopPropagation();
    const nd = btn.closest('.memo-n'), id = nd.dataset.id, a = btn.dataset.a, n = id && notes.find(x => x.id === id);
    const ta = nd.querySelector('.memo-ed');
    if (a === 'cancel') { memoEdit = null; renderMemoPane(); return; }
    if (a === 'save') return memoSave(id, ta ? ta.value.trim() : '');
    if (!n) return;
    if (a === 'done') memoCommit(() => { n.done = !n.done; });
    else if (a === 'edit') { memoEdit = n.id; memoEdArea = areaOf(n); renderMemoPane(); }
    else if (a === 'reply') { memoEdit = 'rp:' + n.id; memoEdArea = areaOf(n); renderMemoPane(); }
    else if (a === 'revert') {   // 이 메모로 바뀐 것 되돌리기 → 메모는 남은 메모로
      if (scopePath.length) exitAllCompounds();
      let r = null; memoCommit(() => { r = revertNote(n.id); n.done = false; });
      afterLoad(); requestDraw();
      toast(r && r.skip ? `${r.done}곳 되돌렸어요 — ${r.skip}곳은 그 뒤에 또 고쳐져 있어서 그대로 뒀어요 (Ctrl+Z 로 다시)` : `이 메모로 바뀐 ${r ? r.done : 0}곳을 되돌렸어요 — 메모는 남은 메모로 (Ctrl+Z 로 다시)`, 4000);
    }
    else if (a === 'del') { if (memoSel === n.id) memoSel = null; memoCommit(() => { root.notes = notesOf().filter(x => x.id !== n.id); }); toast('메모를 지웠어요 (Ctrl+Z 로 되돌리기)', 2500); }
  });
  const ta = box.querySelector('.memo-ed');
  if (ta) {
    if (draft) { ta.value = draft.v; if (draft.f) { ta.focus(); ta.setSelectionRange(draft.a, draft.b); } }
    else setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 10);
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const dg = /^Digit([1-3])$/.exec(e.code);   // Alt+1~3 = 항목. 숫자만 누르면 늘 글자로 (「1등」처럼 숫자로 시작하는 메모)
      if (dg && e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setEdArea(MEMO_AREA[+dg[1] - 1][0]); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); memoSave(ta.closest('.memo-n').dataset.id, ta.value.trim()); }
      else if (e.key === 'Escape') { memoEdit = null; renderMemoPane(); }   // Ctrl+Z 는 글 칸 안 글자 되돌리기 그대로 (취소로 바꿨다가 되돌림 — 2026-12-21 사용자)
    });
  }
  if (scrollSel) { const s = box.querySelector('.memo-n.sel'); if (s) s.scrollIntoView({ block: 'nearest' }); }
}
// 메모를 고르면 타임라인을 그 핀이 보이게 옮기고 그 핀을 표시 (핀을 눌러도, 탭에서 눌러도 같게)
function revealTime(t) { const x = t * pps, w = tlScroll.clientWidth; if (x < tlScroll.scrollLeft + 20 || x > tlScroll.scrollLeft + w - 40) tlScroll.scrollLeft = Math.max(0, x - w * 0.3); }
function markPins() { document.querySelectorAll('#tlRuler .note-pin, #tlRuler .note-band').forEach(d => d.classList.toggle('sel', d.dataset.id === memoSel)); }
// 답 메모(re = 답한 보고 메모 id)에 붙는 한 줄 — 무엇에 답했는지
function memoReLine(id) { const o = notesOf().find(x => x.id === id); return `<div class="memo-re" title="${o ? escapeHtml(o.text) : '지워진 보고'}">↪ ${o ? escapeHtml(o.text.length > 40 ? o.text.slice(0, 40) + '…' : o.text) : '(지워진 보고)'}에 답</div>`; }
// 메모 시각은 짧게 0:36 · 1시간 넘으면 1:02:05 (2026-12-21 사용자 「시간 표기가 공간을 많이 잡아먹어」 A안) — 프레임까지는 마우스를 올리면
function memoT(t) { const s = Math.floor(Math.max(0, t) + 1e-6), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; }
function memoSideEd(okLabel) { return `<div class="memo-side"><button class="ms-b pri" data-a="save" title="Enter">✓ ${okLabel}</button><button class="ms-b" data-a="cancel" title="Esc">✕ 취소</button></div>`; }
// Q·E = 이전·다음 메모 (메모 탭이 열려 있을 때만, 2026-12-21 사용자) — 지금 보이는 목록 순서대로
function memoStep(dir) {
  const tab = $('#tab-memo'); if (homeOpen || !tab || tab.classList.contains('hidden') || memoEdit) return false;
  const rows = [...document.querySelectorAll('#memoPane .memo-n[data-id]')]; if (!rows.length) return true;
  const i = rows.findIndex(r => r.dataset.id === memoSel), j = i < 0 ? (dir > 0 ? 0 : rows.length - 1) : clamp(i + dir, 0, rows.length - 1);
  const n = (root.notes || []).find(x => x.id === rows[j].dataset.id); if (!n) return true;
  if (player.playing) player.pause(); seek(n.t); memoSel = n.id; revealTime(n.t); markPins(); renderMemoPane(true); return true;
}
// ── Claude에게 맡기기 (2026-12-21 사용자 「앱이 클로드를 직접 부를 수 없나?」 → 뒤에서 조용히) ──
// 단추 = Claude Code 명령줄(claude -p)을 창 없이 실행. 쇼츠 폴더(~/shorts-work)에서 돌려 pipeline.md 규칙을 따름.
// 고른 메모(n.ask)가 있으면 그것만, 없으면 요청 칸 남은 메모 전부. 대화가 안 되니 막히면 「확인 필요」 메모로 남기게 함
let claudeRun = null;   // { proc, since, n, folder }
// 맡길 모델 (2026-12-21 사용자 「모델을 선택할 수 있게 — 소네트 오퍼스 페이블」) — 이 컴퓨터에 기억, 기본 Opus
const claudeModel = () => ({ sonnet: 1, opus: 1, fable: 1 })[localStorage.getItem('claudeModel')] ? localStorage.getItem('claudeModel') : 'opus';
// 모델 버전은 여기 한 곳만 고치면 됨 — 5.5 → 5.6 (2026-12-22 사용자). 버전이 바뀌면 옛 버전으로 하던 대화·잰 값은 안 씀(modelId 로 가림)
const CLAUDE_MODELS = { sonnet: { id: 'claude-sonnet-5-6', name: 'Sonnet 5.6' }, opus: { id: 'claude-opus-5-6', name: 'Opus 5.6' }, fable: { id: 'claude-fable-5-2', name: 'Fable 5.2' } };
function askBar(open) {
  if (!open.length && !claudeRun) return '';
  if (claudeRun) return `<div class="memo-askbar run"><span class="ask-spin"></span><span>Claude가 처리 중 · ${Math.round((Date.now() - claudeRun.since) / 1000)}초</span><button class="ghost-btn memo-askstop" title="그만하기 (그때까지 고친 건 남음 — 메모별로 되돌릴 수 있음)">그만</button></div>`;
  const k = open.filter(n => n.ask).length;
  const m = claudeModel();
  return `<div class="memo-askbar"><button class="ms-b pri memo-askbtn" title="Claude Code 를 뒤에서 실행해 처리해요 — 끝나면 알려 드려요">${k ? `고른 ${k}개 Claude에게 맡기기` : `남은 ${open.length}개 전부 Claude에게 맡기기`}</button><select class="memo-model" title="맡길 모델 — Sonnet: 빠르고 쌈(자막·소리·화면에 알맞음) · Opus: 깊게 생각(제목·구성 토의) · Fable: 가장 똑똑함(가장 비쌈)"><option value="sonnet"${m === 'sonnet' ? ' selected' : ''}>${CLAUDE_MODELS.sonnet.name}</option><option value="opus"${m === 'opus' ? ' selected' : ''}>${CLAUDE_MODELS.opus.name}</option><option value="fable"${m === 'fable' ? ' selected' : ''}>${CLAUDE_MODELS.fable.name}</option></select></div>`;
}
function askClaude() {
  if (claudeRun) { toast('Claude가 이미 처리 중이에요'); return; }
  if (!projFolder) return;
  const reqs = (root.notes || []).filter(n => !n.done && n.kind !== 'brief' && memoSideOf(n) === 'req');
  if (!reqs.length) { toast('맡길 요청 메모가 없어요'); return; }
  const picked = reqs.filter(n => n.ask);
  writeProjectFiles(false);   // 지금 상태를 먼저 저장 (Claude가 열면 저장본을 다시 읽음)
  const id = path.basename(projFolder), name = root.name || id;
  // 전체 지시(토의·제목·구성)는 설계 세션 맥락이 필요 — 새 Claude가 그 편 설계 기록(stitch)을 먼저 읽게 (2026-12-21 사용자 「A로 가야겠네」: 설계 세션에 직접 넣는 공식 방법이 없어서)
  const todo = picked.length ? picked : reqs, plan = todo.filter(n => areaOf(n) === 'plan');
  const files = (root.brief && Array.isArray(root.brief.files) ? root.brief.files : []).filter(f => /\.md$/i.test(String(f)));
  // 항목별로 읽을 부분만 (2026-12-21 사용자) — 통째로 읽으면 실행마다 1만~6만 토큰이 더 듦
  const areas = new Set(todo.map(areaOf));
  const prompt = [
    '강냉컷에서 요청 메모를 처리해 줘 (강냉컷 「Claude에게 맡기기」 단추에서 보낸 것).',
    `- 프로젝트: 「${name}」 (강냉컷 프로젝트 폴더 id ${id}). 먼저 강냉컷 open 으로 이 프로젝트를 열어(이미 열린 창이면 같이 씀).`,
    picked.length ? `- 처리할 메모: notes 로 받는 「요청」 메모 중 고른 ${picked.length}개(${picked.map(n => n.id).join(', ')}) — 다른 메모는 건드리지 마.` : '- 처리할 메모: notes 로 받는 「요청」 메모 전부.',
    '- 이 실행은 메모 처리만이야 — pipeline.md·team 문서를 통째로 읽지 마. 필요한 부분만 Grep 으로 찾아 그 부분만 읽고, 이 대화에서 이미 읽은 건 다시 읽지 마:',
    ...(areas.has('edit') ? [`  · 자막·소리·화면 메모(area sub·sound·screen·edit): 쇼츠 문서는 읽지 말고, 강냉컷 쓰는 법은 「${path.join(__dirname, '..', 'mcp', 'memo_guide.md').replace(/\\/g, '/')}」(짧음)만 읽고 강냉컷 도구로.`] : []),
    ...(areas.has('narr') ? [`  · 나레이션 메모(area narr): team/3_나레이션.md 에서 말투·TTS 만드는 부분만. 줄 파일은 Write 로 tts/<편>_메모_<메모 id>/lines.txt (tts 폴더 안 새 폴더에만 쓸 수 있어 — 기존 mp3 덮어쓰기 금지), 뽑기는 python tools/tts.py <그 lines.txt> <그 폴더> --work <작품>(작품은 x_plan 의 plan json 이나 원래 나레이션 경로로 짐작), 넣기는 강냉컷 edit 로 — 원래 나레이션 클립을 delete 하고 add_audio(새 mp3, 같은 start, 나레이션 줄 track)·자막도 맞게. add_narr_audio.py 는 CapCut 용이라 쓰지 마.`] : []),
    ...(plan.length ? [`  · 전체 지시 메모(area plan·etc·없음 — 다른 메모를 다 끝낸 뒤 맨 마지막에, 읽은 문서가 다른 메모 처리에 실려 다니지 않게)(${plan.map(n => n.id).join(', ')}): 이 편을 설계한 세션의 맥락이 필요해 — 이 편 기록 ${files.length ? files.map(f => '「' + f + '」').join(' · ') : '(plans/stitch_<편>.md — 시킨 일 brief.files 에 없으면 shorts-work/plans 에서 이 편 이름으로 찾아)'} 과 team/1_기획.md 의 제목 부분만 읽고, 설계 때 고른 까닭·버린 안·사용자 결정을 따라 답해(뒤집지 마).`] : []),
    '  · 보고 글: pipeline.md 「강냉컷 메모 처리 보고」 줄만.',
    ...(todo.some(n => n.re) ? ['- re 가 있는 메모는 네(Claude)가 남긴 보고 메모(그 id)에 사용자가 단 답이야 — notes(who "all", all true)로 그 보고를 같이 보고 답대로 처리해.'] : []),
    '- 고칠 때 edit 의 note 에 그 메모 id 를 꼭 줘(사용자가 메모별로 되돌릴 수 있게). 다 하면 note_done.',
    '- 나에게 묻지 마 — 이 실행은 대화가 안 돼. 정할 수 없거나 막히면 그 자리에 note_add(kind "fix", area 맞게)로 「확인 필요」를 남기고 넘어가.',
    '- 나레이션이 필요하면 ElevenLabs 를 바로 써도 돼.',
    '- 끝나면 한두 줄로 무엇을 했는지 답해.'
  ].join('\n');
  // 메모 담당 에이전트 이어 쓰기 (2026-12-21 사용자) — 모델마다 하나. 캐시는 최대 1시간이라 마지막 실행 55분 안일 때만 이어 쓰고
  // (넘으면 쌓인 대화를 다시 써서 새로 띄우는 것보다 비쌀 수 있음 — 조사 2026-12-21), 지난 실행이 한 턴에 읽은 양(평균)이 기준(resumeLimit)을 넘었거나 「그만」으로 멈췄으면 새로
  // (2026-12-21 사용자 「쌓인 대화 크기로 끊게」 — 기준은 아래 resumeLimit, 안전 상한 20번)
  // 이어 쓰기 기준 = 새로 켰을 때 한 턴 크기 + (새로 켤 때 캐시에 쓰는 양 − 이어 쓸 때 쓰는 양) × 6 (2026-12-21 사용자 「X6으로 하자」)
  // 까닭: 이어 쓰면 아끼는 것 = 그 차이 × 캐시 쓰기 2배, 더 드는 것 = 쌓인 양 × 턴(약 7) × 캐시 읽기 0.05배(Opus·Sonnet 5.5 공식, 5.6 도 같은 단가) → 손익 갈림 ≈ 차이 × 6.
  // 비율이 모델마다 같아 식은 하나, 다만 캐시가 데워진 정도가 모델마다 달라서 모델별로 잰 값(userData/claude_base.json)을 씀. 잰 값이 없으면 2.5만
  const baseFile = path.join(PATHS.userData, 'claude_base.json');
  const readBase = () => { try { return JSON.parse(fs.readFileSync(baseFile, 'utf8')) || {}; } catch { return {}; } };
  const resumeLimit = (m) => { const b = readBase()[m]; return b && b.modelId === CLAUDE_MODELS[m].id && b.ctx && b.cw ? Math.round(b.ctx + Math.max(0, b.cw - (b.rcw || 3500)) * 6) : 25000; };
  const model = claudeModel(), MODEL_ID = CLAUDE_MODELS[model].id;
  const wf = path.join(projFolder, 'claude_worker.json');
  let wAll = {}; try { wAll = JSON.parse(fs.readFileSync(wf, 'utf8')) || {}; if (wAll.sessionId) wAll = {}; } catch { }
  const w = wAll[model] || null;
  const resumeId = w && w.sessionId && w.modelId === MODEL_ID && !w.stopped && Date.now() - (w.lastAt || 0) < 55 * 60e3 && (w.ctx || 0) < resumeLimit(model) && (w.runs || 0) < 20 ? w.sessionId : null;
  const home = os.homedir(), cwd = fs.existsSync(path.join(home, 'shorts-work')) ? path.join(home, 'shorts-work') : home;
  const cmd = process.env.SHORTS_CLAUDE_CMD || 'claude';
  const folder = projFolder, n = picked.length || reqs.length;
  // 강냉컷 도구만 붙임(사용자 전역 연결의 안내문·도구가 안 실리게) + 늘 불러오기(도구 찾느라 한 턴 더 안 쓰게)
  const mcpCfg = path.join(PATHS.userData, 'claude_mcp.json');
  try { fs.writeFileSync(mcpCfg, JSON.stringify({ mcpServers: { gangnaengcut: { type: 'stdio', command: 'node', args: [path.join(__dirname, '..', 'mcp', 'server.js')], alwaysLoad: true } } })); } catch { }
  const start = (rid) => {
    // 허락: 강냉컷 도구 + tts.py + tts 폴더 안 파일 쓰기(줄 파일)만 (2026-12-21: add_narr_audio.py 는 CapCut 용이라 뺌 — 진짜 시험 준비 중 발견). shell 로 넘겨서 괄호·띄어쓰기가 든 값은 따옴표로
    const q = (x) => /[\s()*]/.test(x) ? `"${x}"` : x;
    const args = ['-p', '--output-format', 'json', '--model', MODEL_ID, '--strict-mcp-config', '--mcp-config', q(mcpCfg), '--max-budget-usd', '5', '--tools', q('Read,Grep,Glob,Bash,Write'), '--disable-slash-commands', '--add-dir', q(path.join(__dirname, '..', 'mcp')),   // mcp 폴더(memo_guide.md·edit_ops.md)는 쇼츠 폴더 밖이라 이게 없으면 Read 가 막힘(2026-12-21 진짜 시험). 기본 도구 4개만·스킬 목록 뺌 — 처음 맥락 5.8만 → 2.9만 토큰(2026-12-21 진짜 시험)
      '--allowedTools', 'mcp__gangnaengcut', q('Bash(python tools/tts.py:*)'), q('Edit(./tts/**)'), q('Edit(~/shorts-work/tts/**)')   /* ~ 규칙도 — Claude가 Bash 로 cd 하면 ./ 규칙이 다른 곳을 가리켜 막힘(2026-12-21 Opus 시험) */, ...(rid ? ['--resume', rid] : [])];
    let proc;
    try { proc = spawn(cmd, args, { cwd, shell: true, windowsHide: true }); }
    catch (e) { toast('Claude Code 를 못 켰어요: ' + e.message, 5000); claudeRun = null; renderMemoPane(); return; }
    const out = [], err = [];
    proc.stdout.on('data', d => out.push(d)); proc.stderr.on('data', d => err.push(d));
    proc.on('error', (e) => { toast('Claude Code 를 못 켰어요 — 설치돼 있는지 확인해 주세요: ' + e.message, 6000); });
    claudeRun = { proc, since: claudeRun && claudeRun.since || Date.now(), n, folder, resumed: !!rid };
    proc.on('close', (code) => {
      const run = claudeRun; const txt = Buffer.concat(out).toString(), etxt = Buffer.concat(err).toString();
      let j = null, res = ''; try { j = JSON.parse(txt); res = j.result || ''; if (j.is_error) code = code || 1; } catch { res = txt.trim(); }   // is_error 를 먼저 봄 (subtype 은 오류여도 success)
      if (rid && code !== 0 && !run.stopped) { start(null); return; }   // 이어 쓰기 실패 → 새로
      clearInterval(tick); claudeRun = null;
      const cum = j && +j.total_cost_usd || 0, cost = rid && w ? Math.max(0, cum - (w.lastCost || 0)) : cum;   // 이어 쓴 실행의 비용은 누적 → 이번 몫만
      if (j && j.session_id) { const keep = rid && w ? w : { startedAt: Date.now(), runs: 0 }; const u = j.usage || {}, ctx = j.num_turns ? Math.round(((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)) / j.num_turns) : 0;   // 이번 실행이 한 턴에 읽은 평균
        if (ctx && !j.is_error) { const all = readBase(), b = all[model] && all[model].modelId === MODEL_ID ? all[model] : { modelId: MODEL_ID }; if (rid) b.rcw = u.cache_creation_input_tokens || 0; else { b.ctx = ctx; b.cw = u.cache_creation_input_tokens || 0; } b.at = Date.now(); all[model] = b; try { fs.writeFileSync(baseFile, JSON.stringify(all)); } catch { } }   // 새로 켠 값·이어 쓴 값을 모델별로 최근 것으로
        wAll[model] = { sessionId: j.session_id, modelId: MODEL_ID, startedAt: keep.startedAt, runs: (keep.runs || 0) + 1, lastAt: Date.now(), lastCost: cum, ctx, limit: resumeLimit(model), ...(run && run.stopped ? { stopped: true } : {}) }; try { fs.writeFileSync(wf, JSON.stringify(wAll)); } catch { } }
      else if (run && run.stopped && wAll[model]) { wAll[model].stopped = true; try { fs.writeFileSync(wf, JSON.stringify(wAll)); } catch { } }   // 멈춘 세션은 다음에 안 이어 씀
      try { fs.appendFileSync(path.join(folder, 'claude_runs.log'), JSON.stringify({ at: new Date().toISOString(), code, model, resumed: !!rid, session: j && j.session_id, ids: picked.map(x => x.id), cost: +cost.toFixed(4), usage: j && j.usage, turns: j && j.num_turns, result: res.slice(0, 4000), err: etxt.slice(-2000) }) + '\n'); } catch { }
      if (run && run.stopped) toast('Claude 를 멈췄어요 — 그때까지 고친 건 남아 있어요(메모별로 되돌릴 수 있음)', 5000);
      else if (code === 0) toast('Claude가 끝냈어요 — ' + (res.split('\n')[0] || '메모 탭에서 확인해 보세요').slice(0, 120), 7000);
      else if (/does not support this model|claude update/i.test(res + ' ' + etxt)) toast('명령줄 Claude Code 가 옛 버전이라 이 모델을 못 써요 — PowerShell 에서 「claude update」 를 한 번 실행한 뒤 다시 맡겨 주세요', 10000);   // 2026-12-21 Opus 5.5 는 2.1.280 이상 필요
      else if (/authenticat|OAuth|log ?in/i.test(res + ' ' + etxt)) toast('명령줄 Claude Code 로그인이 풀렸어요 — PowerShell 에서 「claude auth login」 을 한 번 실행한 뒤 다시 맡겨 주세요', 10000);   // 데스크톱 앱 로그인과 따로라서 풀릴 수 있음
      else toast('Claude 실행이 실패했어요 (' + code + ') ' + (etxt || res).trim().split('\n').pop().slice(0, 160), 8000);
      renderMemoPane();
    });
    proc.stdin.write(prompt); proc.stdin.end();
  };
  const tick = setInterval(() => { if (claudeRun) renderMemoPane(); }, 1000);
  start(resumeId);
  if (!claudeRun) { clearInterval(tick); return; }
  toast(`Claude(${CLAUDE_MODELS[model].name})에게 메모 ${n}개를 맡겼어요${resumeId ? ' — 지난 에이전트 이어서' : ''}. 끝나면 알려 드려요`, 3500);
  renderMemoPane();
}
function stopClaude() {
  if (!claudeRun) return; claudeRun.stopped = true;
  try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(claudeRun.proc.pid), '/t', '/f'], { windowsHide: true }); else claudeRun.proc.kill(); } catch { }
}
function setEdArea(a) { memoEdArea = a; document.querySelectorAll('#memoPane .memo-areas .ma-chip').forEach(c => c.classList.toggle('on', c.dataset.area === a)); }
function memoSave(id, text) {
  const was = memoEdit; memoEdit = null;
  if (was === 'new') { if (!text) { renderMemoPane(); return; } const n = { id: 'n' + uid(), t: +memoNewT.toFixed(3), ...(memoNewT2 ? { t2: +memoNewT2.toFixed(3) } : {}), text, done: false, reply: '', at: Date.now(), area: memoEdArea }; memoNewT2 = null; memoSel = n.id; memoCommit(() => { notesOf().push(n); notesOf().sort((a, b) => a.t - b.t); }); toast('메모를 남겼어요 — Claude에게 「메모 처리해」라고 하면 돼요', 3000); return; }
  if (typeof was === 'string' && was.startsWith('rp:')) {   // 보고에 답 → 요청 칸 새 메모(같은 자리·구간), 보고는 완료로
    const o = notesOf().find(x => x.id === was.slice(3)); if (!o || !text) { renderMemoPane(); return; }
    const n = { id: 'n' + uid(), t: o.t, ...(o.t2 > o.t ? { t2: o.t2 } : {}), text, done: false, reply: '', at: Date.now(), area: memoEdArea, re: o.id };
    memoSel = n.id; memoSide = 'req'; memoList = 'open';
    memoCommit(() => { notesOf().push(n); notesOf().sort((a, b) => a.t - b.t); o.done = true; delete o.ask; });
    toast('답을 요청 칸에 남겼어요 — 다음에 맡길 때 같이 가요', 3000); return;
  }
  const n = notesOf().find(x => x.id === id); if (!n || !text || (text === n.text && n.area === memoEdArea)) { renderMemoPane(); return; }
  memoCommit(() => { n.text = text; n.area = memoEdArea; });
}
function showEditor() { homeOpen = false; $('#home').classList.add('hidden'); requestDraw(); ipcRenderer.send('win-mode', 'project'); }
function showHome() { homeOpen = true; showBrief(false); $('#home').classList.remove('hidden'); renderHome(); updateTitle(); ipcRenderer.send('win-mode', 'home'); }
// ── 홈 폴더 (작품별 정리) — userData/folders.json: { folders: [{id, name}], map: { 프로젝트id: 폴더id } } ──
let homeFolder = null;
let homeReq = false;   // 홈 「요청 남은」 — 폴더 상관없이 요청 메모가 남은 프로젝트만 (2026-12-21 사용자)          // 지금 보는 폴더 (null = 홈: 전부)
const foldersFile = () => path.join(PATHS.userData, 'folders.json');
function loadFolders() { try { const d = JSON.parse(fs.readFileSync(foldersFile(), 'utf8')); return { folders: d.folders || [], map: d.map || {} }; } catch { return { folders: [], map: {} }; } }
function saveFolders(d) { const f = foldersFile(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, f); }
// 하위 폴더 (2026-12-21 사용자, 예: 「폴더 A › 작업 중 › 작품」): folders[].parent = 위 폴더 id (없으면 맨 위). map 은 그대로(프로젝트 → 폴더 하나)
const fParent = (d, id) => { const f = d.folders.find(x => x.id === id); return f && f.parent && d.folders.some(x => x.id === f.parent) ? f.parent : null; };
const fKids = (d, id) => d.folders.filter(f => fParent(d, f.id) === (id || null));
function fDesc(d, id) { const out = new Set([id]); for (let more = true; more;) { more = false; for (const f of d.folders) { const pa = fParent(d, f.id); if (pa && out.has(pa) && !out.has(f.id)) { out.add(f.id); more = true; } } } return out; }   // 자기 + 아래 폴더 전부
function fPath(d, id) { const out = [], seen = new Set(); for (let cur = id; cur && !seen.has(cur); cur = fParent(d, cur)) { seen.add(cur); const f = d.folders.find(x => x.id === cur); if (!f) break; out.unshift(f); } return out; }
const fOpen = () => { try { return new Set(JSON.parse(localStorage.getItem('homeFoldOpen') || '[]')); } catch { return new Set(); } };
const setFOpen = (set) => localStorage.setItem('homeFoldOpen', JSON.stringify([...set]));
let dragFolder = null;
function putInFolder(projId, folderId) { const d = loadFolders(); d.map[projId] = folderId || ''; saveFolders(d); }   // '' = 직접 뺀 것 (fileNewByName 이 다시 안 넣음)
// 이름 첫 낱말이 맨 위 폴더 이름과 같으면 그 폴더 (「드라마 1224 …」 → 드라마, 2026-12-24 사용자). 그 폴더의 하위 폴더를 보고 있었으면 거기 그대로
function folderForName(name, viewing) {
  const d = loadFolders(), w = String(name || '').trim().split(/\s+/)[0], f = w && fKids(d, null).find(x => x.name === w);
  return !f ? viewing || null : viewing && fDesc(d, f.id).has(viewing) ? viewing : f.id;
}
// 이름을 바꿨을 때 — 아직 폴더에 없는 프로젝트만 (직접 넣은 곳은 안 바꿈)
function fileByName() { try { const id = path.basename(projFolder || ''), f = folderForName(root.name); if (id && f && !loadFolders().map[id]) putInFolder(id, f); } catch { } }
// 앱의 「만들기」를 안 거친 프로젝트(Claude·도구가 파일로 넣은 것, 복제본)도 홈을 그릴 때 이름으로 넣음 (2026-12-28 사용자). 넣거나 뺀 적 있는 것은 안 건드림
function fileNewByName(all) {
  const d = loadFolders(); let n = 0;
  for (const p of all) if (!(p.id in d.map)) { const f = folderForName(p.name); if (f) { d.map[p.id] = f; n++; } }
  if (n) try { saveFolders(d); } catch (e) { console.warn('폴더 분류', e); }
}
async function newFolder(parentId) {
  const d0 = loadFolders(), parent = parentId === undefined ? homeFolder : parentId, pf = parent && d0.folders.find(x => x.id === parent);
  const n = await prompt2(pf ? `「${pf.name}」 안에 새 폴더` : '새 폴더 이름 (예: 만드는 중)', ''); if (!n) return;
  const d = loadFolders(); const f = { id: 'f' + uid(), name: n }; if (pf) f.parent = pf.id; d.folders.push(f); saveFolders(d);
  if (pf) { const o = fOpen(); o.add(pf.id); setFOpen(o); }
  homeFolder = f.id; homeReq = false; renderHome();
}
// 폴더를 다른 폴더 안으로(또는 맨 위로) 옮기기 — 자기 아래로는 못 감
function moveFolder(id, parentId) {
  const d = loadFolders(), f = d.folders.find(x => x.id === id); if (!f) return;
  if (parentId && fDesc(d, id).has(parentId)) { toast('폴더를 자기 안으로는 못 옮겨요'); return; }
  if (parentId) f.parent = parentId; else delete f.parent;
  saveFolders(d);
  if (parentId) { const o = fOpen(); o.add(parentId); setFOpen(o); }
  const pf = parentId && d.folders.find(x => x.id === parentId);
  toast(pf ? `「${f.name}」 폴더를 「${pf.name}」 안으로 옮겼어요` : `「${f.name}」 폴더를 맨 위로 꺼냈어요`, 2500); renderHome();
}
async function renameFolder(id) {
  const d = loadFolders(), f = d.folders.find(x => x.id === id); if (!f) return;
  const n = await prompt2('폴더 이름 바꾸기', f.name); if (!n || n === f.name) return;
  f.name = n; saveFolders(d); renderHome();
}
async function deleteFolder(id) {
  const d = loadFolders(), f = d.folders.find(x => x.id === id); if (!f) return;
  const cnt = Object.values(d.map).filter(v => v === id).length, kids = fKids(d, id), up = fParent(d, id), upf = up && d.folders.find(x => x.id === up);
  const where = upf ? `위 폴더 「${upf.name}」(으)로` : '홈으로';
  const r = await ipcRenderer.invoke('confirm', { type: 'question', buttons: ['폴더 지우기', '취소'], defaultId: 1, cancelId: 1, message: `「${f.name}」 폴더를 지울까요?`, detail: cnt || kids.length ? `안에 있던 ${[cnt ? `프로젝트 ${cnt}개` : '', kids.length ? `폴더 ${kids.length}개` : ''].filter(Boolean).join('·')}는 지워지지 않고 ${where} 나와요.` : '빈 폴더예요.' });
  if (r !== 0) return;
  for (const k of kids) { if (up) k.parent = up; else delete k.parent; }   // 아래 폴더는 한 칸 위로
  d.folders = d.folders.filter(x => x.id !== id); for (const k of Object.keys(d.map)) if (d.map[k] === id) { if (up) d.map[k] = up; else delete d.map[k]; }
  saveFolders(d); if (homeFolder === id) homeFolder = up || null; renderHome();
}
function openFolderMenu(id, x, y) {
  const menu = $('#projMenu');
  const f0 = loadFolders().folders.find(x => x.id === id) || {};
  const hasUp = !!fParent(loadFolders(), id);
  menu.innerHTML = `<button data-m="sub">안에 새 폴더 만들기</button>${hasUp ? '<button data-m="top">맨 위로 꺼내기</button>' : ''}<button data-m="rename">이름 바꾸기</button><button data-m="out">내보내기 위치 지정…</button>${f0.exportDir ? `<div class="mini" style="padding:2px 10px 6px;max-width:260px;overflow-wrap:anywhere">지금: ${escapeHtml(f0.exportDir)}</div><button data-m="outclr">내보내기 위치 지우기</button>` : ''}<hr><button data-m="del" class="danger">폴더 지우기 (프로젝트는 그대로)</button>`;
  menu.style.left = Math.min(x, innerWidth - 280) + 'px'; menu.style.top = Math.min(y, innerHeight - 190) + 'px'; menu.classList.remove('hidden');
  menu.querySelectorAll('button').forEach(b => b.onclick = async () => {
    menu.classList.add('hidden');
    if (b.dataset.m === 'rename') return renameFolder(id);
    if (b.dataset.m === 'sub') return newFolder(id);
    if (b.dataset.m === 'top') return moveFolder(id, null);
    if (b.dataset.m === 'del') return deleteFolder(id);
    const d = loadFolders(), f = d.folders.find(x => x.id === id); if (!f) return;
    if (b.dataset.m === 'outclr') { delete f.exportDir; saveFolders(d); renderHome(); toast(`「${f.name}」 내보내기 위치를 지웠어요`); return; }
    const [dir] = await ipcRenderer.invoke('open-files', { title: `「${f.name}」 프로젝트를 내보낼 폴더`, properties: ['openDirectory', 'createDirectory'], defaultPath: f.exportDir || PATHS.videos });
    if (!dir) return;
    f.exportDir = dir; saveFolders(d); renderHome(); toast(`「${f.name}」 프로젝트는 이제 여기로 내보내요: ${dir}`, 3500);
  });
}
let dragProj = null;
// 프로젝트 카드를 끌어 놓을 수 있는 자리 (폴더 = 넣기, 홈 = 폴더에서 빼기)
function dropTarget(el, folderId) {
  el.addEventListener('dragover', (e) => { if (!dragProj && !dragFolder) return; if (dragFolder && dragFolder === folderId) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = dragFolder ? 'move' : 'copy'; el.classList.add('drop'); });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop');
    if (dragFolder) { e.preventDefault(); e.stopPropagation(); const id = dragFolder; dragFolder = null; document.body.classList.remove('proj-dragging'); if (id !== folderId) moveFolder(id, folderId || null); return; }   // 폴더를 끌어 놓음 = 그 안으로(홈이면 맨 위로)
    if (!dragProj) return; e.preventDefault(); e.stopPropagation();
    const p = dragProj; dragProj = null;
    putInFolder(p.id, folderId);
    const d = loadFolders(), f = d.folders.find(x => x.id === folderId);
    toast(folderId ? `「${p.name}」을(를) 「${f ? f.name : ''}」 폴더에 넣었어요` : `「${p.name}」을(를) 폴더에서 뺐어요`, 2500);
    renderHome();
  });
}
function renderHomeSide(all, map) {
  const d = loadFolders(), box = $('#homeFolders'); box.innerHTML = '';
  $('#homeAll').classList.toggle('on', !homeFolder && !homeReq);
  const rq = $('#homeReq'); if (rq) { const nr = all.filter(p => p.reqOpen).length; rq.classList.toggle('on', homeReq); rq.querySelector('.hf-n').textContent = nr || ''; }
  const open = fOpen();
  if (homeFolder) { let changed = false; for (const f of fPath(d, homeFolder).slice(0, -1)) if (!open.has(f.id)) { open.add(f.id); changed = true; } if (changed) setFOpen(open); }   // 보고 있는 폴더의 위 폴더는 펼침
  const row = (f, lv, seen) => {
    if (seen.has(f.id)) return; seen.add(f.id);
    const kids = fKids(d, f.id), desc = fDesc(d, f.id);
    const n = all.filter(p => desc.has(map[p.id])).length;   // 아래 폴더 것까지 셈
    const b = document.createElement('button'); b.className = 'hs-item hs-folder' + (homeFolder === f.id ? ' on' : ''); b.title = '누르면 열기 · 두 번 누르면 이름 바꾸기 · 오른쪽 클릭 = 메뉴(안에 새 폴더 등) · 프로젝트나 폴더를 끌어다 놓으면 넣기';
    b.style.paddingLeft = (10 + lv * 14) + 'px';
    b.innerHTML = `<span class="hf-tw${kids.length ? '' : ' none'}${open.has(f.id) ? ' open' : ''}" title="${kids.length ? '펼치기·접기' : ''}">${kids.length ? '▸' : ''}</span>${icon('folder')}<span class="hf-name">${escapeHtml(f.name)}</span>${f.exportDir ? `<span class="hf-out" title="내보내기 위치: ${escapeHtml(f.exportDir)}">↗</span>` : ''}<span class="hf-n">${n}</span>`;
    b.onclick = (e) => {
      if (e.target.closest('.hf-tw') && kids.length) { const o = fOpen(); o.has(f.id) ? o.delete(f.id) : o.add(f.id); setFOpen(o); renderHome(); return; }
      homeFolder = f.id; homeReq = false; if (kids.length) { const o = fOpen(); o.add(f.id); setFOpen(o); } renderHome();
    };
    b.ondblclick = (e) => { if (!e.target.closest('.hf-tw')) renameFolder(f.id); };
    b.oncontextmenu = (e) => { e.preventDefault(); openFolderMenu(f.id, e.clientX, e.clientY); };
    b.draggable = true;   // 폴더도 끌어서 다른 폴더 안으로 (홈에 놓으면 맨 위로)
    b.addEventListener('dragstart', (e) => { dragFolder = f.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.name); document.body.classList.add('proj-dragging'); });
    b.addEventListener('dragend', () => { dragFolder = null; document.body.classList.remove('proj-dragging'); });
    dropTarget(b, f.id);
    box.appendChild(b);
    if (open.has(f.id)) for (const k of kids) row(k, lv + 1, seen);
  };
  const seen = new Set();
  for (const f of fKids(d, null)) row(f, 0, seen);
}
// 홈 정렬: 토글 없앰 — renderHome 안에서 고정 순서 (2026-12-19 사용자)
function renderHome() {
  const q = ($('#homeSearch').value || '').trim().toLowerCase();
  // 12-19 0시부터 만든 프로젝트는 최근 생성순으로 맨 위, 그 전 것(CapCut에서 한꺼번에 가져온 것 등)은 이름 역순 (2026-12-19 사용자)
  const NEW_FROM = Date.parse('2026-12-19T00:00:00+09:00'), isNew = (p) => !p.imported && (p.created || 0) >= NEW_FROM;   // imported = CapCut에서 한꺼번에 가져온 것
  const all = listProjects().sort((a, b) => (isNew(b) - isNew(a)) || (isNew(a) ? (b.created || 0) - (a.created || 0) : b.name.localeCompare(a.name, 'ko', { numeric: true })));
  fileNewByName(all);
  const fd = loadFolders(), map = fd.map;
  if (homeFolder && !fd.folders.some(f => f.id === homeFolder)) homeFolder = null;
  renderHomeSide(all, map);
  $('#homeTitle').innerHTML = homeReq ? '요청 남은 프로젝트' : homeFolder ? fPath(fd, homeFolder).map((f, i, a) => i < a.length - 1 ? `<span class="hp-crumb" data-f="${f.id}">${escapeHtml(f.name)}</span> › ` : escapeHtml(f.name)).join('') : '프로젝트';
  $('#homeTitle').querySelectorAll('.hp-crumb').forEach(x => x.onclick = () => { homeFolder = x.dataset.f; renderHome(); });
  const subs = homeFolder && !q ? fKids(fd, homeFolder) : [];
  const inFolder = (p) => map[p.id] && fd.folders.some(f => f.id === map[p.id]);
  // 홈 = 폴더에 안 넣은 프로젝트만 (2026-12-14 사용자) · 단, 검색할 때는 폴더 안 것까지 찾아 줌(폴더 이름 붙여서)
  const list = all.filter(p => (homeReq ? p.reqOpen > 0 : homeFolder ? map[p.id] === homeFolder : (q || !inFolder(p))) && (!q || p.name.toLowerCase().includes(q)));
  const box = $('#projGrid'); box.innerHTML = '';
  $('#projEmpty').classList.toggle('hidden', list.length > 0 || subs.length > 0 || (!!homeFolder && !homeReq) || !!q);
  $('#projEmpty').textContent = homeReq ? '요청 메모가 남은 프로젝트가 없어요.' : homeFolder ? '이 폴더는 비어 있어요. 홈에서 프로젝트를 끌어다 왼쪽 폴더에 놓으면 들어와요.' : all.length ? '모든 프로젝트가 폴더에 들어 있어요. 왼쪽 폴더를 눌러 보세요.' : '아직 프로젝트가 없어요. 위의 「프로젝트 만들기」를 눌러 시작하세요.';
  $('#projCount').textContent = list.length ? `${list.length}개` : '';
  for (const sf of subs) {   // 하위 폴더 카드 — 누르면 들어감, 프로젝트를 끌어다 놓으면 넣기
    const desc = fDesc(fd, sf.id), n = all.filter(p => desc.has(map[p.id])).length;
    const el = document.createElement('div'); el.className = 'pcard fcard';
    el.innerHTML = `<div class="pthumb">${icon('folder', 'big')}</div><div class="pname">${escapeHtml(sf.name)}</div><div class="pmeta">폴더 · ${n}개</div>`;
    el.onclick = () => { homeFolder = sf.id; homeReq = false; renderHome(); };
    el.oncontextmenu = (e) => { e.preventDefault(); openFolderMenu(sf.id, e.clientX, e.clientY); };
    dropTarget(el, sf.id);
    box.appendChild(el);
  }
  if (homeFolder && !q) {   // 이 폴더 안에 새 폴더
    const el = document.createElement('div'); el.className = 'pcard fcard fnew'; el.title = `「${fPath(fd, homeFolder).pop().name}」 안에 새 폴더 만들기`;
    el.innerHTML = `<div class="pthumb">${icon('plus', 'big')}</div><div class="pname">새 폴더</div><div class="pmeta">이 폴더 안에</div>`;
    el.onclick = () => newFolder(homeFolder);
    box.appendChild(el);
  }
  for (const p of list) {
    const d = new Date(p.modified);
    const el = document.createElement('div'); el.className = 'pcard'; el.dataset.folder = p.folder;
    const badge = p.notesOpen ? `<span class="pbadge open" title="완료로 표시 안 한 메모${p.reqOpen ? ` — 요청 ${p.reqOpen} · 보고 ${p.notesOpen - p.reqOpen}` : ''}">메모 ${p.notesOpen}개 남음</span>` : '';   // 다 본 프로젝트엔 표시 안 함 (2026-12-21 사용자)
    el.innerHTML = `<div class="pthumb" style="${p.thumb ? `background-image:url('${fileUrl(p.thumb)}?${p.modified}')` : ''}">${p.thumb ? '' : icon('film', 'big')}${badge}</div>
      <div class="pname" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>${p.brief ? `<div class="pbrief" title="시킨 일: ${escapeHtml(p.brief)}">${escapeHtml(p.brief)}</div>` : ''}
      <div class="pmeta">${fmt(p.duration, false)} · ${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}${(!homeFolder || homeReq) && map[p.id] && fd.folders.find(f => f.id === map[p.id]) ? ` · <span class="pfold">${escapeHtml(fPath(fd, map[p.id]).map(f => f.name).join(' › '))}</span>` : ''}</div>`;
    el.draggable = true;
    el.addEventListener('dragstart', (e) => { dragProj = p; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.name); el.classList.add('dragging'); document.body.classList.add('proj-dragging'); });
    el.addEventListener('dragend', () => { dragProj = null; el.classList.remove('dragging'); document.body.classList.remove('proj-dragging'); });
    el.onclick = (e) => { openProjectFolder(p); };
    el.oncontextmenu = (e) => {   // 카드 아무 데나 오른쪽 클릭 = 메뉴. 점 3개 버튼은 없앰 (2026-12-23 사용자)
      e.preventDefault(); openProjMenu(p, e.clientX, e.clientY);
    };
    box.appendChild(el);
  }
  queueThumbs(list.filter(p => !p.thumb));
}
// D) 썸네일 없는 카드(쇼츠 도구가 파일로 넣은 프로젝트 등) — 영상 컷 한 장면을 ffmpeg 로 뽑아 270×480 thumb.jpg 로.
// 한 번 열었다 나가면 앱이 그린 진짜 화면(자막·띠 포함)으로 바뀜. 고를 시각 = brief.thumbT 가 있으면 그 시각, 없으면 첫 영상 컷 0.5초
const thumbTried = new Set();
let thumbBusy = false;
async function queueThumbs(list) {
  if (thumbBusy) return; thumbBusy = true;
  try {
    for (const p of list) {
      if (thumbTried.has(p.folder)) continue; thumbTried.add(p.folder);
      try {
        const d = JSON.parse(fs.readFileSync(p.file, 'utf8').replace(/^\uFEFF/, ''));
        const leaf = R.leafClips(d).filter(c => c.type === 'video');
        if (!leaf.length) continue;
        const want = d.brief && isFinite(+d.brief.thumbT) ? +d.brief.thumbT : null;
        const c = (want != null && leaf.find(x => want >= x.start && want < x.start + x.dur)) || leaf.sort((a, b) => a.start - b.start)[0];
        const m = (d.media || []).find(x => x.id === c.mediaId); if (!m || !m.path || !fs.existsSync(m.path)) continue;
        const lt = want != null && want >= c.start && want < c.start + c.dur ? want - c.start : Math.min(0.5, c.dur / 2);
        const out = path.join(p.folder, 'thumb.jpg'), tmp = out + '.tmp.jpg';
        const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', (c.in + lt * (c.speed || 1)).toFixed(3), '-i', m.path, '-frames:v', '1', '-vf', 'scale=270:480:force_original_aspect_ratio=increase,crop=270:480', '-q:v', '4', tmp]);
        if (r.code === 0 && fs.existsSync(tmp)) { fs.renameSync(tmp, out); if (homeOpen) { const el = [...document.querySelectorAll('#projGrid .pcard')].find(x => x.dataset.folder === p.folder); if (el) { const th = el.querySelector('.pthumb'); th.style.backgroundImage = `url('${fileUrl(out)}?${Date.now()}')`; const ic = th.querySelector('svg.ic.big'); if (ic) ic.remove(); } } }
      } catch { }
    }
  } finally { thumbBusy = false; }
}
function showBackups(p) {
  const dir = path.join(p.folder, 'backups');
  const list = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.endsWith('.ssp')).sort().reverse() : [];
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="modal-box"><h2>「${escapeHtml(p.name)}」 백업</h2>
    <div class="mini" style="margin:-8px 0 10px">5분마다·홈으로 나갈 때 저장돼요(최근 10개). 고르면 지금 상태는 새 백업으로 남기고 그 시점으로 되돌려요.</div>
    <div class="bk-list">${list.length ? list.map(n => { const t = n.replace('.ssp', ''); return `<button data-n="${n}">${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)} ${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}</button>`; }).join('') : '<div class="mini">아직 백업이 없어요.</div>'}</div>
    <div class="btns"><button class="c">닫기</button></div></div>`;
  document.body.appendChild(m);
  m.querySelector('.c').onclick = () => m.remove();
  m.querySelectorAll('[data-n]').forEach(b => b.onclick = () => {
    const f = p.file, d = new Date(), stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
    try { fs.copyFileSync(f, path.join(dir, stamp + '.ssp')); fs.copyFileSync(path.join(dir, b.dataset.n), f); toast('그 시점으로 되돌렸어요 (바꾸기 전 상태도 백업에 남겼어요)'); }
    catch (e) { toast('되돌리지 못했어요: ' + e.message); }
    m.remove(); renderHome();
  });
}
function openProjMenu(p, x, y) {
  const menu = $('#projMenu');
  menu.innerHTML = `<button data-m="open">열기</button><button data-m="rename">이름 바꾸기</button><button data-m="dup">복제</button><button data-m="copy">사본을 파일로 저장</button><button data-m="folder">폴더 열기</button><button data-m="restore">백업에서 되살리기</button>${loadFolders().map[p.id] ? '<button data-m="unfold">폴더에서 빼기</button>' : ''}<hr><button data-m="del" class="danger">삭제 (휴지통으로)</button>`;
  menu.classList.remove('hidden');
  menu.style.left = Math.min(x, innerWidth - 200) + 'px'; menu.style.top = Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px';
  menu.querySelectorAll('button').forEach(b => b.onclick = async () => {
    menu.classList.add('hidden');
    const m = b.dataset.m;
    if (m === 'open') openProjectFolder(p);
    if (m === 'rename') {
      const n = await prompt2('프로젝트 이름', p.name); if (!n) return;
      const mf = path.join(p.folder, 'meta.json'); let meta = {}; try { meta = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { }
      meta.name = n; fs.writeFileSync(mf, JSON.stringify(meta));
      try { const d = JSON.parse(fs.readFileSync(p.file, 'utf8')); d.name = n; fs.writeFileSync(p.file, JSON.stringify(d, null, 1)); } catch { }
      renderHome();
    }
    if (m === 'dup') {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6), nf = path.join(projDir(), id);
      fs.cpSync(p.folder, nf, { recursive: true });
      const mf = path.join(nf, 'meta.json'); let meta = {}; try { meta = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { }
      meta.name = p.name + ' - 복사본'; meta.modified = Date.now(); fs.writeFileSync(mf, JSON.stringify(meta));
      renderHome(); toast('복제했어요');
    }
    if (m === 'copy') {
      const f = await ipcRenderer.invoke('save-file', { title: '프로젝트 사본 저장', defaultPath: path.join(PATHS.videos, p.name + '.ssp'), filters: [{ name: '강냉컷 프로젝트', extensions: ['ssp'] }] });
      if (f) { fs.copyFileSync(p.file, f); toast('사본을 저장했어요'); }
    }
    if (m === 'folder') ipcRenderer.send('show-item', p.file);
    if (m === 'restore') showBackups(p);
    if (m === 'unfold') { putInFolder(p.id, null); renderHome(); }
    if (m === 'del') {
      const r2 = await ipcRenderer.invoke('confirm', { type: 'warning', buttons: ['휴지통으로', '취소'], defaultId: 1, cancelId: 1, message: `「${p.name}」 프로젝트를 지울까요?`, detail: '프로젝트 파일만 휴지통으로 가요. 가져온 원본 영상은 그대로예요. 휴지통에서 되살릴 수 있어요.' });
      if (r2 !== 0) return;
      const ok = await ipcRenderer.invoke('trash', p.folder);
      if (!ok) toast('지우지 못했어요'); renderHome();
    }
  });
}
// 예전 버전의 자동 저장(autosave.ssp)이 남아 있으면 목록에 「복구된 작업」으로 넣음
function importLegacyAutosave() {
  const f = path.join(PATHS.userData, 'autosave.ssp');
  if (!fs.existsSync(f)) return;
  try {
    const data = deserialize(fs.readFileSync(f, 'utf8'));
    if (data.clips && data.clips.length) { createProject(data, '복구된 작업 ' + defaultProjectName()); toast('저장 안 된 이전 작업을 「복구된 작업」으로 목록에 넣었어요', 5000); }
    fs.renameSync(f, f + '.가져옴');
  } catch (e) { console.warn(e); }
}
// 창 닫기(X): 편집 중이면 저장하고 프로젝트 고르는 화면(홈)으로 — 홈에서 누르면 앱을 끔 (캡컷처럼)
// 강냉컷 다시 켜기 — 홈 왼쪽 아래 단추. 다른 창도 저장하고 닫힘(main.js relaunch-app)
$('#homeRelaunch').onclick = () => {
  if (exporting) { toast('내보내는 중이에요 — 끝난 뒤에 다시 켜 주세요'); return; }
  toast('저장하고 다시 켜는 중…', 3000); ipcRenderer.send('relaunch-app');
};
ipcRenderer.on('save-and-close', async () => {
  for (let i = 0; exporting && i < 70; i++) await new Promise(r => setTimeout(r, 100));   // 내보내는 중이면 조금 기다림 (8초 넘으면 main 이 끔)
  try { exitAllCompounds(); } catch { }
  try { if (projFolder) { writeProjectFiles(true); backupProject(true); } } catch (e) { try { reportError('relaunch-save', e); } catch { } }
  ipcRenderer.send('really-close');
});
ipcRenderer.on('want-close', async () => {
  if (exporting) { toast('내보내는 중이에요'); return; }
  if (!homeOpen) {
    try { await goHome(); } catch (e) { reportError('close-to-home', e); try { if (projFolder) writeProjectFiles(true); } catch { } ipcRenderer.send('really-close'); }
    return;
  }
  ipcRenderer.send('really-close');
});

// ───────────────────────── 내보내기 ─────────────────────────
let exporting = false, exportCancel = null;
const fastOn = () => { const v = localStorage.getItem('exFast'); return v == null ? localStorage.getItem('exEnc') !== 'cpu' : v !== '0'; };   // 기본 켬. 전에 「CPU」를 골라 둔 사람은 꺼진 채로
async function fillFastInfo() {
  const s = +$('#exRes').value || 1, W = Math.round(project.width * s / 2) * 2, H = Math.round(project.height * s / 2) * 2;
  const g = await gpuReady(W, H, $('#exFps').value === '60' ? 60 : 30).catch(() => null), c = $('#exFast');
  const name = g && ({ h264_nvenc: 'NVIDIA', h264_qsv: '인텔', h264_amf: 'AMD', h264_videotoolbox: '맥' })[await hwEncoder()];
  c.disabled = !g; c.closest('.row').classList.toggle('exoff', !g); if (!g) c.checked = false; else c.checked = c.dataset.now ? c.dataset.now === '1' : fastOn();
  $('#exEncInfo').textContent = !g ? '이 컴퓨터에서는 쓸 수 없어서 기존 방식으로 뽑아요' : c.checked ? `이 컴퓨터: ${name ? name + ' ' : ''}사용 가능 · 문제가 생기면 저절로 기존 방식으로 뽑아요` : '꺼짐 — 기존 방식으로 뽑아요';
}
$('#exFast').onchange = () => { $('#exFast').dataset.now = $('#exFast').checked ? '1' : '0'; fillFastInfo(); };
$('#exRes').addEventListener('change', fillFastInfo); $('#exFps').addEventListener('change', fillFastInfo);
$('#btnExport').onclick = () => {
  if (!project.clips.length) { toast('타임라인이 비어 있어요'); return; }
  const d = R.projectDuration(project);
  const missing = project.media.filter(m => project.clips.some(c => c.mediaId === m.id) && !fs.existsSync(resolveMediaPath(m)));
  exMissing = missing.length;
  setExSpeed(+localStorage.getItem('exSpeed') || 1);   // 지난번 내보낸 배속
  $('#exProg').classList.add('hidden'); $('#exGo').disabled = false; $('#exCancel').textContent = '닫기';
  delete $('#exFast').dataset.now; $('#exFast').checked = fastOn(); $('#exFast').disabled = false; $('#exEncInfo').textContent = '그래픽카드 확인하는 중…';
  $('#exRes').value = localStorage.getItem('exRes') || '1'; if (!$('#exRes').value) $('#exRes').value = '1';   // 지난번 내보낸 해상도
  $('#exLoud').checked = localStorage.getItem('exLoud') !== '0';
  $('#exRenameProj').checked = localStorage.getItem('exRenameProj') !== '0';   // 기본 켬 (2026-12-20 사용자)
  $('#exFps').value = localStorage.getItem('exFps') || 'auto'; if (!$('#exFps').value) $('#exFps').value = 'auto'; fillFpsAuto();
  $('#exName').value = templateTitleName() || root.exportName || safeName(root.name) || '쇼츠'; fillExportPlace();   // 템플릿 제목이 있으면 그걸로 (2026-12-20 사용자)
  $('#exportModal').classList.remove('hidden');
  // 휴대폰 갤러리로도 보내기 (gallery.js): 스크린카피로 폰이 연결돼 있을 때만 켤 수 있음
  $('#exPhone').disabled = true; $('#exPhone').checked = false; $('#exPhoneInfo').textContent = '(휴대폰 찾는 중…)'; $('#exScrcpyRow').classList.add('hidden');
  const showPhone = (d) => {
    $('#exPhone').disabled = !d; $('#exPhone').checked = !!d && localStorage.getItem('exPhone') === '1';
    $('#exPhoneInfo').textContent = d ? `(${d.model} · DCIM/강냉컷)` : findAdb() ? '(연결된 휴대폰 없음)' : '(스크린카피가 없어요)';
    $('#exScrcpyRow').classList.toggle('hidden', !!d || !findScrcpy());   // 폰이 없을 때만 「스크린카피 켜기」
  };
  phoneDevice().then(showPhone);
  $('#exScrcpy').onclick = async () => {   // 켜고 폰이 잡힐 때까지 2초마다 확인 (최대 40초)
    if (!startScrcpy()) { toast('스크린카피를 못 찾았어요'); return; }
    const b = $('#exScrcpy'); b.disabled = true; b.textContent = '연결 기다리는 중…';
    let d = null; for (let i = 0; i < 20 && !d && !$('#exportModal').classList.contains('hidden'); i++) { await new Promise(r => setTimeout(r, 2000)); d = await phoneDevice(); }
    b.disabled = false; b.textContent = '스크린카피 켜기'; showPhone(d);
    if (d) { $('#exPhone').checked = true; toast(`${d.model} 연결됐어요`); } else toast('아직 폰이 안 잡혀요 — 폰에서 USB 디버깅 허용 창이 떴는지 봐 주세요', 4000);
  };
fillFastInfo();
};
// 내보내기 배속: 1~3배. 목록·직접 입력·원하는 길이(초) 셋 중 무엇을 바꿔도 나머지가 따라옴
let exMissing = 0;
const EX_SPEED_MIN = 1, EX_SPEED_MAX = 3;
const exSpeed = () => clamp(+$('#exSpeedN').value || 1, EX_SPEED_MIN, EX_SPEED_MAX);
function setExSpeed(s, from) {
  s = clamp(Math.round((+s || 1) * 1000) / 1000, EX_SPEED_MIN, EX_SPEED_MAX);
  const d = R.projectDuration(project), out = d / s;
  const opt = [...$('#exSpeed').options].find(o => o.value !== 'custom' && Math.abs(+o.value - s) < 1e-6);
  $('#exSpeed').value = opt ? opt.value : 'custom';
  if (from !== 'n') $('#exSpeedN').value = String(+s.toFixed(3));
  if (from !== 'len') $('#exLenN').value = out.toFixed(1);
  const cut = d - out;
  $('#exLen').innerHTML = s === 1 ? `영상 길이 ${d.toFixed(1)}초` : `${d.toFixed(1)}초 → <span class="${out > 60 ? 'over' : 'hl'}">${out.toFixed(1)}초</span> (${cut.toFixed(1)}초 짧아짐)`;
  $('#exWarn').textContent = exMissing ? `찾을 수 없는 파일이 ${exMissing}개 있어요. 그 부분은 검게 나와요.` : (out < 45 || out > 60) ? `${s === 1 ? '지금' : '배속한 뒤'} 길이는 ${out.toFixed(1)}초예요 (45~60초 권장).` : '';
}
$('#exSpeed').onchange = () => { if ($('#exSpeed').value === 'custom') { $('#exSpeedN').focus(); $('#exSpeedN').select(); } else setExSpeed(+$('#exSpeed').value); };
$('#exSpeedN').oninput = () => { const v = +$('#exSpeedN').value; if (v >= EX_SPEED_MIN && v <= EX_SPEED_MAX) setExSpeed(v, 'n'); };
$('#exSpeedN').onchange = () => setExSpeed(+$('#exSpeedN').value || 1);
$('#exLenN').oninput = () => { const v = +$('#exLenN').value, d = R.projectDuration(project); if (v > 0) setExSpeed(d / v, 'len'); };
$('#exLenN').onchange = () => setExSpeed(exSpeed());
for (const id of ['#exSpeedN', '#exLenN']) $(id).addEventListener('keydown', (e) => e.stopPropagation());
$('#exCancel').onclick = () => { if (exporting) { exportCancel && exportCancel(); } else $('#exportModal').classList.add('hidden'); };
// 프로젝트 이름별 마지막 내보낸 폴더 — 창 없이 내보내기(--export, 설정 폴더가 임시)도 진짜 설정 폴더에 남김
const exportsFile = () => path.join(PATHS.cli && PATHS.cli.exportIn ? (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'ShortsStudio') : path.join(process.env.APPDATA || os.homedir(), 'ShortsStudio')) : PATHS.userData, 'exports.json');
function loadExports() { try { return JSON.parse(fs.readFileSync(exportsFile(), 'utf8')); } catch { return {}; } }
// 임시 폴더: 확인용으로 잠깐 내보낸 곳이라 「마지막 위치」로 치지 않음
const inTemp = (d) => { const r = path.relative(os.tmpdir(), path.resolve(d)); return !r.startsWith('..') && !path.isAbsolute(r); };
function recordExport(name, out) {
  if (!name || !out || inTemp(path.dirname(path.resolve(out)))) return;
  try { const d = loadExports(); d[name] = path.dirname(path.resolve(out)); fs.mkdirSync(path.dirname(exportsFile()), { recursive: true }); fs.writeFileSync(exportsFile(), JSON.stringify(d, null, 1)); } catch { }
}
// 내보내기 위치: ① 이 프로젝트에서 고른 곳 ② 작품 폴더에 지정해 둔 곳 ③ 이 프로젝트를 마지막으로 내보낸 곳 ④ 지난번 내보낸 곳 ⑤ 동영상 폴더
function exportDirFor() {
  const ok = (d) => d && fs.existsSync(d);
  if (ok(root.exportDir)) return { dir: root.exportDir, why: '이 프로젝트에서 고른 위치' };
  const fd = loadFolders(), fid = projFolder && fd.map[path.basename(projFolder)];
  const f = fid && fPath(fd, fid).reverse().find(x => ok(x.exportDir));   // 그 폴더에 없으면 위 폴더 것
  if (f) return { dir: f.exportDir, why: `「${f.name}」 폴더 기본 위치` };
  const mine = loadExports()[root.name];
  if (ok(mine) && !inTemp(mine)) return { dir: mine, why: '이 프로젝트를 마지막으로 내보낸 곳' };
  const last = localStorage.getItem('lastExportDir');
  if (ok(last) && !inTemp(last)) return { dir: last, why: '지난번에 내보낸 위치' };
  return { dir: PATHS.videos, why: '동영상 폴더 (기본)' };
}
const safeName = (n) => String(n || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
function fillExportPlace() {
  const { dir, why } = exportDirFor();
  $('#exDir').textContent = dir; $('#exDir').title = dir; $('#exDirWhy').textContent = '└ ' + why;
}
$('#exDirPick').onclick = async () => {
  const [d] = await ipcRenderer.invoke('open-files', { title: '이 프로젝트를 내보낼 폴더', properties: ['openDirectory', 'createDirectory'], defaultPath: exportDirFor().dir });
  if (!d) return;
  root.exportDir = d; writeProjectFiles(); fillExportPlace();
};
$('#exDirOpen').onclick = () => { const d = exportDirFor().dir; fs.mkdirSync(d, { recursive: true }); ipcRenderer.send('open-path', d); };
$('#exGo').onclick = async () => {
  const name = safeName($('#exName').value) || safeName(root.name) || '쇼츠', dir = exportDirFor().dir;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { toast('저장 위치를 만들 수 없어요: ' + e.message, 5000); return; }
  let out = path.join(dir, name + '.mp4');
  if (fs.existsSync(out)) {
    const r = await ipcRenderer.invoke('confirm', { type: 'question', buttons: ['번호 붙이기', '덮어쓰기', '취소'], defaultId: 0, cancelId: 2, message: '같은 이름 파일이 있어요', detail: out });
    if (r === 2) return;
    if (r === 0) for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `${name} (${i}).mp4`);
  }
  localStorage.setItem('exRenameProj', $('#exRenameProj').checked ? '1' : '0');
  if ($('#exRenameProj').checked && name && safeName(root.name) !== name && !new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\(\\d+\\)$').test(root.name)) {   // 프로젝트 이름 = 내보낸 제목 (다른 프로젝트와 같으면 (2) (3)…)
    const taken = new Set(listProjects().filter(p => !sameFolder(p.folder, projFolder)).map(p => p.name));
    let n = name; for (let i = 2; taken.has(n); i++) n = `${name} (${i})`;
    root.name = n; setDirty(); fileByName();
  }
  if (name !== safeName(root.name)) { root.exportName = name; writeProjectFiles(); } else if (root.exportName) { delete root.exportName; writeProjectFiles(); }
  else writeProjectFiles();
  localStorage.setItem('lastExportDir', dir);
  const outN = path.resolve(out).toLowerCase();
  if (R.leafClips(root).some(c => { const m = mediaById(c.mediaId); return m && path.resolve(resolveMediaPath(m)).toLowerCase() === outN; })) { toast('그 파일은 이 프로젝트에 쓰고 있는 원본이에요 — 다른 이름으로 저장해 주세요', 5000); return; }
  const need = R.projectDuration(root) * (48000 * 4 * 4 + 1.5e6) + 300e6;          // 소리 임시 파일 + 영상 + 여유
  const freeOut = await ipcRenderer.invoke('free-space', path.dirname(out)), freeTmp = await ipcRenderer.invoke('free-space', os.tmpdir());
  if ((freeOut >= 0 && freeOut < need) || (freeTmp >= 0 && freeTmp < need)) { toast(`디스크 공간이 모자라요 (필요 약 ${(need / 1e9).toFixed(1)}GB) — 공간을 비우고 다시 해 주세요`, 6000); return; }
  try { if (fs.existsSync(out)) { const fd = fs.openSync(out, 'r+'); fs.closeSync(fd); } } catch (e) { toast('그 파일이 다른 프로그램에서 열려 있어서 덮어쓸 수 없어요 — 닫거나 다른 이름으로 저장해 주세요', 6000); return; }
  player.pause();
  exporting = true; $('#exGo').disabled = true; $('#exCancel').textContent = '취소';
  $('#exProg').classList.remove('hidden');
  const exT0 = performance.now();
  const setP = (r, msg) => { $('#exBar').style.width = (r * 100).toFixed(1) + '%'; $('#exMsg').textContent = msg; };
  try {
    if (!$('#exFast').disabled) localStorage.setItem('exFast', $('#exFast').checked ? '1' : '0');
    const exOpt = { encoder: localStorage.getItem('exEnc') || 'auto', fast: $('#exFast').checked }; if (exOpt.fast) exOpt.encoder = 'auto';
    localStorage.setItem('exRes', $('#exRes').value);
    localStorage.setItem('exLoud', $('#exLoud').checked ? '1' : '0');
    localStorage.setItem('exFps', $('#exFps').value);
    const toPhone = $('#exPhone').checked && !$('#exPhone').disabled; if (!$('#exPhone').disabled) localStorage.setItem('exPhone', toPhone ? '1' : '0');
    const exSp = exSpeed(); localStorage.setItem('exSpeed', String(exSp));
    const exRate = $('#exFps').value === 'auto' ? await fillFpsAuto() : $('#exFps').value;
    const res = await exportVideo(out, Object.assign(exOpt, { scale: +$('#exRes').value, fps: exRate, crf: +$('#exQ').value, loudness: $('#exLoud').checked, speed: exSp }), setP);
    if (res === 'cancel') { setP(0, '취소했어요'); }
    else {
      setP(1, '완료! ' + out); recordExport(root.name, out);
      if (toPhone) {
        try { const g = await pushToGallery(out, (m) => setP(1, m)); toast(`휴대폰(${g.model}) 갤러리에 보냈어요 — DCIM/강냉컷`, 4000); }
        catch (e) { toast('휴대폰으로 못 보냈어요: ' + (e.message || e) + ' — 컴퓨터에는 저장됐어요', 6000); }
      }
      $('#exportModal').classList.add('hidden');
      showExportDone(out, { took: (performance.now() - exT0) / 1000, w: Math.round(project.width * +$('#exRes').value), h: Math.round(project.height * +$('#exRes').value), fps: exRate, dur: R.projectDuration(root) / exSp, used: exOpt.used, fellBack: exOpt.fellBack });
    }
  } catch (e) {
    console.error(e); setP(0, '실패: ' + (e.message || e));
  } finally { exporting = false; exportCancel = null; $('#exGo').disabled = false; $('#exCancel').textContent = '닫기'; }
};

// 프레임 속도 「원본에 맞춤」: 쓰인 영상이 모두 같은 속도면 그 속도(23.976이면 정확히 24000/1001), 섞였거나 30보다 빠르면 30
// 드라마(23.976)를 30으로 내보내면 원본 4장을 5장에 채우느라 4장마다 1장이 두 번 나와 옆으로 훑는 장면이 살짝 끊겨 보임
function rateOf(fps) {
  const f = +fps || 0;
  if (Math.abs(f - 23.976) < 0.02) return '24000/1001';
  if (Math.abs(f - 24) < 0.01) return '24';
  if (Math.abs(f - 25) < 0.05) return '25';
  if (Math.abs(f - 29.97) < 0.02) return '30000/1001';
  if (Math.abs(f - 30) < 0.05) return '30';
  return null;
}
const rateNum = (r) => { const [a, b] = String(r).split('/'); return b ? +a / +b : +a; };
const rateLabel = (r) => { const n = rateNum(r); return (Math.abs(n - Math.round(n)) < 1e-6 ? String(Math.round(n)) : n.toFixed(3)) + 'fps'; };
async function sourceRate() {
  const rates = new Set();
  for (const c of R.leafClips(root)) {
    if (c.type !== 'video' || c._hidden) continue;
    const m = mediaById(c.mediaId); if (!m) continue;
    if (m.fps == null && fs.existsSync(resolveMediaPath(m))) { try { const pr = await probe(resolveMediaPath(m)); m.fps = pr.fps; } catch { } }
    rates.add(rateOf(m.fps));
  }
  if (rates.size === 1) { const r = [...rates][0]; if (r) return { rate: r, why: '' }; }
  return { rate: '30', why: rates.size ? '원본 속도가 섞여 있음' : '영상 없음' };
}
async function fillFpsAuto() {
  const { rate, why } = await sourceRate();
  const o = $('#exFps').querySelector('option[value="auto"]'); if (o) o.textContent = `원본에 맞춤 (${rateLabel(rate)}${why ? ' — ' + why : ''})`;
  return rate;
}

// 내보내기 완료 카드: 결과 영상 미리보기 + 파일 정보 + 폴더 열기 / 바로 재생 / 닫기
function showExportDone(out, info) {
  const v = $('#exdVideo');
  $('#exdName').textContent = path.basename(out);
  $('#exdDir').textContent = path.dirname(out); $('#exdDir').title = path.dirname(out);
  let size = ''; try { const b = fs.statSync(out).size; size = b >= 1e9 ? (b / 1e9).toFixed(2) + 'GB' : (b / 1e6).toFixed(1) + 'MB'; } catch { }
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
  $('#exdMeta').innerHTML = [`길이 ${mmss(info.dur)}`, `${info.w}×${info.h}`, rateLabel(info.fps), size, `${mmss(info.took)} 걸림`, info.used === 'gpu' ? '그래픽카드로 뽑음' : info.fellBack ? '빠른 방식이 안 돼서 기존 방식으로 뽑음' : info.used ? '기존 방식으로 뽑음' : ''].filter(Boolean).map(x => `<span>${x}</span>`).join('');
  v.src = fileUrl(out); v.currentTime = 0; v.play().catch(() => { });
  const close = () => { v.pause(); v.removeAttribute('src'); v.load(); $('#exDone').classList.add('hidden'); window.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (e.key === 'Enter') ipcRenderer.send('show-item', out); close(); } };
  $('#exdFolder').onclick = () => { ipcRenderer.send('show-item', out); close(); };
  $('#exdPlay').onclick = () => { ipcRenderer.send('open-path', out); close(); };
  $('#exdClose').onclick = close;
  $('#exDone').onclick = (e) => { if (e.target.id === 'exDone') close(); };
  window.addEventListener('keydown', key, true);
  $('#exDone').classList.remove('hidden');
}

// 그래픽카드 인코더 찾기 (NVIDIA → 인텔 → AMD). 실제로 짧게 인코딩해 보고 되는 것만
let hwEncCache;
async function hwEncoder() {
  if (hwEncCache !== undefined) return hwEncCache;
  hwEncCache = null;
  for (const e of process.platform === 'darwin' ? ['h264_videotoolbox'] : ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
    const r = await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=0.2', '-c:v', e, '-f', 'null', '-']);
    if (r.code === 0) { hwEncCache = e; break; }
  }
  return hwEncCache;
}
// 영상 클립 하나를 ffmpeg 로 순서대로 디코딩해서 프레임을 넘겨주는 장치
function visibleRegion(c, m, W, H) {
  if (!m || !m.w || !m.h || c.flipX || R.cropOf(c) || c.bgBlur || (c.rot || 0) !== 0) return null;   // 배경 흐림은 원본 전체가 필요
  if (c.kfs && (c.kfs.pos || c.kfs.scale || c.kfs.rot)) return null;
  const sc = c.scale == null ? 1 : c.scale, fit = Math.min(W / m.w, H / m.h), s = fit * sc;
  const left = W / 2 + (c.x || 0) * W / 2 - m.w * s / 2, top = H / 2 - (c.y || 0) * H / 2 - m.h * s / 2;
  const pad = 4, ev = (v) => Math.floor(v / 2) * 2;
  const x0 = ev(clamp(-left / s - pad, 0, m.w)), x1 = Math.min(m.w, Math.ceil((W - left) / s + pad)), y0 = ev(clamp(-top / s - pad, 0, m.h)), y1 = Math.min(m.h, Math.ceil((H - top) / s + pad));
  const w = ev(x1 - x0), h = ev(y1 - y0);
  if (w < 16 || h < 16 || w * h > m.w * m.h * 0.85) return null;   // 거의 다 보이면 그대로
  return { x: x0, y: y0, w, h };
}
// 원본의 색 규칙과 투명 여부 (빠른 내보내기용)
const srcInfoCache = new Map();
async function srcInfo(file) {
  if (!srcInfoCache.has(file)) {
    const l = ((await run(['-hide_banner', '-i', file])).stderr.match(/Video:.*/) || [''])[0];
    const matrix = /bt2020/.test(l) ? 'bt2020' : /smpte170m|bt470bg/.test(l) ? 'bt601' : /bt709/.test(l) ? 'bt709' : (await guessMatrix(file)) || 'bt709';
    srcInfoCache.set(file, { matrix, alpha: /\b(yuva|rgba|bgra|argb|abgr|gbrap|ya8|ya16|pal8)/.test(l) });
  }
  return srcInfoCache.get(file);
}
let EXPORT_HWDEC = localStorage.getItem('exHwDec') === '1';   // 그래픽카드로 원본 읽기 — 실측(1080p H.264)에서 CPU보다 느려서 기본 끔
const PREFETCH_SEC = 2;           // 다음 컷 디코더를 이만큼 미리 열어 둠 (컷마다 기다리던 시간을 없앰)
// 내보낼 때는 늘 원본을 미리보기(브라우저)와 같은 색 규칙으로 읽고, 결과도 bt709 로 만들어 표시까지 적음.
// 전에는 조정(adj)을 안 쓴 프로젝트를 ffmpeg 기본(bt601)으로 만들고 표시도 없어서 HD·SD 영상과 사진의 색이 최대 21/255 틀어졌음(2026-12-28 고침)
// 색 규칙 표시가 없는 영상: 브라우저는 세로 720 이상이면 bt709, 작으면 bt601 로 봄
async function guessMatrix(file) {
  const l = ((await run(['-hide_banner', '-i', file])).stderr.match(/Video:.*/) || [''])[0], tag = (l.match(/yuv\w*\(([^)]*)\)/) || ['', ''])[1], sz = l.match(/ (\d{2,5})x(\d{2,5})/);
  if (/(^|, )(bt\d|smpte|fcc|ycgco|gbr)/.test(tag)) return '';
  return sz && +sz[2] < 720 ? 'bt601' : 'bt709';
}
class ClipDecoder {
  constructor(clip, media, fpsOut, region, outScale = 1, matrix = '', nv12 = '') {   // nv12 = 원본 색 규칙(빠른 내보내기). 비어 있으면 전처럼 RGBA
    this.clip = clip; this.fps = fpsOut;
    // region = 화면에 실제로 보이는 원본 부분(원본 px). 있으면 그 부분만 잘라 받아 옮기는 양을 줄임
    this.region = region || null;
    let w = region ? region.w : media.w, h = region ? region.h : media.h; const k = Math.min(1, 1920 * Math.max(1, outScale) / Math.max(media.w, media.h));   // 4K로 내보낼 땐 원본을 3840까지 읽음
    this.w = Math.max(2, Math.round(w * k / 2) * 2); this.h = Math.max(2, Math.round(h * k / 2) * 2);
    this.srcW = media.w; this.srcH = media.h;
    this.nv12 = nv12; this.fsize = nv12 ? this.w * this.h * 3 / 2 : this.w * this.h * 4;
    this.chunks = []; this.len = 0; this.idx = -1; this.ended = false; this.waiter = null;
    this.canvas = document.createElement('canvas'); this.canvas.width = this.w; this.canvas.height = this.h;
    this.cctx = this.canvas.getContext('2d');
    const sp = clip.speed || 1;
    this.sp = sp;
    // 원본 프레임을 실제 시각(pts)과 함께 받아, 「그 시각에 화면에 떠 있는 프레임」(pts ≤ 시각 중 마지막)을 직접 고름 — 미리보기(브라우저)와 같은 규칙.
    // 전에는 fps 필터가 「가장 가까운 프레임」을 골라 1~2프레임 앞선 장면이 나왔음(컷 끝에 다음 장면 쪼가리가 끼던 원인)
    const pre = Math.min(clip.in, 0.5);                 // 첫 프레임 직전 장면까지 받으려고 조금 앞에서부터
    const srcLen = clip.dur * sp + 1 + pre;
    const args = ['-hide_banner', '-nostats', '-loglevel', 'info', ...(EXPORT_HWDEC ? ['-hwaccel', 'auto'] : []), '-ss', (clip.in - pre).toFixed(4), '-t', srcLen.toFixed(4), '-copyts', '-start_at_zero', '-i', resolveMediaPath(media), '-an', '-sn', '-dn',
      '-vf', `${region ? `crop=${region.w}:${region.h}:${region.x}:${region.y},` : ''}scale=${this.w}:${this.h}:flags=bicubic${nv12 ? `:in_color_matrix=${nv12}:out_color_matrix=bt709:out_range=tv,format=nv12` : `${matrix ? ':in_color_matrix=' + matrix : ''},format=rgba`},showinfo=checksum=0`, '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'];
    this.p = spawn(FFMPEG, args, { windowsHide: true });
    this.pts = []; this.errBuf = ''; this.cur = null; this.next = null;
    // 한 프레임(fsize)씩 통째로 꺼냄 — 작은 조각을 매번 이어 붙이던 방식이 내보내기 시간의 40%를 먹었음
    this.p.stdout.on('readable', () => this.wake());
    this.p.stdout.on('end', () => { this.ended = true; this.wake(); });
    this.p.on('error', () => { this.ended = true; this.wake(); });
    this.p.on('close', () => { this.closed = true; this.wake(); });
    this.p.stderr.on('data', (d) => {
      this.errBuf += d.toString();
      const lines = this.errBuf.split(/\r?\n/); this.errBuf = lines.pop();
      // pts_time 은 여섯 자리까지만 적혀서(100초부터 소수 셋째 자리) 30fps 원본의 세 장에 한 장이 「아직」으로 밀려 앞 장이 되풀이됐음 → 정수 pts × time_base 로 정확한 시각을 씀
      for (const l of lines) {
        const tb = /config in time_base:\s*(\d+)\/(\d+)/.exec(l); if (tb && +tb[1] && +tb[2]) this.tb = tb[1] / tb[2];
        const m = / n:\s*\d+ pts:\s*(-?\d+)\s+pts_time:(-?[\d.]+)/.exec(l); if (m) this.pts.push(this.tb ? m[1] * this.tb : +m[2]);
      }
      this.wake();
    });
  }
  wake() { if (this.waiter) { const w = this.waiter; this.waiter = null; w(); } }
  async take() {
    for (;;) {
      const b = this.p.stdout.read(this.fsize);
      if (b) return b.length === this.fsize ? b : null;   // 끝에 남은 반쪽은 버림
      if (this.ended) return null;
      await new Promise(r => this.waiter = r);
    }
  }
  // 다음 프레임 + 그 프레임의 실제 시각
  async takeFrame() {
    const buf = await this.take(); if (!buf) return null;
    const i = ++this.idx;
    while (this.pts.length <= i && !this.closed) await new Promise(r => this.waiter = r);
    return { buf, pts: this.pts.length > i ? this.pts[i] : (this.cur ? this.cur.pts + 1 / 24 : this.clip.in) };
  }
  async frameAt(lt) {   // lt = 클립 안 시각(초) — 미리보기와 같은 식: 원본 시각 = in + lt × 속도
    const target = this.clip.in + Math.max(0, lt) * this.sp + 1e-4;
    let changed = false;
    for (;;) {
      if (!this.next) { this.next = await this.takeFrame(); if (!this.next) break; }
      if (this.next.pts <= target || !this.cur) { this.cur = this.next; this.next = null; changed = true; if (this.cur.pts > target) break; }
      else break;
    }
    if (!this.cur) return null;
    if (changed) {
      const b = this.cur.buf;
      if (this.nv12) {
        const vf = new VideoFrame(b, { format: 'NV12', codedWidth: this.w, codedHeight: this.h, timestamp: 0, colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'iec61966-2-1', fullRange: false } });
        this.cctx.drawImage(vf, 0, 0); vf.close();
      } else this.cctx.putImageData(new ImageData(new Uint8ClampedArray(b.buffer, b.byteOffset, b.length), this.w, this.h), 0, 0);
    }
    return { src: this.canvas, w: this.srcW, h: this.srcH, sub: this.region };
  }
  kill() { try { this.p.kill(); } catch { } }
}

// 볼륨 키프레임 → ffmpeg 식 (클립 안 시간 t 기준, 선형 보간)
function volumeExpr(clip, tOff) {
  const l = clip.kfs && clip.kfs.volume, n = (v) => (+v).toFixed(4);
  const T = tOff ? `(t+${n(tOff)})` : 't';
  if (!l || !l.length) return n(clip.volume == null ? 1 : clip.volume);
  let e = n(l[l.length - 1].v);
  for (let i = l.length - 2; i >= 0; i--) { const a = l[i], b = l[i + 1]; e = `if(lt(${T},${n(b.t)}),${n(a.v)}+(${n(b.v - a.v)})*(${T}-${n(a.t)})/${n(Math.max(1e-4, b.t - a.t))},${e})`; }
  return `if(lt(${T},${n(l[0].t)}),${n(l[0].v)},${e})`;
}
// 볼륨 키프레임 → ffmpeg 식 (클립 안 시간 t 기준, 선형 보간). 복합 클립 안이면 바깥 음량도 곱함
function volumeFilter(c) {
  const parts = [volumeExpr(c, 0), ...(c._parents || []).map(p => volumeExpr(p, c.start - p.start))];
  const anyKf = (c.kfs && c.kfs.volume) || (c._parents || []).some(p => p.kfs && p.kfs.volume);
  if (!anyKf) return `volume=${parts.reduce((a, b) => a * +b, 1).toFixed(4)}`;
  return `volume='${parts.join('*')}':eval=frame`;
}
function atempoChain(s) {
  if (Math.abs(s - 1) < 1e-4) return [];
  const out = [];
  while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5; }
  while (s > 2) { out.push('atempo=2'); s /= 2; }
  out.push('atempo=' + s.toFixed(5));
  return out;
}

// 소리 합치기. items = [{ p 파일, f 필터들, start, dur }]. 효과음이 많으면(긴 영상 800개쯤) 소리마다 전체 길이 줄을 만들어 코어 하나로 섞느라 몇 분씩 걸려서,
// 짧은 소리를 시간 순서로 묶어 묶음마다 「그 구간 길이만큼만」 코어 여러 개로 같이 섞고(32비트 실수라 음질 그대로) 마지막에 한 번 합침 (2026-12-23)
async function mixAudio(items, total, tail, outLen, wav, tmpDir, runFn, { min = 60, jobs = 4 } = {}) {
  const one = async (list, t0, len, file, after, codec) => {
    const idx = new Map(), inputs = [], n = list.length + 1;
    const parts = list.map((x, k) => {
      if (!idx.has(x.p)) { idx.set(x.p, inputs.length); inputs.push(x.p); }
      const ms = Math.round(x.start * 1000) - t0;   // 48000Hz 라 1ms = 48표본. ms 로 적으면 ffmpeg 가 소수에서 한 표본씩 깎기도 해서 표본 수(S)로
      return `[${idx.get(x.p)}:a]${[...x.f, 'aformat=sample_rates=48000:channel_layouts=stereo', ...(ms > 0 ? [`adelay=${ms * 48}S|${ms * 48}S`] : [])].join(',')}[a${k}]`;
    });
    // 0초부터 전체 길이의 무음을 늘 첫 소리로 — 원본 중간(in>0)에서 자른 소리를 뒤로 밀면 adelay 가 앞 무음에 시각을 안 붙이고(NOPTS),
    // 그 줄이 amix 첫 입력이면 출력 시각이 통째로 어긋나 소리가 당겨지고 끝이 잘림(친구 제보·재현 2026-12-17)
    parts.unshift(`anullsrc=r=48000:cl=stereo,atrim=end=${len.toFixed(4)}[asil]`);
    const script = parts.join(';\n') + `;\n[asil]${list.map((_, k) => `[a${k}]`).join('')}amix=inputs=${n}:normalize=0:dropout_transition=0,apad,atrim=end=${len.toFixed(4)}${after}[aout]`;
    const sf = file + '.filter.txt'; fs.writeFileSync(sf, script);
    if (process.env.SHORTS_TEST) console.log('AUDIO_SCRIPT ' + script.replace(/\n/g, ' '));
    // ffmpeg 7.1+ 은 -/filter_complex(파일에서 읽기), 옛 판은 -filter_complex_script. 9.0 에서 옛 옵션이 없어져 내보내기 실패(2026-12-16)
    const args = ['-hide_banner', '-loglevel', 'error', '-y', ...inputs.flatMap(p => ['-i', p]), '-/filter_complex', sf, '-map', '[aout]', ...codec, '-ar', '48000', '-ac', '2', file];
    let ra = await runFn(args);
    if (ra.code !== 0 && /Unrecognized option|Option not found/i.test(ra.stderr)) { args[args.indexOf('-/filter_complex')] = '-filter_complex_script'; ra = await runFn(args); }   // 옛 ffmpeg
    return ra;
  };
  const short = items.filter(x => x.dur <= 30).sort((a, b) => a.start - b.start);
  if (short.length > min) {
    const size = 40, groups = [], made = [];
    for (let i = 0; i < short.length; i += size) groups.push(short.slice(i, i + size));
    let next = 0, bad = null;
    await Promise.all(Array.from({ length: Math.min(jobs, groups.length) }, async () => {
      while (next < groups.length && !bad) {
        const k = next++, g = groups[k], t0 = Math.max(0, Math.round(g[0].start * 1000)), end = Math.min(total, Math.max(...g.map(x => x.start + x.dur)) + 0.05);
        const file = path.join(tmpDir, `part${k}.wav`), len = Math.max(0.05, end - t0 / 1000), ra = await one(g, t0, len, file, '', ['-c:a', 'pcm_f32le']);
        if (ra.code !== 0) { bad = bad || ra; return; }
        made[k] = { p: file, f: [], start: t0 / 1000, dur: len };
      }
    }));
    if (bad) return bad;
    items = [...items.filter(x => x.dur > 30), ...made];
  }
  return one(items, 0, total, wav, tail, ['-c:a', 'pcm_f32le', '-t', outLen.toFixed(4)]);   // 실수로 둬야 0dB 를 넘은 소리가 잘리지 않고 다음 단계에서 줄어듦
}

// ── 그래픽카드로 빠르게 뽑기: 그린 화면을 메모리로 꺼내지 않고 그래픽카드가 바로 H.264 로 만듦 (WebCodecs)
const avcCodec = (W, H, F) => { const px = W * H * F; return 'avc1.6400' + (px <= 1920 * 1088 * 30.01 ? '28' : px <= 1920 * 1088 * 60.01 ? '2a' : px <= 3840 * 2176 * 30.01 ? '33' : '34'); };
async function gpuConfig(W, H, F, crf) {
  if (typeof VideoEncoder === 'undefined' || process.env.SSP_NO_GPU) return null;
  const base = { codec: avcCodec(W, H, F), width: W, height: H, framerate: F, hardwareAcceleration: 'prefer-hardware', avc: { format: 'annexb' }, latencyMode: 'quality' };
  const rate = Math.round(14e6 * Math.pow(W * H * F / (1920 * 1080 * 30), 0.8) * Math.pow(2, (18 - crf) / 6));   // 화질 값을 못 받는 그래픽카드는 용량으로 맞춤
  for (const c of [{ ...base, bitrateMode: 'quantizer' }, { ...base, bitrateMode: 'variable', bitrate: rate }]) { try { if ((await VideoEncoder.isConfigSupported(c)).supported) return { cfg: c, q: c.bitrateMode === 'quantizer' ? crf + 2 : 0 }; } catch { } }
  return null;
}
class GpuEncoder {
  constructor(g, F, write) {
    this.g = g; this.F = F; this.n = 0; this.out = 0; this.err = null; this.lastTs = -1;
    this.enc = new VideoEncoder({
      output: (ch) => {
        if (ch.timestamp <= this.lastTs) this.err = this.err || new Error('장 차례가 뒤바뀜');   // 앞뒤로 섞어 내보내는 압축기(B프레임)는 시각이 없는 흐름으로 못 넘김
        this.lastTs = ch.timestamp; this.out++; const b = Buffer.allocUnsafe(ch.byteLength); ch.copyTo(b); write(b);
      },
      error: (e) => { this.err = this.err || e; this.wake && this.wake(); }
    });
    this.enc.configure(g.cfg);
  }
  async add(cv) {
    if (this.err) throw this.err;
    const vf = new VideoFrame(cv, { timestamp: Math.round(this.n * 1e6 / this.F), duration: Math.round(1e6 / this.F), alpha: 'discard' });
    try { this.enc.encode(vf, { keyFrame: this.n % Math.round(this.F * 5) === 0, ...(this.g.q ? { avc: { quantizer: this.g.q } } : {}) }); } finally { vf.close(); }
    this.n++;
    while (this.enc.encodeQueueSize > 6 && !this.err) await new Promise(r => { this.wake = r; this.enc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 200); });
    if (this.err) throw this.err;
  }
  async end() { if (this.err) throw this.err; await this.enc.flush(); if (this.err) throw this.err; if (this.out !== this.n) throw new Error(`장수가 다름 ${this.out}/${this.n}`); }
  close() { try { if (this.enc.state !== 'closed') this.enc.close(); } catch { } }
}
// 이 컴퓨터에서 정말 제대로 나오는지: 알고 있는 색 그림을 짧게 뽑아 도로 풀어 보고, 장수 · 차례 · 색이 맞을 때만 씀 (크기마다 한 번)
const gpuOkCache = new Map();
async function gpuReady(W, H, F, crf = 18) {
  const g = await gpuConfig(W, H, F, crf); if (!g) return null;
  const key = [W, H, Math.round(F), g.cfg.bitrateMode].join();
  if (!gpuOkCache.has(key)) gpuOkCache.set(key, (async () => {
    const N = 24, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d'), parts = [];
    const col = (i) => [40 + (i * 37) % 180, 40 + (i * 71) % 180, 40 + (i * 113) % 180], e = new GpuEncoder(g, F, b => parts.push(b));
    const tmp = path.join(os.tmpdir(), `ssp-gpu-${process.pid}-${W}x${H}.h264`);
    try {
      const go = (async () => { for (let i = 0; i < N; i++) { x.fillStyle = `rgb(${col(i)})`; x.fillRect(0, 0, W, H); await e.add(cv); } await e.end(); })();
      await Promise.race([go, new Promise((_, no) => setTimeout(() => no(new Error('응답이 없음')), 15000))]);
      fs.writeFileSync(tmp, Buffer.concat(parts));
      const px = await new Promise((res, no) => { const o = []; const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', tmp, '-vf', 'scale=16:16:flags=area:in_color_matrix=bt709:in_range=tv,format=rgb24', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true }); p.stdout.on('data', d => o.push(d)); p.on('error', no); p.on('close', () => res(Buffer.concat(o))); });
      if (px.length !== N * 768) throw new Error('장수가 다름');
      for (let i = 0; i < N; i++) if (col(i).some((v, k) => Math.abs(px[i * 768 + 408 + k] - v) > 8)) throw new Error('색이나 차례가 다름');
      return true;
    } catch (err) { console.log('[export] 그래픽카드 빠른 방식 못 씀: ' + (err.message || err)); return false; }
    finally { e.close(); try { fs.unlinkSync(tmp); } catch { } }
  })());
  return await gpuOkCache.get(key) ? g : null;
}
// 내보내기: 켜져 있고 되면 빠른 방식, 아니면(또는 뽑다가 문제가 생기면) 기존 방식. opt.used 에 실제로 쓴 방식을 적음
async function exportVideo(out, opt, setP) {
  const W = Math.round(project.width * opt.scale / 2) * 2, H = Math.round(project.height * opt.scale / 2) * 2, F = rateNum(String(opt.fps || 30));
  opt.used = 'classic'; opt.fellBack = '';
  if (opt.fast !== false && opt.encoder !== 'cpu') {
    setP(0.005, '그래픽카드 확인하는 중…');
    let g = null; try { g = await gpuReady(W, H, F, opt.crf); } catch { }
    if (g) {
      try { const r = await exportOnce(out, { ...opt, gpu: g }, setP); if (r === 'ok') opt.used = 'gpu'; return r; }
      catch (e) { opt.fellBack = String(e.message || e); console.log('[export] 빠른 방식 실패 → 기존 방식으로 다시: ' + opt.fellBack); setP(0.005, '빠른 방식이 안 돼서 기존 방식으로 다시 뽑아요…'); }
    }
  }
  return exportOnce(out, opt, setP);
}
async function exportOnce(out, opt, setP) {
  exitAllCompounds();
  const W = Math.round(project.width * opt.scale / 2) * 2, H = Math.round(project.height * opt.scale / 2) * 2;
  const RATE = String(opt.fps || 30), F = rateNum(RATE);   // RATE = ffmpeg에 줄 정확한 값(예: 24000/1001), F = 계산용 숫자
  const total = R.projectDuration(project);
  const SP = clamp(+opt.speed || 1, 0.25, 4), outTotal = total / SP;   // 배속해서 내보내기: 화면은 SP배 간격으로 뽑고, 소리는 음 높이 그대로 빠르게
  const nFrames = Math.max(1, Math.round(outTotal * F));
  let cancelled = false; const procs = new Set();
  // 취소하면 기다리던 것(인코더가 더 받을 준비, 원본 장면 읽기)도 바로 풀어 줌 — 안 그러면 꺼진 ffmpeg 를 영영 기다려 앱이 멈춤 (2026-12-18)
  let cancelRes; const cancelP = new Promise(r => { cancelRes = r; });
  exportCancel = () => { cancelled = true; cancelRes(); for (const p of procs) try { p.kill(); } catch { } };
  await ensureAllFonts(); await R.loadStickers();
  // 이미지 미리 불러오기
  for (const c of R.leafClips(project)) if (c.type === 'image') { const m = mediaById(c.mediaId); if (m) await loadImage(resolveMediaPath(m)); }

  // 1) 소리 합치기 → 임시 wav
  setP(0.01, '소리 합치는 중…');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shorts-'));
  const wav = path.join(tmpDir, 'mix.wav');
  const items = [];
  for (const c of R.leafClips(project)) {
    const tr = trackById(c.track) || {};
    if (c.muted || c.noAudio || tr.muted || c._muted) continue;
    if (c.type !== 'audio' && c.type !== 'video') continue;
    const m = mediaById(c.mediaId); if (!m || !m.hasAudio) continue;
    const p = resolveMediaPath(m); if (!fs.existsSync(p)) continue;
    const sp = c.speed || 1, srcLen = c.dur * sp;
    const f = [`atrim=start=${c.in.toFixed(4)}:end=${(c.in + srcLen).toFixed(4)}`, 'asetpts=PTS-STARTPTS', ...atempoChain(sp), volumeFilter(c)];
    if ((tr.volume ?? 1) !== 1) f.push(`volume=${(+tr.volume).toFixed(3)}`);   // 줄 볼륨
    if (c.fadeIn) f.push(`afade=t=in:st=0:d=${c.fadeIn}`);
    if (c.fadeOut) f.push(`afade=t=out:st=${Math.max(0, c.dur - c.fadeOut).toFixed(3)}:d=${c.fadeOut}`);
    items.push({ p, f, start: c.start, dur: c.dur });
  }
  const onProc = { onProc: p => procs.add(p) };
  const ra = items.length ? await mixAudio(items, total, atempoChain(SP).map(x => ',' + x).join(''), outTotal, wav, tmpDir, a => cancelled ? { code: 1, stderr: '' } : run(a, onProc), { jobs: Math.max(2, Math.min(6, (os.cpus().length || 4) >> 1)) })
    : await run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo`, '-t', outTotal.toFixed(4), wav], onProc);
  const rmTmp = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { } };
  if (cancelled) { rmTmp(); return 'cancel'; }
  if (ra.code !== 0) { rmTmp(); throw new Error('소리 합치기 실패: ' + ra.stderr.slice(-300)); }
  // 1-2) 유튜브 음량 기준에 맞추기: 통합 음량 −14 LUFS · 최고 −1 dBTP (두 번: 재고 → 맞추기)
  let audioFile = wav;
  if (opt.loudness !== false && items.length) {
    setP(0.02, '소리 크기를 유튜브 기준(−14 LUFS)에 맞추는 중…');
    const target = 'I=-14:TP=-1:LRA=11';
    const m1 = await run(['-hide_banner', '-nostats', '-i', wav, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], { onProc: p => procs.add(p) });
    const js = (m1.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/) || [])[0];
    let meas = null; try { meas = JSON.parse(js); } catch { }
    if (meas && isFinite(+meas.input_i) && +meas.input_i > -70) {
      const norm = path.join(tmpDir, 'norm.wav'), down = +meas.input_i > -2 ? -14 - meas.input_i : 0, lv = (v) => (+v + down).toFixed(2);   // loudnorm 은 0 LUFS 를 넘는 값을 안 받아서 미리 줄여 둠
      const r2 = await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-af',
        `volume=${down.toFixed(2)}dB,loudnorm=${target}:measured_I=${lv(meas.input_i)}:measured_TP=${lv(meas.input_tp)}:measured_LRA=${meas.input_lra}:measured_thresh=${lv(meas.input_thresh)}:offset=${meas.target_offset}:linear=true:print_format=summary,aresample=48000`,
        '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', norm], { onProc: p => procs.add(p) });
      if (cancelled) { rmTmp(); return 'cancel'; }
      if (r2.code === 0 && fs.existsSync(norm)) audioFile = norm;
      if (process.env.SHORTS_TEST) console.log('LOUDNESS before ' + meas.input_i + ' LUFS, TP ' + meas.input_tp);
    }
  }
  if (audioFile === wav && items.length) {   // 음량 맞추기를 안 했으면 넘치는 순간만 줄임 (안 넘치면 그대로)
    const lim = path.join(tmpDir, 'lim.wav');
    const r3 = await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-af', 'alimiter=limit=0.98:attack=5:release=50:level=0:latency=1', '-c:a', 'pcm_s16le', lim], { onProc: p => procs.add(p) });
    if (cancelled) { rmTmp(); return 'cancel'; }
    if (r3.code === 0 && fs.existsSync(lim)) audioFile = lim;
  }

  // 2) 화면 그리기 → ffmpeg 로 바로 인코딩
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const gpu = opt.gpu || null;
  const ctx = cv.getContext('2d', { willReadFrequently: !gpu });
  let ctxLost = false; if (gpu) cv.addEventListener('contextlost', () => { ctxLost = true; });
  const matrix = {};
  for (const c of R.leafClips(project)) { const m = c.type === 'video' && mediaById(c.mediaId); if (m && matrix[m.id] == null && fs.existsSync(resolveMediaPath(m))) matrix[m.id] = await guessMatrix(resolveMediaPath(m)); }
  const useHw = opt.encoder === 'auto' ? (await hwEncoder()) : (opt.encoder === 'cpu' ? null : opt.encoder);
  const vcodec = useHw === 'h264_nvenc' ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String(opt.crf + 1), '-b:v', '0', '-spatial-aq', '1']
    : useHw === 'h264_qsv' ? ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(opt.crf + 2)]
    : useHw === 'h264_amf' ? ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', String(opt.crf), '-qp_p', String(opt.crf + 2)]
    : useHw === 'h264_videotoolbox' ? ['-c:v', 'h264_videotoolbox', '-q:v', String(Math.max(1, Math.min(100, Math.round(100 - opt.crf * 1.6)))), '-allow_sw', '0']   // 맥 하드웨어 인코더 (crf 18 → q 71)
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(opt.crf)];
  if (process.env.SHORTS_TEST) console.log('ENCODER ' + (useHw || 'libx264'));
  const enc = gpu ? spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'h264', '-r', RATE, '-i', 'pipe:0', '-i', audioFile, '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
    '-bsf:v', 'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1', '-c:a', 'aac', '-b:a', '384k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out], { windowsHide: true })
    : spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', RATE, '-i', 'pipe:0', '-i', audioFile,
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709', ...vcodec, '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', RATE,
    '-c:a', 'aac', '-b:a', '384k', '-ar', '48000', '-ac', '2', '-shortest', '-movflags', '+faststart', out], { windowsHide: true });
  procs.add(enc);
  let encErr = ''; enc.stderr.on('data', d => encErr += d);
  let encClosed = false;
  const encDone = new Promise(res => enc.on('close', (c) => { encClosed = true; res(c); }));
  enc.stdin.on('error', () => { });
  const decoders = new Map(), nvOf = {};
  if (gpu) for (const c of R.leafClips(project)) { const m = c.type === 'video' && mediaById(c.mediaId); if (m && nvOf[m.id] == null && fs.existsSync(resolveMediaPath(m))) { const i = await srcInfo(resolveMediaPath(m)); nvOf[m.id] = i.alpha ? '' : i.matrix; } }   // 배경이 투명한 원본만 RGBA로
  const ge = gpu ? new GpuEncoder(gpu, F, b => enc.stdin.write(b)) : null;
  const t0 = performance.now();
  try {
    const prof = opt.profile || {}; Object.assign(prof, { decode: 0, render: 0, read: 0, write: 0, frames: 0 });
    const pnow = () => performance.now();
    for (let n = 0; n < nFrames; n++) {
      if (cancelled || encClosed) break;   // 인코더가 먼저 죽으면(디스크 꽉 참 등) 더 그리지 않고 아래에서 오류로
      const t = n / F * SP;
      let q0 = pnow();
      // 필요한 디코더 열고 끝난 것 닫기
      const sources = new Map();
      for (const c of R.leafClips(project)) {
        if (c.type !== 'video') continue;
        const tr = trackById(c.track); if ((tr && tr.hidden) || c._hidden) continue;
        if (t >= c.start - (c._pre || 0) - 1e-3 && t < clipEnd(c) + (c._post || 0) - 1e-3) {   // 겹치는 전환 동안은 앞 컷의 마지막·뒤 컷의 첫 장면을 잡아 둠
          let d = decoders.get(c.id);
          const m = mediaById(c.mediaId);
          if (!d && m && m.w && fs.existsSync(resolveMediaPath(m))) { d = new ClipDecoder(c, m, F, visibleRegion(c, m, project.width, project.height), opt.scale, matrix[m.id], nvOf[m.id]); decoders.set(c.id, d); procs.add(d.p); }
          if (d) sources.set(c.id, await Promise.race([d.frameAt(c._post && t >= clipEnd(c) - 1e-3 ? c.dur - frame() : t - c.start), cancelP.then(() => null)]));
        } else if (decoders.has(c.id) && t >= clipEnd(c) + (c._post || 0) - 1e-3) { decoders.get(c.id).kill(); decoders.delete(c.id); }
        else if (!decoders.has(c.id) && c.start > t && c.start - t < PREFETCH_SEC) {   // 곧 시작할 컷은 미리 열어 앞부분을 읽어 둠
          const m = mediaById(c.mediaId);
          if (m && m.w && fs.existsSync(resolveMediaPath(m))) { const d = new ClipDecoder(c, m, F, visibleRegion(c, m, project.width, project.height), opt.scale, matrix[m.id], nvOf[m.id]); decoders.set(c.id, d); procs.add(d.p); }
        }
      }
      let q1 = pnow(); prof.decode += q1 - q0;
      R.renderFrame(ctx, project, t, (c) => {
        if (c.type === 'video') return sources.get(c.id) || null;
        const m = mediaById(c.mediaId); if (!m) return null;
        const im = imageNow(resolveMediaPath(m)); return im ? { src: im, w: im.naturalWidth, h: im.naturalHeight } : null;
      }, { scale: opt.scale });
      let q2 = pnow(); prof.render += q2 - q1;
      if (ge) {
        if (ctxLost) throw new Error('그래픽카드가 화면을 놓침');
        if (+process.env.SSP_GPU_FAIL_AT === n && n) throw new Error('시험으로 일부러 멈춤');
        await ge.add(cv);
        if (enc.stdin.writableLength > 64e6) await Promise.race([new Promise(r => enc.stdin.once('drain', r)), encDone, cancelP]);
        prof.write += pnow() - q2; prof.frames++;
      } else {
      const data = ctx.getImageData(0, 0, W, H).data;
      let q3 = pnow(); prof.read += q3 - q2;
      if (cancelled) break;
      if (!enc.stdin.write(Buffer.from(data.buffer, data.byteOffset, data.length))) await Promise.race([new Promise(r => enc.stdin.once('drain', r)), encDone, cancelP]);
      prof.write += pnow() - q3; prof.frames++;
      }
      if (n % 5 === 0) {
        const el = (performance.now() - t0) / 1000, rate = (n + 1) / el, left = (nFrames - n) / rate;
        setP(0.03 + 0.95 * n / nFrames, `화면 만드는 중 ${n + 1}/${nFrames} · 남은 시간 약 ${Math.ceil(left)}초`);
        await new Promise(r => setTimeout(r, 0));
      }
    }
    if (ge && !cancelled && !encClosed) await ge.end();
  } catch (e) {
    if (ge) { try { enc.kill(); } catch { } await encDone; }
    throw e;
  } finally {
    if (ge) ge.close();
    for (const d of decoders.values()) d.kill();
    enc.stdin.end();
  }
  const code = await Promise.race([encDone, cancelP.then(() => new Promise(r => setTimeout(r, 3000))).then(() => { try { enc.kill('SIGKILL'); } catch { } return -1; })]);   // 취소 뒤 3초 안에 안 닫히면 강제로
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
  if (cancelled) { try { fs.unlinkSync(out); } catch { } return 'cancel'; }
  if (code !== 0) throw new Error('인코딩 실패: ' + encErr.slice(-300));
  return 'ok';
}

// ───────────────────────── 버튼 / 단축키 ─────────────────────────
$('#btnImport').onclick = async () => importFiles(await ipcRenderer.invoke('open-files', { properties: ['openFile', 'multiSelections'], filters: [{ name: '영상·음성·이미지', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }, { name: '모든 파일', extensions: ['*'] }] }));
$('#btnNew').onclick = async () => { await confirmDiscard(); newProjectFromHome(); };
$('#btnHome').onclick = goHome; $('#btnHome2').onclick = goHome;
$('#btnRename').onclick = async () => { const n = await prompt2('프로젝트 이름', root.name); if (n) { root.name = n; setDirty(); fileByName(); } };
$('#homeCreate').onclick = newProjectFromHome;
$('#homeAll').onclick = () => { homeFolder = null; homeReq = false; renderHome(); };
$('#homeReq').onclick = () => { homeReq = !homeReq; homeFolder = null; renderHome(); };
$('#homeNewFolder').onclick = () => newFolder(null);   // 왼쪽 「새 폴더」 = 맨 위. 폴더 안에 만들 땐 폴더 오른쪽 클릭 또는 폴더 안의 「새 폴더」 카드
dropTarget($('#homeAll'), null);
$('#homeOpen').onclick = () => openProject();
$('#homeCapcut').onclick = showCapcutPicker;
$('#homeSearch').addEventListener('input', renderHome);
$('#homeSearch').addEventListener('keydown', (e) => e.stopPropagation());
window.addEventListener('mousedown', (e) => { if (!e.target.closest('#projMenu')) $('#projMenu').classList.add('hidden'); });
$('#btnOpen').onclick = () => openProject();
$('#btnSave').onclick = () => saveProject();
$('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
$('#btnPlay').onclick = () => player.toggle();
// 재생 배속 (미리보기에만, 내보내기와 무관)
function setPlayRate(r) {
  if (player.playing) { player.t0 = performance.now(); player.time0 = time; }
  player.rate = r;
  if (player.playing && newPlayerOn()) VA.play(time, r);
  const b = $('#btnRate'); b.textContent = (r === 1 ? '1' : String(r)) + '×'; b.classList.toggle('on', r !== 1);
  player.sync(true);
}
$('#btnRate').onclick = () => {
  const r = $('#btnRate').getBoundingClientRect();
  const items = [0.25, 0.5, 0.75, 1, 1.1, 1.25, 1.5, 2].map(v => [(v === player.rate ? '✓ ' : '') + v + '×', '', true, () => setPlayRate(v)]);
  popMenu(items, r.left, r.top - 4);
  const m = $('#clipMenu'); m.style.top = Math.max(6, r.top - m.getBoundingClientRect().height - 4) + 'px';
};
$('#btnBack').onclick = () => seek(time - frame());
$('#btnFwd').onclick = () => seek(time + frame());
$('#tCompound').onclick = makeCompound; $('#tScene').onclick = () => sceneSplit(); $('#scopeBack').onclick = exitCompound;
$('#tSplit').onclick = splitAt; $('#tMerge').onclick = mergeClips; $('#tDelete').onclick = deleteSel;
$('#tDetach').onclick = () => { const cs = selClips(); if (cs.length && !cs.some(c => c.type === 'video' && !c.noAudio) && canReattach(cs)) reattachAudio(); else detachAudio(false); }; $('#tSlowAudio').onclick = () => detachAudio(true);
$('#tFit').onclick = () => fitSel('cover'); $('#tKey').onclick = () => toggleKeyframe(); $('#tMatch').onclick = matchLength;
$('#tAddTrack').onclick = () => { const b = snapshot(); project.tracks.unshift({ id: 'tr' + uid(), name: '트랙 ' + (project.tracks.length + 1), fresh: true }); commit(b); renderTimeline(); };
function showLeftTab(tab) {
  // 효과음·BGM 탭 = tab-media 안의 보관함 화면을 옆 메뉴 없이 보여 줌. 거기서 나가면 미디어 탭은 미디어 목록부터 (2026-12-27 사용자)
  const lib = tab.startsWith('lib-'), wasLib = !!document.querySelector('.tabs .on[data-tab^="lib-"]');
  if (lib || wasLib) showMediaView(lib ? tab : 'media');
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === tab));
  document.querySelectorAll('.tab-body').forEach(x => x.classList.toggle('hidden', x.id !== 'tab-' + (lib ? 'media' : tab)));
  document.querySelectorAll('.subnav').forEach(x => x.classList.toggle('hidden', x.id !== 'subnav-' + tab));
  if (tab === 'memo') { const mp = $('#memoPane'); if (mp && mp._scBack) mp._scBack(); }   // 다른 탭에 있는 동안 다시 그려졌어도 보던 자리로
  refreshTransPane(true); transBadges();   // 전환 탭을 열고 닫으면 타임라인의 「들어갈 자리」 표시도 같이
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showLeftTab(b.dataset.tab));
$('#tab-memo').addEventListener('click', (e) => {   // 메모 탭 빈 곳을 누르면 고른 메모가 풀림 (글 쓰는 중엔 그대로) — 2026-12-21 사용자
  if (!memoSel || memoEdit || e.target.closest('.memo-n, button, textarea, a, input, .memo-seg, .memo-split')) return;
  memoSel = null; markPins(); renderMemoPane();
});
$('#tab-memo').addEventListener('wheel', (e) => {   // 메모 탭 안 Ctrl+휠 = 글씨 크게·작게 (크롬처럼)
  if (!e.ctrlKey) return; e.preventDefault(); e.stopPropagation();
  const part = e.target.closest && e.target.closest('.memo-top') ? 'top' : 'bot';   // 마우스가 있는 칸만
  const z = memoZ(part), i = MEMO_Z.findIndex(v => Math.abs(v - z) < 1e-3), ni = clamp((i < 0 ? 2 : i) + (e.deltaY < 0 ? 1 : -1), 0, MEMO_Z.length - 1);
  localStorage.setItem(part === 'top' ? 'memoZoomTop' : 'memoZoomBot', String(MEMO_Z[ni])); renderMemoPane();
}, { passive: false });
function showMediaView(v) {
  document.querySelectorAll('[data-view]').forEach(x => x.classList.toggle('on', x.dataset.view === v));
  document.querySelectorAll('#tab-media .view').forEach(x => x.classList.toggle('hidden', x.id !== 'view-' + v));
}
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => showMediaView(b.dataset.view));
$('#presetSearch').addEventListener('input', renderTemplates);
// 자막 프리셋 · 사전 설정 · 효과 카드: 눌러서가 아니라 타임라인에 끌어 놓아서 넣음 (놓은 시각에)
// 줄 위 빈 곳에 놓아도 되게 타임라인 전체(#tlScroll)에서 받음 (2026-12-19)
$('#tlScroll').addEventListener('dragover', (e) => {
  if (e.dataTransfer.types.includes('text/addfn')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (dragCur >= 0) showDropPh(e); }
  else if (e.dataTransfer.types.includes('text/media') && dragMediaItem) { e.preventDefault(); showDropPh(e); }   // 미디어도 놓일 자리를 흐리게 (2026-12-19)
}, true);
$('#tlScroll').addEventListener('drop', (e) => {   // 미디어를 줄 위 빈 곳에 놓아도 들어가게 (줄 위에 놓은 건 줄의 drop이 처리)
  if (!e.dataTransfer.types.includes('text/media') || e.target.closest('.trow')) { hideDropPh(); return; }
  const id = e.dataTransfer.getData('text/media'), m = mediaById(id) || libDragMedia(id); hideDropPh(); if (!m || homeOpen) return;
  e.preventDefault();
  const inf = mediaDragInfo(m).info, t = snapDropT(dropT(e), inf); hideDropPh();
  if (dragMediaList.length > 1) { addMediaMany(dragMediaList, null, t); return; }
  placeMedia(m, dropTrackFor(inf.kind, null, ...inf.span(t)), t);
});
$('#tlScroll').addEventListener('drop', (e) => {
  const raw = e.dataTransfer.getData('text/addfn'); if (raw === '') return;
  e.preventDefault(); e.stopPropagation();
  const it = DRAG_ADD[+raw]; if (!it || homeOpen) { hideDropPh(); return; }
  const tc = fxDropClip(it, e);   // 효과를 영상 클립 위에 놓으면 그 클립에만 (2026-12-20 사용자)
  if (tc) {
    hideDropPh(); const b = snapshot(); addClipFx(tc, it.info.fx);
    selection = [tc.id]; inspTab[tc.type] = 'video'; segSel[tc.type] = FX_SEG;
    commit(b); renderTimeline(); renderInspector(); requestDraw(); toast(`「${(R.EFFECTS[it.info.fx] || {}).name || it.info.fx}」을 이 클립에만 걸었어요`); return;
  }
  const t = snapDropT(dropT(e), it.info); hideDropPh();
  const tid = it.info ? dropTrackFor(it.info.kind, e.target.closest('.trow'), ...it.info.span(t)) : null;
  it.fn(t, tid);
}, true);
$('#tlScroll').addEventListener('dragleave', (e) => { if (!tlScroll.contains(e.relatedTarget)) hideDropPh(); });
$('#presetSearch').addEventListener('keydown', (e) => e.stopPropagation());
// 메뉴
const menuPop = $('#menuPop'), trackMenu = $('#trackMenu');

$('#btnMenu').onclick = (e) => { e.stopPropagation(); menuPop.classList.toggle('hidden'); };
// 맥: 위 막대(홈·메뉴·제목·내보내기) 없앰 — 그만큼 화면을 넓게 (2026-12-19 사용자). 메뉴는 맥 메뉴바 「파일」로, 내보내기는 오른쪽 칸 위로, 제목은 플레이어 머리줄에
let setTlH = () => {};
const CENTER_MIN = 560;   // 맥 가운데(플레이어) 칸 최소 너비 — style.css 의 minmax(560px,…) 와 같게
// 맥처럼 화면 배치(ㄷ 모양 재생 줄·타임라인, 틈 5px) — 윈도우도 같이 (2026-12-20 사용자). 위 메뉴 줄 숨기기·내보내기 버튼 옮기기만 맥 전용
document.documentElement.classList.add('lay');
document.documentElement.classList.add('notop');   // 위 메뉴 줄 없음 — 맥·윈도우 모두 (2026-12-20 사용자)
$('#right').prepend($('#btnExport'));   // 내보내기는 오른쪽 칸 위
if (IS_MAC) $('#winbar').append($('#btnExport'));   // 맥은 맨 위 제목 줄로 (2026-12-30 사용자)
if (IS_MAC) document.documentElement.classList.add('mac');   // 윈도우도 홈·메뉴 버튼·프로젝트 이름 없이 (2026-12-20 사용자)
{
  // 플레이어 칸이 타임라인 도구 줄 가운데 자리까지 내려옴 (style.css #center margin-bottom), 그만큼 미리보기 크게 (2026-12-19 사용자 그림, 2026-12-21 재생 줄 없앰)
  let fitTransport = () => {
    const c = $('#center').getBoundingClientRect(), t = $('#tlTools').getBoundingClientRect(), tl = $('#timeline').getBoundingClientRect();
    if (!t.height) return;
    // 타임라인 칸 = ㄷ 모양: 재생 줄 자리(+틈 5px)만큼 위에서 파냄, 모서리 6px 둥글게 (2026-12-19 사용자)
    const W = tl.width, H = tl.height, r = 6, g = 5, a = c.left - g - tl.left, b = c.right + g - tl.left, d = t.bottom + g - tl.top;
    $('#timeline').style.clipPath = `path('M ${r} 0 H ${a - r} Q ${a} 0 ${a} ${r} V ${d - r} Q ${a} ${d} ${a + r} ${d} H ${b - r} Q ${b} ${d} ${b} ${d - r} V ${r} Q ${b} 0 ${b + r} 0 H ${W - r} Q ${W} 0 ${W} ${r} V ${H - r} Q ${W} ${H} ${W - r} ${H} H ${r} Q 0 ${H} 0 ${H - r} V ${r} Q 0 0 ${r} 0 Z')`;
  };
  // 위아래 크기 조절 선(청록)도 ㄷ 모양 따라가게: 틈 가운데로 그린 선, 조절 선에 마우스 올리거나 끌 때만 보임 (2026-12-19 사용자)
  const notch = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); notch.id = 'notchLine';
  notch.innerHTML = '<path fill="none" stroke="#2d6f74" stroke-width="4" stroke-linejoin="round"/>';
  $('#hsplit').after(notch);
  const drawNotch = () => {
    const c = $('#center').getBoundingClientRect(), t = $('#tlTools').getBoundingClientRect(), h = $('#hsplit').getBoundingClientRect();
    if (!t.height) return;
    const y = h.top + h.height / 2, a = c.left - 2.5, b = c.right + 2.5, d = t.bottom + 2.5, r = 5;
    notch.setAttribute('viewBox', `0 0 ${innerWidth} ${innerHeight}`);
    notch.firstChild.setAttribute('d', `M ${h.left} ${y} H ${a - r} Q ${a} ${y} ${a} ${y + r} V ${d - r} Q ${a} ${d} ${a + r} ${d} H ${b - r} Q ${b} ${d} ${b} ${d - r} V ${y + r} Q ${b} ${y} ${b + r} ${y} H ${h.right}`);
  };
  // ㄷ 부분(재생 줄 양옆·밑 틈)도 잡아서 높이 조절 — 잡은 곳과 가로 선 사이 거리만큼 보정 (2026-12-19 사용자)
  const grabs = ['l', 'r', 'b'].map(k => { const g = document.createElement('div'); g.className = 'notch-grab ' + k; document.body.appendChild(g); return g; });
  const hs = $('#hsplit');
  for (const g of grabs) {
    g.onmouseenter = () => hs.classList.add('hov'); g.onmouseleave = () => hs.classList.remove('hov');
    g.addEventListener('mousedown', (e) => {
      e.preventDefault(); const h = hs.getBoundingClientRect(), dy = e.clientY - (h.top + h.height / 2); hs.classList.add('drag');
      const mm = (ev) => { setTlH(ev.clientY - dy); requestDraw(); };
      const mu = () => { hs.classList.remove('drag'); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    });
  }
  const placeGrabs = () => {
    const c = $('#center').getBoundingClientRect(), t = $('#tlTools').getBoundingClientRect(), h = hs.getBoundingClientRect();
    const box = (g, x, y, w, ht) => Object.assign(g.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: ht + 'px' });
    box(grabs[0], c.left - 5, h.bottom, 5, t.bottom + 5 - h.bottom); box(grabs[1], c.right, h.bottom, 5, t.bottom + 5 - h.bottom); box(grabs[2], c.left - 5, t.bottom, c.width + 10, 5);
  };
  const fit0 = fitTransport; fitTransport = () => { fit0(); drawNotch(); placeGrabs(); };
  window.addEventListener('resize', fitTransport);
  new ResizeObserver(fitTransport).observe($('#center')); new ResizeObserver(fitTransport).observe($('#timeline'));
  ipcRenderer.on('menu-cmd', (_e, id) => {
    if (id === 'copyProjName') {   // 창 제목의 프로젝트 이름 복사 (맥 제목 표시줄은 글자를 고를 수 없어서, 2026-12-19 사용자)
      if (homeOpen || !root) { toast('열린 프로젝트가 없어요'); return; }
      ipcRenderer.send('clip-write', root.name); toast(`「${root.name}」 복사했어요`, 1500); return;
    }
    const b = document.getElementById(id); if (b) b.click();
  });
}
menuPop.addEventListener('click', () => menuPop.classList.add('hidden'));
$('#btnSaveAs').onclick = () => saveProject(true);
$('#btnSaveNew').onclick = () => saveAsNewProject();
$('#btnToCapcut').onclick = () => exportToCapcut();
$('#btnDevtools').onclick = () => ipcRenderer.send('toggle-devtools');
window.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#menuPop') && !e.target.closest('#btnMenu')) menuPop.classList.add('hidden');
  if (!e.target.closest('#trackMenu')) trackMenu.classList.add('hidden');
  if (!e.target.closest('#trackVol')) { const p = $('#trackVol'); if (p) p.remove(); }
});
// 줄 볼륨: 그 줄의 소리 전부에 곱함 (0~200%). 음소거는 따로 — 볼륨을 기억한 채 끄고 켬
function openTrackVol(tr, anchor) {
  const old = $('#trackVol'); if (old) old.remove();
  const pop = document.createElement('div'); pop.id = 'trackVol';
  const pct = () => Math.round((tr.volume ?? 1) * 100);
  pop.innerHTML = `<div class="tv-h"><span>${escapeHtml(tr.name)} · 줄 볼륨</span><b>${pct()}%</b></div>
    <input type="range" min="0" max="200" step="1" value="${pct()}">
    <div class="tv-b"><button data-v="mute">${tr.muted ? '소리 켜기' : '음소거'}</button><button data-v="reset">100%로</button></div>`;
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.min(r.right + 6, innerWidth - 230) + 'px';
  pop.style.top = Math.max(6, Math.min(r.top - 8, innerHeight - pop.offsetHeight - 6)) + 'px';
  const rg = pop.querySelector('input'), lb = pop.querySelector('b');
  let before = null;
  const set = (v) => { if (!before) before = snapshot(); if (v === 100) delete tr.volume; else tr.volume = v / 100; lb.textContent = v + '%'; rg.value = v; requestDraw(); };
  const done = () => { if (before) { commit(before); before = null; renderTimeline(); } };
  rg.addEventListener('keydown', (e) => e.stopPropagation());
  rg.oninput = () => set(+rg.value);
  rg.onchange = done;
  pop.querySelector('[data-v="reset"]').onclick = () => { set(100); done(); };
  pop.querySelector('[data-v="mute"]').onclick = (e) => { const s = snapshot(); tr.muted = !tr.muted; commit(s); e.target.textContent = tr.muted ? '소리 켜기' : '음소거'; renderTimeline(); requestDraw(); };
}
function openTrackMenu(tr, anchor) {
  const r = anchor.getBoundingClientRect();
  trackMenu.innerHTML = `<button data-m="rename">이름 바꾸기</button>${trackKind(tr) !== 'text' ? '<button data-m="vol">줄 볼륨…</button>' : ''}${tr.main ? '' : '<button data-m="del">트랙 지우기</button>'}`;
  trackMenu.style.left = r.right + 4 + 'px'; trackMenu.style.top = Math.min(r.top, innerHeight - 90) + 'px';
  trackMenu.classList.remove('hidden');
  trackMenu.querySelectorAll('button').forEach(b => b.onclick = async () => {
    trackMenu.classList.add('hidden');
    if (b.dataset.m === 'rename') { const n = await prompt2('트랙 이름', tr.name); if (n) { const s = snapshot(); tr.name = n; commit(s); renderTimeline(); } }
    if (b.dataset.m === 'vol') openTrackVol(tr, anchor);
    if (b.dataset.m === 'del') {
      if (clipsOn(tr.id).length && !confirm('이 트랙의 클립도 함께 지워요. 계속할까요?')) return;
      const s = snapshot();
      project.clips = project.clips.filter(c => c.track !== tr.id);
      project.tracks = project.tracks.filter(t => t !== tr);
      commit(s); renderTimeline(); renderInspector(); requestDraw();
    }
  });
}
// 맨 위 모서리 「+ 줄 추가」: 글자 = 템플릿 바로 아래 · 영상 = 메인 영상 바로 위 · 오디오 = 맨 아래
// ── 효과 클립 ── 효과 줄은 기본으로 메인 영상 줄 바로 위 → 자막·제목·그림은 위에 남아 효과가 안 걸림
// 새 효과 줄 자리: 영상이 놓인 줄들 바로 위 (영상 컷은 메인 위 「영상」 줄에 두므로 메인 바로 위에 두면 영상 아래로 가서 안 보임 — 2026-12-20)
function effectTrackAt() {
  const m = project.tracks.findIndex(t => t.main), lim = m < 0 ? project.tracks.length : m;
  const v = project.tracks.findIndex((t, i) => i < lim && !t.main && project.clips.some(c => c.track === t.id && (c.type === 'video' || (c.type === 'image' && !c.shape)) && !c.tpl));
  return v >= 0 ? v : m < 0 ? 0 : m;
}
const isEffectTrack = (tr) => tr && trackKind(tr) === 'effect';
// 넣기만 (되돌리기 기록·다시 그리기는 부르는 쪽) — MCP add_effect 도 씀
function placeEffectClip(fx, center, dur, track) {
  const E = R.EFFECTS[fx]; if (!E) throw new Error('없는 효과: ' + fx + ' (있는 것: ' + Object.keys(R.EFFECTS).join(', ') + ')');
  dur = Math.max(1 / fps(), +(dur || E.dur));
  const start = Math.max(0, +((E.anchor === 'start' ? center : center - dur / 2)).toFixed(4));   // anchor 'start' = 그 시각에서 시작(컷 순간 효과), 아니면 가운데
  const c = { id: 'c' + uid(), type: 'effect', fx, start, dur, in: 0, speed: 1 };
  if (E.range) c.range = clone(E.range);   // 모자이크·흐림 = 처음부터 가운데 작은 칸
  let tr = track || project.tracks.find(t => isEffectTrack(t) && !t.locked && !overlaps({}, t.id, start, dur));
  if (!tr) { tr = { id: 'tr' + uid(), name: '효과', effect: true }; project.tracks.splice(effectTrackAt(), 0, tr); }
  c.track = tr.id;
  project.clips.push(c);
  return c;
}
function addEffectClip(fx, at, trackId) {
  if (!R.EFFECTS[fx]) return null;
  const before = snapshot();
  const c = placeEffectClip(fx, at ?? time, undefined, trackId ? project.tracks.find(t => t.id === trackId) : undefined);
  selection = [c.id];
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  return c;
}
// 개인 효과 파일: userData/my-effects.js (저장소 밖 — 효과는 이 컴퓨터에만). module.exports = (R) => { R.registerEffect(key, spec) }
function loadMyEffects() {
  const f = path.join(PATHS.mine || PATHS.userData, 'my-effects.js');
  if (!fs.existsSync(f)) return;
  // 이 파일에서 넣은 효과는 「내 전용」 표시 (2026-12-20 사용자) — 저장 값엔 안 들어감
  const R2 = Object.assign(Object.create(R), { registerEffect: (key, spec) => R.registerEffect(key, Object.assign(spec, { mine: true })) });
  try { delete require.cache[require.resolve(f)]; const fn = require(f); if (typeof fn === 'function') fn(R2); }
  catch (e) { console.warn(e); reportError('my-effects.js', e); setTimeout(() => toast('개인 효과 파일(my-effects.js)을 못 읽었어요: ' + (e.message || e), 6000), 1500); }
}
// ── 도형 ── (type 'image' + shape, 그리기는 render.js)
const SHAPE_DUR = 3;
const SHAPE_NEW = { rect: { kind: 'rect', w: 0.5, h: 0.3, fill: '#ffffff' }, circle: { kind: 'circle', w: 0.36, h: 0.36, fill: '#ffffff' }, star: { kind: 'star', w: 0.36, h: 0.36, fill: '#faff03', points: 5, inner: 0.4 } };
function addShapeClip(kind, at, trackId) {
  if (!SHAPE_NEW[kind]) return null;
  const before = snapshot();
  const c = { id: 'c' + uid(), type: 'image', name: R.SHAPES[kind], shape: clone(SHAPE_NEW[kind]), start: Math.max(0, at ?? time), dur: SHAPE_DUR, in: 0, speed: 1, volume: 1, x: 0, y: 0, scale: 1, rot: 0, opacity: 1 };
  if (trackId && fitsTrack('image', trackById(trackId)) && !overlaps({}, trackId, c.start, c.dur)) c.track = trackId;
  else { const tr = { id: 'tr' + uid(), name: '도형' }; project.tracks.unshift(tr); c.track = tr.id; }
  project.clips.push(c);
  selection = [c.id]; inspTab.image = 'video'; segSel.image = 0;
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  return c;
}
function renderShapes() {
  const box = $('#shapeList'); if (!box) return; box.innerHTML = '';
  for (const [k, name] of Object.entries(R.SHAPES)) {
    const b = document.createElement('button'); b.className = 'tpl-btn'; b.title = name;
    b.innerHTML = `<div class="tpl-box shape"><canvas width="120" height="120"></canvas></div><div class="tn">${name}</div>`;
    const sh = SHAPE_NEW[k], f = 120 / Math.max(sh.w, sh.h), cv = R.shapeCanvas(sh, sh.w * f, sh.h * f, 120);
    b.querySelector('canvas').getContext('2d').drawImage(cv, (120 - cv.width) / 2, (120 - cv.height) / 2);
    dragToTimeline(b, (t, tid) => addShapeClip(k, t, tid), { kind: 'media', type: 'image', label: name, span: (t) => [t, SHAPE_DUR] });
    box.appendChild(b);
  }
}
// ── 애니메이션(움직이는 손그림) ── (type 'image' + shape.kind 'sticker', 그림은 assets/stickers, 움직임은 stickers.js) (2026-12-23)
function addStickerClip(key, at, trackId) {
  const S = R.STICKERS[key]; if (!S) return null;
  const before = snapshot();
  const c = { id: 'c' + uid(), type: 'image', name: S.name, shape: R.stickerShape(key), start: Math.max(0, at ?? time), dur: S.dur, in: 0, speed: 1, volume: 1, x: 0, y: 0, scale: 1, rot: 0, opacity: 1 };
  if (trackId && fitsTrack('image', trackById(trackId)) && !overlaps({}, trackId, c.start, c.dur)) c.track = trackId;
  else { const tr = { id: 'tr' + uid(), name: '애니메이션' }; project.tracks.unshift(tr); c.track = tr.id; }
  project.clips.push(c);
  selection = [c.id]; inspTab.image = 'video'; segSel.image = 0;
  commit(before); renderTimeline(); renderInspector(); requestDraw();
  return c;
}
function renderStickers() {
  const box = $('#stickerList'); if (!box) return; box.innerHTML = '';
  for (const [k, S] of Object.entries(R.STICKERS)) { if (S.hidden) continue;
    const b = document.createElement('button'); b.className = 'tpl-btn'; b.title = `${S.name} · ${S.dur}초`;
    b.innerHTML = `<div class="tpl-box sticker"><canvas width="160" height="160"></canvas></div><div class="tn">${escapeHtml(S.name)}</div>`;
    const cv = b.querySelector('canvas'), still = () => paintSticker(cv, { key: k }, S.still, 0.72); still();
    let raf = 0;   // 마우스를 올리면 움직임을 되풀이해 보여 줌
    b.addEventListener('mouseenter', () => { const t0 = performance.now(), go = () => { paintSticker(cv, { key: k }, ((performance.now() - t0) / 1000) % (S.dur + 0.3), 0.72); raf = requestAnimationFrame(go); }; cancelAnimationFrame(raf); go(); });
    const stop = () => { cancelAnimationFrame(raf); raf = 0; still(); };
    b.addEventListener('mouseleave', stop); b.addEventListener('dragend', stop);
    dragToTimeline(b, (t, tid) => addStickerClip(k, t, tid), { kind: 'media', type: 'image', label: S.name, span: (t) => [t, S.dur] });
    box.appendChild(b);
  }
}
const hasEffects = () => Object.keys(R.EFFECTS).length > 0;
function renderEffects() {
  const tabBtn = document.querySelector('.tabs [data-tab="effect"]');
  if (tabBtn) tabBtn.classList.toggle('hidden', !hasEffects());   // 효과가 없는 컴퓨터에서는 「효과」 탭을 숨김
  const box = $('#effectList'); if (!box) return; box.innerHTML = '';
  for (const [k, E] of Object.entries(R.EFFECTS).sort((a, b) => !!a[1].builtin - !!b[1].builtin)) {   // 내 효과 먼저, 기본(모자이크·흐림) 뒤
    const b = document.createElement('button'); b.className = 'tpl-btn';
    const st = E.anchor === 'start';
    b.title = `${E.name} · ${E.dur}초 · ${st ? '놓은 자리에서 시작해요' : '재생 위치를 가운데로 들어가요'}` + (E.mine ? ' — 내 전용(개인 파일 my-effects.js)' : '');
    b.innerHTML = `<div class="fx-box">${escapeHtml(E.name)}${E.mine ? mineBadge : ''}</div><div class="tn">${escapeHtml(E.name)}</div>`;
    dragToTimeline(b, (t, tid) => addEffectClip(k, t, tid), { kind: 'effect', type: 'effect', fx: k, label: (E && E.name) || k, span: (t) => [st ? t : Math.max(0, t - E.dur / 2), E.dur] });
    box.appendChild(b);
  }
}
function addTrack(kind) {
  const b = snapshot(), trs = project.tracks;
  const name = kind === 'audio' ? '오디오' : kind === 'text' ? '글자' : kind === 'effect' ? '효과' : '영상';
  const nt = { id: 'tr' + uid(), name, fresh: true };
  if (kind === 'effect') nt.effect = true;
  let at;
  if (kind === 'audio') at = trs.length;
  else if (kind === 'effect') at = effectTrackAt();
  else if (kind === 'video') { at = trs.findIndex(t => t.main); if (at < 0) at = 0; }
  else {   // 맨 위 템플릿 줄들 바로 아래
    const total = R.projectDuration(project);
    const isTpl = (t) => { if (t.main) return false; const cs = clipsOn(t.id); return t.name === '템플릿' || (cs.length > 0 && cs.every(c => isTemplateClip(c, total))); };
    at = 0; while (at < trs.length && isTpl(trs[at])) at++;
  }
  trs.splice(at, 0, nt);
  commit(b); renderTimeline();
  const row = tlRows.querySelector(`.trow[data-track="${nt.id}"]`);
  if (row) { const r = row.getBoundingClientRect(), sr = tlScroll.getBoundingClientRect(); if (r.top < sr.top + 26 || r.bottom > sr.bottom) { tlScroll.scrollTop += r.top - sr.top - 60; tlHeads.scrollTop = tlScroll.scrollTop; } }
  toast(`「${name}」 줄을 만들었어요`, 1500);
}
$('#tlAddTrack button').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  popMenu([['글자 줄', '', true, () => addTrack('text')], ['영상 줄', '', true, () => addTrack('video')], ...(hasEffects() ? [['효과 줄', '', true, () => addTrack('effect')]] : []), ['오디오 줄', '', true, () => addTrack('audio')]], r.left, r.bottom + 2);
};
// 메인 트랙 자석 · 스냅
function updateMagnetBtn() { const mt = project.tracks.find(t => t.main); $('#tMagnet').classList.toggle('on', !!(mt && mt.magnet)); }
$('#tMagnet').onclick = () => { const mt = project.tracks.find(t => t.main); if (!mt) return; const b = snapshot(); mt.magnet = !mt.magnet; compactMain(); commit(b); renderTimeline(); requestDraw(); toast(mt.magnet ? '메인 트랙 자석 켬' : '메인 트랙 자석 끔'); };
function updateLinkBtn() { $('#tLink').classList.toggle('on', linkOn()); }
$('#tLink').onclick = () => { localStorage.setItem('linkage', linkOn() ? '0' : '1'); updateLinkBtn(); toast(linkOn() ? '연동 켬 — 메인 컷을 옮기면 위 자막·소리도 같이 움직여요' : '연동 끔'); };
setTimeout(updateLinkBtn, 0);
$('#tSnapBtn').onclick = () => { const cb = $('#tSnap'); cb.checked = !cb.checked; $('#tSnapBtn').classList.toggle('on', cb.checked); toast(cb.checked ? '스냅 켬' : '스냅 끔'); };
// 확대
const zoomBy = (f) => { const z = $('#tZoom'); const r = tlScroll.getBoundingClientRect(); const mid = (tlScroll.scrollLeft + r.width / 2) / pps; pps = clamp(pps * f, zmin(), ZMAX); z.value = ppsToZ(pps); renderTimeline(); tlScroll.scrollLeft = mid * pps - r.width / 2; };
$('#tZoomIn').onclick = () => zoomBy(zoomStep()); $('#tZoomOut').onclick = () => zoomBy(1 / zoomStep());
// 한 화면에 다 들어오게 (Shift+Z) — 맨 끝 클립까지 화면 너비에 맞추고 스크롤은 맨 왼쪽으로
function zoomFit() {
  const d = R.projectDuration(project); if (!(d > 0)) return;
  const w = tlScroll.clientWidth - 40;                 // 오른쪽 끝에 조금 여유
  pps = clamp(w / d, zmin(), ZMAX); $('#tZoom').value = ppsToZ(pps); renderTimeline();
  tlScroll.scrollLeft = 0;
}
// 아래 스크롤바를 맨 왼쪽(PageUp) / 맨 오른쪽(PageDown)으로 — 맨 오른쪽 = 영상 끝이 화면 오른쪽에 오게 (재생선은 그대로)
function scrollTlEdge(right) {
  tlScroll.scrollLeft = right ? Math.max(0, R.projectDuration(project) * pps - tlScroll.clientWidth + 80) : 0;
}
// 재생선을 처음 / 끝으로 보내고 화면도 거기로 (Ctrl+PageUp / Ctrl+PageDown)
function seekEdge(end) {
  if (player.playing) player.pause();
  const t = end ? R.projectDuration(project) : 0; seek(t);
  const x = t * pps, w = tlScroll.clientWidth;
  if (x < tlScroll.scrollLeft + 20 || x > tlScroll.scrollLeft + w - 20) scrollTlEdge(end);
}
$('#tZoomFit').onclick = zoomFit;
// 전체 화면 미리보기
$('#btnSnap').onclick = saveSnapshot;
$('#btnFull').onclick = () => { const w = $('#stageWrap'); document.fullscreenElement ? document.exitFullscreen() : w.requestFullscreen(); };
// 미디어 검색 · 빈 칸 누르면 가져오기
$('#mediaSearch').addEventListener('input', renderMediaList);
$('#mediaSearch').addEventListener('keydown', (e) => e.stopPropagation());
$('#mediaEmpty').onclick = () => $('#btnImport').click();
// 패널 크기 조절 (끌어서) — 다음 실행 때도 유지
(function splitters() {
  const root = document.documentElement.style;
  const saved = JSON.parse(localStorage.getItem('layout') || '{}');
  for (const [k, v] of Object.entries(saved)) root.setProperty(k, v);
  const save = (k, v) => { root.setProperty(k, v); saved[k] = v; localStorage.setItem('layout', JSON.stringify(saved)); };
  const drag = (el, onMove) => el.addEventListener('mousedown', (e) => {
    e.preventDefault(); el.classList.add('drag');
    const mm = (ev) => { onMove(ev); requestDraw(); };
    const mu = () => { el.classList.remove('drag'); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
  const ws = $('#workspace');
  document.querySelectorAll('.vsplit').forEach(el => drag(el, (ev) => {
    const r = ws.getBoundingClientRect();
    // 맥: 가운데 칸은 최소 CENTER_MIN 너비 남김 — 재생 줄 버튼이 튀어나오지 않게 (2026-12-19 사용자)
    const other = (k) => $(k).getBoundingClientRect().width + CENTER_MIN + 10;
    if (el.dataset.split === 'left') save('--left-w', clamp(ev.clientX - r.left, 260, Math.max(260, r.width - other('#right'))) + 'px');
    else save('--right-w', clamp(r.right - ev.clientX, 260, Math.max(260, r.width - other('#left'))) + 'px');
  }));
  setTlH = (y) => save('--tl-h', clamp(innerHeight - y - 4, 180, innerHeight - 300) + 'px');
  drag($('#hsplit'), (ev) => setTlH(ev.clientY));
})();
// 새 편집 손맛: 오른쪽 숫자 칸에 커서가 있어도 ⌘ 단축키(자르기 등)는 먹게 — 복사·붙여넣기·되돌리기처럼 글자 칸이 쓰는 것은 그대로
window.addEventListener('keydown', (e) => {
  if (!feelOn() || homeOpen || pickerClose || !modKey(e) || !e.target.matches || !e.target.matches('#inspector input[data-k]') || /^(Key[ACVXZ]|Meta.*|Control.*|Arrow.*)$/.test(e.code)) return;
  if (document.querySelector('.modal:not(.hidden):not(.check-modal)')) return;
  e.stopPropagation(); e.target.blur(); runShortcut(e);   // 칸에 치던 값부터 넣고 실행
}, true);
window.addEventListener('keydown', (e) => {
  if (pickerClose) { if (e.key === 'Escape') { pickerClose(); return; } }   // 색 고르기 창이 떠 있으면 Esc 는 창만 닫음
  if (homeOpen) { if (e.key === 'F12') ipcRenderer.send('toggle-devtools'); return; }
  const tag = (e.target.tagName || '').toLowerCase();
  if ((tag === 'input' && e.target.type !== 'range' && e.target.type !== 'checkbox') || tag === 'textarea' || tag === 'select') return;
  if (document.querySelector('.modal:not(.hidden):not(.check-modal)')) return;   // 창(설정·내보내기 등)이 떠 있으면 편집 단축키는 안 받음
  if (runShortcut(e)) return;                       // 바꿀 수 있는 단축키 (keys.js — 자판 위치로 판단)
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat && !spaceDown) { spaceDown = true; spaceDragged = false; document.body.classList.add('space-pan'); } }
  else if (e.altKey && modKey(e) && (k === 'arrowleft' || k === 'arrowright') && selClips().length) {   // Ctrl+Alt+← → = 고른 클립의 맨 앞·맨 끝으로 재생선
    e.preventDefault(); if (player.playing) player.pause();
    const cs = selClips(), t = k === 'arrowleft' ? Math.min(...cs.map(c => c.start)) : Math.max(...cs.map(clipEnd));
    seek(t);
    const x = t * pps, w = tlScroll.clientWidth;
    if (x < tlScroll.scrollLeft + 20 || x > tlScroll.scrollLeft + w - 20) tlScroll.scrollLeft = Math.max(0, x - w / 2);
  }
  else if (e.altKey && k.startsWith('arrow')) { e.preventDefault(); if (nudgeTargets().length) nudgeSel(k, setting(e.shiftKey ? 'nudge10' : modKey(e) ? 'nudge5' : 'nudge1')); }   // Alt+방향키 = 고른 영상·자막 옮기기 (그냥 방향키는 늘 재생선)
  else if (e.shiftKey && !modKey(e) && k.startsWith('arrow') && nudgeTargets().length) { e.preventDefault(); nudgeSel(k, setting('nudge10')); }   // Shift+방향키 = 고른 영상·자막 10픽셀 (2026-12-20 사용자). 안 골랐거나 소리만 골랐으면 아래 재생선 1초
  else if (k === 'arrowleft') { e.preventDefault(); seek(time - (e.shiftKey ? 1 : frame())); }
  else if (k === 'arrowright') { e.preventDefault(); seek(time + (e.shiftKey ? 1 : frame())); }
  else if (k === 'escape' && scopePath.length) exitCompound();   // 복합 클립 안이면 Esc 한 번에 바깥으로
  else if (k === 'escape') { selection = []; renderTimeline(); renderInspector(); requestDraw(); }
  else if (k === 'f12') ipcRenderer.send('toggle-devtools');
});
// ── 스페이스를 누른 채 타임라인을 끌면 아래 스크롤바가 마우스 방향대로 움직임 ──
let spaceDown = false, spaceDragged = false;
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || !spaceDown) return;
  spaceDown = false; document.body.classList.remove('space-pan');
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'textarea' || (tag === 'input' && e.target.type !== 'range' && e.target.type !== 'checkbox')) return;
  if (!spaceDragged && !homeOpen && spaceIsPlay()) player.toggle();     // 끌지 않았으면 재생/정지 (Space 가 재생 키일 때)
});
window.addEventListener('blur', () => { spaceDown = false; document.body.classList.remove('space-pan'); });
document.querySelector('#timeline').addEventListener('mousedown', (e) => {
  if (!spaceDown || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();             // 클립 끌기·고르기 대신 이동
  spaceDragged = true;
  const x0 = e.clientX, y0 = e.clientY, s0 = tlScroll.scrollLeft, v0 = tlScroll.scrollTop;
  const kx = (tlScroll.scrollWidth / Math.max(1, tlScroll.clientWidth)) * setting('panSens');
  const ky = (tlScroll.scrollHeight / Math.max(1, tlScroll.clientHeight)) * setting('panSens');
  document.body.classList.add('space-panning');
  const mm = (ev) => { tlScroll.scrollLeft = s0 - (ev.clientX - x0) * kx; tlScroll.scrollTop = v0 - (ev.clientY - y0) * ky; };   // 화면을 손으로 잡고 미는 방향
  const mu = () => { window.removeEventListener('mousemove', mm, true); window.removeEventListener('mouseup', mu, true); document.body.classList.remove('space-panning'); };
  window.addEventListener('mousemove', mm, true); window.addEventListener('mouseup', mu, true);
}, true);
// ── 설정 창 ──
// 오른쪽 칸 체크 칸으로 「키프레임 모두 함께 옮기기」가 모르는 새 켜져, 끌어도 키프레임이 한꺼번에 움직여 영상이 안 움직였음(2026-12-16) — 한 번 꺼 둠. 설정 창에서 다시 켤 수 있음
if (!localStorage.getItem('kfMoveAllReset1216')) { localStorage.removeItem('moveAllKf'); localStorage.setItem('kfMoveAllReset1216', '1'); }
function showSettings() {
  const toggles = [
    ['linkage', '연동 — 메인 컷을 옮기면 위 자막·소리도 같이', true],
    ['ripple', '길이가 바뀌면 뒤쪽 자막·소리도 같이 당기기', true],
    ['stretchSubs', '메인 컷 속도를 바꾸면 컷 안쪽 자막도 같은 비율로 늘리기·줄이기', true],
    ['heavyProxy', '4K 넘는 영상(8K 등)은 가벼운 미리보기 사본으로', true],
    ['preloadAll', '프로젝트를 열 때 모든 컷을 미리 열어 두기 (켤 때 무겁지만 편집 중 로딩 없음)', true],
    ['moveAllKf', '미리보기에서 끌 때 위치 키프레임 모두 함께 옮기기', false],
    ['scrubProxy', '재생선을 끄는 동안만 가벼운 사본으로 보여 주기 — 4K 도 바로 따라옴. 손을 멈추면 원본 화질 (10분 넘는 영상은 빼고, 새 재생기를 켜면 안 씀)', IS_MAC],
    ['proxy4k', '4K 영상도 1080p 미리보기 사본 만들기 — 프로젝트를 처음 열 때 기다리는 대신 재생선 끌기·컷 넘기기가 부드러움 (내보내기는 원본)', false],
    ['proxyAll', '모든 영상 미리보기 사본 만들기 (1080p도) — 재생선을 빠르게 왔다갔다 할 때 멈칫하지 않음. 처음 한 번 기다리고 디스크를 더 씀 (10분 넘는 영상은 빼고, 내보내기는 원본)', false],
    ['feelNew', '새 편집 손맛(시험) — 프레임 칸에 맞춰 끌기 · 손떨림 무시 · 확대할 때 재생선 고정 · 재생 중 부드럽게 따라가기 · 아무것도 안 고르고 자르면 재생선 위 전부 · 여러 클립에 키프레임·휠 같이', false],
    ...(project && project.media && project.media.some(m => m.live) ? [['livePlay', '바로 재생 — 장면 코드가 붙은 영상은 뽑은 파일 대신 장면을 그 자리에서 그려 보여 줌 (끄면 파일 화면. 내보내기는 늘 파일)', true]] : []),
    ['memoOn', '메모 쓰기 — 왼쪽 「메모」 탭 · M 키 · 홈 「요청 남은」 (강냉컷을 다시 켜면 적용)', !IS_MAC],
    ['newPlayer', '새 재생기(시험) — 영상·소리를 강냉컷이 직접 풀어서 짧은 컷이 많아도 안 끊기게 (끄면 기본 재생기)', false]
  ];
  const on = (k, def) => { const v = localStorage.getItem(k); return v == null ? def : v === '1'; };
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="modal-box set-box"><h2>설정</h2>
    ${Object.entries(SETTINGS_DEF).map(([k, d]) => `<div class="set-row"><div class="set-l">${d.label}</div>
      <div class="set-c"><input type="range" data-set="${k}" min="${d.min}" max="${d.max}" step="${d.step}" value="${setting(k)}"><span class="set-v" data-v="${k}">${setting(k)}${d.unit}</span><button class="kf-btn" data-def="${k}">기본값</button></div>
      <div class="mini">${d.help}</div></div>`).join('')}
    <h3 style="margin:18px 0 8px;font-size:13px">켜고 끄기</h3>
    ${toggles.map(([k, l, d]) => `<label class="chkrow"><input type="checkbox" data-tog="${k}" ${on(k, d) ? 'checked' : ''}> ${l}</label>`).join('')}
    <div class="set-row"><div class="set-l">미리보기 사본 화질</div>
      <div class="set-c"><select id="proxyQ"><option value="720">720p — 가볍게</option><option value="1080">1080p — 선명하게</option></select></div>
      <div class="mini">4K 넘는 영상과 바로 못 여는 영상의 미리보기 사본 화질. 바꾸면 사본을 새로 만들어요 (만들어 둔 다른 화질 사본은 남아 있어요). 내보내기는 늘 원본</div></div>
    <h3 style="margin:18px 0 8px;font-size:13px">새 재생기 — 그래픽카드 쓰는 양</h3>
    <div class="set-row"><div class="set-l">그래픽 메모리 (끌기용 장면 모음)</div>
      <div class="set-c"><input type="range" id="vpMem" min="256" max="${Math.round(vpMaxBytes() / 1e6)}" step="64" value="${Math.round(vpCacheBytes() / 1e6)}"><span class="set-v" id="vpMemV"></span><button class="kf-btn" id="vpMemAuto">자동</button></div>
      <div class="mini" id="vpMemHelp"></div></div>
    <div class="set-row"><div class="set-l">미리 풀기 양</div>
      <div class="set-c"><select id="vpLevel"><option value="low">낮음 — 그래픽카드 덜 씀</option><option value="normal">보통</option><option value="high">높음 — 아주 짧은 컷이 많을 때</option></select></div>
      <div class="mini">다음 컷을 몇 개·몇 장 미리 풀어 둘지. 낮음 = 다음 컷 1개·3장 (짧은 컷이 줄줄이면 끊길 수 있음), 보통 = 2개·5장, 높음 = 3개·6장. 그래픽카드 사용률은 이 양과 위 메모리 양을 따라 오르내려요</div></div>
    <div class="km-wrap">${keymapSectionHtml()}</div>
    <div class="btns"><button class="c accent">닫기</button></div></div>`;
  document.body.appendChild(m);
  wireKeymapSection(m);
  m.querySelectorAll('[data-set]').forEach(r => { paintRange(r); r.oninput = () => { localStorage.setItem('set.' + r.dataset.set, r.value); m.querySelector(`[data-v="${r.dataset.set}"]`).textContent = r.value + SETTINGS_DEF[r.dataset.set].unit; paintRange(r); }; });
  m.querySelectorAll('[data-def]').forEach(b => b.onclick = () => { const k = b.dataset.def, r = m.querySelector(`[data-set="${k}"]`); r.value = SETTINGS_DEF[k].def; r.oninput(); });
  m.querySelectorAll('[data-tog]').forEach(cb => cb.onchange = () => { localStorage.setItem(cb.dataset.tog, cb.checked ? '1' : '0'); if (cb.dataset.tog === 'linkage') updateLinkBtn(); if (cb.dataset.tog === 'proxy4k' || cb.dataset.tog === 'proxyAll') { vproxyCache.clear(); vpPathMemo.clear(); player.resetAll(); requestDraw(); if (root) ensureAudioProxies(); } if (cb.dataset.tog === 'scrubProxy') ensureScrubProxies(); if (cb.dataset.tog === 'newPlayer') { player.pause(); VA.clear(); player.resetAll(); player.sync(true); requestDraw(); } if (!homeOpen) renderInspector(); });
  // 새 재생기 그래픽카드 쓰는 양 — 바로 적용 (다시 켤 필요 없음)
  const vm = m.querySelector('#vpMem'), vmv = m.querySelector('#vpMemV'), vmh = m.querySelector('#vpMemHelp'), vl = m.querySelector('#vpLevel');
  const paintVp = () => {
    const auto = !(+localStorage.getItem('vpCacheMB') > 0), b = vpCacheBytes(), n = Math.floor(b / VP_FRAME);
    vmv.textContent = (auto ? '자동 ' : '') + Math.round(b / 1e6) + 'MB';
    vmh.textContent = `${gpuVram ? `이 컴퓨터 그래픽 메모리 ${(gpuVram / 2 ** 30).toFixed(1)}GB · 자동 = 그 1/6(${Math.round(vpAutoBytes() / 1e6)}MB)` : `그래픽 메모리를 못 읽어서 자동 = 컴퓨터 메모리의 6.25%(${Math.round(vpAutoBytes() / 1e6)}MB)`} · 지금 1080p 약 ${n}장(약 ${Math.round(n / 24)}초 분량). 낮추면 메모리를 덜 쓰고, 멀리 끌 때 조금 늦게 따라와요`;
    if (!vm.matches(':active')) vm.value = Math.round(b / 1e6);
    paintRange(vm);
  };
  vm.oninput = () => { localStorage.setItem('vpCacheMB', vm.value); VP.trimCache(); paintVp(); };
  m.querySelector('#vpMemAuto').onclick = () => { localStorage.removeItem('vpCacheMB'); VP.trimCache(); paintVp(); };
  const pq = m.querySelector('#proxyQ'); pq.value = String(proxyQ());
  pq.onchange = () => {
    localStorage.setItem('proxyQ', pq.value); vproxyCache.clear(); vpPathMemo.clear(); player.resetAll(); requestDraw();
    if (project) { for (const x of project.media) if (x.needProxy && !readyVideoProxy(x)) ensureVideoProxy(x); ensureAudioProxies(); }
  };
  vl.value = vpLevel(); vl.onchange = () => { localStorage.setItem('vpLevel', vl.value); player.sync(true); requestDraw(); };
  paintVp();
  m.querySelector('.c').onclick = () => m.remove();
  m.addEventListener('mousedown', (e) => { if (e.target === m) m.remove(); });
}
$('#btnSettings').onclick = showSettings;
$('#btnManual').onclick = () => { const f = path.join(__dirname, '..', '설명서.md'); if (fs.existsSync(f)) ipcRenderer.send('open-path', f); else toast('설명서 파일을 못 찾았어요: ' + f); };
// 파일을 창에 끌어다 놓기
document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  const ps = [...e.dataTransfer.files].map(f => (webUtils && webUtils.getPathForFile) ? webUtils.getPathForFile(f) : f.path).filter(Boolean);
  const proj = ps.find(p => p.endsWith('.ssp'));
  const fonts = ps.filter(p => FONT_EXT.test(p)), rest = ps.filter(p => !FONT_EXT.test(p));
  if (fonts.length) addFonts(fonts);                 // 글꼴 파일은 어디서 놓아도 글꼴 목록에 추가
  if (proj) openProject(proj); else if (rest.length) { if (!homeOpen) importFiles(rest); else toast('프로젝트를 먼저 만들거나 열어 주세요'); }
});

// ───────────────────────── 시작 ─────────────────────────
// 시작은 모든 스크립트(control.js·keys.js)를 다 읽은 뒤에 — 먼저 시작하면 keys.js 함수가 없어 켜다 멈춤(2026-12-14 재생 안 됨 사고)
const bootWhenReady = (fn) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn, { once: true }) : setTimeout(fn, 0));
bootWhenReady(async function boot() {
  PATHS = await ipcRenderer.invoke('paths');
  loadMyEffects();
  const bundled = path.join(PATHS.resources, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  // 맥에서 Finder·Dock 으로 켜면 PATH 에 homebrew 가 없음 → 흔한 자리를 직접 찾아봄
  FFMPEG = fs.existsSync(bundled) ? bundled : (['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(p => process.platform === 'darwin' && fs.existsSync(p)) || 'ffmpeg');
  scanFonts(); await R.loadStickers();   // 「애니메이션」 탭의 그림
  await Promise.all(['GmarketSansTTFBold', 'GmarketSansTTFMedium'].map(ensureFont));
  if (!fontFiles.has('GmarketSansTTFBold')) toast('G마켓산스 폰트가 PC에 없어요. 설치하면 자막이 캡컷과 똑같이 나와요.', 5000);
  if (PATHS.cli && PATHS.cli.exportIn) { setRoot(newProject()); loadTemplates(); requestAnimationFrame(loop); await runHeadlessExport(PATHS.cli); return; }
  setRoot(newProject());
  loadTemplates(); loadTextPresetsExtra();
  renderTextPresets(); renderTemplates(); renderShapes(); renderStickers(); renderEffects();
  afterLoad(); updateTitle();
  requestAnimationFrame(loop);
  importLegacyAutosave();
  // 켤 때 마지막으로 연 프로젝트가 든 폴더로 (2026-12-21 사용자) — 폴더에 없거나 폴더가 지워졌으면 홈
  try { const last = localStorage.getItem('lastProj'), fd = loadFolders(), fid = last && fd.map[last]; if (fid && fd.folders.some(f => f.id === fid)) homeFolder = fid; } catch { }
  showHome();
  if (PATHS.cli && (PATHS.cli.open || PATHS.cli.new)) setTimeout(() => handleCli(PATHS.cli), 300);
  if (PATHS.openFolder) { const h = listProjects().find(x => sameFolder(x.folder, PATHS.openFolder)); if (h) await openProjectFolder(h, true); }   // 클로드가 새 창으로 연 프로젝트
  window.__shorts = { player, hitTest, insideBox, clipBox, stagePoint, opaqueAt, renderTimeline, applyTextFx, normalizeSfx, fitTextWidth, pruneEmptyTracks, openProject, handleCli, isSfxClip, normalizeClips, saveSnapshot, get pps() { return pps; }, exportToCapcut, buildCapcutDraft, pickCapcutBase, capcutRunning, mergeClips, convertCapcut, listCapcutDrafts, showCapcutPicker, goHome, newProjectFromHome, openProjectFolder, listProjects, renderHome, get homeOpen() { return homeOpen; }, get project() { return project; }, set project(p) { setRoot(p); afterLoad(); }, get root() { return root; }, makeCompound, unwrapCompound, enterCompound, exitCompound, exportVideo, importFiles, applyTemplate, TEMPLATES: () => TEMPLATES, seek, addTextClip, TEXT_PRESETS, splitAt, setSel: (s) => { selection = s; renderTimeline(); renderInspector(); }, detachAudio, setSpeed };
});
// 왼쪽 묶음 제목(가져오기·내 보관함 등) 누르면 접기/펼치기 — 다음 제목 전까지의 버튼을 숨김, 상태 기억 (2026-12-19 사용자)
(() => {
  const saved = JSON.parse(localStorage.getItem('snFold') || '{}');
  const apply = (g) => { const shut = g.classList.contains('shut'); let n = g.nextElementSibling; while (n && !n.classList.contains('sn-grp')) { n.classList.toggle('sn-hide', shut); n = n.nextElementSibling; } };
  document.querySelectorAll('.subnav .sn-grp').forEach(g => {
    const key = g.parentElement.id + ':' + g.textContent.trim();
    if (saved[key]) g.classList.add('shut'); apply(g);
    g.addEventListener('click', () => { g.classList.toggle('shut'); saved[key] = g.classList.contains('shut'); localStorage.setItem('snFold', JSON.stringify(saved)); apply(g); });
  });
})();
// 마우스 뒤로 가기 버튼(옆 버튼) = 복합 클립에서 나가기 (2026-12-19 사용자)
window.addEventListener('mouseup', (e) => { if (e.button === 3 && !homeOpen && scopePath.length) { e.preventDefault(); exitCompound(); } });
window.addEventListener('mousedown', (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); });
