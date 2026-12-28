// 움직이는 손그림(느낌표·물음표·전구 …) — 왼쪽 「애니메이션」 탭 (2026-12-23)
// 그림은 assets/stickers/ (stickers.png 한 장에 조각을 모아 둠, stickers.json = 조각마다 [시트 x, y, 폭, 높이, 소스에서의 x, y]), 움직임은 여기.
// 좌표는 소스 그림(500×500) 그대로, 시간 t 는 클립 시작부터 초.
'use strict';
const path = require('path'), fs = require('fs');
const DIR = path.join(__dirname, '..', 'assets', 'stickers');
const UNIT = 1 / 1200;   // 소스 1px = 화면 가로의 1/1200 (배율 100%)
const PAD = 170;         // 상자 밖으로 튀어나가는 움직임까지 그릴 여유 (소스 px)

const c01 = (v) => Math.max(0, Math.min(1, v)), lerp = (a, b, u) => a + (b - a) * u, TAU = Math.PI * 2;
const seg = (t, a, d) => c01((t - a) / d);                                    // a초부터 d초 동안 0→1
const out3 = (u) => 1 - Math.pow(1 - u, 3), in2 = (u) => u * u;
const back = (u, k = 1.9) => { const v = u - 1; return 1 + (k + 1) * v * v * v + k * v * v; };   // 살짝 넘쳤다 돌아옴
const pop = (t, a, d, k) => t < a ? 0 : back(seg(t, a, d), k);
const step = (t, d) => Math.floor(t / d + 1e-4);                              // d초마다 툭툭 (손그림 느낌)
const JIT = [[0, 0, 0], [1, -.6, 1], [-.7, .5, -.8], [.4, 1, .5], [-1, -.4, -1]];   // 작게 떨 때의 자세

let meta = null, sheet = null, loading = null;
function load() {
  return loading || (loading = new Promise((res) => {
    try { meta = JSON.parse(fs.readFileSync(path.join(DIR, 'stickers.json'), 'utf8')); } catch (e) { console.warn('애니메이션 그림을 못 읽음', e); return res(false); }
    const im = new Image(); im.onload = () => { sheet = im; res(true); }; im.onerror = () => res(false);
    im.src = require('url').pathToFileURL(path.join(DIR, 'stickers.png')).href;
  }));
}
// ── 색 바꾸기 (배경이 분홍이면 분홍 그림이 안 보여서) ── 검은 테두리는 그대로, 안쪽 색만
// 그림의 점 = 검정과 안쪽 색을 섞은 것 → 섞인 비율만 남기고 색을 갈아 끼움. 전구는 노랑·하양이 번져 있어 둘이 섞인 비율도 봄
const PINK = '#ff98ea', WHITE = '#ffffff', YELLOW = '#ffec8a';
const rgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const colorsOf = (sh) => !STICKERS[sh.key] ? [] : STICKERS[sh.key].colors.map(([, c], i) => String((i ? sh.color2 : sh.color) || c).toLowerCase());   // 지금 색 (안 바꿨으면 원래 색)
const tints = new Map();
let cols = [];   // 지금 그리는 그림의 색 (그림판 없이 코드로 그리는 동그라미용)
let pic = null, rects = null;   // 지금 그리는 그림의 판과 조각 자리
function usePic(sh) {
  const S = STICKERS[sh.key], now = colorsOf(sh); pic = sheet; rects = meta; cols = now;
  if (S.vec) return;   // 코드로 그리는 것은 갈아 끼울 그림이 없음
  if (now.every((c, i) => c === S.colors[i][1])) return;
  const id = sh.key + now.join(); let T = tints.get(id);
  if (T) tints.delete(id);
  else {
    const keys = S.parts || [sh.key], all = keys.flatMap(k => meta[k]), cv = document.createElement('canvas'); T = { cv, rects: {} };
    cv.width = Math.max(...all.map(r => r[2])) + 4; cv.height = all.reduce((n, r) => n + r[3] + 4, 0);
    const g = cv.getContext('2d', { willReadFrequently: true }); let y = 2;
    for (const k of keys) T.rects[k] = meta[k].map(([sx, sy, w, h, ox, oy]) => {
      g.drawImage(sheet, sx, sy, w, h, 2, y, w, h);
      const n = S.parts ? keys.indexOf(k) : 0, im = g.getImageData(2, y, w, h), d = im.data, F = rgb(S.colors[n][1]), C = rgb(now[n]), ff = F[0] * F[0] + F[1] * F[1] + F[2] * F[2], W = S.mix && rgb(now[1]);
      for (let i = 0; i < d.length; i += 4) {
        if (!d[i + 3]) continue;
        if (W) { const v = d[i] / 255, q = d[i] < 8 ? 0 : c01((1 - d[i + 2] / d[i]) / (1 - F[2] / F[0])); for (let j = 0; j < 3; j++) d[i + j] = v * lerp(W[j], C[j], q); }
        else { const v = c01((d[i] * F[0] + d[i + 1] * F[1] + d[i + 2] * F[2]) / ff); for (let j = 0; j < 3; j++) d[i + j] = v * C[j]; }
      }
      g.putImageData(im, 2, y); const r = [2, y, w, h, ox, oy]; y += h + 4; return r;
    });
  }
  tints.set(id, T); while (tints.size > 40) tints.delete(tints.keys().next().value);
  pic = T.cv; rects = T.rects;
}
// 조각 하나: (px,py) 를 축으로 크기·기울기, (dx,dy) 만큼 옮김. ax = 늘어나는 축의 각도(라디안)
function put(g, key, i, { px, py, s = 1, sx = s, sy = s, rot = 0, dx = 0, dy = 0, a = 1, ax = 0 }) {
  if (a <= 0 || Math.abs(sx) < 1e-3 || Math.abs(sy) < 1e-3) return;
  const [x, y, w, h, ox, oy] = rects[key][i];
  g.save(); g.globalAlpha *= c01(a); g.translate(px + dx, py + dy); if (rot) g.rotate(rot * Math.PI / 180);
  if (ax) g.rotate(ax); g.scale(sx, sy); if (ax) g.rotate(-ax);
  g.drawImage(pic, x, y, w, h, ox - px, oy - py, w, h); g.restore();
}
// 길을 따라 u(0~1)만큼만 보이게 (그려지는 느낌)
let inkCv = null;
function ink(g, key, i, pts, width, u, o) {
  if (u <= 0) return; if (u >= 1) return put(g, key, i, o);
  const [x, y, w, h, ox, oy] = rects[key][i], cv = inkCv || (inkCv = document.createElement('canvas'));
  const M = g.getTransform(), k = Math.min(3, Math.max(1, Math.hypot(M.a, M.b)));
  cv.width = Math.ceil(w * k); cv.height = Math.ceil(h * k); const q = cv.getContext('2d'); q.scale(k, k);
  let L = 0; for (let n = 1; n < pts.length; n++) L += Math.hypot(pts[n][0] - pts[n - 1][0], pts[n][1] - pts[n - 1][1]);
  q.lineWidth = width; q.lineJoin = 'round'; q.lineCap = 'butt'; q.setLineDash([L * u, L * 2]);
  q.beginPath(); pts.forEach(([a, b], n) => q[n ? 'lineTo' : 'moveTo'](a - ox, b - oy)); q.stroke();
  q.globalCompositeOperation = 'source-in'; q.drawImage(pic, x, y, w, h, 0, 0, w, h);
  const { px, py, s = 1, dx = 0, dy = 0 } = o;
  g.save(); g.translate(px + dx, py + dy); g.scale(s, s); g.drawImage(cv, ox - px, oy - py, w, h); g.restore();
}
const curve = (p, n = 24) => {   // 세 점을 지나는 부드러운 길
  const c = [2 * p[1][0] - (p[0][0] + p[2][0]) / 2, 2 * p[1][1] - (p[0][1] + p[2][1]) / 2];
  return Array.from({ length: n + 1 }, (_, i) => { const u = i / n, v = 1 - u; return [0, 1].map(k => v * v * p[0][k] + 2 * v * u * c[k] + u * u * p[2][k]); });
};

