// 화면 합성기: 미리보기와 내보내기가 같은 코드를 씁니다.
// 좌표 규칙(캡컷과 같음): x,y 는 -1~1, 가운데가 0, y 는 위쪽이 +.
// scale 1 = 화면 안에 꼭 맞게(contain). 글자 크기 1 단위 = 화면 폭 1080 기준 약 6.2px.
'use strict';

const TEXT_K = 6.2;            // 글자 크기 단위 → px (폭 1080 기준)
let STROKE_K = 2.0;          // 테두리 값 → 선 굵기 배율 (캡컷 화면과 픽셀 대조로 맞춤, 2026-12-14)
const ITALIC_SKEW = 0.2;       // 기울임(가짜 이탤릭) 기울기

function lerp(a, b, t) { return a + (b - a) * t; }

// 키프레임: 값마다 따로 (캡컷과 같음). t 는 클립 시작 기준 초.
// clip.kfs = { scale:[{t,v}], pos:[{t,x,y}], rot:[{t,v}], opacity:[{t,v}], volume:[{t,v}] }
const KF_KEYS = { scale: ['v'], pos: ['x', 'y'], rot: ['v'], opacity: ['v'], volume: ['v'] };
function kfInterp(list, lt, keys) {
  if (!list || !list.length) return null;
  const pick = (k) => Object.fromEntries(keys.map(n => [n, k[n]]));
  if (lt <= list[0].t) return pick(list[0]);
  const last = list[list.length - 1];
  if (lt >= last.t) return pick(last);
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i], b = list[i + 1];
    if (lt >= a.t && lt <= b.t) { const u = b.t === a.t ? 0 : (lt - a.t) / (b.t - a.t); return Object.fromEntries(keys.map(n => [n, lerp(a[n], b[n], u)])); }
  }
  return pick(last);
}
// 예전 형식(kf: [{t,x,y,scale,rot}])을 새 형식으로
function migrateKf(clip) {
  if (Array.isArray(clip.kf)) {
    if (clip.kf.length && !clip.kfs) {
      clip.kfs = {
        scale: clip.kf.map(k => ({ t: k.t, v: k.scale })),
        pos: clip.kf.map(k => ({ t: k.t, x: k.x, y: k.y })),
        rot: clip.kf.map(k => ({ t: k.t, v: k.rot }))
      };
    }
    delete clip.kf;
  }
  return clip;
}
function transformAt(clip, t) {
  const tf = { x: clip.x || 0, y: clip.y || 0, scale: clip.scale == null ? 1 : clip.scale, rot: clip.rot || 0, opacity: clip.opacity == null ? 1 : clip.opacity };
  if (Array.isArray(clip.kf) && clip.kf.length) migrateKf(clip);
  const k = clip.kfs; if (!k) return tf;
  const lt = t - clip.start;
  let r;
  if ((r = kfInterp(k.scale, lt, ['v']))) tf.scale = r.v;
  if ((r = kfInterp(k.pos, lt, ['x', 'y']))) { tf.x = r.x; tf.y = r.y; }
  if ((r = kfInterp(k.rot, lt, ['v']))) tf.rot = r.v;
  if ((r = kfInterp(k.opacity, lt, ['v']))) tf.opacity = r.v;
  return tf;
}
function volumeAt(clip, t) {
  const r = clip.kfs && kfInterp(clip.kfs.volume, t - clip.start, ['v']);
  let v = r ? r.v : (clip.volume == null ? 1 : clip.volume);
  if (clip._parents) for (const p of clip._parents) v *= volumeAt(p, t);   // 복합 클립 음량
  return v;
}

