'use strict';
/* 강냉컷 — Claude와 같이 일하기 위한 세 가지 (app.js 다음에 불러옴, app.js의 함수·변수를 그대로 씀)
   1) 타임라인 메모: M 키 → 그 자리에 한 줄 메모. 눈금 줄에 핀으로 남고, 처리하면 「완료」로 바뀜
   2) 손봄 기록: 되돌리기 단계(commit)마다 무엇이 어떻게 바뀌었는지 프로젝트 폴더 edits.jsonl 에 한 줄씩
   3) 조작 통로: 127.0.0.1 에만 열리는 작은 서버 + 비밀 키(userData/control.json). mcp/server.js 가 이걸로 앱을 읽고 고침 */

// ───────────────────────── 1) 타임라인 메모 ─────────────────────────
const notesOf = () => (root.notes = Array.isArray(root.notes) ? root.notes : []);

function noteModal(note) {
  return new Promise((resolve) => {
    const m = document.createElement('div'); m.className = 'modal';
    const isNew = !note.id;
    const KIND = { brief: '시킨 일', fix: '확인 필요', decision: 'Claude' };
    m.innerHTML = `<div class="modal-box note-box"><h2>${isNew ? '메모 남기기' : (KIND[note.kind] ? `<span class="note-kind k-${note.kind}">${KIND[note.kind]}</span> ` : '') + '메모'} <span class="mini">${fmtTC(note.t)}</span></h2>
      <textarea class="note-txt" rows="3" placeholder="예: 여기 말끝 잘림 / 이 컷 빼 / 자막 늦음">${escapeHtml(note.text || '')}</textarea>
      ${note.reply ? `<div class="note-reply"><b>처리 메모</b> ${escapeHtml(note.reply)}</div>` : ''}
      <div class="btns">
        ${isNew ? '' : `<button class="n-del ghost-btn">지우기</button><button class="n-done ghost-btn">${note.done ? '다시 할 일로' : '완료로 표시'}</button>`}
        <button class="n-cancel ghost-btn">닫기</button><button class="n-ok accent">${isNew ? '남기기' : '저장'}</button></div>
      <div class="mini" style="margin-top:8px">Enter = ${isNew ? '남기기' : '저장'} · Shift+Enter = 줄바꿈 · Esc = 닫기</div></div>`;
    document.body.appendChild(m);
    const ta = m.querySelector('textarea'); setTimeout(() => { ta.focus(); ta.select(); }, 20);
    const close = (r) => { m.remove(); resolve(r); };
    m.querySelector('.n-ok').onclick = () => close({ act: 'save', text: ta.value.trim() });
    m.querySelector('.n-cancel').onclick = () => close(null);
    if (!isNew) { m.querySelector('.n-del').onclick = () => close({ act: 'delete' }); m.querySelector('.n-done').onclick = () => close({ act: 'toggle', text: ta.value.trim() }); }
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); close({ act: 'save', text: ta.value.trim() }); }
      else if (e.key === 'Escape') close(null);
    });
    m.addEventListener('mousedown', (e) => { if (e.target === m) close(null); });
  });
}
// 새 메모·메모 열기 = 왼쪽 「메모」 탭에서 (2026-12-21 사용자 — 창 대신). 탭 그리기는 app.js renderMemoPane
async function addNoteHere(t2) {
  if (homeOpen) return;
  if (scopePath.length) { toast('메모는 바깥 타임라인에서 남겨요 (Esc로 복합 클립에서 나온 뒤)'); return; }
  if (player.playing) player.pause();
  memoNewT = time; memoNewT2 = t2 > time + 0.05 ? +t2 : null; memoEdit = 'new'; memoSel = null; memoSide = 'req'; memoEdArea = guessArea();   // 항목 = 고른 클립으로, 안 골랐으면 기타
  openMemoTab(); renderMemoPane(true);
}
async function openNote(id) {
  const n = notesOf().find(x => x.id === id); if (!n) return;
  if (player.playing) player.pause();
  seek(n.t); memoEdit = null; memoSel = n.kind === 'brief' ? null : n.id;
  memoList = n.done ? 'done' : 'open'; if (n.kind !== 'brief') memoSide = memoSideOf(n);   // 완료한 메모 핀이면 완료 칸으로, 요청·보고도 그 메모 쪽으로
  revealTime(n.t); markPins(); openMemoTab(); renderMemoPane(true);
  if (n.kind === 'brief') { const p = $('#tab-memo'); if (p) p.scrollTop = 0; }
}
// 눈금 줄에 핀 그리기 (renderRuler 뒤에 덧붙임)
const _renderRuler = renderRuler;
renderRuler = function (dur) {
  _renderRuler(dur);
  if (scopePath.length || !root) return;
  for (const n of notesOf()) {
    if (n.kind === 'brief') continue;   // 시킨 일은 메모 탭 맨 위에 늘 보여서 핀은 안 그림 (0초 근처 핀 누르기를 방해해서, 2026-12-21 사용자)
    // C) 핀 색 = 메모 종류 (2026-12-21 사용자): 사용자 메모 노랑 · 시킨 일 파랑 · 손볼 곳 주황 · Claude 보라 · 완료 초록
    // 누르는 자리는 핀 모양보다 넓게(가로 20px) — 핀 근처를 눌러도 재생선이 안 움직이고 그 메모가 열림 (2026-12-21 사용자)
    const d = document.createElement('div'); d.className = 'note-pin' + (n.kind ? ' k-' + n.kind : '') + (n.done ? ' done' : '') + (n.id === memoSel ? ' sel' : ''); d.dataset.id = n.id; d.innerHTML = '<i class="np"></i>';
    d.style.left = n.t * pps + 'px';
    if (n.t2 > n.t) {   // 구간 메모: 핀 오른쪽으로 끝까지 띠
      const band = document.createElement('div'); band.className = 'note-band' + (n.kind ? ' k-' + n.kind : '') + (n.done ? ' done' : '') + (n.id === memoSel ? ' sel' : '');
      band.dataset.id = n.id; band.style.left = n.t * pps + 'px'; band.style.width = Math.max(2, (n.t2 - n.t) * pps) + 'px'; band.title = d.title || '';
      band.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); const h = e.target.closest('.nb-h'); if (h) noteBandDrag(n, band, d, h.dataset.e, e); else openNote(n.id); });
      d.classList.add('has-band');   // 핀 누르는 자리를 왼쪽 반만 — 띠 왼쪽 끝 손잡이가 핀에 안 가리게
      band.innerHTML = '<i class="nb-h l" data-e="l" title="끌어서 시작 바꾸기"></i><i class="nb-h r" data-e="r" title="끌어서 끝 바꾸기"></i>';
      tlRuler.appendChild(band);
    }
    d.title = ({ brief: '[시킨 일] ', fix: '[확인 필요] ', decision: '[Claude] ' }[n.kind] || (n.by === 'claude' ? '[Claude] ' : '[내 메모] ')) + (n.done ? '✔ ' : '') + n.text + (n.reply ? '\n— ' + n.reply : '') + '\n(클릭 = 열기)';
    d.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); openNote(n.id); });
    tlRuler.appendChild(d);
  }
  renderMemoPane();   // 메모 탭 목록·탭 숫자도 맞춤 (글 쓰는 중이면 안 건드림)
};
// 구간 메모 띠 양끝 끌기 = 시작·끝 바꾸기 (2026-12-21 사용자) — 놓을 때 한 번에 되돌리기 한 단계. 0.1초보다 좁게는 안 줄어듦
function noteBandDrag(n, band, pin, edge, e) {
  if (player.playing) player.pause();
  const x0 = e.clientX, t0 = n.t, t20 = n.t2, D = Math.max(R.projectDuration(project), t20);   // 끝은 영상 끝까지 (원래 그보다 길면 거기까지)
  let a = t0, b = t20;
  const mv = (ev) => {
    const dt = (ev.clientX - x0) / pps;
    if (edge === 'l') a = Math.max(0, Math.min(t20 - 0.1, t0 + dt)); else b = Math.min(D, Math.max(t0 + 0.1, t20 + dt));
    band.style.left = a * pps + 'px'; band.style.width = Math.max(2, (b - a) * pps) + 'px'; pin.style.left = a * pps + 'px';
  };
  const up = () => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.style.cursor = '';
    memoSel = n.id;
    if (Math.abs(a - t0) < 1e-3 && Math.abs(b - t20) < 1e-3) { openNote(n.id); return; }
    memoCommit(() => { n.t = +a.toFixed(3); n.t2 = +b.toFixed(3); notesOf().sort((p, q) => p.t - q.t); });
    if (edge === 'l') seek(n.t);
  };
  addEventListener('mousemove', mv); addEventListener('mouseup', up); document.body.style.cursor = 'ew-resize';
}
// M 키는 keys.js 단축키 표에서 처리
// 구간 메모 — 눈금 줄을 Shift+끌기 하면 그 구간에 메모 (2026-12-21 사용자). 짧게(0.1초 아래) 누르면 그냥 그 자리 메모
tlRuler.addEventListener('mousedown', (e) => {
  if (!memoOn || !e.shiftKey || e.button !== 0 || homeOpen || scopePath.length || e.target.closest('.note-pin, .note-band')) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (player.playing) player.pause();
  const tAt = (x) => Math.max(0, Math.min(R.projectDuration(project), (x - tlRows.getBoundingClientRect().left) / pps));
  const t0 = tAt(e.clientX); let t1 = t0;
  const ghost = document.createElement('div'); ghost.className = 'note-band ghost'; tlRuler.appendChild(ghost);
  const draw = () => { const a = Math.min(t0, t1), b = Math.max(t0, t1); ghost.style.left = a * pps + 'px'; ghost.style.width = Math.max(2, (b - a) * pps) + 'px'; };
  draw();
  const mv = (ev) => { t1 = tAt(ev.clientX); draw(); };
  const up = () => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', up); ghost.remove();
    const a = Math.min(t0, t1), b = Math.max(t0, t1);
    seek(a); addNoteHere(b - a >= 0.1 ? b : null);
  };
  addEventListener('mousemove', mv); addEventListener('mouseup', up);
}, true);