// 사방으로 뻗는 선(발견): 모이는 곳에서 세 번에 나눠 툭툭 커지고, 그 뒤로 작게 떨림
function burst(key, n, px, py) {
  return (g, t) => {
    const s = t < 0.067 ? 0.5 : t < 0.133 ? 0.8 : t < 0.2 ? 1.08 : 1, k = t < 0.2 ? 0 : step(t - 0.2, 0.13) + 1;
    for (let i = 0; i < n; i++) { const j = JIT[k ? (k + i * 2) % 5 : 0]; put(g, key, i, { px, py, s: s * (1 + j[0] * 0.022), rot: j[2] * 1.3 }); }
  };
}
// 화살표: 꼬리부터 그려지고, 끝나면 가리키는 쪽으로 콕콕
function arrow(key, pts, width, dir) {
  const [tx, ty] = pts[pts.length - 1], n = Math.hypot(dir[0], dir[1]);
  const [a, b] = pts, m = Math.hypot(b[0] - a[0], b[1] - a[1]); pts = [[a[0] - (b[0] - a[0]) / m * 45, a[1] - (b[1] - a[1]) / m * 45], ...pts];   // 꼬리 끝 테두리까지 처음부터 보이게
  return (g, t) => {
    const u = out3(seg(t, 0, 0.34)), q = t < 0.42 ? 0 : (1 - Math.cos((t - 0.42) / 0.5 * TAU)) / 2 * 15;
    ink(g, key, 0, pts, width, u, { px: tx, py: ty, dx: -dir[0] / n * q, dy: -dir[1] / n * q });
  };
}
// 동그라미: 그림 없이 코드로 그림. 위에서 시작해 왼쪽으로 한 바퀴, 끝은 시작한 곳을 살짝 지나치며 가늘어짐 (2026-12-28 사용자, 굵기 = 체크와 중간 화살표 사이)
const RING = Array.from({ length: 601 }, (_, i) => {
  const u = i / 600, a = (-72 - 392 * u) * Math.PI / 180, r = 168 + 26 * u * u + 4 * Math.sin(a * 2 + 0.6);   // 손으로 그린 듯 살짝 찌그러지고 끝으로 갈수록 바깥으로
  return [250 + Math.cos(a) * r, 250 + Math.sin(a) * r, u < 0.86 ? 15 : lerp(15, 6, Math.pow((u - 0.86) / 0.14, 1.5))];   // [x, y, 반지름(색 부분)]
});
function ring(g, t) {
  const n = Math.round(600 * (() => { const u = seg(t, 0, 0.6); return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u); })()); if (n < 1) return;
  const d = t - 0.6, k = d > 0 ? Math.sin(Math.min(1, d / 0.24) * Math.PI) * 0.06 : 0;   // 다 그려지면 살짝 커졌다 돌아옴
  const dots = (a, b, more, col) => { g.fillStyle = col; g.beginPath(); for (let i = Math.max(0, a); i <= b; i++) { const [x, y, r] = RING[i]; g.moveTo(x + r + more, y); g.arc(x, y, r + more, 0, TAU); } g.fill(); };
  g.save(); g.translate(250, 250); g.scale(1 + k, 1 + k); g.translate(-250, -250);
  const M = 450, m = Math.min(n, M); dots(0, m, 4, '#000'); dots(0, m, 0, cols[0]);
  if (n > M) { dots(M, n, 4, '#000'); dots(M - 24, n, 0, cols[0]); }   // 겹치는 끝부분은 앞에 그은 선 위로
  g.restore();
}
// 점선 동그라미: 동그라미보다 조금 얇고, 끝이 겹치지 않고 딱 맞닿음. 위에서 왼쪽으로 한 조각씩 이어서, 동그라미와 같은 0.6초에 그려짐 (2026-12-28 사용자)
const DASHES = 16, DASH = 0.4;   // 조각 수 · 한 칸에서 선이 차지하는 비율 (둥근 끝은 따로)
function dashRing(g, t) {
  const n = (() => { const u = seg(t, 0, 0.6); return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u); })() * (DASHES - 1 + DASH); if (n <= 0) return;
  const d = t - 0.6, k = d > 0 ? Math.sin(Math.min(1, d / 0.24) * Math.PI) * 0.06 : 0;
  g.save(); g.translate(250, 250); g.scale(1 + k, 1 + k); g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath();
  for (let i = 0; i < DASHES && i < n; i++) {
    const len = DASH * c01((n - i) / DASH);
    for (let j = 0; j <= 10; j++) { const a = -Math.PI / 2 - (i + len * j / 10) / DASHES * TAU, r = 180 + 3 * Math.sin(a * 2 + 0.6); g[j ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
  }
  g.strokeStyle = '#000'; g.lineWidth = 23; g.stroke(); g.strokeStyle = cols[0]; g.lineWidth = 17; g.stroke(); g.restore();
}
// ── 코드로 그리는 손그림 (2026-12-28 사용자) ── 그림 파일 없이, 원래 손그림처럼 속은 꽉 찬 색 + 바깥에 얇고 고르지 않은 검은 선
const pt = (x, y) => [x, y];
// 점들 사이를 촘촘히 잇고 살짝 삐뚤게. round = 부드러운 곡선(아니면 직선), amp = 삐뚤한 정도, seed 마다 다르게, calm = 클수록 느긋하게 휨
function wob(pts, { open = false, round = true, amp = 1.8, seed = 1, calm = 1 } = {}) {
  const n = pts.length, out = [], P = (i) => open ? pts[Math.max(0, Math.min(n - 1, i))] : pts[(i + n) % n]; let L = 0, last = null;
  for (let i = 0; i < (open ? n - 1 : n); i++) {
    const a = P(i - 1), b = P(i), c = P(i + 1), d = P(i + 2), m = Math.max(2, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / 5));
    for (let j = 0; j < m; j++) { const u = j / m; out.push(round ? [0, 1].map(k => 0.5 * (2 * b[k] + (c[k] - a[k]) * u + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u * u * u)) : [lerp(b[0], c[0], u), lerp(b[1], c[1], u)]); }
  }
  if (open) out.push(pts[n - 1]);
  let all = 0; out.forEach((p, i) => { const q = out[(i + 1) % out.length]; if (!open || i < out.length - 1) all += Math.hypot(q[0] - p[0], q[1] - p[1]); });
  return out.map(([x, y]) => {
    if (last) L += Math.hypot(x - last[0], y - last[1]); last = [x, y];
    const v = (f, s) => Math.sin(L / all * TAU * Math.max(1, Math.round(all / f / calm)) + s);   // 한 바퀴 돌면 딱 이어지게
    return [x + (v(95, seed * 2.1) * 0.65 + v(37, seed * 5.3) * 0.35) * amp, y + (v(83, seed * 3.7 + 1) * 0.65 + v(41, seed * 1.9) * 0.35) * amp];
  });
}
const trace = (g, pts, open) => { pts.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y)); if (!open) g.closePath(); };
// 덩어리 여러 개를 한 몸으로: 검은 선을 먼저 다 두르고 그 위에 색. ed = 검은 선 두께, soft = 모서리 둥글리기
function blob(g, parts, col, { ed = 4.5, soft = 4 } = {}) {
  g.lineJoin = g.lineCap = 'round'; g.strokeStyle = g.fillStyle = '#000'; g.lineWidth = (ed + soft) * 2;
  g.beginPath(); for (const p of parts) trace(g, p.edge || p); g.stroke();
  g.strokeStyle = g.fillStyle = col; g.lineWidth = soft * 2;
  g.beginPath(); for (const p of parts) trace(g, p); g.stroke(); for (const p of parts) { g.beginPath(); trace(g, p); g.fill(); }
}
const part = (pts, o = {}) => { const a = wob(pts, o); a.edge = wob(pts, { ...o, amp: (o.amp ?? 1.8) * 1.25, seed: (o.seed || 1) + 0.35 }); return a; };   // 검은 선은 조금 다르게 삐뚤어서 두께가 고르지 않음
// (px,py) 를 축으로 크기·기울기, (dx,dy) 만큼 옮겨서 그림
function at(g, { px, py, s = 1, sx = s, sy = s, rot = 0, dx = 0, dy = 0, a = 1 }, fn) {
  if (a <= 0 || Math.abs(sx) < 1e-3 || Math.abs(sy) < 1e-3) return;
  g.save(); g.globalAlpha *= c01(a); g.translate(px + dx, py + dy); if (rot) g.rotate(rot * Math.PI / 180); g.scale(sx, sy); g.translate(-px, -py); fn(); g.restore();
}
const tint = (c, k) => { const v = rgb(c); return `rgb(${v.map(x => Math.round(lerp(x, 255, k))).join()})`; };   // 하양을 k 만큼 섞음
const rnd = (n) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };   // 늘 같은 값이 나오는 -1~1 (미리보기 = 내보내기)
// 뭉게뭉게: 동그라미들을 합친 바깥 선
const cloud = (cx, cy, k, bumps, seed) => part(Array.from({ length: 96 }, (_, i) => {
  const a = i / 96 * TAU, ux = Math.cos(a), uy = Math.sin(a); let far = 0;
  for (const [x, y, r] of bumps) { const b = x * ux + y * uy, d = b * b - x * x - y * y + r * r; if (d > 0) far = Math.max(far, b + Math.sqrt(d)); }
  return pt(cx + ux * far * k, cy + uy * far * k);
}), { round: false, amp: 1.6, seed });
// 굵기가 양 끝에서 다른 막대 (길은 점들을 지나는 곡선)
function bar(pts, w0, w1, seed) {
  const m = wob(pts, { open: true, amp: 0 }), l = [], r = [];
  m.forEach(([x, y], i) => { const a = m[Math.max(0, i - 1)], b = m[Math.min(m.length - 1, i + 1)], n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, w = lerp(w0, w1, i / (m.length - 1)) / 2, nx = -(b[1] - a[1]) / n * w, ny = (b[0] - a[0]) / n * w; l.push([x + nx, y + ny]); r.push([x - nx, y - ny]); });
  return part([...l, ...r.reverse()].filter((_, i, A) => i % 3 === 0 || i === l.length - 1 || i === l.length || i === A.length - 1), { round: false, amp: 1.5, seed });
}
const slab = (x, y, w, h, r, seed) => part([[x + w - r, y + r, -1], [x + w - r, y + h - r, 0], [x + r, y + h - r, 1], [x + r, y + r, 2]].flatMap(([cx, cy, q]) => [0, 1, 2, 3].map(i => { const a = (q + i / 3) * Math.PI / 2; return pt(cx + Math.cos(a) * r, cy + Math.sin(a) * r); })), { round: false, amp: 1.7, seed, calm: 2 });

