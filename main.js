'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, screen, nativeTheme, clipboard } = require('electron');
ipcMain.on('clip-write', (_e, t) => clipboard.writeText(String(t || '')));   // 렌더러에선 clipboard 를 못 씀 → 여기서 (2026-12-19)
nativeTheme.themeSource = 'dark';   // 맥 제목 표시줄을 앱 화면처럼 어둡게 (시스템이 라이트 모드여도)
const path = require('path');
const fs = require('fs');

app.setName('ShortsStudio');
// 다른 창에 완전히 가려지면 Windows가 화면 그리기를 멈춰 재생 시간·화면 캡처가 멈춤 — 가려져도 계속 그리게 (2026-12-14)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
// ── 명령줄 ──
//   ShortsStudio.exe "x.ssp"                 = 그 프로젝트 열기 (켜져 있으면 켜진 창에서)
//   ShortsStudio.exe --open "x.ssp"          = 같음. 같은 .ssp 를 다시 넘기면 그 프로젝트를 새 내용으로 바꿔서 엶
//   ShortsStudio.exe --new ["이름"]          = 새 프로젝트
//   ShortsStudio.exe --export "x.ssp" "y.mp4" [--encoder auto|classic|cpu] [--no-loudnorm] [--fps 30] [--res 1|0.6667] [--speed 1.25] [--crf 18]
//                                            = 창 없이 내보내기만 하고 끝 (결과: y.mp4.result.json, 끝 코드 0/1)
function parseCli(argv) {
  const a = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i];
    // 켜진 앱에 넘어온 명령줄은 Chromium 이 순서를 바꿀 수 있어 「--open 바로 뒤」를 믿지 않고 .ssp 파일을 찾음
    if (s === '--open') { if (argv[i + 1] && /\.ssp$/i.test(argv[i + 1])) a.open = argv[++i]; }
    else if (s.startsWith('--open=')) a.open = s.slice(7);
    else if (s === '--new') { a.new = true; if (argv[i + 1] && !argv[i + 1].startsWith('-') && !/\.ssp$/i.test(argv[i + 1])) a.newName = argv[++i]; }
    else if (s.startsWith('--new=')) { a.new = true; a.newName = s.slice(6); }
    else if (s === '--export') { a.exportIn = argv[++i]; a.exportOut = argv[++i]; }
    else if (s === '--encoder') a.encoder = argv[++i];
    else if (s === '--no-loudnorm') a.noLoud = true;
    else if (s === '--fps') { const v = argv[++i]; a.fps = v === 'auto' ? 'auto' : +v; }
    else if (s === '--res') a.res = +argv[++i];
    else if (s === '--speed') a.speed = +argv[++i];
    else if (s === '--crf') a.crf = +argv[++i];
    else if (/\.ssp$/i.test(s) && !s.startsWith('-')) rest.push(s);
    else if (!s.startsWith('-') && s !== '.' && !fs.existsSync(s)) a._plain = s;   // 순서가 바뀌어 떨어진 「새 이름」
  }
  if (a.new && !a.newName && a._plain) a.newName = a._plain;
  delete a._plain;
  if (!a.open && rest.length && !a.exportIn) a.open = rest[0];
  for (const k of ['open', 'exportIn', 'exportOut']) if (a[k]) a[k] = path.resolve(a[k]);
  return a;
}
const CLI = parseCli(process.argv.slice(1));
const EXPORT_MODE = !!(CLI.exportIn && CLI.exportOut);
if (EXPORT_MODE) {
  // 창 없이 내보내기: 켜져 있는 앱과 안 부딪치게 설정 폴더를 따로 (한 번에 하나 규칙도 안 씀)
  app.setPath('userData', path.join(require('os').tmpdir(), 'ShortsStudio-export-' + process.pid));
  try { const tmp = require('os').tmpdir(); for (const n of fs.readdirSync(tmp)) if (/^ShortsStudio-export-\d+$/.test(n) && n !== 'ShortsStudio-export-' + process.pid) fs.rmSync(path.join(tmp, n), { recursive: true, force: true }); } catch { }   // 지난번에 남은 것 정리
} else {
  app.setPath('userData', process.env.SHORTS_USERDATA || path.join(app.getPath('appData'), 'ShortsStudio'));  // 시험 때는 따로
  // 한 번에 하나만 실행 (다운로드·바탕화면 두 exe를 같이 켜면 같은 프로젝트를 서로 덮어쓰게 됨) → 이미 켜져 있으면 그 창을 앞으로 + 명령줄을 넘김
  if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
  app.on('second-instance', (_e, argv) => {
    const w = BrowserWindow.getFocusedWindow() || lastFocused || win;
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore(); w.show(); w.focus();
    const a = parseCli(argv.slice(1));
    if (a.open || a.new) w.webContents.send('cli', a); else w.webContents.send('second-instance');
  });
}

