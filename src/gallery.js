'use strict';
/* 강냉컷 — 내보낸 영상을 휴대폰 갤러리로 바로 보내기 (2026-12-19)
   스크린카피(scrcpy)에 같이 들어 있는 adb 로 연결된 안드로이드 폰의 DCIM/강냉컷 에 올리고, 미디어 검사를 걸어 갤러리에 바로 뜨게 함.
   폰은 스크린카피로 연결돼 있어야 함(USB 디버깅 또는 무선 디버깅). 여러 대면 처음 것 하나로. */
const { execFile: execFileG } = require('child_process');

let adbPathCache;
function findAdb() {
  if (adbPathCache !== undefined) return adbPathCache;
  const cands = [];
  if (process.env.ADB) cands.push(process.env.ADB);
  const la = process.env.LOCALAPPDATA;
  if (la) {
    // winget 으로 깐 스크린카피 (버전 폴더가 바뀌어도 찾게 아래를 훑음)
    const pk = path.join(la, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const d of fs.readdirSync(pk).filter(n => /scrcpy/i.test(n))) {
        const base = path.join(pk, d);
        for (const s of ['', ...fs.readdirSync(base)]) cands.push(path.join(base, s, 'adb.exe'));
      }
    } catch { }
    cands.push(path.join(la, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  }
  for (const p of ['C:\\scrcpy\\adb.exe', path.join(os.homedir(), 'scrcpy', 'adb.exe')]) cands.push(p);
  adbPathCache = cands.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || (process.platform === 'win32' ? null : 'adb');
  return adbPathCache;
}

function adbRun(args, timeout = 15000) {
  const adb = findAdb();
  if (!adb) return Promise.resolve({ code: -1, out: '', err: 'adb 없음' });
  return new Promise((res) => {
    execFileG(adb, args, { windowsHide: true, timeout, maxBuffer: 4 << 20, encoding: 'utf8' }, (e, out, err) =>
      res({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: out || '', err: (err || '') + (e && !err ? e.message : '') }));
  });
}

// 연결된 폰 하나 { serial, model } 또는 null
async function phoneDevice() {
  const r = await adbRun(['devices', '-l'], 6000);
  if (r.code !== 0) return null;
  for (const line of r.out.split(/\r?\n/).slice(1)) {
    const m = line.match(/^(\S+)\s+device\b(.*)$/); if (!m) continue;
    const model = (m[2].match(/model:(\S+)/) || [])[1];
    return { serial: m[1], model: model ? model.replace(/_/g, ' ') : m[1] };
  }
  return null;
}

// 파일을 폰 갤러리로. 성공하면 { remote, model }, 실패면 throw
async function pushToGallery(file, onStep) {
  const dev = await phoneDevice();
  if (!dev) throw new Error('휴대폰이 연결돼 있지 않아요 (스크린카피로 연결해 주세요)');
  const S = ['-s', dev.serial];
  const dir = '/sdcard/DCIM/강냉컷', remote = dir + '/' + path.basename(file);
  await adbRun([...S, 'shell', 'mkdir', '-p', `'${dir}'`]);
  onStep && onStep(`휴대폰(${dev.model})으로 보내는 중…`);
  const sec = Math.max(60, Math.ceil((fs.statSync(file).size / 1e6) * 2));   // 느린 무선이어도 넉넉히
  const p = await adbRun([...S, 'push', file, remote], sec * 1000);
  if (p.code !== 0) throw new Error('보내기 실패: ' + (p.err || p.out).trim().split('\n').pop());
  // 갤러리에 바로 뜨게: 그 파일 하나 미디어 검사 (갤럭시 S24·안드로이드 16에서 확인)
  const q = remote.replace(/'/g, `'\\''`);
  await adbRun([...S, 'shell', `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${q}'`]);
  return { remote, model: dev.model };
}

// 스크린카피 켜기 (2026-12-20 사용자 「매번 부탁하기 귀찮아서」): adb 옆 scrcpy.exe 를 작업 표시줄 바로가기와 같은 옵션으로
//   --tcpip(USB면 무선으로 바꿈, 이미 무선이면 그대로) · --no-audio(소리 때문에 끊김 피함) · -S(폰 화면만 끔) · --screen-off-timeout=7200
const SCRCPY_ARGS = ['--tcpip', '--no-audio', '-S', '--screen-off-timeout=7200'];
function findScrcpy() {
  const adb = findAdb(); if (!adb || !path.isAbsolute(adb)) return null;
  const p = path.join(path.dirname(adb), process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy');
  try { return fs.statSync(p).isFile() ? p : null; } catch { return null; }
}
function startScrcpy() {
  const exe = findScrcpy(); if (!exe) return false;
  const { spawn } = require('child_process');
  const ch = spawn(exe, SCRCPY_ARGS, { cwd: path.dirname(exe), detached: true, stdio: 'ignore', windowsHide: false });
  ch.on('error', () => { }); ch.unref(); return true;
}