// 부글부글(화남): 아래에서 하나씩 솟아 나오고, 하나가 커지면 하나가 작아짐
const PUFF = [
  [[cloud(168, 322, 1, [[-2, -42, 43], [-46, 2, 40], [44, -6, 43], [-16, 36, 36], [28, 32, 34], [0, 0, 40]], 1), part([[170, 372], [206, 362], [204, 392], [216, 428], [186, 408]], { round: false, amp: 1, seed: 2 })], 196, 432],
  [[cloud(332, 158, 1.2, [[-2, -44, 44], [-50, 0, 42], [50, -4, 44], [-20, 36, 36], [34, 34, 38], [0, 0, 44]], 3), part([[296, 218], [338, 224], [322, 244], [298, 282], [300, 248]], { round: false, amp: 1, seed: 4 })], 300, 288],
];
function puff(g, t) {
  PUFF.forEach(([parts, px, py], i) => {
    const s0 = i * 0.18, u = seg(t, s0, 0.3), w = Math.sin((t - 0.55) / 0.72 * TAU) * seg(t, 0.55, 0.15) * (i ? -1 : 1), big = Math.sign(w) * Math.pow(Math.abs(w), 0.7);
    at(g, { px, py, s: pop(t, s0, 0.3, 2.2) * (1 + big * 0.17), dy: (1 - out3(u)) * 110, rot: big * (i ? 2.5 : -2.5) + JIT[step(t, 0.07) % 5][2] * (big > 0 ? 1.1 : 0.3) }, () => blob(g, parts, cols[0], { ed: 5 }));
  });
}
// 깔깔: 웃음 기호의 전형적인 움직임 — 얼굴 쪽(휜 안쪽)에서 튀어나와, 커지며 바깥으로 퍼졌다 작아지며 돌아오기를 「하! 하! 하!」 되풀이. 모양은 휘지 않음 (2026-12-28 사용자)
const HAHA = [bar([[152, 430], [176, 330], [246, 232], [388, 146]], 48, 58, 1), bar([[228, 96], [282, 178], [340, 262]], 54, 30, 2), bar([[110, 280], [170, 316], [236, 352]], 54, 32, 3)];
const HA = 0.23, HA0 = 0.13;   // 한 번 웃는 길이 · 처음 가장 커지는 때(초)
function haha(g, t) {
  const p = Math.max(0, t - HA0) / HA, q = p % 1, b = t < HA0 ? 1 : q < 0.5 ? 1 - seg(q, 0, 0.5) ** 1.3 : out3(seg(q, 0.5, 0.5));   // 1 = 가장 큼, 0 = 가장 작음. 줄 때는 부드럽게, 터질 때는 빠르게
  const u = c01(t / HA0), n = Math.floor(p + 0.5), s = u < 1 ? out3(u) * 1.12 : lerp(0.74, 1.12, b), far = u < 1 ? lerp(-60, 22, out3(u)) : lerp(-20, 22, b);
  at(g, { px: 300, py: 326, s, dx: -0.77 * far, dy: -0.64 * far, rot: (n % 2 ? 3 : -3) * b }, () => blob(g, HAHA, cols[0]));
}
// 심란: 말풍선이 뜨고 → 안에 낙서가 마구 그어짐, 다 그은 뒤에도 선이 들썩임
const MOODY = [part(Array.from({ length: 20 }, (_, i) => { const a = i / 20 * TAU; return pt(250 + Math.cos(a) * 190, 226 + Math.sin(a) * 172); }), { amp: 3.4, seed: 2, calm: 3.2 }), part([[216, 388], [286, 386], [264, 412], [250, 458], [238, 416]], { round: false, amp: 1, seed: 5 })];
// 마구 그은 낙서: 이쪽저쪽 제멋대로 꺾이며 엉킴. [x, y, 굵기] — 굵기는 펜에 힘이 들쭉날쭉 들어간 만큼만 조금씩 다름
const SCRIB = (() => { const way = Array.from({ length: 34 }, (_, i) => { const u = i / 45, a = u * TAU * 7.3 + 2.2 + Math.sin(u * 29) * 0.5, r = 60 + 25 * Math.sin(u * 37 + 0.5) + rnd(i + 9) * 9, q = 0.72 + 0.22 * Math.sin(u * 21), w = u * 11, x = Math.cos(a) * r * 1.25, y = Math.sin(a) * r * q; return pt(250 + 1.14 * (x * Math.cos(w) - y * Math.sin(w) + Math.sin(u * 17 + 1) * 40), 226 + 1.08 * (x * Math.sin(w) + y * Math.cos(w) + Math.cos(u * 13 + 2) * 28)); });
  return wob(way, { open: true, amp: 1.5, seed: 4 }).map(([x, y], i) => [x, y, 9.2 + Math.sin(i / 17 + 1) * 1.7 + Math.sin(i / 7.3) * 0.9 + Math.sin(i / 41) * 0.8]); })();
