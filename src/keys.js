'use strict';
/* 강냉컷 — 단축키 한 곳 (app.js · control.js 다음에 불러옴)
   · 키는 「자판 위치」(e.code)로 판단 → 한글 입력 상태에서도 똑같이 동작
   · 메뉴 > 설정 > 단축키에서 바꿀 수 있음 (localStorage 'keymap') */

// 키 이름: e.code → 보기 좋은 이름
function codeName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'Num' + code.slice(6);
  if (/^F\d{1,2}$/.test(code)) return code;
  return ({ Space: 'Space', Delete: 'Delete', Backspace: 'Backspace', Home: 'Home', End: 'End', Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', Insert: 'Insert', PageUp: 'PageUp', PageDown: 'PageDown',
    BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=', Backquote: '`',
    NumpadAdd: 'Num+', NumpadSubtract: 'Num-', NumpadMultiply: 'Num*', NumpadDivide: 'Num/', NumpadEnter: 'NumEnter', NumpadDecimal: 'Num.' })[code] || code;
}
const MOD_CODES = /^(Control|Shift|Alt|Meta)(Left|Right)$/;
function comboOf(e) {
  if (MOD_CODES.test(e.code) || !e.code) return null;
  if (IS_MAC && e.ctrlKey) return null;            // 맥의 Control 은 안 씀 (Control+클릭 = 우클릭과 헷갈림)
  // 저장은 늘 'Ctrl+…' 이름으로 (윈도우와 같은 키맵) — 맥에선 ⌘ 가 Ctrl 자리
  return (modKey(e) ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + codeName(e.code);
}
// 화면에 보이는 키 이름 — 맥은 ⌘ ⌥ ⇧, 맥 자판에 없는 키는 Fn 조합으로
const MAC_KEY_NAMES = { PageUp: 'Fn+↑', PageDown: 'Fn+↓', Home: 'Fn+←', End: 'Fn+→', Delete: 'Fn+⌫', Backspace: '⌫', Enter: '↩', Esc: 'Esc' };
function keyText(combo) {
  if (!IS_MAC || !combo) return combo;
  const parts = combo.split('+'), key = parts.pop();
  const mods = parts.map(m => ({ Ctrl: '⌘', Alt: '⌥', Shift: '⇧' })[m] || m).join('');
  return mods + (MAC_KEY_NAMES[key] || key);
}
// 안내 글 속 키 이름 — 맥이면 Ctrl→⌘ 등으로
function macText(s) {
  if (!IS_MAC || !s) return s;
  return s.replace(/Ctrl\+Alt\+/g, '⌘⌥').replace(/Ctrl\+Shift\+/g, '⌘⇧').replace(/Alt\+Shift\+/g, '⌥⇧')
    .replace(/Ctrl\+PrtSc|Ctrl\+PrintScreen/g, '⌘⇧P').replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧')
    .replace(/\bCtrl\b/g, '⌘').replace(/\bAlt\b/g, '⌥')
    .replace(/\bPageUp\b/g, 'Fn+↑').replace(/\bPageDown\b/g, 'Fn+↓').replace(/\bHome\b/g, 'Fn+←').replace(/\bEnd\b/g, 'Fn+→');
}

// 바꿀 수 있는 동작들 (keys = 기본값)
const KEY_ACTIONS = [
  { id: 'play', label: '재생 / 정지', keys: ['Space'] },
  { id: 'split', label: '분할 (재생 위치에서 자르기)', keys: ['S', 'Ctrl+B'], run: () => splitAt() },
  { id: 'delete', label: '삭제', keys: ['Delete', 'Backspace'], run: () => deleteSel() },
  { id: 'undo', label: '되돌리기', keys: ['Ctrl+Z'], run: () => undo() },
  { id: 'redo', label: '다시 하기', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], run: () => redo() },
  { id: 'copy', label: '복사', keys: ['Ctrl+C'], run: () => copySel() },
  { id: 'cut', label: '잘라내기', keys: ['Ctrl+X'], run: () => { copySel(); deleteSel(); } },
  { id: 'paste', label: '붙여넣기', keys: ['Ctrl+V'], run: () => pasteClips() },
  { id: 'copyAttr', label: '특성 복사 (클립 하나의 위치·마스크·글자 모양 등)', keys: ['Ctrl+Alt+C'], run: () => copyAttrs() },
  { id: 'pasteAttr', label: '특성 붙여넣기 (지난번 고른 대로 바로)', keys: ['Ctrl+Alt+V'], run: () => pasteAttrs() },
  { id: 'pasteAttrPick', label: '특성 골라 붙여넣기 (창)', keys: ['Ctrl+Alt+Shift+V'], run: () => pasteAttrsDialog() },
  { id: 'selectAll', label: '클립 전부 고르기', keys: ['Ctrl+A'], run: () => { selection = project.clips.filter(c => !isLocked(c)).map(c => c.id); renderTimeline(); renderInspector(); toast(`클립 ${selection.length}개를 골랐어요`, 1500); } },
  { id: 'prevClip', label: '같은 줄 이전 클립 고르기 (하나 골랐을 때, 재생선 그대로)', keys: ['Z'], run: () => selectNeighbor(-1) },
  { id: 'nextClip', label: '같은 줄 다음 클립 고르기 (하나 골랐을 때, 재생선 그대로)', keys: ['X'], run: () => selectNeighbor(1) },
  { id: 'keyframe', label: '키프레임 넣기·빼기', keys: ['K'], run: () => toggleKeyframe() },
  { id: 'fit', label: '화면 꽉 채우기', keys: ['F'], run: () => fitSel('cover') },
  { id: 'note', label: '메모 남기기', keys: ['M'], run: () => addNoteHere() },
  { id: 'skill', label: '클로드 탭 (고급 기능 · 내 스킬)', keys: ['C'], run: () => openSkills() },
  { id: 'notePrev', label: '이전 메모 (메모 탭이 열려 있을 때만)', keys: ['Q'], run: () => memoStep(-1) },
  { id: 'noteNext', label: '다음 메모 (메모 탭이 열려 있을 때만)', keys: ['E'], run: () => memoStep(1) },
  { id: 'pull', label: '빈자리 당기기 (오른쪽 요소를 흰 막대로)', keys: ['G'], run: () => { if (player.playing) player.pause(); pullToPlayhead(); } },
  { id: 'push', label: '1초 밀기 (흰 막대 오른쪽 요소 전부)', keys: ['H'], run: () => { if (player.playing) player.pause(); pushFromPlayhead(1); } },
  { id: 'check', label: '검사', keys: [], run: () => showChecks() },
  { id: 'compound', label: '복합 클립 만들기', keys: ['Alt+G'], run: () => makeCompound() },
  { id: 'uncompound', label: '복합 클립 풀기', keys: ['Alt+Shift+G'], run: () => unwrapCompound() },
  { id: 'home', label: '처음으로', keys: ['Home'], run: () => seek(0) },
  { id: 'seekStart', label: '재생선을 맨 처음으로 (화면도 따라감)', keys: ['Ctrl+PageUp'], run: () => seekEdge(false) },
  { id: 'seekEnd', label: '재생선을 맨 끝으로 (화면도 따라감)', keys: ['Ctrl+PageDown'], run: () => seekEdge(true) },
  { id: 'scrollStart', label: '아래 스크롤바 맨 왼쪽으로', keys: ['PageUp'], run: () => scrollTlEdge(false) },
  { id: 'scrollEnd', label: '아래 스크롤바 맨 오른쪽으로 (영상 끝까지)', keys: ['PageDown'], run: () => scrollTlEdge(true) },
  { id: 'zoomFit', label: '한 화면에 다 보이게 확대 맞추기', keys: ['Shift+Z'], run: () => zoomFit() },
  { id: 'end', label: '끝으로', keys: ['End'], run: () => seek(R.projectDuration(project)) },
  { id: 'save', label: '바로 저장', keys: ['Ctrl+S'], run: () => saveProject(false) },
  { id: 'saveAs', label: '다른 이름으로 저장 (새 프로젝트로)', keys: ['Ctrl+Shift+S'], run: () => saveAsNewProject() },
  { id: 'copyFile', label: '사본을 파일로 저장 (.ssp)', keys: [], run: () => saveProject(true) },
  { id: 'open', label: '.ssp 파일 열기', keys: ['Ctrl+O'], run: () => openProject() },
  { id: 'detach', label: '오디오 분리', keys: [], run: () => detachAudio(false) },
  { id: 'merge', label: '합치기', keys: [], run: () => mergeClips() },
  { id: 'scene', label: '장면 분할', keys: [], run: () => sceneSplit() },
  { id: 'settings', label: '설정 창 열기', keys: [], run: () => showSettings() },
].filter(a => memoOn || !['note', 'notePrev', 'noteNext'].includes(a.id));
// 바꿀 수 없는 키 (안내에만 보임)
const FIXED_KEYS = [
  ['← →', '재생선 한 프레임 — 클립을 골랐어도 늘 재생선 (Shift: 1초, 영상·자막을 안 골랐을 때)'],
  ['Alt+방향키', '고른 영상·자막 이동 (기본 1px · Ctrl+↑↓ 5px — 거리는 설정에서)'],
  ['Shift+방향키', '고른 영상·자막 이동 (기본 10px — 거리는 설정에서)'],
  ['Ctrl+Alt+← →', '고른 클립의 맨 앞 / 맨 끝으로 재생선'],
  ['Space + 끌기', '타임라인 좌우 이동'],
  ['Esc', '복합 클립에서 나오기 · 고르기 풀기'],
  ['끌기 / Shift / Ctrl', '사각형으로 고르기 / 더하기 / Ctrl은 알아서(안 골라진 게 있으면 더하기, 전부 골라진 것이면 빼기)'],
  ['Ctrl+휠', '타임라인 확대·축소 (마우스 자리 기준)'],
  ['Ctrl+PrtSc', '화면을 PNG로 — 썸네일용, 내보내기 폴더에'],
  ['Alt+끌기', '미리보기에서 위치 키프레임 함께 옮기기'],
  ['Shift+끌기', '미리보기에서 처음 움직인 축(가로/세로)으로만 옮기기'],
  ['더블클릭', '자막 → 글자 고치기 · 복합 클립 → 안으로'],
  ['F12', '개발자 도구'],
];
const RESERVED = new Set(['Esc', 'F12', 'Ctrl+Shift+I', 'Ctrl+R', 'Ctrl+Shift+R', ...['Left', 'Right', 'Up', 'Down'].flatMap(d => ['', 'Ctrl+', 'Shift+', 'Ctrl+Shift+', 'Alt+', 'Ctrl+Alt+', 'Alt+Shift+'].map(m => m + 'Arrow' + d))]);

function loadKeymap() {
  let saved = {}; try { saved = JSON.parse(localStorage.getItem('keymap') || '{}'); } catch { }
  const map = {}; for (const a of KEY_ACTIONS) map[a.id] = Array.isArray(saved[a.id]) ? saved[a.id] : a.keys.slice();
  return map;
}
let keymap = loadKeymap();
const saveKeymap = () => { const diff = {}; for (const a of KEY_ACTIONS) if (JSON.stringify(keymap[a.id]) !== JSON.stringify(a.keys)) diff[a.id] = keymap[a.id]; localStorage.setItem('keymap', JSON.stringify(diff)); refreshKeyHints(); };
const keysFor = (id) => keymap[id] || [];
const keyLabel = (id) => keysFor(id).map(keyText).join(' · ');
function actionFor(combo) { for (const a of KEY_ACTIONS) if (keysFor(a.id).includes(combo)) return a; return null; }

// app.js 의 keydown 이 먼저 이걸 부름 — 처리했으면 true
let playKeyDown = false;
function runShortcut(e) {
  const combo = comboOf(e); if (!combo) return false;
  const a = actionFor(combo); if (!a) return false;
  e.preventDefault();
  if (a.id === 'play') {
    if (combo === 'Space') return false;              // Space 는 app.js 가 「누르고 끌기 = 이동, 톡 = 재생」으로 처리
    if (!e.repeat) player.toggle(); return true;
  }
  if (e.repeat && !['undo', 'redo', 'delete'].includes(a.id)) return true;
  try { a.run(); } catch (err) { console.warn('단축키', a.id, err); }
  return true;
}
// Space 를 재생에서 뺐으면 Space 톡은 재생하지 않음 (끌어서 이동은 그대로)
const spaceIsPlay = () => keysFor('play').includes('Space');

// 버튼 풍선 도움말·우클릭 메뉴의 키 표시를 지금 키로
const TITLE_ACT = { tSplit: 'split', tDelete: 'delete', tKey: 'keyframe', tFit: 'fit', btnUndo: 'undo', btnRedo: 'redo', tCompound: 'compound', tCheck: 'check', tMerge: 'merge', tScene: 'scene', tDetach: 'detach' };
function refreshKeyHints() {
  for (const [id, act] of Object.entries(TITLE_ACT)) {
    const el = document.getElementById(id); if (!el) continue;
    if (!el.dataset.baseTitle) el.dataset.baseTitle = el.title.replace(/\s*\((?:[A-Za-z0-9+, ]|Ctrl|Alt|Shift|Delete)+\)\s*$/, '').trim();
    const k = keyLabel(act); el.title = el.dataset.baseTitle + (k ? ` (${k})` : '');
  }
}
const MENU_ACT = { '복사': 'copy', '잘라내기': 'cut', '붙여넣기': 'paste', '특성 복사': 'copyAttr', '특성 붙여넣기': 'pasteAttr', '특성 골라 붙여넣기…': 'pasteAttrPick', '삭제': 'delete', '분할': 'split', '합치기': 'merge', '장면 분할': 'scene', '오디오 분리': 'detach', '복합 클립 만들기': 'compound', '복합 클립 풀기': 'uncompound', '화면 꽉 채우기': 'fit', '키프레임 넣기/빼기': 'keyframe' };
const menuKey = (label) => MENU_ACT[label] ? (keysFor(MENU_ACT[label])[0] || '') : null;

// 오른쪽 「단축키」 안내 목록 (아무것도 안 골랐을 때)
let keysQ = '';   // 안내 목록 검색어 — 오른쪽 칸을 다시 그려도 그대로
function keysHelpHtml() {
  const q = keysQ;
  const rows = KEY_ACTIONS.filter(a => q ? keyHit(q, a.label, KEY_TAGS[a.id] || '', keysFor(a.id)) : keysFor(a.id).length).map(a => `<b>${escapeHtml(keysFor(a.id).length ? keyLabel(a.id) : '키 없음')}</b><span>${escapeHtml(a.label)}</span>`);
  const fixed = FIXED_KEYS.filter(([k, l]) => !q || keyHit(q, l, '', [k])).map(([k, l]) => `<b>${escapeHtml(macText(k))}</b><span>${escapeHtml(macText(l))}</span>`);
  return (rows.concat(fixed).join('\n') || '<span></span><span class="mini">맞는 단축키가 없어요</span>') + `<span></span><span class="mini">바꾸기: 메뉴 → 설정 → 단축키</span>`;
}

document.addEventListener('input', (e) => { if (e.target.id !== 'keysQ') return; keysQ = e.target.value.trim(); document.querySelector('#inspector .keys, .ibody .keys').innerHTML = keysHelpHtml(); });
document.addEventListener('keydown', (e) => { if (e.target.id === 'keysQ' && e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); e.target.value = ''; e.target.dispatchEvent(new Event('input', { bubbles: true })); } }, true);

// ── 설정 창의 단축키 칸 ──
// 단축키 검색: 이름에 없는 말로 찾아도 나오게 붙여 둔 비슷한 말 (2026-12-23 사용자: 「정렬」 치면 정렬 관련이 뜨게)
const KEY_TAGS = {
  play: '플레이 스탑 멈춤 일시정지 스페이스', split: '자르기 컷 나누기 쪼개기 커트', delete: '지우기 제거', undo: '실행취소 취소 뒤로', redo: '다시실행 앞으로',
  copy: '카피', cut: '자르기 오려두기', paste: '붙이기', copyAttr: '속성 스타일 꾸밈', pasteAttr: '속성 스타일 꾸밈', pasteAttrPick: '속성 스타일 꾸밈',
  selectAll: '전체 모두 선택', prevClip: '선택 이동 앞', nextClip: '선택 이동 뒤', keyframe: '애니메이션 움직임', fit: '정렬 맞추기 크기 확대 가운데 채움', note: '노트 표시 마커',
  pull: '정렬 맞추기 붙이기 빈틈 간격 공백', push: '간격 이동 띄우기 벌리기', check: '확인 점검 오류', compound: '그룹 묶기 합치기', uncompound: '그룹 해제',
  home: '시작 앞 이동', seekStart: '시작 앞 이동 홈', seekEnd: '마지막 뒤 이동', scrollStart: '이동 시작', scrollEnd: '이동 마지막', zoomFit: '정렬 맞추기 줌 축소 전체',
  end: '마지막 뒤 이동', save: '세이브', saveAs: '세이브 복제', copyFile: '내보내기 백업', open: '불러오기', detach: '소리 음성 분리', merge: '붙이기 병합', scene: '자르기 컷 나누기', settings: '환경설정 옵션'
};
function keyHit(q, label, tags, combos) {
  if (fontMatch(label, q) || tags.split(' ').some(w => fontMatch(w, q))) return true;
  const k = q.toLowerCase().replace(/[\s+]/g, ''), last = (c) => c.split('+').pop().toLowerCase();
  return combos.some(c => k.length === 1 ? last(c) === k : [c, keyText(c), c.replace('Ctrl', 'Cmd')].some(x => x.toLowerCase().replace(/[\s+]/g, '').includes(k)));   // 키로도: 「ctrl z」 「⌘Z」, 한 글자는 그 글자 키만
}
function keymapSectionHtml() {
  return `<h3 style="margin:18px 0 8px;font-size:13px">단축키 <input type="text" class="km-q" placeholder="검색 (예: 정렬, 자르기, ㅂㅅ, ⌘Z)"><button class="kf-btn km-reset-all" style="float:right">전부 기본값</button></h3>
    <div class="mini" style="margin-bottom:6px">「바꾸기」를 누르고 새 키를 누르세요. 한글 입력 상태여도 같은 자리 키로 동작해요. Esc = 취소 · Backspace = 비우기(그 동작은 키 없음)</div>
    <div class="km-list">${KEY_ACTIONS.map(a => `<div class="km-row" data-act="${a.id}"><span class="km-l">${escapeHtml(a.label)}</span><span class="km-k">${keysFor(a.id).map(k => `<kbd>${escapeHtml(keyText(k))}</kbd>`).join(' ') || '<span class="mini">없음</span>'}</span><button class="kf-btn km-set">바꾸기</button><button class="kf-btn km-def" ${JSON.stringify(keysFor(a.id)) === JSON.stringify(a.keys) ? 'disabled' : ''}>기본값</button></div>`).join('')}${FIXED_KEYS.map(([k, l], i) => `<div class="km-row km-fix" data-fix="${i}" hidden><span class="km-l">${escapeHtml(macText(l))}</span><span class="km-k"><kbd>${escapeHtml(macText(k))}</kbd></span><span class="mini">못 바꿈</span></div>`).join('')}<div class="km-none mini" hidden>맞는 단축키가 없어요</div></div>`;
}
function wireKeymapSection(box) {
  let q = '';   // 키를 바꿔 목록을 다시 그려도 검색은 그대로
  const redraw = () => { const sec = box.querySelector('.km-wrap'); sec.innerHTML = keymapSectionHtml(); wire(); };
  const filter = () => {
    let n = 0;
    box.querySelectorAll('.km-row').forEach(row => {
      const a = KEY_ACTIONS.find(x => x.id === row.dataset.act), f = FIXED_KEYS[row.dataset.fix];
      const hit = a ? !q || keyHit(q, a.label, KEY_TAGS[a.id] || '', keysFor(a.id)) : !!q && keyHit(q, f[1], '', [f[0]]);   // 못 바꾸는 키는 검색할 때만 보임
      row.hidden = !hit; if (hit) n++;
    });
    box.querySelector('.km-none').hidden = n > 0;
  };
  const wire = () => {
    const qi = box.querySelector('.km-q'); qi.value = q;
    qi.oninput = () => { q = qi.value.trim(); filter(); };
    qi.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape' && !e.isComposing) { qi.value = q = ''; filter(); } };
    filter();
    box.querySelector('.km-reset-all').onclick = () => { keymap = {}; for (const a of KEY_ACTIONS) keymap[a.id] = a.keys.slice(); saveKeymap(); redraw(); toast('단축키를 전부 기본값으로 돌렸어요'); };
    box.querySelectorAll('.km-row[data-act]').forEach(row => {
      const id = row.dataset.act, act = KEY_ACTIONS.find(a => a.id === id);
      row.querySelector('.km-def').onclick = () => { keymap[id] = act.keys.slice(); for (const o of KEY_ACTIONS) if (o.id !== id) keymap[o.id] = keysFor(o.id).filter(k => !act.keys.includes(k)); saveKeymap(); redraw(); };
      row.querySelector('.km-set').onclick = () => {
        const kEl = row.querySelector('.km-k'); kEl.innerHTML = '<span class="km-wait">새 키를 누르세요…</span>';
        const onKey = (e) => {
          e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
          if (MOD_CODES.test(e.code)) return;                         // Ctrl·Shift·Alt 만 누른 건 기다림
          window.removeEventListener('keydown', onKey, true);
          if (e.code === 'Escape') { redraw(); return; }
          if (e.code === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) { keymap[id] = []; saveKeymap(); redraw(); return; }
          const combo = comboOf(e);
          if (RESERVED.has(combo) || (IS_MAC && ['Ctrl+Q', 'Ctrl+Alt+I', 'Ctrl+Shift+P'].includes(combo))) { toast(`「${keyText(combo)}」는 바꿀 수 없는 키예요`, 3000); redraw(); return; }
          const other = KEY_ACTIONS.find(o => o.id !== id && keysFor(o.id).includes(combo));
          if (other) { keymap[other.id] = keysFor(other.id).filter(k => k !== combo); toast(`「${keyText(combo)}」는 「${other.label}」에서 빼고 「${act.label}」에 붙였어요`, 4000); }
          keymap[id] = [combo]; saveKeymap(); redraw();
        };
        window.addEventListener('keydown', onKey, true);
      };
    });
  };
  wire();
}
refreshKeyHints();
// 맥: 화면 곳곳의 안내 글·풍선 도움말에 적힌 Ctrl·Alt 를 ⌘·⌥ 로 (새로 그려지는 것도 따라가며)
if (IS_MAC) {
  const SKIP = 'textarea, input, .clip, canvas, [contenteditable]';
  const fixNode = (n) => {
    if (n.nodeType === 3) { if (/Ctrl|Alt|PrtSc|PageUp|PageDown/.test(n.nodeValue) && !n.parentElement?.closest(SKIP)) { const v = macText(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; } return; }
    if (n.nodeType !== 1 || n.closest(SKIP)) return;
    for (const el of [n, ...n.querySelectorAll('[title]')]) if (el.title && /Ctrl|Alt|PrtSc|PageUp|PageDown/.test(el.title)) el.title = macText(el.title);
    const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode())) fixNode(t);
  };
  fixNode(document.body);
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'attributes') { if (m.target.title && /Ctrl|Alt/.test(m.target.title)) m.target.title = macText(m.target.title); } else if (m.type === 'characterData') fixNode(m.target); else m.addedNodes.forEach(fixNode); } })
    .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title'] });
}
