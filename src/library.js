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
// BGM 검색 칸에 유튜브 주소를 넣으면 소리만 받아 보관함에 (2026-12-23 사용자) — yt-dlp 로 받고, 다시 인코딩하지 않고 원본 그대로
const ytId = (s) => (/^\s*(?:https?:\/\/)?(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])\S*\s*$/i.exec(s) || [])[1];
let ytBusy = false;
async function ytToLib(id) {
  if (ytBusy) { toast('앞의 브금을 아직 받는 중이에요'); return; }
  ytBusy = true;
  const inp = $('#libSearch-bgm'), ph = inp.placeholder;
  inp.value = ''; inp.disabled = true; inp.placeholder = '유튜브에서 받는 중…'; renderLib('bgm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gangnaeng-bgm-'));
  try {
    const mac = process.platform === 'darwin', bins = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), '.deno/bin')];
    const exe = (mac && bins.map(b => path.join(b, 'yt-dlp')).find(f => fs.existsSync(f))) || 'yt-dlp';
    const args = ['--ignore-config', '--no-playlist', '--no-mtime', '--newline', '-f', 'ba[ext=m4a]/ba', '-o', path.join(dir, '%(title).70s.%(ext)s')];
    if (path.isAbsolute(FFMPEG)) args.push('--ffmpeg-location', FFMPEG);
    args.push('https://www.youtube.com/watch?v=' + id);
    let err = '';
    const code = await new Promise((res, rej) => {
      const pr = spawn(exe, args, { windowsHide: true, env: mac ? { ...process.env, PATH: [...bins, process.env.PATH].join(':') } : process.env });   // 앱으로 켜면 PATH 에 homebrew 가 없음
      pr.stdout.on('data', (b) => { const m = /(\d+)(?:\.\d+)?%/.exec(String(b)); if (m) inp.placeholder = `유튜브에서 받는 중… ${m[1]}%`; });
      pr.stderr.on('data', (b) => { err = (err + b).slice(-3000); });
      pr.on('error', rej); pr.on('close', res);
    });
    const files = fs.readdirSync(dir).filter(f => !/\.(part|ytdl)$/i.test(f)).map(f => path.join(dir, f));
    if (code !== 0 || !files.length) throw new Error((err.match(/ERROR:.*/) || ['받은 파일이 없어요'])[0].slice(0, 160));
    await addToLib('bgm', files);
  } catch (e) {
    toast(e.code === 'ENOENT' ? `yt-dlp가 있어야 받을 수 있어요 — 터미널에서 ${process.platform === 'win32' ? 'winget install yt-dlp' : 'brew install yt-dlp'}` : '브금을 못 받았어요: ' + e.message, 6000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    inp.disabled = false; inp.placeholder = ph; ytBusy = false;
  }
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
function toggleLibPreview(kind, it, row) {
  const key = kind + '/' + it.file;
  if (libPlaying === key) { stopLibPreview(); return; }
  stopLibPreview();
  libAudio = new Audio(fileUrl(libPath(kind, it))); libPlaying = key; libPlayingKind = kind; libPlayingIt = it; libGain = null;
  try { libCtx = libCtx || new AudioContext(); if (libCtx.state === 'suspended') libCtx.resume(); const src = libCtx.createMediaElementSource(libAudio); libGain = libCtx.createGain(); src.connect(libGain).connect(LIMITER.out(libCtx)); } catch { libGain = null; }   // +dB 까지 실제로 커지게
  applyLibVolume(); row.classList.add('playing');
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
  addMediaClip(m, trackId || null, start ?? null, { volume: libItemVol(it) });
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
    row.title = '끌어서 타임라인에 놓기 · ▶ 미리 듣기 · 이름 더블클릭(또는 우클릭)으로 이름 바꾸기 — 파일 이름은 그대로';
    row.innerHTML = `<button class="lib-play" title="미리 듣기">${icon('play')}</button><span class="lib-name">${escapeHtml(it.name)}</span><span class="lib-dur">${fmt(it.dur || 0, false)}</span><span class="lib-db" title="이 소리 음량(−30~+30dB) — 미리 듣기와 타임라인에 넣을 때. 휠 = 1dB(Shift 0.1dB) · 두 번 누르면 0dB"><input class="lib-ivol" draggable="false" value="${fmtDb(volToDb(libItemVol(it)))}"><span>dB</span></span><button class="lib-add" title="재생 위치에 넣기">＋</button><button class="lib-fav${it.fav ? ' on' : ''}" title="${it.fav ? '즐겨찾기 빼기' : '즐겨찾기 추가'}"><svg viewBox="0 0 24 24"><path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/></svg></button>`;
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
    row.querySelector('.lib-name').addEventListener('click', (e) => { if (e.detail === 2) { e.stopPropagation(); rename(); } });   // 끌기 되는 줄이라 dblclick 대신 두 번째 클릭
    row.querySelector('.lib-fav').onclick = (e) => { e.stopPropagation(); const d = loadLib(), x = d[kind].find(y => y.file === it.file); if (!x) return; x.fav = !x.fav; if (!x.fav) delete x.fav; saveLib(d); renderLib(kind); };
    row.addEventListener('contextmenu', (e) => {   // 오른쪽 클릭: 이름 바꾸기 · 보관함에서 빼기
      e.preventDefault(); e.stopPropagation();
      popMenu([['이름 바꾸기', '', true, rename], ['보관함에서 빼기…', '', true, remove]], e.clientX, e.clientY);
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
      dragMediaItem = { id: 'lib:' + kind + ':' + it.file, type: 'audio', duration: it.dur || 3, name: it.name, _lib: { kind, it } }; dragMediaList = []; noDragImage(e);
    });
    row.addEventListener('dragend', () => { dragMediaItem = null; dragMediaList = []; hideDropPh(); });
    box.appendChild(row);
  }
}
// 중복 파일 정리 (2026-12-19 사용자): 내용(바이트)이 똑같은 파일끼리 묶어 하나만 남김 — 즐겨찾기 > 먼저 넣은 것 순으로 남김
async function dedupLib(kind) {
  const crypto = require('crypto'), d = loadLib(), groups = new Map();
  for (const it of d[kind]) {
    let h; try { h = crypto.createHash('sha1').update(fs.readFileSync(libPath(kind, it))).digest('hex'); } catch { continue; }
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
for (const kind of Object.keys(LIB_KINDS)) {
  if ($('#libDedup-' + kind)) $('#libDedup-' + kind).onclick = () => dedupLib(kind);
  $('#libFavOnly-' + kind).onclick = () => { const on = localStorage.getItem('libFavOnly-' + kind) === '1'; localStorage.setItem('libFavOnly-' + kind, on ? '0' : '1'); renderLib(kind); };
  $('#libAdd-' + kind).onclick = async () => addToLib(kind, await ipcRenderer.invoke('open-files', { title: LIB_KINDS[kind].label + ' 보관함에 넣기', properties: ['openFile', 'multiSelections'], filters: [{ name: '소리', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'mp4', 'mov', 'mkv', 'webm'] }] }));
  $('#libSearch-' + kind).addEventListener('input', (e) => { const id = kind === 'bgm' && ytId(e.target.value); if (id) ytToLib(id); else renderLib(kind); });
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
document.querySelectorAll('[data-view^="lib-"]').forEach(b => b.addEventListener('click', () => { stopLibPreview(); renderLib(b.dataset.view.slice(4)); }));
