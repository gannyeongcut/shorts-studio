// 성능 측정: 앱 안에서 SHORTS_TEST 로 실행
//   $env:SHORTS_USERDATA="<빈 시험 폴더>"; $env:SHORTS_TEST="test/bench.js"; $env:BENCH_SSP="<.ssp>"; npx electron .
// 재는 것: 프로젝트 열기 · 타임라인 다시 그리기(보통/클립 500개) · 되돌리기 한 칸 크기 · 재생 중 화면 갱신 · 메모리 · 내보내기 단계별
(async () => {
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < 80 && !window.__shorts; i++) await wait(100);
  const S = window.__shorts, fs = require('fs'), path = require('path'), out = {};
  const now = () => performance.now();
  const mem = async () => { try { const m = await require('electron').ipcRenderer.invoke('mem'); return m; } catch { return null; } };
  out.bootMs = Math.round(now());
  // 1) 열기
  const ssp = process.env.BENCH_SSP;
  let t = now();
  await S.openProject(ssp);
  for (let i = 0; i < 100 && S.homeOpen; i++) await wait(50);
  out.openMs = Math.round(now() - t);
  await wait(3000);
  out.clips = S.root.clips.length;
  out.undoEntryKB = Math.round(JSON.stringify(S.root).length / 1024);
  // 2) 타임라인 다시 그리기
  const rt = () => { const t0 = now(); S.renderTimeline(); return now() - t0; };
  rt(); out.timelineMs = +((rt() + rt() + rt()) / 3).toFixed(1);
  // 클립 500개 (자막을 복제해서 늘림)
  const p = S.project, base = p.clips.find(c => c.type === 'text');
  const extra = [];
  if (base) { for (let i = 0; i < 500; i++) { const c = JSON.parse(JSON.stringify(base)); c.id = 'bench' + i; c.start = i * 0.5; c.dur = 0.45; extra.push(c); } p.clips.push(...extra); }
  rt(); out.timeline500Ms = +((rt() + rt() + rt()) / 3).toFixed(1);
  out.domClips500 = document.querySelectorAll('.clip').length;
  p.clips = p.clips.filter(c => !extra.includes(c)); S.renderTimeline();
  // 3) 재생 중 화면 갱신 (3초)
  S.seek(2); await wait(1500);
  let frames = 0, last = now(), worst = 0; const t1 = now();
  const tick = () => { const n2 = now(); worst = Math.max(worst, n2 - last); last = n2; frames++; if (n2 - t1 < 3000) requestAnimationFrame(tick); };
  document.querySelector('#btnPlay').click(); requestAnimationFrame(tick);
  await wait(3200); document.querySelector('#btnPlay').click();
  out.playFps = +(frames / 3).toFixed(1); out.playWorstFrameMs = Math.round(worst);
  out.memMB = await mem();
  // 4) 내보내기 단계별
  if (process.env.BENCH_EXPORT) {
    const prof = {}; t = now();
    await S.exportVideo(process.env.BENCH_EXPORT, { scale: 1, fps: 30, crf: 18, encoder: 'auto', loudness: true, profile: prof }, () => { });
    out.exportSec = +((now() - t) / 1000).toFixed(1);
    out.exportStages = Object.fromEntries(Object.entries(prof).map(([k, v]) => [k, k === 'frames' ? v : +(v / 1000).toFixed(1)]));
  }
  return out;
})()