// 창 여러 개 (2026-12-18): 처음 창(win) + 클로드가 다른 프로젝트를 열 때 새 창. 한 프로젝트는 한 창에만 열림(창마다 control/<창>.json 으로 서로 확인)
let win, lastFocused = null;
const openFor = new Map();   // webContents.id → 새 창이 열 프로젝트 폴더
const W = (e) => BrowserWindow.fromWebContents(e.sender) || win;
// 창 크기 기억 (2026-12-18): 홈(프로젝트 고르는 화면)은 늘 처음 크기, 프로젝트에 들어가면 마지막으로 맞춘 편집 창 크기·자리로 커짐.
// 편집 중에 바꾼 크기만 기억하고, 홈으로 나오면 들어가기 전 크기로 돌아감. 화면 밖이거나 화면보다 크면 화면 안으로 줄임
const boundsFile = () => path.join(app.getPath('userData'), 'window.json');
function savedBounds() {
  if (EXPORT_MODE || process.env.SHORTS_TEST) return null;
  try {
    const b = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
    if (!(b.width > 0 && b.height > 0)) return null;
    const area = screen.getDisplayMatching({ x: b.x | 0, y: b.y | 0, width: b.width, height: b.height }).workArea;
    const width = Math.min(b.width, area.width), height = Math.min(b.height, area.height);
    const x = Math.max(area.x, Math.min((b.x ?? area.x) | 0, area.x + area.width - width));
    const y = Math.max(area.y, Math.min((b.y ?? area.y) | 0, area.y + area.height - height));
    return { x, y, width, height, max: !!b.max };
  } catch { return null; }
}
function rememberBounds(w) {
  if (EXPORT_MODE || process.env.SHORTS_TEST) return;
  let t = null;
  const save = () => { clearTimeout(t); t = setTimeout(() => {
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen() || w.__mode !== 'project' || w.__moving) return;
    try { fs.writeFileSync(boundsFile(), JSON.stringify({ ...w.getNormalBounds(), max: w.isMaximized() })); } catch { }
  }, 400); };
  w.on('resize', save); w.on('move', save); w.on('maximize', save); w.on('unmaximize', save);
}
function setWinMode(w, mode) {
  if (w.isDestroyed() || w.__mode === mode) return;
  const was = w.__mode; w.__mode = mode;
  if (EXPORT_MODE || process.env.SHORTS_TEST || !was) { if (mode === 'project' && !was) applyProjectBounds(w); return; }
  w.__moving = true;
  // 캡컷처럼: 창을 잠깐 내리고 → 숨은 채로 크기를 바꾸고 → 새 크기로 다 그려진 뒤 다시 띄움 (맥이 창 뜨는 애니메이션을 보여 줌)
  // 최대화는 숨은 창에선 바로 보이게 돼서, 화면 작업 영역 크기로 맞춘 뒤 띄우고 나서 최대화(크기가 같아 움직임 없음)
  const sb = mode === 'project' ? savedBounds() : null;
  if (mode === 'project' ? !sb : !w.__home) { if (mode === 'project') applyProjectBounds(w); setTimeout(() => { w.__moving = false; }, 600); return; }
  if (mode === 'project' && !w.isMaximized()) w.__home = w.getBounds();
  const wasMax = w.isMaximized();
  w.hide();
  if (wasMax) w.unmaximize();
  let max = false;
  if (mode === 'project') {
    const multi = BrowserWindow.getAllWindows().filter(x => x !== w && !x.isDestroyed() && x.__mode === 'project').length;
    max = !!sb.max && !multi;
    w.setBounds(max ? screen.getDisplayMatching(sb).workArea : multi ? { width: sb.width, height: sb.height, x: Math.min(sb.x + 40 * multi, sb.x + 200), y: Math.min(sb.y + 40 * multi, sb.y + 200) } : sb);
  } else w.setBounds(w.__home);
  clearTimeout(w.__showT);
  w.__showT = setTimeout(() => { if (w.isDestroyed()) return; w.show(); if (max) w.maximize(); }, 90);   // 새 크기로 한 번 그릴 시간
  setTimeout(() => { w.__moving = false; }, 600);
}
function applyProjectBounds(w) {
  if (EXPORT_MODE || process.env.SHORTS_TEST) return;
  w.__moving = true;
  if (!w.isMaximized()) w.__home = w.getBounds();
  const sb = savedBounds();
  if (sb) {
    const multi = BrowserWindow.getAllWindows().filter(x => x !== w && !x.isDestroyed() && x.__mode === 'project').length;
    w.setBounds(multi ? { width: sb.width, height: sb.height, x: Math.min(sb.x + 40 * multi, sb.x + 200), y: Math.min(sb.y + 40 * multi, sb.y + 200) } : sb);
    if (sb.max) w.maximize();
  }
  setTimeout(() => { w.__moving = false; }, 600);
}
function createWindow(openFolder) {
  const first = !win;
  const w = new BrowserWindow({
    width: 1600, height: 960,
    minWidth: 1200, minHeight: 720, show: !EXPORT_MODE,
    backgroundColor: '#17181c',
    title: '강냉컷',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 9 } } : {}),   // 맥: 제목 줄은 화면이 직접 그림(#winbar) — 내보내기 버튼을 그 줄에 (2026-12-30 사용자)
    autoHideMenuBar: process.platform !== 'darwin',   // 윈도우: 메뉴 막대 숨김 (Alt 로 보임)
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false, backgroundThrottling: false }
  });
  if (first) win = w;
  rememberBounds(w);
  if (openFolder) openFor.set(w.webContents.id, openFolder);
  w.on('focus', () => { lastFocused = w; });
  w.on('closed', () => { if (lastFocused === w) lastFocused = null; if (win === w) win = BrowserWindow.getAllWindows().filter(x => !x.__live)[0] || null; });
  if (!first) { const [x, y] = (BrowserWindow.getFocusedWindow() || win).getPosition(); w.setPosition(x + 40, y + 40); }
  // 맥: 메뉴를 아예 없애면 ⌘Q·⌘H, 글 칸의 ⌘C/⌘V 가 안 됨 → 앱·편집 메뉴만 둠.
  // 페이지가 먼저 키를 받으므로 앱 단축키(⌘Z 등, keys.js)가 처리하면 메뉴 쪽은 안 불림
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []), { label: '파일', submenu: [{ label: '홈으로 (프로젝트 목록)', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnHome2') }, { label: '새 프로젝트', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnNew') }, { label: '프로젝트 이름 복사', accelerator: 'CmdOrCtrl+Shift+C', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'copyProjName') }, { label: '프로젝트 이름 바꾸기', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnRename') }, { type: 'separator' }, { label: '지금 저장', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnSave') }, { label: '다른 이름으로 저장', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnSaveNew') }, { label: '사본을 파일로 저장', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnSaveAs') }, { label: '프로젝트 파일 가져오기', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnOpen') }, { type: 'separator' }, { label: '내보내기', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnExport') }, { label: 'CapCut 프로젝트로 내보내기', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnToCapcut') }, { label: '폰으로 보내기 (강냉컷 폰 앱)', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnToPhone') }, { label: '폰에서 고친 것 가져오기', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnFromPhone') }, { type: 'separator' }, { label: '새로고침 (저장하고 다시 불러오기)', accelerator: 'CmdOrCtrl+R', click: (_m, bw) => { if (!bw) return; bw.webContents.send('menu-cmd', 'btnSave'); setTimeout(() => { if (!bw.isDestroyed()) bw.webContents.reload(); }, 700); } }, { label: '설명서 (CapCut과 다른 점)', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnManual') }, { label: '설정 (민감도 등)', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnSettings') }, { label: '개발자 도구', click: (_m, bw) => bw && bw.webContents.send('menu-cmd', 'btnDevtools') }] }, { role: 'editMenu' }, { label: '창', submenu: [{ label: '닫기', accelerator: 'CmdOrCtrl+W', click: (_m, bw) => { if (bw) bw.close(); } }, { role: 'minimize' }] }]));   // 윈도우도 같은 메뉴 — 창에선 숨기고 Alt 누르면 나옴 (위 메뉴 줄 없앰, 2026-12-20 사용자)
  // Ctrl+PrintScreen = 미리보기 화면 저장 (PrintScreen 은 페이지에 keydown 이 안 오는 경우가 있어 여기서도 잡음)
  w.webContents.on('before-input-event', (_e, input) => { if (input.key === 'PrintScreen' && input.control) w.webContents.send('snapshot'); });
  w.loadFile(path.join(__dirname, 'src', 'index.html'));
  if (EXPORT_MODE) {
    win.webContents.on('console-message', (_e, _l, msg) => { if (/^\[export\]/.test(msg)) console.log(msg); });
  }
  if (process.env.SHORTS_TEST && !first) w.webContents.on('console-message', (_e, _l, msg) => console.log('[page2]', msg));
  if (process.env.SHORTS_TEST && first) {
    // 개발용 자동 시험
    win.webContents.on('console-message', (_e, _l, msg) => console.log('[page]', msg));
    win.webContents.once('did-finish-load', async () => {
      try {
        const r = await win.webContents.executeJavaScript(fs.readFileSync(process.env.SHORTS_TEST, 'utf8'));
        console.log('[test-result]', JSON.stringify(r));
        if (process.env.SHORTS_SHOT) { const img = await win.webContents.capturePage(); fs.writeFileSync(process.env.SHORTS_SHOT, img.toJPEG(85)); }
      } catch (e) { console.log('[test-error]', e && e.message); }
      BrowserWindow.getAllWindows().forEach(x => { x.__allowClose = true; }); app.quit();
    });
  }
  w.on('close', (e) => {
    if (w.__allowClose) return;
    e.preventDefault();
    w.webContents.send('want-close');
  });
  return w;
}