// ───────────────────────── 2) 손봄 기록 ─────────────────────────
// 되돌리기 한 단계 = 한 줄. source: 'user'(사용자가 직접) | 'claude'(조작 통로로)
let ctlSource = null;
const LOG_FIELDS = ['track', 'start', 'dur', 'in', 'speed', 'volume', 'x', 'y', 'scale', 'rot', 'opacity', 'text', 'color', 'size', 'font', 'fx', 'noAudio', 'mediaId', 'shape'];
function flatClips(r) {
  const out = new Map();
  const walk = (clips, parent) => { for (const c of clips || []) { out.set(c.id, { c, parent }); if (c.type === 'compound') walk(c.clips, c.id); } };
  walk(r && r.clips, null);
  return out;
}
function clipLabel(c, rr) {
  if (c.type === 'text') return String(c.text || '').slice(0, 30);
  const m = (rr.media || []).find(x => x.id === c.mediaId);
  return m ? m.name : c.shape ? c.name || '도형' : c.type;
}
const r3 = (v) => typeof v === 'number' ? +v.toFixed(3) : v;
function diffRoots(a, b) {
  const A = flatClips(a), B = flatClips(b), ch = [];
  const trName = (rr, id) => { const all = []; const walk = (x) => { for (const t of x.tracks || []) all.push(t); for (const c of x.clips || []) if (c.type === 'compound') walk(c); }; walk(rr); const t = all.find(t => t.id === id); return t ? t.name : id; };
  for (const [id, { c, parent }] of B) {
    const o = A.get(id);
    if (!o) { ch.push({ op: 'add', id, type: c.type, label: clipLabel(c, b), parent, start: r3(c.start), dur: r3(c.dur), track: trName(b, c.track) }); continue; }
    for (const f of LOG_FIELDS) {
      const x = o.c[f], y = c[f];
      if (JSON.stringify(x ?? null) === JSON.stringify(y ?? null)) continue;
      if (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) < 1e-6) continue;
      ch.push({ op: 'set', id, type: c.type, label: clipLabel(c, b), field: f, from: f === 'track' ? trName(a, x) : r3(x), to: f === 'track' ? trName(b, y) : r3(y) });
    }
    if (JSON.stringify(o.c.kfs || null) !== JSON.stringify(c.kfs || null)) ch.push({ op: 'set', id, type: c.type, label: clipLabel(c, b), field: 'kfs', from: Object.keys(o.c.kfs || {}).filter(k => (o.c.kfs[k] || []).length), to: Object.keys(c.kfs || {}).filter(k => (c.kfs[k] || []).length) });
  }
  for (const [id, { c, parent }] of A) if (!B.has(id)) ch.push({ op: 'remove', id, type: c.type, label: clipLabel(c, a), parent, start: r3(c.start), dur: r3(c.dur) });
  const na = JSON.stringify(a.notes || []), nb = JSON.stringify(b.notes || []);
  return { changes: ch, notesChanged: na !== nb };
}
function logEdit(beforeTxt, how) {
  if (!projFolder || !beforeTxt) return;
  const a = JSON.parse(beforeTxt), d = diffRoots(a, root);
  if (!d.changes.length) return;
  const line = { ts: new Date().toISOString(), source: ctlSource || 'user', t: +time.toFixed(3), changes: d.changes };
  if (how) line.how = how;                     // 'undo' | 'redo' — 되돌린 것도 남겨야 최종 손봄이 맞게 셈
  fs.appendFileSync(path.join(projFolder, 'edits.jsonl'), JSON.stringify(line) + '\n');
}
// ── 메모별로 바뀐 것 (2026-12-21 사용자 「메모별로 되돌리기 꼭 하고 싶어」) ──
// Claude 고치기(조작 통로) 한 번마다 바뀐 클립의 전·후를 root.noteEdits[메모 id] 에 쌓아 둠 → 메모 탭에서 그 메모로 바뀐 것만 되돌림.
// 메모 id = edit 의 note(없으면 _pending 에 두었다가 다음 note_done 메모로). root 안에 두어서 Ctrl+Z 하면 기록도 같이 되돌아감
let ctlNote = null;
const shallowClip = (c) => { if (c.type !== 'compound') return c; const o = { ...c }; delete o.clips; return o; };   // 복합 클립은 안쪽 빼고 (안쪽은 따로 셈)
function notePatch(a) {
  const A = flatClips(a), B = flatClips(root), before = {}, after = {}, parent = {};
  const same = (x, y) => JSON.stringify(shallowClip(x)) === JSON.stringify(shallowClip(y));
  for (const [id, { c, parent: pa }] of B) { const o = A.get(id); if (!o || !same(o.c, c)) { after[id] = clone(o ? shallowClip(c) : c); if (o) before[id] = clone(shallowClip(o.c)); parent[id] = pa; } }
  for (const [id, { c, parent: pa }] of A) if (!B.has(id)) { before[id] = clone(c); parent[id] = pa; }
  const ta = (a.tracks || []).map(t => t.id), tb = (root.tracks || []).map(t => t.id);
  const addedTracks = (root.tracks || []).filter(t => !ta.includes(t.id)).map(t => t.id);
  const removedTracks = (a.tracks || []).map((t, i) => ({ t: clone(t), i })).filter(x => !tb.includes(x.t.id));
  if (!Object.keys(before).length && !Object.keys(after).length && !addedTracks.length && !removedTracks.length) return null;
  return { at: Date.now(), before, after, parent, addedTracks, removedTracks };
}
function recordNotePatch(beforeTxt) {
  if (ctlSource !== 'claude' || !beforeTxt) return;
  const pt = notePatch(JSON.parse(beforeTxt)); if (!pt) return;
  root.noteEdits = root.noteEdits || {};
  const k = ctlNote || '_pending'; (root.noteEdits[k] = root.noteEdits[k] || []).push(pt);
}
const notePatches = (id) => (root && root.noteEdits && root.noteEdits[id]) || [];
// 그 메모로 바뀐 것 되돌리기. 그 뒤 사용자가 같은 클립을 또 고쳤으면(지금 모양 ≠ Claude가 바꾼 모양) 그 클립은 건드리지 않고 셈
function revertNote(id) {
  const ps = notePatches(id).slice().reverse(); let done = 0, skip = 0;
  const same = (x, y) => JSON.stringify(shallowClip(x)) === JSON.stringify(shallowClip(y));
  for (const pt of ps) {
    const ids = new Set([...Object.keys(pt.before), ...Object.keys(pt.after)]);
    for (const cid of ids) {
      const cur = flatClips(root).get(cid), b = pt.before[cid], a = pt.after[cid];
      const host = (pid) => pid ? (flatClips(root).get(pid) || {}).c : root;
      if (a && !b) {   // Claude가 넣은 것 → 뺌
        if (!cur) continue; if (!same(cur.c, a)) { skip++; continue; }
        const h = host(cur.parent); if (h && h.clips) { h.clips = h.clips.filter(x => x.id !== cid); done++; }
      } else if (!a && b) {   // Claude가 뺀 것 → 다시 넣음
        if (cur) { skip++; continue; }
        const h = host(pt.parent[cid]); if (h && h.clips) { h.clips.push(clone(b)); done++; } else skip++;
      } else if (a && b) {   // Claude가 바꾼 것 → 전 모양으로
        if (!cur) { skip++; continue; } if (!same(cur.c, a)) { skip++; continue; }
        for (const k of Object.keys(cur.c)) if (k !== 'clips' && !(k in b)) delete cur.c[k];
        Object.assign(cur.c, clone(b)); done++;
      }
    }
    for (const tid of pt.addedTracks || []) if (!flatClips(root).size || ![...flatClips(root).values()].some(x => x.c.track === tid)) root.tracks = (root.tracks || []).filter(t => t.id !== tid);   // 넣었던 빈 줄 치움
    for (const { t, i } of (pt.removedTracks || []).slice().reverse()) if (!(root.tracks || []).some(x => x.id === t.id)) root.tracks.splice(Math.min(i, root.tracks.length), 0, clone(t));
  }
  delete root.noteEdits[id];
  return { done, skip };
}
const _commit = commit;
commit = function (before) {
  _commit(before);
  try { logEdit(before); } catch (e) { console.warn('손봄 기록 실패', e); }
  try { recordNotePatch(before); } catch (e) { console.warn('메모별 기록 실패', e); }
};
const _undo = undo, _redo = redo;
undo = function () { const b = undoStack.length ? snapshot() : null; _undo(); try { if (b) logEdit(b, 'undo'); } catch (e) { console.warn(e); } };
redo = function () { const b = redoStack.length ? snapshot() : null; _redo(); try { if (b) logEdit(b, 'redo'); } catch (e) { console.warn(e); } };

// ───────────────────────── 3) 조작 통로 (Claude MCP 서버가 씀) ─────────────────────────
const ctlHttp = require('http'), ctlCrypto = require('crypto');
let ctl = null, ctlFile = null, ctlExport = null;

