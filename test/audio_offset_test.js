// 소리 당겨짐 시험: node test/audio_offset_test.js   (ffmpeg·ffprobe 가 PATH 에 있어야 함)
// ffmpeg 는 PATH 의 것(또는 KC_TEST_FFMPEG)을 씀 — 앱에 든 6.0 판에선 이 버그가 안 생김.
// 원본 중간(in>0)에서 자른 소리를 뒤로 민 클립이 목록 맨 앞이면 adelay 의 앞 무음에 시각이 안 붙어
// amix 출력이 통째로 당겨지고 끝이 잘리던 버그(2026-12-17). 앱의 실제 exportVideo 로 4초짜리를 내보내 확인.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-audio-'));
const P = (f) => path.join(tmp, f).replace(/\\/g, '/');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=10:r=48000', '-ac', '2', P('tone.wav')]);

// 클립 A = 원본 3~5초를 2초에, 클립 B = 원본 0~1초를 0초에. 전체 4초.
const cases = [
  { k: 'first_late', clips: ['A'], speed: 1, loud: false, len: 4, sound: [[2, 4]] },
  { k: 'out_of_order', clips: ['A', 'B'], speed: 1, loud: false, len: 4, sound: [[0, 1], [2, 4]] },
  { k: 'in_order', clips: ['B', 'A'], speed: 1, loud: false, len: 4, sound: [[0, 1], [2, 4]] },
  { k: 'loudness', clips: ['A', 'B'], speed: 1, loud: true, len: 4, sound: [[0, 1], [2, 4]] },
  { k: 'speed125', clips: ['A', 'B'], speed: 1.25, loud: false, len: 3.2, sound: [[0, 0.8], [1.6, 3.2]] },
];
fs.writeFileSync(P('run.js'), `(async () => {
  const C = { A: { id: 'cA', type: 'audio', track: 'a1', mediaId: 'm1', start: 2, in: 3, dur: 2, speed: 1, volume: 1 },
              B: { id: 'cB', type: 'audio', track: 'a2', mediaId: 'm1', start: 0, in: 0, dur: 1, speed: 1, volume: 1 } };
  FFMPEG = ${JSON.stringify(process.env.KC_TEST_FFMPEG || 'ffmpeg')};   // 앱에 든 ffmpeg 6.0 에선 안 생기고 7·8 판에서 생김 → PATH 의 ffmpeg 로 시험
  const out = {};
  for (const c of ${JSON.stringify(cases)}) {
    const p = newProject(); p.media = [{ id: 'm1', path: ${JSON.stringify(P('tone.wav'))}, name: 'tone.wav', hasAudio: true, duration: 10, type: 'audio' }];
    p.tracks.push({ id: 'a1', name: 'a1' }, { id: 'a2', name: 'a2' });
    p.clips = c.clips.map(n => ({ ...C[n] }));
    project = p;
    out[c.k] = String(await Promise.race([exportVideo(${JSON.stringify(P('') + '/')} + c.k + '.mp4', { scale: 0.1, fps: 30, crf: 30, encoder: 'cpu', loudness: c.loud, speed: c.speed }, () => {}),
      new Promise(r => setTimeout(() => r('TIMEOUT'), 60000))]));
  }
  return out;
})()`);
const ud = path.join(tmp, 'ud'); fs.mkdirSync(ud);
const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['electron', '.'], { cwd: root, shell: process.platform === 'win32', encoding: 'utf8', timeout: 600000,
  env: { ...process.env, SHORTS_TEST: P('run.js'), SHORTS_USERDATA: ud } });
const line = ((r.stdout || '') + (r.stderr || '')).split('\n').find(l => l.includes('[test-result]'));
if (!line) { console.log('앱 시험 결과가 없음\n' + (r.stdout || '') + (r.stderr || '')); process.exit(1); }
const res = JSON.parse(line.slice(line.indexOf('{')));

let fail = 0;
for (const c of cases) {
  const f = P(c.k + '.mp4');
  if (res[c.k] !== 'ok' || !fs.existsSync(f)) { console.log('✗', c.k, '내보내기', res[c.k]); fail++; continue; }
  const dur = +execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).trim();
  const log = spawnSync('ffmpeg', ['-hide_banner', '-i', f, '-vn', '-af', 'silencedetect=n=-50dB:d=0.3', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  // 소리 있는 구간 = 전체에서 무음 구간을 뺀 것
  const sil = []; let s = null;
  for (const m of log.matchAll(/silence_(start|end): ([\d.]+)/g)) { if (m[1] === 'start') s = +m[2]; else { sil.push([s, +m[2]]); s = null; } }
  if (s !== null) sil.push([s, dur]);
  const snd = []; let t = 0;
  for (const [a, b] of sil) { if (a - t > 0.05) snd.push([t, a]); t = b; }
  if (dur - t > 0.05) snd.push([t, dur]);
  const ok = Math.abs(dur - c.len) < 0.03 && snd.length === c.sound.length && snd.every(([a, b], i) => Math.abs(a - c.sound[i][0]) < 0.03 && Math.abs(b - c.sound[i][1]) < 0.03);
  console.log(ok ? '✓' : '✗', c.k.padEnd(13), '길이', dur.toFixed(2), '소리', snd.map(([a, b]) => a.toFixed(2) + '~' + b.toFixed(2)).join(' '));
  if (!ok) fail++;
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `실패 ${fail}개` : '모두 통과');
process.exit(fail ? 1 : 0);
