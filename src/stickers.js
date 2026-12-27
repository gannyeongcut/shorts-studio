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
const BIG = [[84, 92], [264, 206], [378, 440]];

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
  arrowLW: { name: '큰 화살표 (하양)', dur: 1.5, box: [52, 43, 445, 459], still: 0.42, draw: arrow('arrowLW', curve(BIG.map(([x, y]) => [x + 4, y + 4])), 230, [0.45, 1]) },
};
// colors = [이름, 원래 색] (shape.color · color2 로 바꿈). parts = 색마다 다른 그림, mix = 한 그림에 두 색이 섞임
for (const [k, c] of Object.entries({ exclaim: WHITE, question: WHITE, find: PINK, find2: PINK, anger: '#ac1212', fart: WHITE, drop: '#c3edff', sparkle: YELLOW, note: PINK, arrowS: PINK, arrowM: PINK, arrowL: PINK, circle: PINK, circleDot: PINK, arrowLW: WHITE })) STICKERS[k].colors = [['색상', c]];
Object.assign(STICKERS.bulb, { colors: [['불빛 색', YELLOW], ['전구 색', WHITE]], mix: true });
Object.assign(STICKERS.check, { colors: [['체크 색', PINK], ['네모 색', WHITE]], parts: ['check', 'box'] });
// 새 클립의 shape 값
function stickerShape(key) { const b = STICKERS[key].box; return { kind: 'sticker', key, w: +((b[2] - b[0]) * UNIT).toFixed(4), h: +((b[3] - b[1]) * UNIT).toFixed(4) }; }
// 그림판: 상자(pw×ph 화면 px)보다 넓게 그림 → { cv, x, y, w, h } = 상자에 대한 비율로 그림판이 놓일 자리. 다음에 부르면 덮어쓰므로 바로 그려야 함
let work = null;
function stickerCanvas(sh, pw, ph, t, own) {
  const S = STICKERS[sh.key]; if (!S || !sheet) return null;
  const [x0, y0, x1, y1] = S.box, bw = x1 - x0, bh = y1 - y0, w0 = bw + PAD * 2, h0 = bh + PAD * 2;
  const kx = pw / bw, ky = ph / bh, f = Math.min(1, 4096 / Math.max(w0 * kx, h0 * ky));
  const cv = own ? document.createElement('canvas') : work || (work = document.createElement('canvas')), w = Math.max(1, Math.round(w0 * kx * f)), h = Math.max(1, Math.round(h0 * ky * f));
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.setTransform(w / w0, 0, 0, h / h0, 0, 0); g.translate(PAD - x0, PAD - y0);
  usePic(sh); S.draw(g, Math.max(0, t) * (sh.speed || 1));
  return { cv, x: -PAD / bw, y: -PAD / bh, w: w0 / bw, h: h0 / bh };
}
module.exports = { STICKERS, load, ready: () => !!sheet, file: () => __filename, colorsOf, stickerShape, stickerCanvas };