ipcMain.handle('open-files', async (_e, opts) => {
  const r = await dialog.showOpenDialog(W(_e), opts);
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('save-file', async (_e, opts) => {
  const r = await dialog.showSaveDialog(W(_e), opts);
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('confirm', async (_e, opts) => {
  const r = await dialog.showMessageBox(W(_e), opts);
  return r.response;
});
ipcMain.handle('paths', (e) => ({
  userData: app.getPath('userData'),
  mine: EXPORT_MODE ? (process.env.SHORTS_USERDATA || path.join(app.getPath('appData'), 'ShortsStudio')) : app.getPath('userData'),   // 개인 효과 · 직접 넣은 글꼴은 창 없이 내보낼 때도 진짜 설정 폴더에서 읽음 (읽기만)
  resources: app.isPackaged ? process.resourcesPath : path.join(__dirname, 'vendor'),
  videos: app.getPath('videos'),
  desktop: app.getPath('desktop'),
  cli: W(e) === win && !W(e).__cliUsed ? (W(e).__cliUsed = true, CLI) : {},
  openFolder: openFor.get(e.sender.id) || null,
  winId: W(e).id,
  isPackaged: app.isPackaged
}));
ipcMain.handle('new-window', (_e, folder) => createWindow(folder).id);
ipcMain.on('win-mode', (e, mode) => setWinMode(W(e), mode === 'project' ? 'project' : 'home'));
ipcMain.on('focus-window', (_e, id) => { const w = BrowserWindow.fromId(+id); if (!w) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); });
// 앱 전체 메모리 (모든 프로세스 합, MB) — 성능 측정용
ipcMain.handle('mem', () => Math.round(app.getAppMetrics().reduce((a, p) => a + (p.memory.workingSetSize || 0), 0) / 1024));
ipcMain.on('export-done', (_e, code) => { W(_e).__allowClose = true; try { fs.rmSync(app.getPath('userData'), { recursive: true, force: true }); } catch { } app.exit(code || 0); });
// 강냉컷 다시 켜기 (홈 왼쪽 아래 단추, 2026-12-21 사용자 「기능 추가할 때마다 껐다 켜 달라 하기 그래서」) — 창마다 저장하고 닫은 뒤 다시 켬.
// 창이 8초 안에 안 닫히면(내보내는 중 등) 그냥 끔. 한 번만 켜지기 잠금은 꺼질 때 풀리고 새 강냉컷이 그 뒤에 켜짐
let relaunching = false;
ipcMain.on('relaunch-app', () => {
  if (relaunching) return; relaunching = true;
  app.relaunch();
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('save-and-close');
  setTimeout(() => { BrowserWindow.getAllWindows().forEach(x => { x.__allowClose = true; }); app.quit(); }, 8000);
});
ipcMain.on('really-close', (e) => { const w = W(e); w.__allowClose = true; w.close(); });
ipcMain.on('show-item', (_e, p) => shell.showItemInFolder(p));
ipcMain.on('open-path', (_e, p) => { shell.openPath(p); });
ipcMain.handle('free-space', (_e, p) => { try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return -1; } });
ipcMain.handle('trash', async (_e, p) => { try { await shell.trashItem(p); return true; } catch { return false; } });
ipcMain.on('toggle-devtools', (e) => W(e).webContents.toggleDevTools());
// 맥: 앱 메뉴를 꺼 둬서 글자 칸의 ⌘C·⌘V 등이 안 먹음 → 페이지가 부탁하면 여기서 실행
ipcMain.on('edit-cmd', (e, c) => { if (['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo'].includes(c)) e.sender[c](); });

// 바로 재생(src/live.js): 장면 코드를 안 보이는 창에서 그려 부른 창에 한 장씩 보냄 (2026-12-27)
const liveWins = new Map();   // 묶음 폴더 → { w, to: Set(부른 창) }
function liveOpen(dir) {
  const w = new BrowserWindow({ show: false, width: 960, height: 544, useContentSize: true, frame: false, webPreferences: { offscreen: true, nodeIntegration: true, contextIsolation: false, webSecurity: false, backgroundThrottling: false } });
  w.__live = true; w.webContents.setFrameRate(60); w.webContents.setAudioMuted(true);
  const L = { w, to: new Set() }; liveWins.set(dir, L);
  w.webContents.on('paint', (_e, _r, img) => { const s = img.getSize(); if (s.width !== 960 || s.height !== 544) return; const b = img.toBitmap(); for (const t of L.to) if (!t.isDestroyed()) t.send('live-paint', dir, b); });
  w.webContents.on('ipc-message', (_e, ch, comps) => { if (ch === 'live-ready') for (const t of L.to) if (!t.isDestroyed()) t.send('live-ready', dir, comps); L.comps = comps; });
  w.webContents.on('console-message', (_e, l, msg) => { if (process.env.SHORTS_TEST) console.log('[live]', msg); });
  w.on('closed', () => liveWins.delete(dir));
  w.loadFile(path.join(dir, 'index.html'));
  return L;
}
ipcMain.on('live-open', (e, dir) => { const L = liveWins.get(dir) || liveOpen(dir), t = e.sender; if (L.to.has(t)) return; L.to.add(t); t.once('destroyed', () => { L.to.delete(t); if (!L.to.size && !L.w.isDestroyed()) L.w.destroy(); }); if (L.comps) t.send('live-ready', dir, L.comps); });
ipcMain.on('live-reload', (_e, dir) => { const L = liveWins.get(dir); if (L && !L.w.isDestroyed()) { L.comps = null; L.w.webContents.reloadIgnoringCache(); } });
ipcMain.on('live-frame', (_e, dir, c, f, exact) => { const L = liveWins.get(dir); if (L && !L.w.isDestroyed() && L.comps) L.w.webContents.executeJavaScript(`window.__장면&&__장면(${JSON.stringify(c)},${+f},${!!exact})`).catch(() => { }); });

app.whenReady().then(() => createWindow());
app.on('window-all-closed', () => app.quit());
