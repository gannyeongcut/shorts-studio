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

async function addToLib(kind, paths) {
  const d = loadLib(); fs.mkdirSync(libDir(kind), { recursive: true });
  let n = 0; const bad = [];
  for (const p of paths) {
    if (!AUD_EXT.test(p) && !/\.(mp4|mov|mkv|webm|m4v)$/i.test(p)) { bad.push(path.basename(p)); continue; }
    const pr = await probe(p);
    if (!pr.ok || !pr.hasAudio) { bad.push(path.basename(p)); continue; }
    const ext = path.extname(p), base = path.basename(p, ext).replace(/[\\/:*?"<>|]/g, ' ');
    let file = base + ext; for (let i = 2; fs.existsSync(path.join(libDir(kind), file)); i++) file = `${base} (${i})${ext}`;
    fs.copyFileSync(p, path.join(libDir(kind), file));
    d[kind].push({ file, name: base, dur: pr.duration, added: Date.now() }); n++;
  }
  saveLib(d); renderLib(kind);
  if (n) toast(`${LIB_KINDS[kind].label} ${n}개를 보관함에 넣었어요`, 2500);
  if (bad.length) toast(`소리가 없거나 못 읽는 파일: ${bad.slice(0, 3).join(', ')}`, 4000);
}
// 미리 듣기 (한 번에 하나)
let libAudio = null, libPlaying = null;
function stopLibPreview() { if (libAudio) { libAudio.pause(); libAudio = null; } libPlaying = null; document.querySelectorAll('.lib-row.playing').forEach(r => r.classList.remove('playing')); }
function toggleLibPreview(kind, it, row) {
  const key = kind + '/' + it.file;
  if (libPlaying === key) { stopLibPreview(); return; }
  stopLibPreview();
  libAudio = new Audio(fileUrl(libPath(kind, it))); libPlaying = key; row.classList.add('playing');
  libAudio.onended = stopLibPreview;
  libAudio.play().catch(() => { toast('미리 듣기를 못 했어요 — 타임라인에 넣으면 들을 수 있어요'); stopLibPreview(); });
}
// 타임라인으로: 프로젝트 미디어에 없으면 가져온 뒤, 이름이 같은 트랙(효과음·BGM)의 재생 위치에 — 자리가 없으면 빈 소리 트랙에
async function libToTimeline(kind, it, trackId, start) {
  if (homeOpen) return;
  const p = libPath(kind, it); if (!fs.existsSync(p)) { toast('보관함 파일이 없어요: ' + it.name); return; }
  if (!root.media.some(m => m.path === p)) await importFiles([p]);
  const m = root.media.find(x => x.path === p); if (!m) return;
  if (!trackId) {
    const t0 = start ?? time, dur = m.duration || 3, label = LIB_KINDS[kind].track;
    const free = (t) => !project.clips.some(c => c.track === t.id && c.start < t0 + dur && c.start + c.dur > t0);
    const named = project.tracks.find(t => t.name === label && free(t));
    if (named) trackId = named.id;
    else { const nt = { id: 'tr' + uid(), name: label }; project.tracks.push(nt); trackId = nt.id; }   // 이름 붙은 빈 트랙(효과음·BGM)을 새로
  }
  addMediaClip(m, trackId || null, start ?? null);
}
function renderLib(kind) {
  const box = $('#libList-' + kind); if (!box) return;
  const q = ($('#libSearch-' + kind).value || '').trim().toLowerCase();
  const items = loadLib()[kind].filter(it => !q || it.name.toLowerCase().includes(q));
  box.innerHTML = '';
  $('#libEmpty-' + kind).classList.toggle('hidden', loadLib()[kind].length > 0);
  for (const it of items) {
    const row = document.createElement('div'); row.className = 'lib-row'; row.draggable = true;
    row.title = '끌어서 타임라인에 놓기 · ▶ 미리 듣기 · 이름 두 번 누르면 바꾸기';
    row.innerHTML = `<button class="lib-play" title="미리 듣기">${icon('play')}</button><span class="lib-name">${escapeHtml(it.name)}</span><span class="lib-dur">${fmt(it.dur || 0, false)}</span><button class="lib-add" title="재생 위치에 넣기">${icon('plus')}</button><button class="lib-rm" title="보관함에서 빼기">빼기</button>`;
    row.querySelector('.lib-play').onclick = (e) => { e.stopPropagation(); toggleLibPreview(kind, it, row); };
    row.querySelector('.lib-add').onclick = (e) => { e.stopPropagation(); libToTimeline(kind, it); };
    row.querySelector('.lib-name').ondblclick = async () => { const n = await prompt2('이름 바꾸기', it.name); if (!n) return; const d = loadLib(); const x = d[kind].find(y => y.file === it.file); if (x) { x.name = n; saveLib(d); renderLib(kind); } };
    row.querySelector('.lib-rm').onclick = async (e) => {
      e.stopPropagation();
      const r = await ipcRenderer.invoke('confirm', { type: 'question', buttons: ['빼기', '취소'], defaultId: 1, cancelId: 1, message: `「${it.name}」을(를) 보관함에서 뺄까요?`, detail: '이미 타임라인에 넣은 소리는 그대로 남아요.' });
      if (r !== 0) return;
      stopLibPreview();
      const d = loadLib(); d[kind] = d[kind].filter(y => y.file !== it.file); saveLib(d);
      // 프로젝트에서 쓰는 중이면 파일은 남겨 둠 (지우면 그 클립이 비어 버림)
      const usedSomewhere = root && root.media.some(m => m.path === libPath(kind, it));
      if (!usedSomewhere) { try { await ipcRenderer.invoke('trash', libPath(kind, it)); } catch { } }
      renderLib(kind);
    };
    row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/lib', JSON.stringify({ kind, file: it.file })); e.dataTransfer.effectAllowed = 'copy'; });
    box.appendChild(row);
  }
}
// 타임라인에 놓기 — app.js 의 트랙 줄 drop 이 'text/lib' 도 받게
document.querySelector('#tlRows').addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/lib')) e.preventDefault(); }, true);
document.querySelector('#tlRows').addEventListener('drop', (e) => {
  const raw = e.dataTransfer.getData('text/lib'); if (!raw) return;
  e.preventDefault(); e.stopPropagation();
  const { kind, file } = JSON.parse(raw), it = loadLib()[kind].find(x => x.file === file); if (!it) return;
  const rowEl = e.target.closest('.trow'), tr = rowEl && project.tracks.find(t => t.id === rowEl.dataset.track);
  const t = Math.max(0, (e.clientX - tlRows.getBoundingClientRect().left) / pps);
  const isAudio = tr && project.clips.filter(c => c.track === tr.id).every(c => c.type === 'audio') && (project.clips.some(c => c.track === tr.id) || /오디오|나레이션|효과음|BGM|aud/i.test(tr.id + tr.name));
  libToTimeline(kind, it, isAudio ? tr.id : null, t);
}, true);
for (const kind of Object.keys(LIB_KINDS)) {
  $('#libAdd-' + kind).onclick = async () => addToLib(kind, await ipcRenderer.invoke('open-files', { title: LIB_KINDS[kind].label + ' 보관함에 넣기', properties: ['openFile', 'multiSelections'], filters: [{ name: '소리', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'mp4', 'mov', 'mkv', 'webm'] }] }));
  $('#libSearch-' + kind).addEventListener('input', () => renderLib(kind));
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
document.querySelectorAll('[data-view^="lib-"]').forEach(b => b.addEventListener('click', () => { stopLibPreview(); renderLib(b.dataset.view.slice(4)); }));