function waitFramesReady(ms) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const tick = () => {
      const busy = R.leafClips(project).some(c => c.type === 'video' && R.isActive(c, time) && !LIVE.settled(mediaById(c.mediaId), c, time)) || [...player.els.entries()].some(([id, e]) => { const c = project.clips.find(x => x.id === id); return c && R.isActive(c, time) && (e.el.seeking || e.el.readyState < 2); }) || R.leafClips(project).some(c => vpHandles(c) && R.isActive(c, time) && VP.busy(c));
      if (!busy || performance.now() - t0 > ms) { setTimeout(resolve, 50); return; }   // 화면 다시 그리기(requestAnimationFrame)를 기다리면 창을 최소화했을 때 영원히 안 옴
      setTimeout(tick, 40);
    };
    setTimeout(tick, 60);
  });
}
// 효과 범위: 'main'·null = 메인 영상 칸(기본), 'full' = 화면 전체, {x,y,w,h} = 직접 (가운데 -1~1·y 위가 +, 폭·높이 화면 대비 0~1)
function setRange(c, r) {
  if (r == null || r === 'main') delete c.range;
  else if (r === 'full') c.range = 'full';
  else if (typeof r === 'object') c.range = { x: +r.x || 0, y: +r.y || 0, w: Math.max(0.02, Math.min(2, r.w == null ? 1 : +r.w)), h: Math.max(0.02, Math.min(2, r.h == null ? 1 : +r.h)) };
  else throw new Error('range 는 "main"·"full"·{x,y,w,h} 중 하나');
}
// 효과 칸 키프레임: [{at(타임라인 초), x?, y?, w?, h?}] — 빠진 값은 그 시각의 지금 칸 값. null·[] = 키프레임 빼기(지금 칸 그대로)
function setRangeKfs(c, list) {
  if (!list || !list.length) { if (c.kfs) { delete c.kfs.range; if (!Object.keys(c.kfs).length) delete c.kfs; } return; }
  if (!c.range || typeof c.range !== 'object') throw new Error('range_kfs 는 range 가 {x,y,w,h} 칸일 때만 (range 도 같이 주세요)');
  const base = { x: +c.range.x || 0, y: +c.range.y || 0, w: c.range.w == null ? 1 : +c.range.w, h: c.range.h == null ? 1 : +c.range.h };
  const ks = list.map(k => {
    const at = k.at != null ? +k.at : NaN; if (!isFinite(at)) throw new Error('range_kfs 항목에 at(타임라인 초)이 있어야 해요');
    const v = { t: +Math.max(0, Math.min(c.dur, at - c.start)).toFixed(4) };
    for (const n of ['x', 'y', 'w', 'h']) v[n] = k[n] != null ? +k[n] : base[n];
    v.w = Math.max(0.02, Math.min(2, v.w)); v.h = Math.max(0.02, Math.min(2, v.h)); return v;
  }).sort((a, b) => a.t - b.t);
  c.kfs = c.kfs || {}; c.kfs.range = ks;
}
function clipSummary(c) {
  const tr = trackById(c.track) || {}, m = mediaById(c.mediaId);
  const o = { id: c.id, type: c.type, track: tr.name || c.track, main: !!tr.main, start: r3(c.start), end: r3(c.start + c.dur), dur: r3(c.dur) };
  if (c.type === 'text') { o.text = c.text; if (c.fx) o.fx = c.fx; if (c.special) o.special = true; }
  if (m) o.media = m.name;
  if (c.shape) o.shape = c.shape;   // 도형
  if (c.type === 'video' || c.type === 'audio') { o.in = r3(c.in || 0); if ((c.speed || 1) !== 1) o.speed = r3(c.speed); if (c.volume != null && c.volume !== 1) o.volume = r3(c.volume); if (c.noAudio) o.noAudio = true; }
  if (c.type !== 'audio' && c.type !== 'effect') { o.x = r3(c.x || 0); o.y = r3(c.y || 0); o.scale = r3(c.scale == null ? 1 : c.scale); }
  if (c.type === 'text' && c.anim) o.anim = c.anim;
  if (R.adjOf(c)) o.adj = c.adj;   // 색 조정
  if (transOf(c)) o.trans = { type: c.trans.type, dur: r3(c.trans.dur), ...(c.trans.dir ? { dir: c.trans.dir } : {}) };   // 앞 컷과의 화면 전환
  if (c.type === 'effect') { o.fx = c.fx; o.name = (R.EFFECTS[c.fx] || {}).name; o.range = c.range || 'main'; if (c.kfs && c.kfs.range && c.kfs.range.length) o.range_kfs = c.kfs.range.map(k => ({ at: r3(c.start + k.t), x: r3(k.x), y: r3(k.y), w: r3(k.w), h: r3(k.h) })); if (c.eff && Object.keys(c.eff).length) o.eff = c.eff; }
  if (c.type === 'compound') { o.clips = (c.clips || []).length; o.inner = allClipsDeep(c.clips || []).filter(x => x.type === 'text').map(x => ({ id: x.id, text: x.text })); }   // 안쪽 글자는 set 으로 고칠 수 있음
  const k = Object.keys(c.kfs || {}).filter(g => (c.kfs[g] || []).length); if (k.length) o.keyframes = k;
  return o;
}
// 등장 효과 넣기 (app.js applyTextFx 의 한 클립 몫, 되돌리기 기록은 edit 이 한 번에)
function putTextFx(c, opts) {
  stripTextFx(c);
  const fx = textFxFor(c, opts);
  if (!fx.scale.length && !fx.pos) return;
  c.kfs = c.kfs || {};
  if (fx.scale.length) c.kfs.scale = fx.scale;
  if (fx.pos) c.kfs.pos = fx.pos;
  c.fx = fx.pos ? 'bang' : 'pop';
}
// 템플릿(복합 클립) 안쪽 클립 찾기: { clip, parent(가장 바깥 복합 클립) }
function innerClip(id) {
  for (const top of project.clips) {
    if (!top.clips) continue;
    const hit = allClipsDeep(top.clips).find(x => x.id === id);
    if (hit) return { clip: hit, parent: top };
  }
  return null;
}
function findTrack(v) { return project.tracks.find(t => t.id === v || t.name === v); }
// 소리·영상 파일: 경로로 미디어 찾기, 바뀐 파일 다시 재기 (add_audio · reload_media · open)
const normPath = (a) => path.resolve(String(a).trim().replace(/^["']|["']$/g, '')).normalize('NFC').toLowerCase();   // 구분자·대소문자·한글 조합형(NFD) 차이 무시
const samePath = (a, b) => normPath(a) === normPath(b);
function fileKey(f) { try { const st = fs.statSync(f); return st.dev + ':' + st.ino; } catch { return null; } }
function mediaByPath(f) {
  const ms = project.media.filter(m => !m.builtin && m.path);
  const hit = ms.find(m => samePath(m.path, f)); if (hit) return hit;
  const k = fileKey(f); return k ? ms.find(m => fileKey(m.path) === k) : undefined;   // 글자가 달라도 같은 파일이면
}
// probe 결과(pr)를 미디어에 넣음. 길이·소리가 바뀌었으면 true
function applyProbe(m, pr) {
  const changed = Math.abs((m.duration || 0) - pr.duration) > 1e-3 || !!m.hasAudio !== !!pr.hasAudio;
  m.duration = pr.duration; m.hasAudio = pr.hasAudio; m.audioCodec = pr.audioCodec;
  return changed;
}
// 파일이 바뀐 미디어의 미리듣기·파형·장면 캐시를 버림 (캐시 파일 이름엔 크기·수정 시각이 들어 있어 새로 만들어짐)
function forgetMediaCache(m) {
  const p = resolveMediaPath(m);
  peaksMem.delete(p); stripMem.delete(p); proxyCache.delete(p); vproxyCache.delete(p); analyzing.delete(p);
  for (const k of [...partLists.keys()]) if (k.startsWith(p + '|')) partLists.delete(k);
}
async function probeFile(f) {
  if (!f || !fs.existsSync(f)) throw new Error('파일이 없어요: ' + f);
  const pr = await probe(f);
  if (!pr.ok) throw new Error('ffmpeg 를 찾을 수 없어요');
  if (!pr.hasAudio && !pr.hasVideo) throw new Error('소리·영상이 없는 파일이에요: ' + f);
  return pr;
}
function applyOp(op, out) {
  const get = (id) => { const c = project.clips.find(x => x.id === id); if (!c) throw new Error(innerClip(id) ? `${id} 는 템플릿(복합 클립) ${innerClip(id).parent.id} 안의 클립이에요 — 안쪽 클립은 set 으로 글자·모양·위치만 고칠 수 있어요` : '없는 클립: ' + id); return c; };
  switch (op.op) {
    case 'set': {
      const inner = project.clips.some(x => x.id === op.id) ? null : innerClip(op.id);   // 템플릿(복합 클립) 안쪽: 글자·모양·위치만
      if (inner && op.parent && inner.parent.id !== op.parent) throw new Error(`${op.id} 는 ${op.parent} 가 아니라 ${inner.parent.id} 안에 있어요`);
      if (inner) { const bad = ['track', 'start', 'dur', 'speed', 'in'].filter(k => op[k] != null); if (bad.length) throw new Error(`템플릿 안쪽 클립 ${op.id} 는 ${bad.join('·')} 를 못 바꿔요 (바깥 ${inner.parent.id} 를 고치세요)`); }
      const c = inner ? inner.clip : get(op.id), tr = inner ? {} : (trackById(c.track) || {});
      if (op.track != null) { const t = findTrack(op.track); if (!t) throw new Error('없는 트랙: ' + op.track); c.track = t.id; }
      if (op.text != null) { const nt = String(op.text); if (c.type === 'text') { c.spans = adjustSpans(c.spans || [], c.text || '', nt); if (c.fontSpans) c.fontSpans = adjustSpans(c.fontSpans, c.text || '', nt); } c.text = nt; if (c.fitWidth) fitTextWidth(c); }   // 부분 색 범위를 글자에 맞춰 옮기고, 제목 폭 맞추기면 크기 다시
      for (const f of ['color', 'size', 'font', 'opacity', 'rot', 'maxWidth']) if (op[f] != null) c[f] = op[f];
      for (const f of ['stroke', 'shadow', 'bg', 'glow']) if (op[f] !== undefined && c.type === 'text') { if (op[f] === null) c[f] = null; else c[f] = Object.assign({}, c[f] || {}, op[f]); }   // 글자 테두리·그림자·배경 상자 (null = 빼기, 객체 = 그 값만 바꾸기)
      if (op.anim !== undefined && c.type === 'text') {   // 글자 애니메이션 (null = 빼기, in/out 에 null = 그쪽만 빼기)
        if (op.anim === null) delete c.anim;
        else {
          const a = Object.assign({}, c.anim || {});
          for (const k of ['in', 'out']) if (op.anim[k] !== undefined) { if (op.anim[k] && !R.TEXT_ANIMS[op.anim[k]]) throw new Error(`없는 애니메이션: ${op.anim[k]} (state 의 text_anims 참고)`); if (op.anim[k] && !['both', k].includes(R.TEXT_ANIMS[op.anim[k]].side)) throw new Error(`${op.anim[k]} 는 ${k} 에 못 씀`); a[k] = op.anim[k] || undefined; }
          for (const k of ['inDur', 'outDur']) if (op.anim[k] !== undefined) a[k] = op.anim[k] == null ? undefined : Math.max(0.05, +op.anim[k]);
          if (op.anim.cursor !== undefined) a.cursor = op.anim.cursor == null ? undefined : String(op.anim.cursor);
          if (op.anim.blink !== undefined) a.blink = op.anim.blink === false ? false : undefined;
          for (const k of Object.keys(a)) if (a[k] === undefined) delete a[k];
          if (a.in || a.out) c.anim = a; else delete c.anim;
        }
      }
      if (op.range !== undefined && c.type === 'effect') setRange(c, op.range);
      if (op.eff && c.type === 'effect') { const d = ((R.EFFECTS[c.fx] || {}).def || {}); c.eff = c.eff || {}; for (const k of Object.keys(d)) if (op.eff[k] !== undefined) { if (op.eff[k] === null) delete c.eff[k]; else c.eff[k] = +op.eff[k]; } }   // 효과 값 (null = 기본값으로)
      for (const f of ['muted', 'noAudio']) if (op[f] != null) c[f] = !!op[f];
      if (op.in != null) c.in = Math.max(0, +op.in);
      if (op.start != null) c.start = Math.max(0, +op.start);
      if (op.speed != null) changeLenWithRipple(c, () => setSpeed(c, clamp(+op.speed, 0.1, 10)));
      if (op.dur != null) { const d = Math.max(1 / fps(), +op.dur); if (tr.main) changeLenWithRipple(c, () => { c.dur = d; }); else c.dur = d; }
      if (op.volume != null) { const v = Math.max(0, +op.volume), k = c.kfs && c.kfs.volume; if (k && k.length) { const r = v / (c.volume == null ? 1 : c.volume || 1); c.kfs.volume = k.map(q => ({ ...q, v: q.v * r })); } c.volume = v; }
      if (op.x != null || op.y != null) {
        const dx = op.x != null ? +op.x - (c.x || 0) : 0, dy = op.y != null ? +op.y - (c.y || 0) : 0;
        if (c.kfs && c.kfs.pos && c.kfs.pos.length) c.kfs.pos = c.kfs.pos.map(k => ({ ...k, x: k.x + dx, y: k.y + dy }));
        c.x = (c.x || 0) + dx; c.y = (c.y || 0) + dy;
      }
      if (op.scale != null) { const s = +op.scale, base = c.scale == null ? 1 : c.scale; if (c.kfs && c.kfs.scale && c.kfs.scale.length && base) c.kfs.scale = c.kfs.scale.map(k => ({ ...k, v: k.v * s / base })); c.scale = s; }
      if (op.range_kfs !== undefined && c.type === 'effect') setRangeKfs(c, op.range_kfs);
      out.push(inner ? inner.parent.id : c.id); break;
    }
    case 'global_speed': {   // 전체 배속 바꾸기(앱 「메뉴 → 전체 배속 바꾸기」와 같음): {op, to} — 컷편집 배속은 그대로, 모든 클립(템플릿 안쪽 포함) 한 번에
      if (scopePath.length) throw new Error('global_speed: 복합 클립 안이 아니라 맨 바깥에서');
      const r = applyGlobalSpeed(+op.to); op._gs = r; break;
    }
    case 'shift': { for (const id of op.ids) { const c = get(id); c.start = Math.max(0, c.start + (+op.by)); out.push(id); } break; }
    case 'split': {
      const c = get(op.id), t = +op.t;
      if (!(t > c.start + 1e-3 && t < c.start + c.dur - 1e-3)) throw new Error(`자를 시각 ${t}초가 클립 ${c.id} 안(${r3(c.start)}~${r3(c.start + c.dur)})이 아님`);
      out.push(c.id, splitClip(c, t).id); break;
    }
    case 'delete': { const ids = new Set(op.ids); for (const id of ids) get(id); project.clips = project.clips.filter(c => !ids.has(c.id)); break; }
    case 'add_text': {
      const like = op.like ? get(op.like) : project.clips.find(c => c.type === 'text' && !c.special);
      const c = Object.assign(clone(TEXT_BASE), like ? clone(like) : {}, { id: 'c' + uid(), text: String(op.text || ''), start: +op.start, dur: +(op.dur || 2) });
      const likeFx = !!(like && (like.fx || (like.kfs && like.kfs.scale && like.kfs.scale.length)));
      delete c.kfs; delete c.fx;
      if (like && like.kfs && like.kfs.scale && like.kfs.scale.length) c.scale = R.transformAt({ ...like, kfs: { scale: like.kfs.scale } }, like.start + like.dur).scale;   // 등장 효과 중간 크기가 아니라 제 크기
      c.track = op.track && findTrack(op.track) ? findTrack(op.track).id : (like && !overlaps({}, like.track, c.start, c.dur) ? like.track : freeTrackFor('text', c.start, c.dur));   // 따온 자막 줄이 그 시각에 차 있으면 빈 줄로 (겹쳐 놓지 않음, 2026-12-23)
      if (op.fx === true || (op.fx !== false && likeFx)) putTextFx(c, { pop: true, bang: true });   // 따온 자막에 등장 효과가 있으면 새 자막에도 (fx:false 면 안 넣음)
      project.clips.push(c); fontsOfClip(c).forEach(ensureFont); out.push(c.id); break;
    }
    case 'add_effect': {   // 효과 클립: {op, fx?(효과 이름, 없으면 첫 효과 — state 의 effects 에 목록), at(가운데 시각) 또는 start, dur?, track?, eff?(그 효과의 값들)} — 효과 줄보다 아래 줄에만 걸림. 효과는 개인 파일 userData/my-effects.js 에 있음
      const fx = op.fx || Object.keys(R.EFFECTS).find(k => !R.EFFECTS[k].builtin) || Object.keys(R.EFFECTS)[0], E = R.EFFECTS[fx]; if (!E) throw new Error('없는 효과: ' + fx + ' (있는 것: ' + Object.keys(R.EFFECTS).join(', ') + ')');
      const dur = +(op.dur || E.dur), center = op.at != null ? +op.at : op.start != null ? +op.start + (E.anchor === 'start' ? 0 : dur / 2) : NaN;   // anchor 'start' 효과(모자이크 등)는 at = 시작 시각
      if (!isFinite(center)) throw new Error('add_effect 에는 at(가운데 시각) 이나 start 가 있어야 해요');
      let tr = null; if (op.track != null) { tr = findTrack(op.track); if (!tr) throw new Error('없는 트랙: ' + op.track); }
      const c = placeEffectClip(fx, center, dur, tr);
      if (tr && overlaps(c, tr.id)) { project.clips = project.clips.filter(x => x !== c); throw new Error(`트랙 ${tr.name} 의 그 시각에 다른 클립이 있어요`); }
      if (op.eff && typeof op.eff === 'object') { c.eff = {}; for (const k of Object.keys(E.def)) if (op.eff[k] != null) c.eff[k] = +op.eff[k]; }
      if (op.range !== undefined) setRange(c, op.range);
      if (op.range_kfs !== undefined) setRangeKfs(c, op.range_kfs);
      out.push(c.id); break;
    }
    case 'text_fx': {   // 자막 등장 효과(앱 「등장 효과」 버튼과 같음): {op, ids, pop?(기본 true), bang?(기본 true, 「!」 떨림), remove?(true 면 효과 빼기)}
      for (const id of op.ids || []) {
        const c = get(id); if (c.type !== 'text') throw new Error('자막이 아님: ' + id);
        if (op.remove) stripTextFx(c); else putTextFx(c, { pop: op.pop !== false, bang: op.bang !== false });
        out.push(id);
      }
      break;
    }
    case 'add_audio': {   // 새 소리 파일을 타임라인에: {op, path, start, in?, dur?, track?, volume?}
      const f = path.resolve(String(op.path || '')), pr = op._pr;
      let m = mediaByPath(f);
      if (m) { if (applyProbe(m, pr)) op._reloaded = m; }
      else { m = { id: 'm' + uid(), path: f, name: path.basename(f), type: 'audio', duration: pr.duration, w: 0, h: 0, hasAudio: pr.hasAudio, audioCodec: pr.audioCodec }; project.media.push(m); }
      const inn = Math.max(0, +(op.in || 0)), start = Math.max(0, +op.start);
      if (!(op.start != null && isFinite(start))) throw new Error('add_audio: start(초)가 필요해요');
      if (inn >= m.duration - 1e-3) throw new Error(`add_audio: in ${inn}초가 파일 길이(${r3(m.duration)}초)를 넘어요`);
      const dur = Math.min(op.dur != null ? Math.max(1 / fps(), +op.dur) : Infinity, m.duration - inn);
      let tr;
      if (op.track != null) {
        const t = findTrack(op.track); if (!t) throw new Error('없는 트랙: ' + op.track);
        const hit = project.clips.find(c => c.track === t.id && c.start < start + dur - 1e-3 && c.start + c.dur > start + 1e-3);
        if (hit) throw new Error(`트랙 「${t.name}」 ${r3(start)}~${r3(start + dur)}초에 이미 클립 ${hit.id}가 있어요 (track 을 빼면 빈 오디오 트랙을 찾아 넣음)`);
        tr = t.id;
      } else tr = freeTrackFor('audio', start, dur);
      const c = { id: 'c' + uid(), type: 'audio', mediaId: m.id, track: tr, start, dur, in: inn, speed: 1, volume: op.volume != null ? Math.max(0, +op.volume) : 1, x: 0, y: 0, scale: 1, rot: 0, opacity: 1 };
      project.clips.push(c); out.push(c.id); break;
    }
    case 'reload_media': {   // 파일을 바꾼 뒤 길이·파형 다시 재기: {op, path} 또는 {op, media(미디어 id)} 또는 {op, id(그 파일을 쓰는 클립 id)}
      const m = op._m;
      applyProbe(m, op._pr); op._reloaded = m;   // 길이가 같아도 내용이 바뀌었을 수 있어 캐시는 늘 버림
      for (const c of project.clips) if (c.mediaId === m.id) out.push(c.id);
      break;
    }
    default: throw new Error('모르는 작업: ' + op.op);
  }
}
async function rpc(method, p) {
  p = p || {};
  const needOpen = () => { if (homeOpen || !project) throw new Error('프로젝트가 안 열려 있어요 (강냉컷 홈 화면)'); };
  switch (method) {
    case 'state': {
      if (homeOpen || !project) return { open: false, projects: listProjects().slice(0, 10).map(x => ({ name: x.name, modified: x.modified })) };
      const notes = (root.notes || []);
      const effects = Object.keys(R.EFFECTS).length ? Object.entries(R.EFFECTS).map(([fx, E]) => ({ fx, name: E.name, dur: E.dur, def: E.def })) : undefined;
      const text_anims = Object.entries(R.TEXT_ANIMS).map(([key, A]) => ({ key, name: A.name, side: A.side, ...(A.cursor ? { cursor: true } : {}), ...(A.mine ? { mine: true } : {}) }));
      return { open: true, effects, text_anims, name: root.name, speedup: globalSpeedNow(), folder: projFolder, scope: scopePath.length ? 'compound' : 'root', time: r3(time), duration: r3(R.projectDuration(project)), playing: player.playing, fps: fps(), size: [project.width, project.height], selection, tracks: project.tracks.map(t => ({ id: t.id, name: t.name, type: t.type, main: !!t.main, clips: project.clips.filter(c => c.track === t.id).length })), notes: { open: notes.filter(n => !n.done).length, done: notes.filter(n => n.done).length } };
    }
    case 'clips': {
      needOpen();
      let cs = project.clips.slice();
      if (p.from != null) cs = cs.filter(c => c.start + c.dur > +p.from);
      if (p.to != null) cs = cs.filter(c => c.start < +p.to);
      if (p.type) cs = cs.filter(c => c.type === p.type);
      if (p.track) { const t = findTrack(p.track); cs = cs.filter(c => t && c.track === t.id); }
      if (p.ids) cs = cs.filter(c => p.ids.includes(c.id));
      return cs.sort((a, b) => a.start - b.start).map(clipSummary);
    }
    case 'clip': { needOpen(); const c = project.clips.find(x => x.id === p.id); if (!c) throw new Error('없는 클립: ' + p.id); return c; }
    case 'seek': { needOpen(); if (player.playing) player.pause(); seek(+p.t); return { time: r3(time) }; }
    case 'select': { needOpen(); selection = (p.ids || []).filter(id => project.clips.some(c => c.id === id)); renderTimeline(); renderInspector(); requestDraw(); if (selection[0]) { const c = project.clips.find(x => x.id === selection[0]); try { revealClip(c); } catch { } } return { selection }; }
    case 'snapshot': {
      needOpen();
      if (p.t != null) { if (player.playing) player.pause(); seek(+p.t); }
      await waitFramesReady(4000);
      const W = project.width, H = project.height, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      R.renderFrame(cv.getContext('2d'), project, time, sourceFor, { scale: 1 });
      const w = Math.max(120, Math.min(W, +(p.width || 540))), h = Math.round(H * w / W);
      const sm = document.createElement('canvas'); sm.width = w; sm.height = h; sm.getContext('2d').drawImage(cv, 0, 0, w, h);
      return { time: r3(time), width: w, height: h, png: sm.toDataURL('image/png').split(',')[1] };
    }
    case 'edit': {
      needOpen();
      if (!Array.isArray(p.ops) || !p.ops.length) throw new Error('ops가 비었어요');
      for (const op of p.ops) {   // 파일 재기(ffmpeg)는 기다려야 해서 먼저 해 둠
        if (op.op === 'add_audio') op._pr = await probeFile(path.resolve(String(op.path || '')));
        if (op.op === 'reload_media') {
          const m = op.media ? project.media.find(x => x.id === op.media) : op.id ? mediaById((project.clips.find(x => x.id === op.id) || {}).mediaId) : op.path ? mediaByPath(String(op.path)) : null;
          if (!m) throw new Error('reload_media: 그 미디어를 못 찾았어요 (path · media · id 중 하나). 받은 것: ' + JSON.stringify({ path: op.path, media: op.media, id: op.id }) + ' · 비슷한 미디어: ' + JSON.stringify(project.media.filter(x => x.path && op.path && path.basename(x.path).toLowerCase() === path.basename(String(op.path)).toLowerCase()).map(x => ({ id: x.id, path: x.path }))));
          op._m = m; op._pr = await probeFile(resolveMediaPath(m));
        }
      }
      const before = snapshot(), touched = [];
      try { for (const op of p.ops) applyOp(op, touched); }
      catch (e) { root = JSON.parse(before); applyScope(); afterLoad(); throw e; }   // 하나라도 틀리면 통째로 되돌림
      compactMain();
      const reloaded = p.ops.map(op => op._reloaded).filter(Boolean);
      for (const m of reloaded) forgetMediaCache(m);
      if (reloaded.length) { player.resetAll(); renderMediaList(); }
      ctlSource = 'claude'; ctlNote = p.note ? String(p.note) : null;   // 메모를 처리하는 고치기면 그 메모에 기록
      try { commit(before); } finally { ctlSource = null; ctlNote = null; }
      selection = [...new Set(touched)].filter(id => project.clips.some(c => c.id === id));
      renderTimeline(); renderInspector(); requestDraw();
      if (p.label) toast('Claude: ' + p.label, 3000);
      const gs = p.ops.map(op => op._gs).filter(Boolean).pop();
      return { ok: true, ...(gs ? { global_speed: { from: gs.from, to: gs.to, duration: r3(R.projectDuration(root)) } } : {}), touched: selection, clips: selection.map(id => clipSummary(project.clips.find(c => c.id === id))) };
    }
    case 'undo': { needOpen(); ctlSource = 'claude'; try { undo(); } finally { ctlSource = null; } return { ok: true }; }
    case 'redo': { needOpen(); ctlSource = 'claude'; try { redo(); } finally { ctlSource = null; } return { ok: true }; }
    case 'notes': {   // 기본 = 「요청」(사용자가 남긴 메모)만 — Claude가 자기가 남긴 확인 필요·메모를 다시 읽지 않게. who: user(기본)·claude·all
      needOpen(); const who = p.who || 'user';
      const ns = (root.notes || []).filter(n => n.kind !== 'brief' && (who === 'all' || (who === 'claude') === (n.by === 'claude' || n.kind === 'fix' || n.kind === 'decision')));
      if (p.all) return ns;
      const open = ns.filter(n => !n.done), picked = who === 'user' ? open.filter(n => n.ask) : [];
      return picked.length ? picked : open;   // 사용자가 「이번에 맡길 것」을 골라 뒀으면 그것만 (2026-12-21)
    }
    case 'note_add': { needOpen(); const before = snapshot(); const n = { id: 'n' + uid(), t: +(+p.t).toFixed(3), text: String(p.text || ''), done: false, reply: '', at: Date.now(), by: 'claude', ...(['brief', 'fix', 'decision'].includes(p.kind) ? { kind: p.kind } : {}), ...(['edit', 'sub', 'narr', 'sound', 'screen', 'plan', 'etc'].includes(p.area) ? { area: p.area } : {}) }; notesOf().push(n); notesOf().sort((a, b) => a.t - b.t); ctlSource = 'claude'; try { commit(before); } finally { ctlSource = null; } renderTimeline(); return n; }
    case 'skill_add': { const v = putSkill(p); toast(`「${v.name}」 스킬 버튼이 생겼어요 — 클로드 탭에 있어요`, 5000); return { ok: true, id: v.id, name: v.name, tokens: v.ops ? 0 : 'Claude' }; }   // 클로드 탭(skills.js)에 버튼 더하기
    case 'note_done': {
      needOpen(); const n = notesOf().find(x => x.id === p.id); if (!n) throw new Error('없는 메모: ' + p.id);
      const before = snapshot(); n.done = p.done !== false; if (p.reply != null) n.reply = String(p.reply); if (n.done) delete n.ask;
      if (n.done && root.noteEdits && root.noteEdits._pending) { (root.noteEdits[n.id] = root.noteEdits[n.id] || []).push(...root.noteEdits._pending); delete root.noteEdits._pending; }   // note 를 안 준 고치기는 이 메모 것으로
      ctlSource = 'claude'; try { commit(before); } finally { ctlSource = null; } renderTimeline(); return n;
    }
    case 'edit_log': {
      needOpen(); const f = projFolder && path.join(projFolder, 'edits.jsonl');
      if (!f || !fs.existsSync(f)) return [];
      let lines = fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      if (p.source) lines = lines.filter(l => l.source === p.source);
      return lines.slice(-(+p.limit || 50));
    }
    case 'save': { needOpen(); writeProjectFiles(false); return { file: filePath }; }
    case 'export_phone': {   // 폰 앱용 파일(.kangcut.zip) — 앱 「메뉴 → 폰으로 보내기」와 같음. 끝날 때까지 기다림(영상 길이에 따라 수십 초~몇 분)
      needOpen();
      const out = p.out ? path.resolve(String(p.out)) : path.join(PATHS.videos, (root.name || '프로젝트').replace(/[\\/:*?"<>|]/g, '_') + '.kangcut.zip');
      return await exportForPhone(out);
    }
    case 'whoami': return ctlInfo();
    case 'find_project': { const h = findProjectHit(p); return { name: h.name, folder: h.folder }; }
    case 'new_window': { const h = findProjectHit(p); return { win: await ipcRenderer.invoke('new-window', h.folder), folder: h.folder }; }
    case 'new_project': {   // 홈 화면인 창에서 새 프로젝트 만들고 엶: {name?}
      if (!homeOpen) throw new Error('이 창은 프로젝트를 열고 있어요 — 홈 화면인 창에서만 만들 수 있어요');
      createProject(null, p.name ? String(p.name) : undefined); showEditor(); afterLoad(); updateTitle(); ctlPublish();
      return { name: root.name, folder: projFolder };
    }
    case 'import_media': {   // 파일을 미디어로 가져오고 타임라인 「영상」 줄에 차례로 놓기: {paths, timeline?(기본 true), start?(기본 영상 끝)}
      needOpen();
      const paths = (p.paths || []).map(x => path.resolve(String(x)));
      const miss = paths.filter(x => !fs.existsSync(x));
      if (!paths.length || miss.length) throw new Error('파일이 없어요: ' + (miss.join(', ') || '(paths 비었음)'));
      await importFiles(paths);
      const placed = [];
      if (p.timeline !== false) {
        let t = p.start != null ? +p.start : Math.max(0, ...project.clips.filter(c => c.type === 'video' || c.type === 'image').map(c => c.start + c.dur));
        ctlSource = 'claude';
        try {
          for (const x of paths) {
            const m = project.media.find(mm => mm.path === x);
            if (!m) continue;
            addMediaClip(m, null, t);
            placed.push(selection[0]); t += m.type === 'image' ? 3 : (m.duration || 3);
          }
        } finally { ctlSource = null; }
      }
      return { imported: paths.length, clips: placed.map(id => clipSummary(project.clips.find(c => c.id === id))) };
    }
    case 'claude_bind': { claudeFolder = projFolder; updateTitle(); ctlPublish(); return ctlInfo(); }
    case 'open': {
      const hit = findProjectHit(p);
      const other = otherWindowWith(hit.folder);
      if (other) throw new Error('그 프로젝트는 다른 강냉컷 창(' + other.win + ')에 열려 있어요');
      // 홈 목록의 프로젝트는 그 폴더를 그대로 엶 (openProject 는 바깥 .ssp 가져오기라 사본이 하나씩 생겼음)
      if (!homeOpen && dirty && projFolder) writeProjectFiles(true);
      await openProjectFolder(hit, true);
      // 여는 김에 파일이 바뀐 소리·영상(길이가 달라진 것)을 다시 잼
      const refreshed = [];
      for (const m of project.media) {
        if (m.builtin || m.type === 'image' || !m.path || !fs.existsSync(m.path)) continue;
        try { const pr = await probe(m.path); if (pr.ok && pr.duration && applyProbe(m, pr)) { forgetMediaCache(m); refreshed.push(m.name); } } catch { }
      }
      if (refreshed.length) { dirty = true; player.resetAll(); renderMediaList(); renderTimeline(); requestDraw(); }
      return { name: root.name, folder: projFolder, refreshed };
    }
    case 'export': {
      needOpen();
      if (exporting || (ctlExport && ctlExport.state === 'running')) throw new Error('이미 내보내는 중이에요');
      const out = p.out || path.join(PATHS.videos, (root.name || '쇼츠').replace(/[\\/:*?"<>|]/g, ' ') + '.mp4');
      const outN = path.resolve(out).toLowerCase();
      if (R.leafClips(root).some(c => { const m = mediaById(c.mediaId); return m && path.resolve(resolveMediaPath(m)).toLowerCase() === outN; })) throw new Error('그 파일은 이 프로젝트의 원본이에요');
      player.pause();
      ctlExport = { state: 'running', out, progress: 0, msg: '', started: Date.now() };
      exporting = true;
      const job = ctlExport;
      exportVideo(out, { scale: 1, fps: root.fps || 30, crf: 18, encoder: fastOn() ? 'auto' : localStorage.getItem('exEnc') || 'auto', fast: fastOn(), loudness: localStorage.getItem('exLoud') !== '0' }, (r, msg) => { job.progress = +r.toFixed(3); job.msg = msg; })
        .then(r => { job.state = r === 'cancel' ? 'cancelled' : 'done'; job.sec = +((Date.now() - job.started) / 1000).toFixed(1); if (job.state === 'done') toast('Claude가 내보냈어요: ' + path.basename(out), 5000); })
        .catch(e => { job.state = 'failed'; job.error = String(e.message || e); })
        .finally(() => { exporting = false; });
      return { started: true, out };
    }
    case 'export_status': return ctlExport || { state: 'none' };
    case 'check': { needOpen(); return runChecksReady(); }
    default: throw new Error('모르는 명령: ' + method);
  }
}
// ── 창 여러 개 (2026-12-18): 창마다 userData/control/w<창 번호>.json 에 {port, token, 창, 프로젝트 폴더, 마지막으로 앞에 온 때}.
//    MCP 서버는 open 한 프로젝트의 창을 기억해 그 창에만 명령. 같은 프로젝트는 한 창에서만 열림(다른 창이면 그 창을 앞으로).
//    옛 control.json 도 한 창(먼저 쓴 창, 그 창이 닫히면 남은 창)이 계속 적음 — 예전 MCP 서버용
let ctlToken = null, ctlWinFile = null, ctlLast = '', ctlFocus = Date.now(), claudeFolder = null;
const ctlDir = () => path.join(PATHS.userData, 'control');
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sameFolder = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function ctlInfo() { return { win: PATHS.winId, pid: process.pid, folder: homeOpen ? null : projFolder, name: homeOpen ? null : (root && root.name), home: !!homeOpen, claude: !homeOpen && sameFolder(claudeFolder, projFolder), focus: ctlFocus }; }
function ctlWindows() {   // 살아 있는 다른 창까지 전부
  const out = []; let names = [];
  try { names = fs.readdirSync(ctlDir()); } catch { return out; }
  for (const n of names) {
    if (!/^w\d+\.json$/.test(n)) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(ctlDir(), n), 'utf8')); if (pidAlive(j.pid)) out.push(j); else fs.unlinkSync(path.join(ctlDir(), n)); } catch { }
  }
  return out;
}
function otherWindowWith(folder) { return ctlWindows().find(w => w.win !== PATHS.winId && sameFolder(w.folder, folder)) || null; }
function findProjectHit(p) {
  const list = listProjects();
  if (p.folder) { const h = list.find(x => sameFolder(x.folder, p.folder)); if (h) return h; throw new Error('그 폴더의 프로젝트가 없어요: ' + p.folder); }
  const q = String(p.name || '');
  const hit = list.find(x => x.name === q) || list.find(x => (x.name || '').includes(q));
  if (!hit) throw new Error('그런 이름의 프로젝트가 없어요: ' + q);
  return hit;
}
function ctlPublish() {
  if (!ctl || !ctl.address()) return;
  const info = { ...ctlInfo(), port: ctl.address().port, token: ctlToken, started: ctlStarted };
  const s = JSON.stringify(info);
  if (s !== ctlLast) { try { fs.mkdirSync(ctlDir(), { recursive: true }); fs.writeFileSync(ctlWinFile, s); ctlLast = s; } catch { } }
}
function ctlLegacy() {
  if (!ctl || !ctl.address()) return;
  const info = { port: ctl.address().port };
  // 옛 control.json: 없거나 그 창이 꺼졌으면 이 창이 맡음
  let cur = null; try { cur = JSON.parse(fs.readFileSync(ctlFile, 'utf8')); } catch { }
  if (!cur || !pidAlive(cur.pid) || (cur.pid === process.pid && cur.port !== info.port)) { try { fs.writeFileSync(ctlFile, JSON.stringify({ port: info.port, token: ctlToken, pid: process.pid, win: PATHS.winId, started: ctlStarted })); } catch { } }
}
let ctlStarted = new Date().toISOString();
window.addEventListener('focus', () => { ctlFocus = Date.now(); ctlPublish(); });
function startControl() {
  if (ctl || (PATHS.cli && PATHS.cli.exportIn)) return;
  const token = ctlToken = ctlCrypto.randomBytes(24).toString('hex');
  ctl = ctlHttp.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    if (req.headers.origin) return send(403, { ok: false, error: 'origin' });            // 웹페이지에서 오는 요청은 막음
    if (req.method !== 'POST' || req.url !== '/rpc') return send(404, { ok: false, error: 'not found' });
    if (req.headers.authorization !== 'Bearer ' + token) return send(401, { ok: false, error: 'token' });
    let body = '';
    req.setEncoding('utf8');   // 한글이 조각 경계에서 깨지지 않게
    req.on('data', d => { body += d; if (body.length > 20e6) req.destroy(); });
    req.on('end', async () => {
      try { const q = JSON.parse(body || '{}'); send(200, { ok: true, result: await rpc(q.method, q.params) }); }
      catch (e) { send(200, { ok: false, error: String(e.message || e) }); }
    });
  });
  ctl.listen(0, '127.0.0.1', () => {
    ctlFile = path.join(PATHS.userData, 'control.json');
    ctlWinFile = path.join(ctlDir(), 'w' + PATHS.winId + '.json');
    ctlPublish(); ctlLegacy(); setInterval(() => { ctlPublish(); ctlLegacy(); }, 1000);
  });
}
window.addEventListener('beforeunload', () => {
  try { if (ctlWinFile) fs.unlinkSync(ctlWinFile); } catch { }
  try { if (ctlFile && JSON.parse(fs.readFileSync(ctlFile, 'utf8')).pid === process.pid) fs.unlinkSync(ctlFile); } catch { }
});
(function waitPaths() { if (PATHS.resources) startControl(); else setTimeout(waitPaths, 200); })();

// ───────────────────────── 4) 자동 점검 (내보내기 전 흔한 실수 찾기) ─────────────────────────
// 말 도중 끊긴 컷 · 1~2프레임 조각 · 메인 영상 빈틈 · 컷 밖으로 나간 자막 · 너무 짧은 자막 · 화면 밖으로 나간 자막 · 너무 크거나 작은 소리
// 목소리 판정 — 쇼츠 도구 tlvoice.py 를 그대로 옮김 (같은 판정이어야 만든 결과가 검사를 그대로 통과함, 2026-12-14 쇼츠 세션 대조)
//   pcm: 원본 s초부터 dur초를 가운데 채널(FC)·8000Hz로 읽어 10ms 칸마다 dB = 20·log10(RMS+1)
const pcmMem = new Map();
function pcmDb(file, s, dur) {
  const key = file + '|' + s.toFixed(3) + '|' + dur.toFixed(3);
  if (pcmMem.has(key)) return pcmMem.get(key);
  const once = (af) => new Promise((res) => {
    const chunks = []; const pr = spawn(FFMPEG, ['-v', 'error', '-ss', s.toFixed(3), '-t', dur.toFixed(3), '-i', file, ...af, '-ar', '8000', '-f', 's16le', '-'], { windowsHide: true });
    pr.stdout.on('data', d => chunks.push(d)); pr.on('error', () => res(null));
    pr.on('close', () => { const b = Buffer.concat(chunks), n = Math.floor((b.length >> 1) / 80), out = new Float32Array(n); for (let i = 0; i < n; i++) { let acc = 0; for (let j = 0; j < 80; j++) { const v = b.readInt16LE((i * 80 + j) * 2); acc += v * v; } out[i] = 20 * Math.log10(Math.sqrt(acc / 80) + 1); } res(n ? out : null); });
  });
  const pr = (async () => (await once(['-af', 'pan=mono|c0=FC'])) || (await once(['-ac', '1'])) || new Float32Array(0))();
  pcmMem.set(key, pr); return pr;
}
const pctl = (arr, q) => { const a = [...arr].sort((x, y) => x - y); if (!a.length) return 0; const r = (a.length - 1) * q, lo = Math.floor(r), hi = Math.ceil(r); return a[lo] + (a[hi] - a[lo]) * (r - lo); };   // numpy.percentile(linear)
// tlvoice.edge_voiced: 원본 t초 앞뒤 0.06초를 읽어 문턱 넘는 칸을 5칸 창으로 다듬고(합 ≥ 2), 앞 [2:6]과 뒤 [6:10]에 모두 목소리면 끊김
async function edgeVoiced(file, t, thr) {
  const db = await pcmDb(file, t - 0.06, 0.12); const raw = [...db].map(x => x > thr ? 1 : 0);
  if (raw.length < 10) return false;
  const sm = raw.map((_, i) => { let s = 0; for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < raw.length) s += raw[j]; return s >= 2; });
  return sm.slice(2, 6).some(Boolean) && sm.slice(6, 10).some(Boolean);
}
const runChecksReady = () => runChecks();
async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all([...Array(Math.min(n, items.length))].map(async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } })); return out; }
async function runChecks() {
  const P = root, F = 1 / (P.fps || 30), W = P.width, H = P.height, out = [];
  const add = (t, kind, msg, c) => out.push({ t: r3(t), kind, msg, id: c ? c.id : null, parent: c && c._parent ? c._parent : null });
  const trk = (c) => (P.tracks.find(t => t.id === c.track) || {});
  const baseTr = R.baseVideoTrack(P);   // 메인 줄이 비어 있으면 컷이 놓인 그 위 줄
  const mains = P.clips.filter(c => baseTr && c.track === baseTr.id && (c.type === 'video' || c.type === 'image' || c.type === 'compound')).sort((a, b) => a.start - b.start);
  const mainEnd = mains.length ? Math.max(...mains.map(c => c.start + c.dur)) : 0;
  // 1~2프레임짜리 조각 (복합 클립 안도)
  const walk = (cs, parent, off) => { for (const c of cs) { if (c.dur <= 2 * F + 1e-4) add(off + c.start, 'tiny', `${Math.round(c.dur / F)}프레임짜리 ${({ video: '영상', audio: '소리', text: '자막', image: '이미지', compound: '복합 클립' })[c.type] || c.type} 조각${parent ? ' (복합 클립 안)' : ''}`, Object.assign({}, c, { _parent: parent })); if (c.type === 'compound') walk(c.clips || [], c.id, off + c.start - (c.in || 0)); } };
  walk(P.clips, null, 0);
  // 메인 영상 빈틈 (검은 화면)
  let cur = 0;
  for (const c of mains) { if (c.start - cur > F * 0.6) add(cur, 'gap', `메인 영상 빈틈 ${((c.start - cur) / F).toFixed(0)}프레임 (${(c.start - cur).toFixed(2)}초) — 검은 화면`, null); cur = Math.max(cur, c.start + c.dur); }
  // 말 도중 끊긴 컷 — 쇼츠 도구 tlvoice.edge_voiced 와 같은 기준(2026-12-14 쇼츠 세션 보고: 배경 소음을 말로 봄):
  //   가운데 채널(FC, 대사 채널) dB, 문턱 = max(55, 배경 15퍼센타일 + 15), 경계 앞뒤 0.04초에 모두 목소리면 끊김
  // 쇼츠 도구 watch_check 와 같은 규칙(2026-12-14 쇼츠 세션 대조):
  //   · 메인 영상 컷끼리의 경계만 (앞 컷 끝 / 뒤 컷 시작) · 원본이 끊김 없이 이어지면 건너뜀
  //   · 그쪽 소리가 100% 미만이면(나레이션 밑으로 줄인 컷) 끊겨도 안 들리니 건너뜀
  //   · 배경 = 메인 영상 컷 전부의 가운데 채널 dB 15퍼센타일, 문턱 = max(55, 배경 + 15)
  //   · 소리를 떼어 낸 컷은 그 자리의 떼어 낸 오디오 클립(같은 원본)을 소리로 봄
  const vmain = mains.filter(c => c.type === 'video');
  const mediaPath = (id) => { const m = (P.media || []).find(q => q.id === id); return m && m.hasAudio ? resolveMediaPath(m) : null; };
  const soundOf = (c) => {
    if (!c.noAudio) return { c, f: mediaPath(c.mediaId), s0: c.in || 0, s1: (c.in || 0) + c.dur * (c.speed || 1), vol: c.muted ? 0 : (c.volume == null ? 1 : c.volume) };
    const a = P.clips.find(x => x.type === 'audio' && x.mediaId === c.mediaId && Math.abs(x.start - c.start) < F * 1.5);
    return a ? { c: a, f: mediaPath(a.mediaId), s0: a.in || 0, s1: (a.in || 0) + a.dur * (a.speed || 1), vol: a.muted ? 0 : (a.volume == null ? 1 : a.volume) } : null;
  };
  const fmtSrc = (t) => { const mm = Math.floor(t / 60), ss = (t - mm * 60).toFixed(2); return `${mm}:${ss.padStart(5, '0')}`; };
  const thrOf = new Map();
  for (const f of new Set(vmain.map(c => mediaPath(c.mediaId)).filter(f => f && fs.existsSync(f)))) {
    const parts = await pool(vmain.filter(c => mediaPath(c.mediaId) === f), 6, (c) => pcmDb(f, c.in || 0, c.dur));
    const vals = []; for (const p of parts) for (const v of p) if (v > 0) vals.push(v);
    thrOf.set(f, Math.max(55, pctl(vals, 0.15) + 15));
  }
  const jobs = [];
  for (let i = 0; i < vmain.length - 1; i++) {
    const g = soundOf(vmain[i]), h = soundOf(vmain[i + 1]), t = vmain[i + 1].start;
    if (g && h && g.f === h.f && Math.abs(h.s0 - g.s1) < 0.02) continue;          // 원본이 이어짐 = 컷 아님
    if (g && g.f && thrOf.has(g.f) && g.vol >= 1) jobs.push({ f: g.f, t: g.s1, thr: thrOf.get(g.f), then: () => add(t, 'cutEnd', `말 도중에 끊김 — 앞 컷 끝에서 목소리(가운데 채널)가 이어져요 · 원본 ${fmtSrc(g.s1)}`, vmain[i]) });
    if (h && h.f && thrOf.has(h.f) && h.vol >= 1) jobs.push({ f: h.f, t: h.s0, thr: thrOf.get(h.f), then: () => add(t, 'cutStart', `말 중간에서 시작 — 컷 시작 앞에서 목소리(가운데 채널)가 이어져 와요 · 원본 ${fmtSrc(h.s0)}`, vmain[i + 1]) });
  }
  const hits = await pool(jobs, 8, (j) => edgeVoiced(j.f, j.t, j.thr));
  jobs.forEach((j, i) => { if (hits[i]) j.then(); });
  // 자막: 컷 밖 · 너무 짧음 · 화면 밖
  for (const c of P.clips) {
    if (c.type !== 'text') continue;
    const tr = trk(c), special = isSpecialText(c) || /제목|템플릿/.test(tr.name || '');
    if (mainEnd && c.start + c.dur > mainEnd + F) add(c.start, 'textOut', `자막이 영상 끝(${mainEnd.toFixed(2)}초)보다 ${(c.start + c.dur - mainEnd).toFixed(2)}초 더 나가요: 「${String(c.text).slice(0, 20)}」`, c);
    if (!special && c.dur < 0.5 && c.dur > 2 * F + 1e-4) add(c.start, 'textShort', `자막이 너무 짧아요 (${c.dur.toFixed(2)}초 — 읽기 어려움): 「${String(c.text).slice(0, 20)}」`, c);
    const tf = R.transformAt(c, c.start + Math.min(c.dur / 2, 0.5)), b = R.textBounds(sctx, c, tf, W, H);
    const cx = W / 2 + tf.x * W / 2, cy = H / 2 - tf.y * H / 2;
    if (cx - b.w / 2 < -2 || cx + b.w / 2 > W + 2 || cy - b.h / 2 < -2 || cy + b.h / 2 > H + 2) add(c.start, 'textWide', `자막이 화면 밖으로 나가요: 「${String(c.text).slice(0, 20)}」`, c);
  }
  // 소리 크기
  for (const c of R.leafClips(P)) {
    if (c.type !== 'audio' && !(c.type === 'video' && !c.noAudio)) continue;
    if (c.muted) continue;
    const v = c.volume == null ? 1 : c.volume;
    if (v > 2) add(c.start, 'loud', `소리를 ${Math.round(v * 100)}%로 키웠어요 — 찢어질 수 있음`, c);
    else if (v > 0 && v < 0.05) add(c.start, 'quiet', `소리가 ${Math.round(v * 100)}%라 거의 안 들려요 (끄려던 거면 소리 끄기)`, c);
  }
  return out.sort((a, b) => a.t - b.t);
}
const CHECK_LABEL = { tiny: '조각', gap: '빈틈', cutEnd: '말 끊김', cutStart: '말 끊김', textOut: '자막 밖', textShort: '짧은 자막', textWide: '화면 밖', loud: '소리 큼', quiet: '소리 작음' };
async function showChecks() {
  if (homeOpen) return;
  if (scopePath.length) exitAllCompounds();
  const box0 = document.querySelector('#tCheck'); box0.disabled = true; toast('검사 중… (말 끊김은 원본 소리를 읽어서 1~3초)', 2500);
  let list; try { list = await runChecksReady(); } finally { box0.disabled = false; }
  document.querySelectorAll('.check-box').forEach(e => e.closest('.modal').remove());
  const m = document.createElement('div'); m.className = 'modal check-modal';
  m.innerHTML = `<div class="modal-box check-box"><h2>검사 ${list.length ? `<span class="warn">${list.length}개</span>` : '— 문제 없음'}</h2>
    ${list.length ? `<div class="mini">줄을 누르면 그 자리로 가서 클립을 골라요. 창은 열어 둔 채 고칠 수 있어요.</div>
    <div class="check-list">${list.map((x, i) => `<div class="check-row" data-i="${i}"><span class="ct">${fmtTC(x.t)}</span><span class="ck ck-${x.kind}">${CHECK_LABEL[x.kind]}</span><span class="cm">${escapeHtml(x.msg)}</span></div>`).join('')}</div>` : '<div class="mini">말 끊김·1~2프레임 조각·빈틈·자막 위치·소리 크기를 봤어요.</div>'}
    <div class="btns">${list.length ? '<button class="c-note ghost-btn">전부 메모로 남기기</button><button class="c-again ghost-btn">다시 검사</button>' : ''}<button class="c-close accent">닫기</button></div></div>`;
  document.body.appendChild(m);
  m.querySelectorAll('.check-row').forEach(r => r.onclick = () => {
    const x = list[+r.dataset.i]; m.querySelectorAll('.check-row.on').forEach(e => e.classList.remove('on')); r.classList.add('on');
    if (player.playing) player.pause();
    seek(x.t);
    const c = x.id && !x.parent && project.clips.find(k => k.id === x.id);
    if (c) { selection = [c.id]; revealClip(c); } else { const sl = Math.max(0, x.t * pps - tlScroll.clientWidth * 0.3); tlScroll.scrollLeft = sl; }
  });
  m.querySelector('.c-close').onclick = () => m.remove();
  if (list.length) {
    m.querySelector('.c-again').onclick = () => showChecks();
    m.querySelector('.c-note').onclick = () => {
      const before = snapshot(), have = new Set(notesOf().map(n => n.t + '|' + n.text));
      let n = 0; for (const x of list) { const text = '[검사] ' + x.msg; if (have.has(r3(x.t) + '|' + text)) continue; notesOf().push({ id: 'n' + uid(), t: r3(x.t), text, done: false, reply: '', at: Date.now(), by: 'check' }); n++; }
      notesOf().sort((a, b) => a.t - b.t); commit(before); renderTimeline(); toast(`메모 ${n}개를 남겼어요 — Claude에게 「메모 처리해」라고 하면 돼요`, 4000); m.remove();
    };
  }
}
document.querySelector('#tCheck').onclick = showChecks;