// ── 복합 클립 ──
// 복합 클립 = { type:'compound', name, tracks, clips, in, start, dur, (화면·음량 값) }
// 안쪽 클립의 시간은 복합 클립 안 기준. 겉 시간 = 복합.start - 복합.in + 안쪽.start
const shiftKfs = (kfs, d) => Object.fromEntries(Object.entries(kfs).map(([g, l]) => [g, l.map(k => ({ ...k, t: k.t + d }))]));
function trimToWindow(c, ws, we) {
  const s = c.start, e = c.start + c.dur;
  if (e <= ws + 1e-6 || s >= we - 1e-6) return null;
  const v = { ...c };
  if (s < ws) { const d = ws - s; v.start = ws; v.dur -= d; if (v.in != null) v.in += d * (v.speed || 1); if (v.kfs) v.kfs = shiftKfs(v.kfs, -d); v.fadeIn = 0; }
  if (e > we) { v.dur = we - v.start; v.fadeOut = 0; }
  return v;
}
const innerDuration = (comp) => { let e = 0; for (const c of comp.clips || []) e = Math.max(e, c.start + c.dur); return e; };
// 소리·영상 디코딩용: 복합 클립을 풀어 실제 클립 목록으로 (id = 복합id/안쪽id, track = 맨 바깥 트랙)
function leafClips(project) {
  const out = [];
  const walk = (scope, off, ws, we, prefix, parents, topTrack, hidden, muted) => {
    for (const c of scope.clips) {
      let v = { ...c, start: c.start + off };
      if (prefix) { v.id = prefix + c.id; v.track = topTrack; v = trimToWindow(v, ws, we); if (!v) continue; }
      const tr = prefix ? (scope.tracks || []).find(t => t.id === c.track) : null;
      const h = hidden || !!(tr && tr.hidden), m = muted || !!(tr && tr.muted);
      if (c.type === 'compound') {
        walk(c, v.start - (c.in || 0) - (v.start - (c.start + off)), v.start, v.start + v.dur, (prefix || '') + c.id + '/', [...parents, v], prefix ? topTrack : c.track, h, m || !!c.muted);
      } else {
        if (prefix) { v._parents = parents; v._hidden = h; v._muted = m; }
        out.push(v);
      }
    }
  };
  walk(project, 0, -Infinity, Infinity, '', [], null, false, false);
  return out;
}
const compoundCanvases = new Map();
function drawCompound(ctx, clip, tf, t, getSource, opts, W, H) {
  const k = opts.scale || 1, key = (opts.prefix || '') + clip.id;
  const pw = Math.max(2, Math.round(W * k)), ph = Math.max(2, Math.round(H * k));
  let cv = compoundCanvases.get(key);
  if (!cv) { cv = document.createElement('canvas'); compoundCanvases.set(key, cv); }
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
  const c2 = cv.getContext('2d');
  c2.setTransform(1, 0, 0, 1, 0, 0); c2.clearRect(0, 0, pw, ph);
  renderFrame(c2, { width: W, height: H, tracks: clip.tracks, clips: clip.clips }, t - clip.start + (clip.in || 0), getSource, { scale: k, transparent: true, prefix: key + '/' });
  drawVisual(ctx, cv, W, H, clip, tf, W, H);
}

// 클립이 그 시각에 보이나 — 1ms 안쪽 차이는 같은 칸으로 봄.
// 바깥 도구가 시작을 4.800001·4.966667처럼 칸 시각보다 아주 조금 늦게 적어도 그 칸에 앞 컷이 한 칸 더 나오지 않게 (2026-12-14 천강 세션 보고)
const EDGE_EPS = 1e-3;
function isActive(clip, t) { return t >= clip.start - EDGE_EPS && t < clip.start + clip.dur - EDGE_EPS; }

// 클립 화면 위치(px)
function clipCenter(W, H, tf) { return [W / 2 + tf.x * W / 2, H / 2 - tf.y * H / 2]; }

