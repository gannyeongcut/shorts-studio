'use strict';
// 바로 재생 (2026-12-27)
// media.live = { dir, comp } 가 있는 영상은 미리보기에서 영상 파일 대신 장면 코드(dir/index.html)를 안 보이는 창에서 그려 받아 씀. 자막·효과·자르기는 그대로 그 위에 얹힘.
// 내보내기는 늘 영상 파일(media.path)을 씀. 장면 쪽이 안 열리거나 늦으면 저절로 영상 파일 화면으로 보임. dir 의 파일이 바뀌면 다시 읽음
const { ipcRenderer } = require('electron');
const fs = require('fs'), path = require('path');
const W = 960, H = 540, BAND = 4, BITS = 28, KEEP = 45;
let redraw = () => { };
const isOn = () => localStorage.getItem('livePlay') !== '0';   // 설정 「바로 재생」
// 묶음 폴더의 use.json = ["대목 이름", …] : 여기 적힌 것만 장면 코드로 그리고 나머지는 영상 파일로 보임(장면을 고친 뒤 아직 안 뽑은 것만 적음). 파일이 없으면 모두
// 까닭: 늘 장면 코드로 그리면 재생이 0.1~0.3초씩 멈칫하고 메모리를 1GB쯤 더 씀. 적힌 것이 없으면 안 보이는 창도 열지 않음
const uses = new Map();
function wanted(dir, comp) {
  let u = uses.get(dir);
  if (!u) {
    u = { list: null }; uses.set(dir, u);
    const read = () => { try { u.list = JSON.parse(fs.readFileSync(path.join(dir, 'use.json'), 'utf8')); } catch (e) { if (e.code === 'ENOENT') u.list = null; } redraw(); };
    read(); let t = null; try { u.watch = fs.watch(dir, (_e, n) => { if (n && n !== 'use.json') return; clearTimeout(t); t = setTimeout(read, 150); }); } catch { }
  }
  return !u.list || u.list.includes(comp);
}
const pages = new Map();   // dir → { ready, comps, frames: Map('c|f' → VideoFrame), want, asked, last, watch }
function page(dir) {
  let p = pages.get(dir);
  if (p) return p;
  p = { dir, ready: false, comps: null, frames: new Map(), asked: '', askT: 0, last: new Map(), stat: { got: 0 } };
  pages.set(dir, p);
  if (!fs.existsSync(path.join(dir, 'index.html'))) { p.dead = true; return p; }
  ipcRenderer.send('live-open', dir);
  let t = null;
  try { p.watch = fs.watch(dir, (_e, n) => { if (n === 'use.json') return; clearTimeout(t); t = setTimeout(() => { p.ready = false; p.stale = true; ipcRenderer.send('live-reload', dir); }, 350); }); } catch { }
  return p;
}
const drop = (p) => { for (const f of p.frames.values()) f.close(); p.frames.clear(); p.last.clear(); p.asked = ''; };
ipcRenderer.on('live-ready', (_e, dir, comps) => { const p = pages.get(dir); if (!p) return; drop(p); p.ready = true; p.stale = false; p.comps = Object.keys(comps); p.len = comps; redraw(); });
ipcRenderer.on('live-paint', (_e, dir, buf) => {
  const p = pages.get(dir); if (!p || !p.ready) return;
  // 맨 아래 띠의 흑백 칸 = 어느 대목의 몇 번째 장인지
  let v = 0; const row = (H + 2) * W * 4, cw = W / BITS;
  for (let i = 0; i < BITS; i++) if (buf[row + Math.floor((i + 0.5) * cw) * 4 + 1] > 127) v += 2 ** i;
  const c = p.comps[Math.floor(v / 1e6) - 1], f = v % 1e6; if (!c) return;
  const k = c + '|' + f; const old = p.frames.get(k); if (old) { p.frames.delete(k); old.close(); }
  let vf; try { vf = new VideoFrame(buf, { format: 'BGRX', codedWidth: W, codedHeight: H + BAND, visibleRect: { x: 0, y: 0, width: W, height: H }, timestamp: f * 33333 }); } catch (e) { return; }
  p.frames.set(k, vf); p.last.set(c, f); p.stat.got++;
  while (p.frames.size > KEEP) { const [k0, f0] = p.frames.entries().next().value; p.frames.delete(k0); f0.close(); }
  redraw();
});
function ask(p, c, f, exact) { const k = c + '|' + f + (exact ? '!' : ''); if (p.asked === k && performance.now() - p.askT < 1500) return; p.asked = k; p.askT = performance.now(); ipcRenderer.send('live-frame', p.dir, c, f, !!exact); }
// 지금 보여 줄 장면. 없으면 null → 부른 쪽이 영상 파일로 그림
function source(m, clip, t, playing, rate) {
  if (!isOn() || !m.live || !wanted(m.live.dir, m.live.comp)) return null;
  const p = page(m.live.dir); if (p.dead || !p.ready || !p.comps.includes(m.live.comp)) return null;
  const c = m.live.comp, n = p.len[c], f = Math.max(0, Math.min(n - 1, Math.round((clip.in + Math.max(0, t - clip.start) * (clip.speed || 1)) * 30 - 1e-4)));
  const fl = Math.max(0, Math.min(n - 1, Math.floor((clip.in + Math.max(0, t - clip.start) * (clip.speed || 1)) * 30 + 1e-3)));
  const want = fl; ask(p, c, playing ? Math.min(n - 1, want + 2) : want, !playing);
  let vf = p.frames.get(c + '|' + want);
  // 재생 중에는 가장 가까운 앞 장(8장 안)이라도
  if (!vf) for (let d = 1; d <= (playing ? 8 : 0) && !vf; d++) vf = p.frames.get(c + '|' + (want - d)) || (d <= 2 && p.frames.get(c + '|' + (want + d)));
  if (!vf && !playing) { const q = p.last.get(c); if (q != null && Math.abs(q - want) < 90) vf = p.frames.get(c + '|' + q); }   // 재생선을 끄는 동안: 바로 앞에 그린 장
  return vf ? { src: vf, w: m.w || 1920, h: m.h || 1080 } : null;
}
// 곧 나올 대목이 다른 묶음이면 미리 열어 둠
const warm = (medias) => { if (isOn()) for (const m of medias || []) if (m.live && wanted(m.live.dir, m.live.comp)) page(m.live.dir); };
// 이 프로젝트가 바로 재생을 쓰나 (쓰면 「미리 그려 둔 구간」은 안 씀 — 장면을 고쳐도 옛 화면이 나오므로)
const has = (project) => isOn() && !!project && (project.media || []).some(m => m.live && wanted(m.live.dir, m.live.comp));
// 멈춘 화면을 찍기 전에: 지금 장이 다 그려졌나 (장면 쪽이 없거나 꺼져 있으면 기다리지 않음)
const settled = (m, clip, t) => { if (!isOn() || !m || !m.live || !wanted(m.live.dir, m.live.comp)) return true; const p = page(m.live.dir); if (p.dead) return true; if (!p.ready) return false; if (!p.comps.includes(m.live.comp)) return true; const f = Math.max(0, Math.min(p.len[m.live.comp] - 1, Math.floor((clip.in + Math.max(0, t - clip.start) * (clip.speed || 1)) * 30 + 1e-3))); return p.frames.has(m.live.comp + '|' + f); };
module.exports = { source, warm, setRedraw: (f) => { redraw = f; }, isOn, has, settled, pages };