// ───────────────────────── 5) G = 오른쪽 요소들을 재생 위치(흰 막대)로 당기기 ─────────────────────────
// 흰 막대 오른쪽에서 시작하는 모든 클립(자막·소리·영상)을, 가장 가까운 것과 막대 사이 거리만큼 왼쪽으로 함께 옮김 → 가장 가까운 것이 막대에 딱 붙음
// 막대를 가로지르는 클립이 있는 트랙은 그 클립 끝과 겹치지 않는 만큼만 (모두 같은 만큼 움직여 서로 맞춰 둔 싱크는 그대로)
// 사전 설정(템플릿)은 예외 — 움직이지도, 막지도 않음 (2026-12-14 사용자)
// 지직(효과 클립)과 그 짝 효과음(파일 이름에 「지지직」)은 거리·겹침 계산에서 뺌 (2026-12-18 사용자): 막대를 가로지르는 건 제자리,
// 오른쪽 건 같이 당김, 막대와 가장 가까운 다른 요소 사이(지운 컷 자리)에 남은 건 지움 — 지운 컷에 딸린 이음새라서
const isGlitchClip = (c) => c.type === 'effect' || (c.type === 'audio' && /지지직/.test(((mediaById(c.mediaId) || {}).name || '') + ' ' + (c.name || '')));
function pullToPlayhead() {
  if (homeOpen || !project) return;
  const F = 1 / fps(), t = time, total = R.projectDuration(project);
  const tplClip = (c) => isTemplateClip(c, total) || (trackById(c.track) || {}).name === '템플릿';
  const rightAll = project.clips.filter(c => c.start >= t - 1e-4 && !tplClip(c) && !isLocked(c));
  const right = rightAll.filter(c => !isGlitchClip(c));
  if (!right.length) { toast('흰 막대 오른쪽에 요소가 없어요'); return; }
  let d = Math.min(...right.map(c => c.start)) - t;
  if (d < 1e-4) { toast('가장 가까운 요소가 이미 흰 막대에 붙어 있어요'); return; }
  // 막대를 가로지르는 클립과 겹치지 않게
  let limit = Infinity, blocker = null, blockClip = null;
  for (const tr of project.tracks) {
    const across = project.clips.filter(c => c.track === tr.id && !tplClip(c) && !isLocked(c) && !isGlitchClip(c) && c.start < t - 1e-4 && c.start + c.dur > t + 1e-4);
    const after = right.filter(c => c.track === tr.id);
    if (!across.length || !after.length) continue;
    const room = Math.min(...after.map(c => c.start)) - Math.max(...across.map(c => c.start + c.dur));
    if (room < limit) { limit = room; blocker = tr; blockClip = across.reduce((a, b) => (a.start + a.dur > b.start + b.dur ? a : b)); }
  }
  if (limit < d - 1e-4) {
    const where = `흰 막대가 「${blocker.name}」 클립(${fmtTC(blockClip.start)}~${fmtTC(blockClip.start + blockClip.dur)}) 한가운데에 있어요`;
    if (limit < 1e-4) { toast(`${where} — 당기면 겹쳐서 못 당겨요. 모든 트랙이 끊긴 빈자리에 흰 막대를 두고 G를 누르세요.`, 6000); return; }
    toast(`${where} — 겹치지 않게 ${limit.toFixed(2)}초만 당겼어요. 끝까지 붙이려면 모든 트랙이 끊긴 빈자리에서 누르세요.`, 6000);
    d = limit;
  }                                          // 칸으로 반올림하지 않음 — 가장 가까운 것이 막대에 「딱」 붙어야 함
  const before = snapshot();
  const glitch = rightAll.filter(isGlitchClip), gone = new Set(glitch.filter(c => c.start < t + d - 1e-4).map(c => c.id));
  for (const c of [...right, ...glitch.filter(c => !gone.has(c.id))]) c.start = Math.max(0, +(c.start - d).toFixed(6));
  if (gone.size) { project.clips = project.clips.filter(c => !gone.has(c.id)); selection = selection.filter(id => !gone.has(id)); }
  ctlSource = null; commit(before);
  renderTimeline(); renderInspector(); requestDraw();
  const nFx = [...gone].filter(id => glitch.find(c => c.id === id).type === 'effect').length, nSfx = gone.size - nFx;
  const goneMsg = gone.size ? ` · 빈자리에 남은 지직 ${nFx}개${nSfx ? '·지지직 ' + nSfx + '개' : ''} 지움` : '';
  if (limit >= d) toast(`오른쪽 요소 ${right.length}개를 ${d.toFixed(2)}초 당겼어요${goneMsg}`, gone.size ? 4000 : 2500);
  else if (gone.size) toast(goneMsg.slice(3), 4000);
}
// G 키는 keys.js 단축키 표에서 처리

// 흰 막대 오른쪽(막대에서 시작하는 것 포함) 요소를 전부 1초 뒤로 — H 키
function pushFromPlayhead(by = 1) {
  if (homeOpen || !project) return;
  const t = time, total = R.projectDuration(project);
  const tplClip = (c) => isTemplateClip(c, total) || (trackById(c.track) || {}).name === '템플릿';
  const right = project.clips.filter(c => c.start >= t - 1e-4 && !tplClip(c) && !isLocked(c));
  if (!right.length) { toast('흰 막대 오른쪽에 요소가 없어요'); return; }
  const before = snapshot();
  for (const c of right) c.start = +(c.start + by).toFixed(6);
  ctlSource = null; commit(before);
  renderTimeline(); renderInspector(); requestDraw();
  toast(`오른쪽 요소 ${right.length}개를 ${by}초 밀었어요`, 2000);
}