function hexToRgba(hex, a) {
  if (!hex) return 'rgba(0,0,0,0)';
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a == null ? 1 : a})`;
}

// 줄바꿈: 직접 넣은 줄바꿈 + 최대 폭에서 자동 줄바꿈. 각 줄의 원본 글자 위치를 함께 돌려줌.
function layoutLines(ctx, text, maxW) {
  const out = [];
  let offset = 0;
  for (const para of text.split('\n')) {
    if (ctx.measureText(para).width <= maxW || para.length <= 1) {
      out.push({ s: offset, text: para });
    } else {
      let lineStart = 0, lastSpace = -1, i = 0;
      while (i < para.length) {
        if (para[i] === ' ') lastSpace = i;
        const w = ctx.measureText(para.slice(lineStart, i + 1)).width;
        if (w > maxW && i > lineStart) {
          const cut = lastSpace > lineStart ? lastSpace : i;
          out.push({ s: offset + lineStart, text: para.slice(lineStart, cut) });
          lineStart = para[cut] === ' ' ? cut + 1 : cut;
          lastSpace = -1;
          i = lineStart;
          continue;
        }
        i++;
      }
      out.push({ s: offset + lineStart, text: para.slice(lineStart) });
    }
    offset += para.length + 1;
  }
  return out;
}

// 글자 색 구간(spans)으로 한 줄을 색 덩어리로 나눔
function colorRuns(line, spans, baseColor) {
  const runs = [];
  let cur = null;
  for (let i = 0; i < line.text.length; i++) {
    const gi = line.s + i;
    let col = baseColor;
    if (spans) for (const sp of spans) if (gi >= sp.s && gi < sp.e) col = sp.color;
    if (!cur || cur.color !== col) { cur = { color: col, text: '' }; runs.push(cur); }
    cur.text += line.text[i];
  }
  return runs;
}

function fontPxOf(clip, W) { return (clip.size || 10) * TEXT_K * (W / 1080); }

// 두 가지 색 글자(tone2): 같은 글자를 다른 모양(색·테두리·그림자)으로 한 번 더 그려, 글자 가운데를 지나는 선의 한쪽만 부드럽게 보이게
//   clip.tone2 = { color, stroke, shadow, bold?, side: 'bottom'|'top'(다른 모양이 보이는 쪽), line(선 위치, 글자 가운데 기준 · 화면 세로 단위 · 위가 +), feather(흐림 폭 · 화면 짧은 변의 절반 기준) }
//   (CapCut 「나의 사전 설정7」의 글자 + 분할 마스크 복합 클립 겹치기를 한 자막으로 옮긴 것)
const toneCanvases = [];
// 글자 화면 효과(clip.vfx, lt = 클립 안 시간): CapCut 화면 효과를 그 자막에만 비슷하게
//   flash  {t0,t1}: 시작에 환하게 번쩍 → 줄어듦 (플래시 샤프)
//   glitch {t0,t1}: 칸마다 좌우로 튀고 빨강·하늘색이 갈라짐 (쇼크 글리치)
//   shake  {t0?,t1?, amp}: 계속 흔들림
const hash01 = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
function vfxAt(clip, lt) {
  const out = []; if (!Array.isArray(clip.vfx) || lt == null) return out;
  for (const v of clip.vfx) { const t0 = v.t0 || 0, t1 = v.t1 == null ? Infinity : v.t1; if (lt >= t0 && lt < t1) out.push({ ...v, k: t1 === Infinity ? 1 : (lt - t0) / Math.max(1e-6, t1 - t0) }); }
  return out;
}
function drawText(ctx, clip, tf, W, H, lt) {
  const text = clip.text == null ? '' : String(clip.text);
  if (!text.trim()) return;
  const sy = clip.scaleY == null ? 1 : +clip.scaleY;
  if (sy !== 1 && sy > 0) {   // 세로만 늘리기: 글자 가운데 기준, 글자 회전 방향을 따라 세로로만 (가로 폭·줄바꿈 폭은 그대로)
    const [cx, cy] = clipCenter(W, H, tf), a = (tf.rot || 0) * Math.PI / 180;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(a); ctx.scale(1, sy); ctx.rotate(-a); ctx.translate(-cx, -cy);
    drawText(ctx, Object.assign({}, clip, { scaleY: 1 }), tf, W, H, lt);
    ctx.restore(); return;
  }
  const fx = vfxAt(clip, lt);
  if (fx.length) {
    const frame = Math.floor((lt || 0) * 30);
    let t = tf;
    for (const v of fx) {
      if (v.type === 'shake') { const a = v.amp || 0.012; t = { ...t, x: t.x + (hash01(frame) - 0.5) * a * 2, y: t.y + (hash01(frame + 99) - 0.5) * a * 2 * 0.56 }; }
      if (v.type === 'glitch') {
        const on = hash01(frame * 3.1) > 0.35, dx = (hash01(frame) - 0.5) * 0.06;
        t = { ...t, x: t.x + (on ? dx : 0) };
        if (on) {   // 빨강·하늘색으로 갈라진 그림자 두 장
          const sep = 0.012 + hash01(frame + 7) * 0.02;
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha *= 0.85;
          drawTextOnce(ctx, Object.assign({}, clip, { color: '#ff1040', spans: [], stroke: null, shadow: null, tone2: null }), { ...t, x: t.x - sep }, W, H);
          drawTextOnce(ctx, Object.assign({}, clip, { color: '#00e8ff', spans: [], stroke: null, shadow: null, tone2: null }), { ...t, x: t.x + sep }, W, H);
          ctx.restore();
        }
      }
    }
    drawTextBody(ctx, clip, t, W, H);
    for (const v of fx) if (v.type === 'flash') {   // 환하게 번쩍: 흰 빛을 덧칠하고 번지게, 점점 약해짐
      const a = Math.max(0, 1 - v.k) * (v.amount || 0.9);
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha *= a;
      drawTextOnce(ctx, Object.assign({}, clip, { color: '#ffffff', spans: [], stroke: null, tone2: null, shadow: { color: '#ffffff', alpha: 1, dist: 0, blur: 0.35, angle: 0 } }), t, W, H);
      ctx.restore();
    }
    return;
  }
  drawTextBody(ctx, clip, tf, W, H);
}
function drawTextBody(ctx, clip, tf, W, H) {
  drawTextOnce(ctx, clip, tf, W, H);
  const t2 = clip.tone2;
  if (!t2 || typeof document === 'undefined') return;
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  let cv = toneCanvases.pop() || document.createElement('canvas');
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  const c2 = cv.getContext('2d'), M = ctx.getTransform();
  c2.setTransform(1, 0, 0, 1, 0, 0); c2.globalCompositeOperation = 'source-over'; c2.globalAlpha = 1; c2.clearRect(0, 0, cw, ch);
  c2.setTransform(M);
  drawTextOnce(c2, Object.assign({}, clip, { color: t2.color || clip.color, spans: [], stroke: t2.stroke === undefined ? clip.stroke : t2.stroke, shadow: t2.shadow === undefined ? clip.shadow : t2.shadow, bold: t2.bold === undefined ? clip.bold : t2.bold }), tf, W, H);
  // 선 한쪽만 남기기 (글자 기준 좌표: 가운데에서, 글자 회전 따라)
  const [cx, cy] = clipCenter(W, H, tf);
  c2.save(); c2.translate(cx, cy); if (tf.rot) c2.rotate(tf.rot * Math.PI / 180);
  // em: 선 위치·흐림을 글자 크기 기준으로 (글자를 키우거나 줄여도 같은 모양) — 아니면 화면 기준(예전 값)
  const fpx = fontPxOf(clip, W) * tf.scale;
  const ly = t2.em ? -(t2.line || 0) * fpx : -(t2.line || 0) * H / 2;
  const band = Math.max(0.5, t2.em ? (t2.feather || 0) * fpx : (t2.feather || 0) * Math.min(W, H) * 0.5);
  const g = c2.createLinearGradient(0, ly - band / 2, 0, ly + band / 2);
  const showBottom = (t2.side || 'bottom') === 'bottom';
  g.addColorStop(0, showBottom ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)'); g.addColorStop(1, showBottom ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,0)');
  c2.globalCompositeOperation = 'destination-in'; c2.fillStyle = g; c2.fillRect(-W * 2, -H * 2, W * 4, H * 4);
  c2.restore();
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(cv, 0, 0); ctx.restore();
  toneCanvases.push(cv);
}
function drawTextOnce(ctx, clip, tf, W, H) {
  const text = clip.text == null ? '' : String(clip.text);
  const px = fontPxOf(clip, W) * tf.scale;
  const family = clip.font || 'GmarketSansTTFMedium';
  ctx.save();
  const [cx, cy] = clipCenter(W, H, tf);
  ctx.translate(cx, cy);
  if (tf.rot) ctx.rotate(tf.rot * Math.PI / 180);
  ctx.globalAlpha *= tf.opacity;
  ctx.font = `${px}px "${family}", "Malgun Gothic", sans-serif`;
  ctx.letterSpacing = ((clip.letterSpacing || 0) * px) + 'px';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const maxW = (clip.maxWidth || 0.82) * W * tf.scale;
  const lines = layoutLines(ctx, text, maxW);
  const lineH = px * (1 + (clip.lineSpacing || 0));
  const blockH = lineH * lines.length;
  const strokeW = clip.stroke && clip.stroke.w > 0 ? clip.stroke.w * px * STROKE_K : 0;
  const sh = clip.shadow;
  const passes = [];
  if (strokeW) passes.push('stroke');
  passes.push('fill');
  passes.forEach((pass, pi) => {
    lines.forEach((line, li) => {
      const ly = -blockH / 2 + lineH * (li + 0.5);
      const lw = ctx.measureText(line.text).width;
      let x0 = clip.align === 'left' ? -maxW / 2 : clip.align === 'right' ? maxW / 2 - lw : -lw / 2;
      ctx.save();
      ctx.translate(0, ly);
      if (clip.italic) ctx.transform(1, 0, -ITALIC_SKEW, 1, 0, 0);
      if (sh && pi === 0) {
        ctx.shadowColor = hexToRgba(sh.color || '#000000', sh.alpha == null ? 0.8 : sh.alpha);
        ctx.shadowBlur = (sh.blur || 0) * px;
        const d = (sh.dist || 0) * px * 0.03;
        const ang = (sh.angle == null ? -45 : sh.angle) * Math.PI / 180;
        ctx.shadowOffsetX = Math.cos(ang) * d;
        ctx.shadowOffsetY = -Math.sin(ang) * d;
      }
      if (pass === 'stroke') {
        ctx.strokeStyle = clip.stroke.color || '#000000';
        ctx.lineWidth = strokeW;
        ctx.strokeText(line.text, x0, 0);
      } else {
        let x = x0;
        for (const run of colorRuns(line, clip.spans, clip.color || '#ffffff')) {
          ctx.fillStyle = run.color;
          if (clip.bold > 0) { ctx.strokeStyle = run.color; ctx.lineWidth = clip.bold * px * STROKE_K * 2; ctx.strokeText(run.text, x, 0); }   // 굵게: 같은 색 얇은 테두리로 획을 두껍게 (CapCut bold_width)
          ctx.fillText(run.text, x, 0);
          x += ctx.measureText(run.text).width;
        }
      }
      ctx.restore();
    });
  });
  ctx.restore();
}

// 영상/이미지 그리기. src 는 drawImage 가능한 것, sw/sh 는 원본 크기
// 화면 자르기: clip.crop = { l, r, t, b } (원본 가로·세로에 대한 비율 0~0.9)
function cropOf(clip) { const c = clip.crop; if (!c) return null; const l = c.l || 0, r = c.r || 0, t = c.t || 0, b = c.b || 0; return (l || r || t || b) ? { l, r, t, b } : null; }
function drawVisual(ctx, src, sw, sh, clip, tf, W, H, sub) {
  if (!src || !sw || !sh) return;
  const cr = cropOf(clip);
  const nw = src.videoWidth || src.naturalWidth || src.width || sw, nh = src.videoHeight || src.naturalHeight || src.height || sh;   // 실제 픽셀
  let sx = 0, sy = 0, sW = nw, sH = nh;
  if (cr) { sx = nw * cr.l; sy = nh * cr.t; sW = Math.max(1, nw * (1 - cr.l - cr.r)); sH = Math.max(1, nh * (1 - cr.t - cr.b)); sw = sw * (1 - cr.l - cr.r); sh = sh * (1 - cr.t - cr.b); }
  // sub = 내보내기에서 원본 일부만 받아 왔을 때 그 부분(원본 px) → 전체 그림 자리 중 그 칸에만 그림
  const blit = sub && !cr
    ? (g, x, y, w, h) => g.drawImage(src, 0, 0, nw, nh, x + sub.x / sw * w, y + sub.y / sh * h, sub.w / sw * w, sub.h / sh * h)
    : (g, x, y, w, h) => g.drawImage(src, sx, sy, sW, sH, x, y, w, h);
  const fit = Math.min(W / sw, H / sh);
  const s = fit * tf.scale;
  const [cx, cy] = clipCenter(W, H, tf);
  ctx.save();
  ctx.globalAlpha *= tf.opacity;
  ctx.translate(cx, cy);
  if (tf.rot) ctx.rotate(tf.rot * Math.PI / 180);
  if (clip.flipX) ctx.scale(-1, 1);
  const dw = sw * s, dh = sh * s;
  if (clip.mask && clip.mask.type === 'split') drawSplitMasked(ctx, blit, dw, dh, clip.mask);
  else blit(ctx, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}
// 분할 마스크 (캡컷 「분할」): 클립 안의 한 직선을 경계로 한쪽만 보임. 클립과 같이 움직임.
// mask = { type:'split', x, y (클립 가운데 기준 -1~1, y 위쪽 +), rot (선 각도, 도), feather (0~1 흐림), invert }
// 선의 아래쪽(rot 0 이면 아래 절반)이 보임. invert 면 반대쪽.
const maskCanvases = [];
function splitGeom(dw, dh, m) {
  const mx = (m.x || 0) * dw / 2, my = -(m.y || 0) * dh / 2, a = (m.rot || 0) * Math.PI / 180;
  let nx = -Math.sin(a), ny = Math.cos(a);              // 선에 수직, 보이는 쪽
  if (m.invert) { nx = -nx; ny = -ny; }
  return { mx, my, nx, ny };
}
function drawSplitMasked(ctx, blit, dw, dh, m) {
  const { mx, my, nx, ny } = splitGeom(dw, dh, m);
  const f = Math.max(0, m.feather || 0);
  if (f < 0.002) {   // 흐림 없음: 반평면으로 자르기
    const L = (Math.abs(dw) + Math.abs(dh)) * 2, tx = -ny, ty = nx;
    ctx.beginPath();
    ctx.moveTo(mx + tx * L, my + ty * L); ctx.lineTo(mx - tx * L, my - ty * L);
    ctx.lineTo(mx - tx * L + nx * L, my - ty * L + ny * L); ctx.lineTo(mx + tx * L + nx * L, my + ty * L + ny * L);
    ctx.closePath(); ctx.clip();
    blit(ctx, -dw / 2, -dh / 2, dw, dh);
    return;
  }
  // 흐림 있음: 따로 그린 뒤 경계에 그라데이션 알파
  const tm = ctx.getTransform(), k = Math.hypot(tm.a, tm.b) || 1;
  const cw = Math.max(2, Math.ceil(Math.abs(dw) * k)), ch = Math.max(2, Math.ceil(Math.abs(dh) * k));
  let cv = maskCanvases.pop() || document.createElement('canvas');
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  const c2 = cv.getContext('2d');
  c2.setTransform(1, 0, 0, 1, 0, 0); c2.globalCompositeOperation = 'source-over'; c2.clearRect(0, 0, cw, ch);
  blit(c2, 0, 0, cw, ch);
  const band = f * Math.min(Math.abs(dw), Math.abs(dh)) * 0.5 * k;
  const px = cw / 2 + mx * k, py = ch / 2 + my * k;
  const g = c2.createLinearGradient(px - nx * band / 2, py - ny * band / 2, px + nx * band / 2, py + ny * band / 2);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,1)');
  c2.globalCompositeOperation = 'destination-in'; c2.fillStyle = g; c2.fillRect(0, 0, cw, ch);
  c2.globalCompositeOperation = 'source-over';
  ctx.drawImage(cv, -dw / 2, -dh / 2, dw, dh);
  maskCanvases.push(cv);
}

// 한 프레임 합성.
// getSource(clip) → { src, w, h } 또는 null
function renderFrame(ctx, project, t, getSource, opts = {}) {
  const W = project.width, H = project.height;
  ctx.save();
  const k = opts.scale || 1;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.globalAlpha = 1;
  if (!opts.transparent) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  const pre = opts.prefix || '';
  // 트랙 배열 앞쪽이 위에 그려짐 → 뒤에서부터 그림
  const tracks = project.tracks;
  for (let ti = tracks.length - 1; ti >= 0; ti--) {
    const tr = tracks[ti];
    if (tr.hidden) continue;
    const clips = project.clips.filter(c => c.track === tr.id && isActive(c, t));
    clips.sort((a, b) => a.start - b.start);
    for (const clip of clips) {
      if (clip.type === 'audio') continue;
      const tf = transformAt(clip, t);
      if (clip.type === 'text') drawText(ctx, clip, tf, W, H, t - clip.start);
      else if (clip.type === 'compound') drawCompound(ctx, clip, tf, t, getSource, opts, W, H);
      else {
        const s = getSource(pre ? { ...clip, id: pre + clip.id } : clip);
        if (s) drawVisual(ctx, s.src, s.w, s.h, clip, tf, W, H, s.sub);
      }
    }
  }
  if (opts.selection) opts.selection(ctx);
  ctx.restore();
}

function projectDuration(project) {
  let e = 0;
  for (const c of project.clips) e = Math.max(e, c.start + c.dur);
  return e;
}

// 글자 클립이 화면에서 차지하는 대략의 상자 (선택 표시/끌기용)
function textBounds(ctx, clip, tf, W, H) {
  const px = fontPxOf(clip, W) * tf.scale;
  ctx.save();
  ctx.font = `${px}px "${clip.font || 'GmarketSansTTFMedium'}", sans-serif`;
  ctx.letterSpacing = ((clip.letterSpacing || 0) * px) + 'px';
  const lines = layoutLines(ctx, String(clip.text || ' '), (clip.maxWidth || 0.82) * W * tf.scale);
  let w = 0; for (const l of lines) w = Math.max(w, ctx.measureText(l.text).width);
  ctx.restore();
  const h = px * (1 + (clip.lineSpacing || 0)) * lines.length;
  return { w: w + px * 0.3, h: h * (clip.scaleY > 0 ? +clip.scaleY : 1) };
}

if (typeof module !== 'undefined') module.exports = { cropOf, splitGeom, compoundCanvases, renderFrame, transformAt, volumeAt, leafClips, innerDuration, trimToWindow, shiftKfs, migrateKf, kfInterp, KF_KEYS, isActive, projectDuration, drawText, drawVisual, textBounds, fontPxOf, TEXT_K, setStrokeK: (k) => { STROKE_K = k; } };