function moody(g, t) {
  const k = step(t, 0.12), s = pop(t, 0, 0.26, 1.8), u = seg(t, 0.3, 1.05), n = Math.floor(SCRIB.length * u), hot = t < 1.35 ? 1 : 0.45, j = JIT[k % 5];
  at(g, { px: 250, py: 455, s, rot: j[2] * 0.7 * hot }, () => {
    blob(g, MOODY, cols[0], { ed: 5 }); if (n < 2) return;
    g.strokeStyle = cols[1]; g.lineJoin = g.lineCap = 'round'; let ox, oy;
    for (let i = 0; i < n; i++) { const [x0, y0, w] = SCRIB[i], q = 3.2, x = x0 + Math.sin(i / 23 + k * 2.4) * q + j[0] * 2, y = y0 + Math.sin(i / 19 + k * 1.7 + 2) * q + j[1] * 2; if (i) { g.lineWidth = w; g.beginPath(); g.moveTo(ox, oy); g.lineTo(x, y); g.stroke(); } ox = x; oy = y; }
  });
}
// 배터리: 네 칸씩 툭툭 줄거나 참. 색 = 넉넉하면 cols[1], 절반 아래 노랑, 바닥 빨강
const CELL = [slab(92, 214, 40, 72, 9, 1), slab(120, 164, 300, 172, 26, 2)];
function battery(g, v, red) {
  blob(g, CELL, cols[0], { ed: 5 }); g.fillStyle = cols[0]; g.fillRect(112, 222, 20, 56);
  g.lineWidth = 5; g.strokeStyle = '#000'; g.beginPath(); g.moveTo(119, 214); g.quadraticCurveTo(116, 250, 119, 287); g.stroke();   // 꼭지와 몸통 사이 선
  if (v <= 0) return; const w = 236 * v; blob(g, [slab(388 - w, 196, w, 108, Math.min(8, w / 3), 3)], red ? '#ff6b6b' : v > 0.55 ? cols[1] : v > 0.3 ? '#ffd257' : '#ff6b6b', { ed: 4.5, soft: 3 });
}
const LV = [1, 0.74, 0.48, 0.24, 0.12];
function drain(g, t) {
  let v = LV[0]; for (let i = 1; i < 5; i++) v = lerp(v, LV[i], out3(seg(t, 0.1 + i * 0.32, 0.16)));
  const d = t - 1.6, tired = out3(seg(t, 1.55, 0.35)), hit = [1, 2, 3, 4].reduce((m, i) => Math.max(m, t > 0.1 + i * 0.32 ? Math.exp(-(t - 0.1 - i * 0.32) * 16) : 0), 0);
  at(g, { px: 270, py: 336, sx: pop(t, 0, 0.24, 2) * (1 + tired * 0.05 + hit * 0.02), sy: pop(t, 0, 0.24, 2) * (1 - tired * 0.09 - hit * 0.04 + (d > 0.35 ? Math.sin((d - 0.35) * 5) * 0.015 : 0)) }, () => battery(g, d > 0.1 && step(d - 0.1, 0.26) % 2 ? 0 : v, d > 0));   // 바닥나면 빨간 칸이 깜빡
}
function charge(g, t) {
  let v = LV[4]; for (let i = 1; i < 5; i++) v = lerp(v, LV[4 - i], out3(seg(t, 0.12 + i * 0.27, 0.16)));
  const hit = [1, 2, 3, 4].reduce((m, i) => Math.max(m, t > 0.12 + i * 0.27 ? Math.exp(-(t - 0.12 - i * 0.27) * 15) : 0), 0), d = t - 1.3, b = d > 0 ? Math.exp(-d * 5.5) * Math.sin(d * 19) : 0;
  at(g, { px: 270, py: 336, sx: pop(t, 0, 0.24, 2) * (1 + hit * 0.03 - b * 0.07), sy: pop(t, 0, 0.24, 2) * (1 + hit * 0.03 + b * 0.13), dy: -Math.max(0, b) * 34, rot: b * 3 }, () => battery(g, v));
}
// 하트 뿅뿅: 아래 것부터 하나씩 스르륵 떠올라, 사라지지 않고 둥실둥실 떠 있음
const heart = (cx, cy, k, rot, seed) => { const c = Math.cos(rot), s = Math.sin(rot), half = [[20, -74], [54, -84], [86, -60], [90, -20], [66, 22], [32, 56]]; return part([[0, -46], ...half, [0, 82], ...half.map(([x, y]) => [-x, y]).reverse()].map(([x, y]) => pt(cx + (x * c - y * s) * k, cy + (x * s + y * c) * k)), { amp: 1.1, seed, calm: 2.6 }); };
const HEARTS = [[heart(372, 384, 0.56, 0.14, 1), 372, 384, 0.45], [heart(180, 290, 1.08, -0.16, 2), 180, 290, 0], [heart(368, 164, 0.76, 0.14, 3), 368, 164, 0.22]];
let fadeCv = null;
// 옅게 그리기: 따로 다 그린 뒤 통째로 옅게 (검은 선이 색 아래로 비치지 않게)
function faded(g, a, fn) {
  if (a <= 0) return; if (a >= 1) return fn(g);
  const cv = fadeCv || (fadeCv = document.createElement('canvas')); cv.width = g.canvas.width; cv.height = g.canvas.height;
  const q = cv.getContext('2d'); q.setTransform(g.getTransform()); fn(q); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha *= a; g.drawImage(cv, 0, 0); g.restore();
}
function hearts(g, t) {
  HEARTS.forEach(([p, x, y, k], i) => {
    const a = 0.02 + i * 0.24, u = seg(t, a, 0.5), live = t - a, on = seg(t, a + 0.25, 0.7); if (u <= 0) return;
    faded(g, u * 2.2, (c) => at(c, { px: x, py: y, s: lerp(0.55, 1, out3(u)), dx: Math.sin(live * 1.7 + i * 2) * 4 * on, dy: (1 - out3(u)) * 85 - Math.sin((live - 0.25) * 3) * 11 * on, rot: Math.sin(live * 1.7 + i * 2 + 0.6) * 3 * on }, () => blob(c, [p], tint(cols[0], k))));
  });
}
// 시끌시끌: 번개 셋이 한꺼번에 뿅 → 저마다 마구 흔들리며 밖으로 튀었다 들어옴
const ZAP = [
  [[[52, 282], [166, 332], [188, 294], [300, 384], [178, 350], [158, 400], [28, 334]], -0.95, -0.3], [[[178, 122], [234, 100], [254, 196], [306, 176], [312, 334], [262, 236], [214, 254]], -0.35, -0.94], [[[384, 84], [440, 96], [410, 190], [462, 204], [366, 336], [388, 236], [336, 226]], 0.35, -0.94],
].map(([p, x, y], i) => [[part(p, { round: false, amp: 1.4, seed: i + 1 })], x, y]);
function zap(g, t) {
  const s = pop(t, 0, 0.16, 3.2), k = step(t, 0.05), on = seg(t, 0.12, 0.06);
  ZAP.forEach(([p, x, y], i) => {
    const far = (step(t + i * 0.03, 0.1) % 2 ? 20 : 0) * on, r = (n) => rnd(k * 3.7 + i * 17 + n) * on;
    at(g, { px: 330, py: 366, s: s * (1 + r(1) * 0.05 + (far > 0 ? 0.05 : 0)), rot: r(2) * 7.5, dx: x * far + r(3) * 6, dy: y * far + r(4) * 6 }, () => blob(g, p, cols[0]));
  });
}
// 땀땀땀(보노보노): 아래 줄부터 세 개씩 툭·툭·툭 바깥으로 나타나고, 가만히 바들거리다 나온 순서대로 사라지고 되풀이
const SWEAT = [[[118, 251, 14], [208, 301, 34], [284, 373, 52]], [[186, 178, 14], [292, 234, 36], [372, 310, 56]], [[275, 114, 18], [375, 182, 38], [447, 266, 58]]];
const TEAR = part([[-22, 13], [-24, -1], [-16, -14], [0, -18], [18, -14], [24, -1], [23, 14], [10, 18], [-9, 17]], { amp: 1, seed: 2 }), ARCH = wob([[-26, 10], [-26, -3], [-18, -15], [0, -20], [19, -15], [28, -2], [25, 15]], { open: true, amp: 1, seed: 3 });
function sweat(g, t) {
  const T = 1.5, q = t % T, pose = step(t, 0.14) % 2 ? 1 : -1;
  SWEAT.forEach((row, i) => row.forEach(([x, y, r], n) => {
    const a = 0.02 + i * 0.17, z = 1.08 + i * 0.1; if (q < a || q > z + 0.09) return;
    const w = r * Math.PI / 180, ux = Math.sin(w), uy = -Math.cos(w), u = back(seg(q, a, 0.15), 2.6), e = seg(q, z, 0.09), hold = q > a + 0.17 ? pose * (n % 2 ? -1 : 1) : 0, far = (u - 1) * 40 + e * 16 + hold * 1.6;
    g.save(); g.translate(x + ux * far, y + uy * far); g.rotate(w + hold * 0.07); g.scale(lerp(0.5, 1, u) * (1 - e * 0.45) * 1.12, lerp(0.35, 1, u) * (1 - e * 0.6) * 1.12);
    g.fillStyle = cols[0]; g.beginPath(); trace(g, TEAR); g.fill(); g.strokeStyle = '#000'; g.lineWidth = 8.5; g.lineJoin = g.lineCap = 'round'; g.beginPath(); trace(g, ARCH, true); g.stroke(); g.restore();
  }));
}
// 해골: 화면을 꽉 채운 흐릿한 해골이 순식간에 작아지며 화면에 팍 박히고, 살짝 떨다 멈춤 (2026-12-28 사용자)
const SKULL = [part([[250, 62], [334, 80], [388, 142], [396, 218], [368, 282], [326, 312], [250, 322], [174, 312], [132, 282], [104, 218], [112, 142], [166, 80]], { amp: 2.4, seed: 1, calm: 2.4 }), slab(168, 280, 58, 108, 16, 2), slab(221, 284, 58, 112, 16, 3), slab(274, 280, 58, 108, 16, 4)];
const SOCKET = [part([[186, 172], [222, 188], [232, 226], [212, 258], [174, 262], [148, 238], [150, 196]], { amp: 1.6, seed: 5, calm: 1.6 }), part([[316, 172], [350, 196], [352, 238], [326, 262], [288, 258], [268, 226], [278, 188]], { amp: 1.6, seed: 6, calm: 1.6 }), part([[250, 256], [264, 284], [250, 290], [236, 284]], { amp: 0.8, seed: 7 })];
const SLAM = 0.2;   // 박히는 순간(초)
function skull(g, t) {
  const u = c01(t / SLAM), e = Math.max(0, t - SLAM), hit = t < SLAM ? 0 : 1;
  const s = hit ? 1 - 0.2 * Math.exp(-e * 13) * Math.cos(e * 38) : Math.pow(4.6, 1 - Math.pow(u, 1.5)) - 0.2 * u * u * u;
  faded(g, hit ? 1 : lerp(0.12, 0.95, Math.pow(u, 1.2)), (c) => at(c, { px: 250, py: 232, s, dy: 18, rot: hit ? Math.sin(e * 72) * 5 * Math.exp(-e * 8) : 0 }, () => {
    blob(c, SKULL, cols[0], { ed: 7 }); c.fillStyle = '#000'; for (const p of SOCKET) { c.beginPath(); trace(c, p); c.fill(); }
    c.strokeStyle = '#000'; c.lineWidth = 8; c.lineCap = 'round'; c.beginPath(); for (const [x, y0] of [[224, 342], [276, 342]]) { c.moveTo(x, y0); c.quadraticCurveTo(x + 2, y0 + 22, x - 1, 396); } c.stroke();
  }));
}
// 점점점: 튀는 맛 없이 하나씩 스르륵 나타나 살짝 처짐
const DOT = [0, 1, 2].map(i => part(Array.from({ length: 10 }, (_, n) => { const a = n / 10 * TAU; return pt(130 + i * 120 + Math.cos(a) * 25, 250 + Math.sin(a) * 25); }), { amp: 1.3, seed: i + 1, calm: 1.5 }));
function dots(g, t) {
  DOT.forEach((p, i) => { const u = seg(t, 0.1 + i * 0.55, 0.38); faded(g, u, (c) => at(c, { px: 0, py: 0, dy: -7 + 7 * u + 5 * seg(t, 0.48 + i * 0.55, 0.9) }, () => blob(c, [p], cols[0], { ed: 5, soft: 1 }))); });
}
// 로딩: 아무것도 없다가 옅은 칸부터 진한 칸까지 시계방향으로 한 칸씩 나타나고, 다 차면 진한 칸이 계속 돎. 고른 색이 옅은 색 → 진한 색으로 이어짐
const SPOKE = Array.from({ length: 12 }, (_, i) => { const a = (210 + i * 30) * Math.PI / 180, x = Math.sin(a), y = -Math.cos(a); return bar([[250 + x * 97, 250 + y * 97], [250 + x * 131, 250 + y * 131], [250 + x * 165, 250 + y * 165]], 21.5, 23.5, i + 1); });   // 7시 자리부터
function loading_(g, t) {
  const n = step(t, 0.085), col = rgb(cols[0]), pale = col.every(v => v > 225) ? 60 : 255, turn = Math.max(0, n - 11);   // 하양을 고르면 옅어질 데가 없으니 회색에서 하양으로
  SPOKE.forEach((p, i) => { if (i > n) return; const k = (((i - turn) % 12) + 12) % 12, q = 0.08 + 0.92 * Math.pow(k / 11, 1.15);
    blob(g, [p], `rgb(${col.map(v => Math.round(lerp(pale, v, q))).join()})`, { ed: 4.5, soft: 4 }); });
}
const BIG = [[84, 92], [264, 206], [378, 440]];   // 큰 화살표의 길
// 큰 짧은 화살표: 짧고 곧은 화살표. 꼬리부터 쓱 나타나고, 끝나면 가리키는 쪽으로 콕콕 (2026-12-28 사용자: 길게 휜 것·세모가 뚱뚱한 것보다 이 모양)
const BIG_L = 330, SHORT = [[6, -26, -2], [204, -31, 1], [201, -80, -4], [322, 0, -4], [201, 80, 1], [204, 31, -2], [6, 27, 0]].flatMap(([u0, v0, bow], i, A) => {   // [길이 쪽, 폭 쪽, 다음 점까지 옆선이 휜 정도]. 다른 화살표처럼 선은 매끈하고 두께가 고르게
  const [u1, v1] = A[(i + 1) % A.length], L = Math.hypot(u1 - u0, v1 - v0);
  return Array.from({ length: 16 }, (_, n) => { const k = n / 16, h = Math.sin(k * Math.PI) * bow, u = lerp(u0, u1, k) - (v1 - v0) / L * h, v = lerp(v0, v1, k) + (u1 - u0) / L * h; return pt(135 + (u - v) * Math.SQRT1_2, 135 + (u + v) * Math.SQRT1_2); });
});
function shortArrow(g, t) {
  const u = out3(seg(t, 0, 0.3)), q = t < 0.42 ? 0 : (1 - Math.cos((t - 0.42) / 0.5 * TAU)) / 2 * 15 * Math.SQRT1_2; if (u <= 0) return;
  g.save(); g.translate(-q, -q);
  if (u < 1) { g.translate(135, 135); g.rotate(Math.PI / 4); g.beginPath(); g.rect(-40, -140, 40 + (BIG_L + 20) * u, 280); g.clip(); g.rotate(-Math.PI / 4); g.translate(-135, -135); }
  blob(g, [SHORT], cols[0], { ed: 5, soft: 9 }); g.restore();
}

// box = 클립 상자 [x0, y0, x1, y1] (소스 px) · dur = 넣을 때 길이 · still = 목록·타임라인 그림에 쓸 시각
const STICKERS = {
  exclaim: { name: '느낌표', dur: 1.5, box: [78, 44, 462, 478], still: 0.02,   // 참고 쇼츠: 두 개가 번갈아 크게·작게, 한 자세를 0.18초씩
    draw(g, t) {
      const A = step(t, 0.183) % 2 === 0, big = 1.04, small = 0.82;
      put(g, 'exclaim', 0, { px: 124, py: 408, s: A ? small : big, rot: A ? -3 : 1 });
      put(g, 'exclaim', 1, { px: 230, py: 470, s: A ? big : small, rot: A ? 1 : 4 });
    } },
  question: { name: '물음표', dur: 2, box: [16, 58, 490, 446], still: 1,       // 하나씩 톡 나타나고 갸웃갸웃
    draw(g, t) {
      [[136, 404, 0], [363, 435, 0.28]].forEach(([px, py, at], i) => {
        const s = pop(t, at, 0.24, 2.6), k = t < 0.62 ? 0 : step(t - 0.62, 0.22) % 2 ? 1 : -1;
        put(g, 'question', i, { px, py, s, rot: (1 - seg(t, at, 0.2)) * -28 + k * (i ? -3.5 : 3.5) });
      });
    } },
  find: { name: '발견', dur: 1.2, box: [116, 124, 390, 338], still: 0.2, draw: burst('find', 3, 300, 372) },
  find2: { name: '발견 2', dur: 1.2, box: [94, 184, 436, 364], still: 0.2, draw: burst('find2', 5, 270, 430) },
  anger: { name: '빠직', dur: 1.5, box: [136, 132, 390, 390], still: 0.3,      // 톡 나타나 작게 떨림 (네 조각이 벌어졌다 모였다)
    draw(g, t) {
      const s = lerp(0.4, 1, back(seg(t, 0, 0.14), 3)), k = t < 0.16 ? 0 : step(t - 0.16, 0.1) + 1, j = JIT[k % 5], o = k % 2 ? 5 : 0;
      g.save(); g.translate(262 + j[0] * 2.5, 262 + j[1] * 2.5); g.rotate(j[2] * 1.6 * Math.PI / 180); g.scale(s, s); g.translate(-262, -262);
      [[-0.5, -1], [1, -0.6], [-1, 0.5], [0.6, 1]].forEach(([x, y], i) => put(g, 'anger', i, { px: 262, py: 262, dx: x * o, dy: y * o }));
      g.restore();
    } },
  fart: { name: '뿡', dur: 1.5, box: [66, 88, 416, 402], still: 1,             // 오른쪽 아래 꼬리에서 왼쪽 위로 뿡 — 길쭉하게 뿜었다가 통통하게
    draw(g, t) {
      const a = seg(t, 0, 0.22), b = seg(t + 0.03, 0, 0.32), d = t - 0.35, w = d > 0 ? Math.sin(d * 26) * Math.exp(-d * 6) * 0.07 : 0;
      const k = t > 0.95 ? step(t, 0.16) % 2 * 0.018 : 0;
      put(g, 'fart', 0, { px: 376, py: 388, sx: back(a, 2.8) + w + k, sy: back(b, 2.2) - w - k, ax: Math.PI / 4, a: t < 0.01 ? 0 : 1,
        rot: d > 0 ? Math.sin(d * 20) * Math.exp(-d * 5) * 4 : 0 });
    } },
  bulb: { name: '전구', dur: 2, box: [98, 26, 364, 420], still: 1,             // 아래에서 쏙 올라오고 → 띵! 노란 세 줄
    draw(g, t) {
      const u = seg(t, 0, 0.32), up = back(u, 1.7), HIT = 0.36, d = t - HIT, kick = d > 0 ? Math.exp(-d * 11) * Math.cos(d * 26) * 0.1 : 0;
      put(g, 'bulb', 0, { px: 280, py: 400, s: lerp(0.55, 1, out3(u)) + kick, dy: (1 - up) * 150, a: seg(t, 0, 0.08), rot: d > 0 ? Math.sin(d * 22) * Math.exp(-d * 5) * 5 : 0 });
      if (d < 0) return;
      const beat = d < 0.5 ? 0 : (d - 0.5) % 0.5 < 0.25 ? 0 : 1;                // 그 뒤로는 깜빡이듯 길어졌다 짧아졌다
      [1, 2, 3].forEach((i) => { const [, , w, h, x, y] = meta.bulb[i], cx = x + w / 2, cy = y + h / 2, a = Math.atan2(cy - 235, cx - 235), s = pop(t, HIT, 0.18, 3.4);
        put(g, 'bulb', i, { px: cx - Math.cos(a) * 34, py: cy - Math.sin(a) * 34, ax: a, sx: s * (beat ? 1.22 : 1), sy: Math.min(1, s), dx: Math.cos(a) * -26 * (1 - out3(seg(t, HIT, 0.18))), dy: Math.sin(a) * -26 * (1 - out3(seg(t, HIT, 0.18))) }); });
    } },
  drop: { name: '물방울', dur: 2.4, box: [138, 50, 408, 440], still: 0.45,       // 위에서 맺혀 주르륵 흘러내리고 되풀이
    draw(g, t) {
      const T = 1.2;
      [[222, 138, 0], [348, 81, 0.42]].forEach(([px, py, at], i) => {
        if (t < at) return; const p = ((t - at) % T) / T, m = back(c01(p / 0.24), 1.4), f = in2(c01((p - 0.18) / 0.82)), v = c01((p - 0.2) / 0.5);
        put(g, 'drop', i, { px, py, sx: m * (1 - v * 0.07), sy: m * (1 + v * 0.1), dy: -34 + f * 125, a: 1 - c01((p - 0.78) / 0.2) });
      });
    } },
  sparkle: { name: '반짝', dur: 1.8, box: [94, 84, 424, 426], still: 0.6,      // 가운데에서 커지며 나타나 팡! 터지고, 그 뒤로 반짝반짝
    draw(g, t) {
      const px = 226, py = 280, HIT = 0.26, T = 0.9, tw = t < 0.8 ? 0 : Math.sin((t - 0.8) / T * TAU);
      const s = t < 0.2 ? 0.75 * out3(seg(t, 0, 0.2)) : t < HIT ? lerp(0.75, 0.55, seg(t, 0.2, HIT - 0.2)) : 0.55 + 0.45 * back(seg(t, HIT, 0.22), 4.5);
      put(g, 'sparkle', 0, { px, py, s: s + tw * 0.1, rot: (1 - out3(seg(t, 0, 0.35))) * -50 });
      put(g, 'sparkle', 1, { px: 351, py: 160, s: pop(t, HIT + 0.1, 0.24, 3.4) - tw * 0.16, rot: (1 - out3(seg(t, HIT + 0.1, 0.3))) * 40 });
      if (t < HIT) return;
      const u = out3(seg(t, HIT, 0.2)), far = t < 0.5 ? Math.sin(seg(t, HIT, 0.24) * Math.PI) * 38 : 0;   // 팡: 멀리 튀었다가 제자리
      [[0, -1], [1, 0], [0, 1], [-1, 0]].forEach(([x, y], n) => { const [, , w, h, ox, oy] = meta.sparkle[n + 2], r = (1 - u) * -60 + far + tw * 7, l = lerp(0.3, 1, u) + far / 38 * 0.7 + tw * 0.15;
        put(g, 'sparkle', n + 2, { px: ox + w / 2, py: oy + h / 2, dx: x * r, dy: y * r, sx: x ? l : 1, sy: y ? l : 1, a: seg(t, HIT, 0.05) }); });
    } },
  check: { name: '체크', dur: 2, box: [128, 114, 372, 344], still: 1.5,        // 네모가 톡 → 체크가 왼쪽부터 쓱 그려짐
    draw(g, t) {
      const d = t - 0.72, k = d > 0 ? Math.sin(Math.min(1, d / 0.22) * Math.PI) * 0.09 : 0, px = 244, py = 229;
      g.save(); g.translate(px, py); g.scale(1 + k, 1 + k); g.translate(-px, -py);
      put(g, 'box', 0, { px, py, s: pop(t, 0, 0.24, 2.4), rot: (1 - out3(seg(t, 0, 0.22))) * -12 });
      const u = t < 0.36 ? 0 : t < 0.48 ? seg(t, 0.36, 0.12) * 0.32 : 0.32 + 0.68 * out3(seg(t, 0.48, 0.24));   // 짧게 내려갔다가 길게 위로
      ink(g, 'check', 0, [[178, 186], [226, 276], [366, 124]], 58, u, { px, py }); g.restore();
    } },
  circle: { name: '동그라미', dur: 2, box: [56, 44, 456, 444], still: 1.5, vec: true, draw: ring },   // 동그랗게 쓱 그려짐
  circleDot: { name: '점선 동그라미', dur: 2, box: [50, 50, 450, 450], still: 1.5, vec: true, draw: dashRing },
  puff: { name: '부글부글', dur: 2.2, box: [72, 48, 452, 440], still: 0.55, vec: true, draw: puff },
  haha: { name: '깔깔', dur: 2.3, box: [74, 62, 432, 452], still: 0.13, vec: true, draw: haha },
  moody: { name: '심란', dur: 2.4, box: [50, 44, 450, 466], still: 2, vec: true, draw: moody },
  drain: { name: '배터리 방전', dur: 2.6, box: [82, 154, 432, 346], still: 1.62, vec: true, draw: drain },
  charge: { name: '배터리 충전', dur: 2, box: [82, 154, 432, 346], still: 3, vec: true, draw: charge },
  hearts: { name: '하트 뿅뿅', dur: 2.8, box: [72, 88, 446, 440], still: 1.1, vec: true, draw: hearts },
  zap: { name: '시끌시끌', dur: 1.5, box: [16, 72, 474, 412], still: 0.11, vec: true, draw: zap },
  sweat: { name: '땀땀땀', dur: 3, box: [66, 62, 500, 424], still: 0.62, vec: true, draw: sweat },
  skull: { name: '해골 팍', dur: 2, box: [58, 52, 442, 448], still: 1.6, wide: (t) => t < SLAM ? 640 : PAD, vec: true, draw: skull },
  dots: { name: '점점점', dur: 2.6, box: [94, 214, 406, 290], still: 2.4, vec: true, draw: dots },
  loading: { name: '로딩', dur: 3, box: [72, 72, 428, 428], still: 1, vec: true, draw: loading_ },
  note: { name: '음표', dur: 2, box: [74, 6, 496, 484], still: 0.75,           // 아래 음표부터 위로 올라오며 나타나고, 셋이 같은 박자로 신나게 (폭만 조금씩 다르고 살짝 물결)
    draw(g, t) {
      const BEAT = 0.5;   // 한 번 왔다 갔다(초) — 셋이 같음
      // [축 x, 축 y, 나오는 때, 기울기(도), 옆으로(px), 늦게 따라가기(박자), 벌리기(px)]
      [[190, 279, 0.32, 11, 13, 0.16, -14], [345, 308, 0.16, 14, 12, 0.08, 24], [205, 474, 0, 16, 15, 0, 0]].forEach(([px, py, at, deg, side, lag, gap], i) => {
        const w = Math.sin((t / BEAT - lag) * TAU) * seg(t, at + 0.12, 0.2);
        put(g, 'note', i, { px, py, s: pop(t, at, 0.24, 2.2), rot: w * deg, dx: gap + w * side, dy: 90 * (1 - out3(seg(t, at, 0.26))) });
      });
    } },
  arrowS: { name: '작은 화살표', dur: 1.5, box: [113, 94, 389, 371], still: 0.42, draw: arrow('arrowS', [[122, 362], [386, 98]], 170, [1, -1]) },
  arrowM: { name: '중간 화살표', dur: 1.5, box: [164, 39, 363, 481], still: 0.42, draw: arrow('arrowM', curve([[224, 474], [212, 250], [352, 44]]), 200, [0.5, -1]) },
  arrowL: { name: '큰 화살표', dur: 1.5, box: [45, 36, 446, 459], still: 0.42, draw: arrow('arrowL', curve(BIG), 230, [0.45, 1]) },
  arrowShort: { name: '큰 짧은 화살표', dur: 1.5, box: [102, 102, 379, 379], still: 0.42, vec: true, draw: shortArrow },
  arrowLW: { name: '큰 화살표 (하양)', dur: 1.5, hidden: true, box: [52, 43, 445, 459], still: 0.42, draw: arrow('arrowLW', curve(BIG.map(([x, y]) => [x + 4, y + 4])), 230, [0.45, 1]) },   // 목록에서는 뺌(큰 화살표에서 색을 바꾸면 됨). 이미 넣은 작업에서 사라지지 않게 그리기만 남김
};
// colors = [이름, 원래 색] (shape.color · color2 로 바꿈). parts = 색마다 다른 그림, mix = 한 그림에 두 색이 섞임
for (const [k, c] of Object.entries({ exclaim: WHITE, question: WHITE, find: PINK, find2: PINK, anger: '#ac1212', fart: WHITE, drop: '#c3edff', sparkle: YELLOW, note: PINK, arrowS: PINK, arrowM: PINK, arrowL: PINK, circle: PINK, circleDot: PINK, puff: WHITE, haha: PINK, hearts: PINK, zap: YELLOW, sweat: '#a9defa', dots: WHITE, skull: WHITE, loading: PINK, arrowShort: PINK, arrowLW: WHITE })) STICKERS[k].colors = [['색상', c]];
Object.assign(STICKERS.bulb, { colors: [['불빛 색', YELLOW], ['전구 색', WHITE]], mix: true });
Object.assign(STICKERS.check, { colors: [['체크 색', PINK], ['네모 색', WHITE]], parts: ['check', 'box'] });
Object.assign(STICKERS.moody, { colors: [['말풍선 색', WHITE], ['낙서 색', '#111111']] });
for (const k of ['drain', 'charge']) STICKERS[k].colors = [['배터리 색', WHITE], ['충전 색', '#93d97c']];
// 새 클립의 shape 값
function stickerShape(key) { const b = STICKERS[key].box; return { kind: 'sticker', key, w: +((b[2] - b[0]) * UNIT).toFixed(4), h: +((b[3] - b[1]) * UNIT).toFixed(4) }; }
// 그림판: 상자(pw×ph 화면 px)보다 넓게 그림 → { cv, x, y, w, h } = 상자에 대한 비율로 그림판이 놓일 자리. 다음에 부르면 덮어쓰므로 바로 그려야 함
let work = null;
function stickerCanvas(sh, pw, ph, t, own) {
  const S = STICKERS[sh.key]; if (!S || !sheet) return null;
  const [x0, y0, x1, y1] = S.box, bw = x1 - x0, bh = y1 - y0, tt = Math.max(0, t) * (sh.speed || 1), pad = S.wide ? S.wide(tt) : PAD, w0 = bw + pad * 2, h0 = bh + pad * 2;   // wide = 상자 밖으로 크게 나가는 순간만 그림판을 넓힘
  const kx = pw / bw, ky = ph / bh, f = Math.min(1, 4096 / Math.max(w0 * kx, h0 * ky));
  const cv = own ? document.createElement('canvas') : work || (work = document.createElement('canvas')), w = Math.max(1, Math.round(w0 * kx * f)), h = Math.max(1, Math.round(h0 * ky * f));
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.setTransform(w / w0, 0, 0, h / h0, 0, 0); g.translate(pad - x0, pad - y0);
  usePic(sh); S.draw(g, tt);
  return { cv, x: -pad / bw, y: -pad / bh, w: w0 / bw, h: h0 / bh };
}
module.exports = { STICKERS, load, ready: () => !!sheet, file: () => __filename, colorsOf, stickerShape, stickerCanvas };
