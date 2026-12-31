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
const KF_KEYS = { scale: ['v'], pos: ['x', 'y'], rot: ['v'], opacity: ['v'], volume: ['v'], range: ['x', 'y', 'w', 'h'] };   // range = 효과 칸(직접 정한 칸) 위치·크기
// 마스크 키프레임은 같은 kfs 안에 'm:<마스크id>:<값>' 이름으로 (자르기·합치기·키프레임 끌기가 그대로 따라감)
const MASK_KF = { pos: ['x', 'y'], size: ['w', 'h'], rot: ['v'], feather: ['v'], round: ['v'] };
const kfKeys = (g) => KF_KEYS[g] || (g.startsWith('m:') ? MASK_KF[g.split(':')[2]] : null) || ['v'];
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
// 예전 「글자 뒤 상자」(clip.box = { color, alpha, padX, padY }, 2026-12-19 뺌) → 배경 줄마다 모드. 상자 높이 = 글자 크기 + 위아래 여백이라 줄 높이 차만큼 padY 를 줄임
function boxToBg(box, clip) {
  const padY = (box.padY == null ? 0.12 : box.padY) - (clip.lineSpacing || 0) / 2;
  return { color: box.color || '#000000', alpha: box.alpha == null ? 1 : box.alpha, padX: box.padX == null ? 0.22 : box.padX, padY, radius: 0, ox: 0, oy: 0, mode: 'lines' };
}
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
  if (clip.shape && clip.shape.kind === 'sticker') tf.st = t - clip.start + (clip.shape.t0 || 0);   // 움직이는 그림: 처음부터 몇 초째 (t0 = 자른 뒤 조각이 이어서 움직이게)
  if (clip.fxs && clip.fxs.length) tf.t = t;   // 클립에 건 효과 (drawVisual)
  if (Array.isArray(clip.kf) && clip.kf.length) migrateKf(clip);
  const k = clip.kfs; if (!k) { if (clip.masks || clip.mask) tf.masks = masksAt(clip, t); return tf; }
  const lt = t - clip.start;
  let r;
  if (clip.masks || clip.mask) tf.masks = masksAt(clip, t);
  if ((r = kfInterp(k.scale, lt, ['v']))) tf.scale = r.v;
  if ((r = kfInterp(k.pos, lt, ['x', 'y']))) { tf.x = r.x; tf.y = r.y; }
  if ((r = kfInterp(k.rot, lt, ['v']))) tf.rot = r.v;
  if ((r = kfInterp(k.opacity, lt, ['v']))) tf.opacity = r.v;
  return tf;
}
// ── 마스크 (캡컷 「마스크」) ──
// clip.masks = [{ id, type: split|film|circle|rect|star|heart|text, x, y (클립 가운데 기준 -1~1, y 위 +),
//   w, h (클립 상자 폭·높이에 대한 비율), rot (도), feather (0~1), round (0~1, 직사각형), invert, text, link }]
// clip.maskOff = true 면 전부 끔. 여러 개면 보이는 곳을 합침. 예전 clip.mask(분할 하나)도 읽음.
const MASK_DEF = { x: 0, y: 0, w: 0.5, h: 0.5, rot: 0, feather: 0, round: 0, invert: false };
function masksOf(clip) {
  if (clip.masks) return clip.masks;
  if (clip.mask && clip.mask.type === 'split') return [{ ...MASK_DEF, id: 'm0', ...clip.mask }];
  return [];
}
function maskAt(clip, m, t) {
  const o = { ...MASK_DEF, ...m }, k = clip.kfs;
  if (!k) return o;
  const lt = t - clip.start, g = 'm:' + m.id + ':';
  let r;
  if ((r = kfInterp(k[g + 'pos'], lt, ['x', 'y']))) { o.x = r.x; o.y = r.y; }
  if ((r = kfInterp(k[g + 'size'], lt, ['w', 'h']))) { o.w = r.w; o.h = r.h; }
  for (const n of ['rot', 'feather', 'round']) if ((r = kfInterp(k[g + n], lt, ['v']))) o[n] = r.v;
  return o;
}
function masksAt(clip, t) {
  if (clip.maskOff || clip.type === 'text' || clip.type === 'audio') return null;
  const ms = masksOf(clip);
  return ms.length ? ms.map(m => maskAt(clip, m, t)) : null;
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
    const prs = transPairs(scope).filter(p => TRANS[p.type].mix);
    for (const c of scope.clips) {
      let v = { ...c, start: c.start + off };
      for (const p of prs) { if (p.b === c && v.start > ws - 1e-6) v._pre = p.half; if (p.a === c && v.start + v.dur < we + 1e-6) v._post = p.half; }   // 겹치는 전환: 컷 앞뒤로 이만큼 더 그림이 필요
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
  renderFrame(c2, { width: W, height: H, fps: opts.fps, tracks: clip.tracks, clips: clip.clips }, t - clip.start + (clip.in || 0), getSource, { scale: k, transparent: true, prefix: key + '/' });
  drawVisual(ctx, cv, W, H, clip, tf, W, H);
}

// 클립이 그 시각에 보이나 — 1ms 안쪽 차이는 같은 칸으로 봄.
// 바깥 도구가 시작을 4.800001·4.966667처럼 칸 시각보다 아주 조금 늦게 적어도 그 칸에 앞 컷이 한 칸 더 나오지 않게 (2026-12-14 쇼츠 세션 보고)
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
function layoutLines(ctx, text, maxW, K) {
  const mw = (t, s) => K ? K.width(t, s) : ctx.measureText(t).width;
  const out = [];
  let offset = 0;
  for (const para of text.split('\n')) {
    if (mw(para, offset) <= maxW || para.length <= 1) {
      out.push({ s: offset, text: para });
    } else {
      let lineStart = 0, lastSpace = -1, i = 0;
      while (i < para.length) {
        if (para[i] === ' ') lastSpace = i;
        const w = mw(para.slice(lineStart, i + 1), offset + lineStart);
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

// 일부만 다른 글꼴(clip.fontSpans = [{ s, e, font }]) — 없으면 null (한 글꼴 = 예전 그대로)
//   width·draw 의 s = 그 글이 전체 글에서 시작하는 자리. 글꼴이 달라도 글자 밑선(baseline)을 기본 글꼴에 맞춤
const fontCss = (px, fam) => `${px}px "${fam}", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`;
function fontKit(ctx, clip, px, family) {
  const fs = (clip.fontSpans || []).filter(x => x && x.font && x.e > x.s); if (!fs.length) return null;
  const at = (i) => { let f = family; for (const x of fs) if (i >= x.s && i < x.e) f = x.font; return f; };
  const use = (f) => { ctx.font = fontCss(px, f); };
  const base = () => { use(family); const b = ctx.textBaseline; ctx.textBaseline = 'middle'; const v = ctx.measureText('가').alphabeticBaseline || 0; ctx.textBaseline = b; return v; };
  const dys = new Map([[family, 0]]), b0 = base();
  const dy = (f) => { if (!dys.has(f)) { use(f); const b = ctx.textBaseline; ctx.textBaseline = 'middle'; dys.set(f, (ctx.measureText('가').alphabeticBaseline || 0) - b0); ctx.textBaseline = b; } return dys.get(f); };
  const runs = (t, s) => { const r = []; for (let i = 0; i < t.length; i++) { const f = at(s + i), l = r[r.length - 1]; if (l && l.f === f) l.t += t[i]; else r.push({ f, t: t[i] }); } return r; };
  return {
    width(t, s) { let w = 0; for (const r of runs(t, s)) { use(r.f); w += ctx.measureText(r.t).width; } use(family); return w; },
    draw(m, t, x, s) { for (const r of runs(t, s)) { const d = dy(r.f); use(r.f); ctx[m](r.t, x, d); x += ctx.measureText(r.t).width; } use(family); }
  };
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
// 글자 애니메이션 (clip.anim = { in, inDur, out, outDur, cursor: '_'|'|'|'', blink }) — 클립 안 시간 lt 로만 정해짐 (미리보기·내보내기 같음)
//   spec.state(k, info) → { reveal?: 앞에서부터 보일 글자 수(글자 위치는 다 쳤을 때 자리 그대로), cursor?: 커서 붙임, fx?: (글자 번호) → { a 투명도, dy 아래로(글자 크기 배수), s 크기 } }
//   spec.raster(ctx, 글자만 그린 캔버스, amt 0~1, info) — 글자 그림 전체를 처리 (개인 파일 my-effects.js 가 registerTextAnim 으로 넣음)
//   k: 인은 0→1(다 나타남), 아웃은 0(다 보임)→1(다 사라짐)
const TEXT_ANIMS = {};
function registerTextAnim(key, spec) { TEXT_ANIMS[key] = spec; }
const ANIM_DEF = { inDur: 0.8, outDur: 0.5, cursor: '_', blink: true };
// 걸리는 시간(초): 클립에 정한 값 → 그 애니메이션의 처음 길이(spec.inDur·outDur) → 공통 값
//   60초 이상이면 「끝까지」: dur 를 주면 클립 길이에서 반대쪽(인·아웃) 길이를 뺀 만큼
const ANIM_FULL = 60;
const animLen = (a, side, dur) => {
  const k = side + 'Dur', s = TEXT_ANIMS[a[side]], v = +(a[k] != null ? a[k] : s && s[k] != null ? s[k] : ANIM_DEF[k]), o = side === 'in' ? 'out' : 'in';
  if (dur == null || v < ANIM_FULL) return v;
  const other = TEXT_ANIMS[a[o]] ? animLen(a, o) : 0; return Math.max(0.05, dur - (other < ANIM_FULL ? other : dur / 2));
};
const charEnds = (chars) => { const r = []; chars.forEach((c, i) => { if (!/\s/.test(c)) r.push(i + 1); }); return r.length ? r : [chars.length]; };
const wordEnds = (chars) => { const r = []; chars.forEach((c, i) => { if (!/\s/.test(c) && (i === chars.length - 1 || /\s/.test(chars[i + 1]))) r.push(i + 1); }); return r.length ? r : [chars.length]; };
const charP = (k, n, i, w) => Math.max(0, Math.min(1, (k * (n - 1 + w) - i) / w));   // 글자마다 차례로 0→1 (w = 한 글자가 걸리는 폭, 글자 수 단위)
const popS = (p) => p < 0.6 ? 0.3 + p / 0.6 * 0.95 : 1.25 - (p - 0.6) / 0.4 * 0.25;
[
  ['typeChar', { side: 'in', name: '한 글자씩 _', cursor: true, state: (k, { chars }) => { const e = charEnds(chars); return { reveal: e[Math.min(e.length - 1, Math.floor(k * e.length))], cursor: true }; } }],
  ['typewriter', { side: 'in', name: '타자기', state: (k, { n }) => ({ reveal: Math.min(n, Math.floor(k * n + 1e-6) + (k > 0 ? 1 : 0)) }) }],
  ['typeWord', { side: 'in', name: '단어씩', state: (k, { chars }) => { const e = wordEnds(chars); return { reveal: e[Math.min(e.length - 1, Math.floor(k * e.length))] }; } }],
  ['fadeChars', { side: 'in', name: '흐리게', state: (k, { n }) => ({ fx: (i) => ({ a: charP(k, n, i, 3) }) }) }],
  ['popChars', { side: 'in', name: '튀어나오기', state: (k, { n }) => ({ fx: (i) => { const p = charP(k, n, i, 1.5); return { a: Math.min(1, p * 4), s: p > 0 ? popS(p) : 0 }; } }) }],
  ['riseChars', { side: 'in', name: '올라오기', state: (k, { n }) => ({ fx: (i) => { const p = charP(k, n, i, 2); return { a: p, dy: (1 - p) * 0.5 }; } }) }],
  ['eraseChar', { side: 'out', name: '한 글자씩 지우기 _', cursor: true, state: (k, { chars }) => { const e = charEnds(chars), m = e.length, idx = Math.floor(k * (m + 1)); return { reveal: idx >= m ? 0 : e[m - 1 - idx], cursor: true }; } }],
  ['fadeCharsOut', { side: 'out', name: '흐리게', state: (k, { n }) => ({ fx: (i) => ({ a: 1 - charP(k, n, n - 1 - i, 3) }) }) }],
  ['dropChars', { side: 'out', name: '떨어지기', state: (k, { n }) => ({ fx: (i) => { const p = charP(k, n, n - 1 - i, 2); return { a: 1 - p, dy: p * 0.6 }; } }) }],
].forEach(([k, v]) => registerTextAnim(k, v));
// 그림째 움직이는 등장 (2026-12-22 사용자) — 화면 픽셀 좌표, o.rect = 글자 둘레 칸(fontPx = 글자 크기)
const easeOut3 = (x) => 1 - Math.pow(1 - clamp01(x), 3);
const animBox = (o) => { const pad = o.rect.fontPx * 0.4; return [o.rect.x - pad, o.rect.y - pad, o.rect.w + pad * 2, o.rect.h + pad * 2]; };
registerTextAnim('slideLeft', { side: 'in', name: '왼쪽에서 들어오기', inDur: 0.5, raster: (ctx, cv, amt, o) => {
  const far = o.rect.x + o.rect.w, at = (k) => -far * (1 - easeOut3(k));
  for (let j = 3; j >= 1; j--) { ctx.globalAlpha = 0.16; ctx.drawImage(cv, at(o.k - j * 0.035), 0); }   // 뒤따르는 잔상
  ctx.globalAlpha = 1; ctx.drawImage(cv, at(o.k), 0);
} });
registerTextAnim('pushUp', { side: 'in', name: '밀어 올리기', inDur: 0.45, raster: (ctx, cv, amt, o) => {
  const [x, y, w, h] = animBox(o);   // 글자 칸 아래에서 밀려 올라옴 (칸 밖은 안 보임)
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); ctx.drawImage(cv, 0, h * (1 - easeOut3(o.k)));
} });
registerTextAnim('flameIn', { side: 'in', name: '불꽃 튀며 등장', inDur: 0.8, raster: (ctx, cv, amt, o) => {
  const k = o.k, { x, y, w, h, fontPx: f } = o.rect, cx = x + w / 2, cy = y + h / 2, heat = Math.pow(1 - k, 1.4);
  const put = (img, s, dy) => ctx.drawImage(img, cx - cx * s, cy - cy * s + dy, img.width * s, img.height * s);
  const s0 = 1 + 0.6 * (1 - easeOut3(k / 0.3));   // 크게 나타나 제자리로 꽂힘
  ctx.globalAlpha = clamp01(k / 0.12); put(cv, s0, 0);
  // 달아오른 글자: 불 색으로 물들인 글자를 위로 번지게 겹침
  const hot = toneCanvases.pop() || document.createElement('canvas'); hot.width = cv.width; hot.height = cv.height;
  const g = hot.getContext('2d'); g.drawImage(cv, 0, 0); g.globalCompositeOperation = 'source-in';
  const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, '#ff3c00'); gr.addColorStop(0.5, '#ff9a1a'); gr.addColorStop(1, '#fff0b0');
  g.fillStyle = gr; g.fillRect(0, 0, hot.width, hot.height);
  ctx.globalCompositeOperation = 'lighter';
  for (let j = 0; j < 6; j++) { ctx.globalAlpha = heat * clamp01(k / 0.08) * 0.6 / (1 + j * 0.7); put(hot, s0 * (1 + j * 0.012), -j * f * 0.07 * (0.6 + 0.4 * o.rnd())); }
  toneCanvases.push(hot);
  // 불티: 글자에서 바깥·위로 튀고 아래로 떨어지며 식음 (클립마다 모양이 정해져 미리보기 = 내보내기)
  const rnd = seeded(strHash(String((o.clip && o.clip.id) || '') + 'flame')), n = Math.min(140, Math.round(40 + w / f * 9));
  ctx.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const ox = x + w * rnd(), oy = cy + (rnd() - 0.5) * h * 0.4, vx = (ox - cx) / w * f * 3 + (rnd() - 0.5) * f * 2.6, vy = -(0.3 + rnd() * 1.7) * f * (rnd() < 0.75 ? 1 : -0.6);
    const t0 = 0.06 + rnd() * 0.22, life = 0.35 + rnd() * 0.37, lw = f * (0.012 + rnd() * 0.028), p = (k - t0) / life;
    if (p <= 0 || p >= 1) continue;
    const pos = (q) => { const e = 1 - (1 - q) * (1 - q); return [ox + vx * e, oy + vy * e + f * 1.1 * q * q]; }, a = pos(Math.max(0, p - 0.09)), b = pos(p);
    ctx.globalAlpha = 1 - p * p; ctx.strokeStyle = p < 0.25 ? '#fff6d0' : p < 0.6 ? '#ffc23a' : '#ff6a10'; ctx.lineWidth = Math.max(0.6, lw * (1 - p * 0.6));
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  }
} });
// 글자 그림 전체를 키우거나 흔드는 애니메이션 (raster). 이름표(key)의 my 는 개인 파일에 있던 때 이름 — 이미 넣은 자막이 있어 안 바꿈
{
  // 표 a 를 0→1 로 읽기 (사이는 직선으로)
  const at = (a, k) => { const p = Math.max(0, Math.min(1, k)) * (a.length - 1), i = Math.min(a.length - 2, Math.floor(p)); return a[i] + (a[i + 1] - a[i]) * (p - i); };
  const centerOf = (cv, rect, clip) => {
    let cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    if (!(clip.kfs && clip.kfs.pos)) {   // 화면 끝에 걸친 글자는 칸이 잘려 가운데가 어긋남 → 자리 값으로
      if (rect.x <= 0 || rect.x + rect.w >= cv.width) cx = cv.width / 2 * (1 + (clip.x || 0));
      if (rect.y <= 0 || rect.y + rect.h >= cv.height) cy = cv.height / 2 * (1 - (clip.y || 0));
    }
    return [cx, cy];
  };
  const drawScaled = (g, cv, x, y, s) => { g.save(); g.translate(x, y); g.scale(s, s); g.translate(-x, -y); g.imageSmoothingQuality = 'high'; g.drawImage(cv, 0, 0); g.restore(); };
  // 커지며 나타나기. up: 커지기 시작하는 점(글자 크기 배수) — 0 = 글자 가운데, 1.2 = 글자 위쪽(내려오면서 커짐)
  const ZOOM = [0.015, 0.165, 0.338, 0.501, 0.651, 0.786, 0.895, 0.971, 1];   // 1/60초마다의 크기
  const zoomIn = (name, up) => ({
    side: 'in', name, inDur: 8 / 60,
    raster(ctx, cv, amt, { rect, k, clip }) {
      const [cx, cy] = centerOf(cv, rect, clip), lines = String(clip.text || '').split('\n').length;
      const d = up ? rect.fontPx * (up + (lines - 1) / 2) : 0, r = (clip.rot || 0) * Math.PI / 180;
      drawScaled(ctx, cv, cx + Math.sin(r) * d, cy - Math.cos(r) * d, at(ZOOM, k));
    }
  });
  registerTextAnim('myDropZoom', zoomIn('위에서 커지며', 1.2));
  registerTextAnim('myCenterZoom', zoomIn('가운데서 커지며', 0));

  // 확 커졌다 제 크기로 돌아오고, 흐린 잔상이 바깥으로 번지다 사라짐. 1/30초마다: 글자 크기 · 잔상 바깥쪽 크기 · 안쪽 크기 · 진하기
  const MAIN = [0.156, 0.44, 0.70, 0.92, 1.087, 1.118, 1.083, 1.021, 1, 1, 1, 1, 1, 1, 1];
  const HEAD = [1, 1, 1, 1, 1.087, 1.28, 1.44, 1.476, 1.50, 1.52, 1.52, 1.525, 1.525, 1.525, 1.525];
  const TAIL = [1, 1, 1, 1, 1.087, 1.12, 1.19, 1.31, 1.39, 1.43, 1.46, 1.48, 1.49, 1.50, 1.50];
  const FADE = [0, 0, 0, 0, 0, 0.75, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.02, 0];
  const COPIES = 12;   // 겹쳐서 번지게 할 잔상 장수
  let buf = null;
  registerTextAnim('myGhostPop', {
    side: 'in', name: '커지며 잔상', inDur: 14 / 30,
    raster(ctx, cv, amt, { rect, k, clip }) {
      const [cx, cy] = centerOf(cv, rect, clip), fade = at(FADE, k);
      if (fade > 0) {
        if (!buf) buf = document.createElement('canvas');
        buf.width = cv.width; buf.height = cv.height;   // 크기를 넣으면 비워짐
        const g = buf.getContext('2d'), a = at(TAIL, k), b = at(HEAD, k);
        g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 / COPIES;   // 여러 크기의 평균 = 움직임 번짐
        for (let i = 0; i < COPIES; i++) drawScaled(g, cv, cx, cy, a + (b - a) * i / (COPIES - 1));
        ctx.save(); ctx.globalAlpha *= fade; ctx.drawImage(buf, 0, 0); ctx.restore();
      }
      drawScaled(ctx, cv, cx, cy, at(MAIN, k));
    }
  });

  // 떨림: 자막 효과 「등장 + ! 떨림」에서 등장만 뺀 것 (app.js 의 WOBBLE_X·Y 와 같은 값, 0.5초 한 바퀴를 되풀이). 「!」가 없어도 됨
  const WX = [545.5, 550.5, 557, 557.3, 551, 546, 543.5, 543, 546, 552, 555.5, 556, 553.5, 550, 547.6, 547, 550, 553, 556.1, 556.5, 553, 549, 549, 552, 555, 555, 551.2, 545, 546, 546];
  const WY = [1311, 1310.5, 1320, 1331, 1338, 1337.9, 1332.3, 1324, 1317.5, 1317.5, 1325.5, 1337, 1345, 1345.5, 1339, 1331, 1327, 1326.5, 1332, 1341, 1346.5, 1346.5, 1343, 1339.5, 1342.5, 1353.5, 1360.5, 1360, 1348.5, 1325.5];
  const mid = (a) => a.reduce((p, q) => p + q) / a.length, MX = mid(WX), MY = mid(WY), WAMP = 0.85;
  const loopAt = (a, t) => { const p = t * 60, i = Math.floor(p + 1e-6), f = Math.max(0, p - i), n = a.length; return a[i % n] + (a[(i + 1) % n] - a[i % n]) * f; };
  const tremble = {
    side: 'in', name: '떨림', inDur: ANIM_FULL,   // 처음에는 자막 끝까지, 「길이」로 멈추는 때를 정함
    raster(ctx, cv, amt, { k, lt, clip }) {
      const left = k > 0 ? lt / k - lt : 9, ends = k > 0 && lt / k < (clip.dur || 0) - 0.02;
      const s = cv.width / 1080 * WAMP * (ends ? Math.min(1, left / 0.08) : 1);   // 중간에 멈출 때만 0.08초 동안 제자리로
      ctx.drawImage(cv, (loopAt(WX, lt) - MX) * s, (loopAt(WY, lt) - MY) * s);
    }
  };
  registerTextAnim('myTremble', tremble);
  registerTextAnim('myShakeY', { ...tremble, side: 'old' });   // 옛 이름으로 넣은 자막용 (고르는 칸에는 안 나옴)
}
// 지금 시각에 걸리는 애니메이션 (없으면 null)
function textAnimAt(clip, lt) {
  const a = clip.anim; if (!a || lt == null) return null;
  const I = a.in && TEXT_ANIMS[a.in], O = a.out && TEXT_ANIMS[a.out];
  if (!I && !O) return null;
  const dur = clip.dur || 0;
  let inD = I ? Math.max(0.05, animLen(a, 'in', dur)) : 0, outD = O ? Math.max(0.05, animLen(a, 'out', dur)) : 0;
  if (inD + outD > dur && dur > 0) { const r = dur / (inD + outD); inD *= r; outD *= r; }
  const base = { cursor: a.cursor == null ? ANIM_DEF.cursor : String(a.cursor), blink: a.blink !== false, lt };
  if (O && lt >= dur - outD) return { ...base, spec: O, dir: 'out', k: clamp01((lt - (dur - outD)) / outD) };
  if (I && lt < inD) return { ...base, spec: I, dir: 'in', k: clamp01(lt / inD) };
  if (I && !I.raster) return { ...base, spec: I, dir: 'in', k: 1, idle: true };   // 다 친 뒤에도 커서는 남음(깜박임)
  return null;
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
  const an = textAnimAt(clip, lt);
  if (an) {
    if (an.spec.raster) {
      const amt = an.dir === 'in' ? 1 - an.k : an.k, plain = Object.assign({}, clip, { anim: null });
      if (amt <= 0.001 || typeof document === 'undefined') return drawText(ctx, plain, tf, W, H, lt);
      const cw = ctx.canvas.width, chh = ctx.canvas.height, M = ctx.getTransform();
      const cv = toneCanvases.pop() || document.createElement('canvas');
      if (cv.width !== cw || cv.height !== chh) { cv.width = cw; cv.height = chh; }
      const c2 = cv.getContext('2d');
      c2.setTransform(1, 0, 0, 1, 0, 0); c2.globalCompositeOperation = 'source-over'; c2.globalAlpha = 1; c2.filter = 'none'; c2.clearRect(0, 0, cw, chh);
      c2.setTransform(M);
      drawText(c2, plain, tf, W, H, lt);
      // 글자가 있는 대략의 칸 (캔버스 픽셀) — 효과가 이 안만 처리하면 가벼움
      const b = textBounds(c2, clip, tf, W, H), [cx, cy] = clipCenter(W, H, tf), sc = Math.hypot(M.a, M.b) || 1;
      const g = clip.bg && clip.bg.tail ? ((clip.bg.tailSize == null ? 0.5 : clip.bg.tailSize) + Math.max(clip.bg.padX || 0, clip.bg.padY || 0) + Math.max(Math.abs(clip.bg.ox || 0), Math.abs(clip.bg.oy || 0)) + (clip.bg.lineW || 0)) * fontPxOf(clip, W) * tf.scale : 0;   // 말꼬리까지
      const r = tf.rot ? Math.hypot(b.w, b.h) / 2 : 0, hw = ((r || b.w / 2) + 40 + g) * sc, hh = ((r || b.h / 2) + 40 + g) * sc;
      const px = M.a * cx + M.c * cy + M.e, py = M.b * cx + M.d * cy + M.f;
      const x0 = Math.max(0, Math.floor(px - hw)), y0 = Math.max(0, Math.floor(py - hh));
      const rect = { x: x0, y: y0, w: Math.min(cw, Math.ceil(px + hw)) - x0, h: Math.min(chh, Math.ceil(py + hh)) - y0, fontPx: fontPxOf(clip, W) * tf.scale * sc };
      const frame = Math.floor(lt * 30);
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
      try { an.spec.raster(ctx, cv, amt, { rect, dir: an.dir, k: an.k, lt, frame, rnd: seeded((strHash(String(clip.id || '')) ^ (frame * 2654435761)) >>> 0), clip }); }
      catch (e) { console.warn('글자 애니메이션 그리기 실패', clip.anim, e); ctx.drawImage(cv, 0, 0); }
      ctx.restore();
      toneCanvases.push(cv);
      return;
    }
    clip = Object.assign({}, clip, { _an: an });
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
          drawTextOnce(ctx, Object.assign({}, clip, { color: '#ff1040', spans: [], stroke: null, stroke2: null, rays: null, shadow: null, tone2: null, bg: null, glow: null }), { ...t, x: t.x - sep }, W, H);
          drawTextOnce(ctx, Object.assign({}, clip, { color: '#00e8ff', spans: [], stroke: null, stroke2: null, rays: null, shadow: null, tone2: null, bg: null, glow: null }), { ...t, x: t.x + sep }, W, H);
          ctx.restore();
        }
      }
    }
    drawTextBody(ctx, clip, t, W, H);
    for (const v of fx) if (v.type === 'flash') {   // 환하게 번쩍: 흰 빛을 덧칠하고 번지게, 점점 약해짐
      const a = Math.max(0, 1 - v.k) * (v.amount || 0.9);
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha *= a;
      drawTextOnce(ctx, Object.assign({}, clip, { color: '#ffffff', spans: [], stroke: null, stroke2: null, rays: null, tone2: null, bg: null, glow: null, shadow: { color: '#ffffff', alpha: 1, dist: 0, blur: 0.35, angle: 0 } }), t, W, H);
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
  drawTextOnce(c2, Object.assign({}, clip, { bg: null, glow: null, color: t2.color || clip.color, spans: [], stroke: t2.stroke === undefined ? clip.stroke : t2.stroke, shadow: t2.shadow === undefined ? clip.shadow : t2.shadow, bold: t2.bold === undefined ? clip.bold : t2.bold }), tf, W, H);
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
const raysCache = new Map();
function raysCanvas(w, h, color, angle, density, glow) {
  const key = [w, h, color, angle, density, glow].join('|');
  if (raysCache.has(key)) return raysCache.get(key);
  if (raysCache.size > 40) raysCache.clear();
  const cv = (typeof OffscreenCanvas !== 'undefined') ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = cv.getContext('2d');
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  g.save(); g.translate(w / 2, h / 2); g.rotate(angle * Math.PI / 180);
  const n = Math.round(w * h / 260 * density), diag = Math.hypot(w, h);
  for (let i = 0; i < n; i++) {
    const x = (rnd() - 0.5) * diag, y = (rnd() - 0.5) * diag, len = h * (0.25 + rnd() * 0.7);
    g.globalAlpha = 0.12 + rnd() * 0.5; g.strokeStyle = color; g.lineWidth = Math.max(0.5, h / 700) * (0.6 + rnd() * 1.6);
    g.beginPath(); g.moveTo(x, y - len / 2); g.lineTo(x, y + len / 2); g.stroke();
  }
  g.restore(); g.globalAlpha = 1;
  // 가운데 진하고 바깥으로 사라지는 타원
  g.globalCompositeOperation = 'destination-in';
  g.save(); g.scale(1, h / w);
  let rg = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  rg.addColorStop(0, 'rgba(0,0,0,1)'); rg.addColorStop(0.5, 'rgba(0,0,0,0.8)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rg; g.fillRect(0, 0, w, w); g.restore();
  // 빛 번짐 (빗살 뒤)
  if (glow > 0) {
    g.globalCompositeOperation = 'destination-over';
    g.save(); g.scale(1, h / w);
    rg = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w * 0.42);
    const m = /^#?([0-9a-f]{6})$/i.exec(color), c = m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).join(',') : '255,255,255';
    rg.addColorStop(0, `rgba(${c},${glow})`); rg.addColorStop(1, `rgba(${c},0)`);
    g.fillStyle = rg; g.fillRect(0, 0, w, w); g.restore();
  }
  raysCache.set(key, cv);
  return cv;
}
// 글자 모양을 따라 비스듬히 뻗는 빛줄기 (clip.rays.shape = 'glyph', len = 뻗는 길이 · 글자 크기 배수) (2026-12-22 사용자)
//   글자 그림을 angle 방향으로 번지게 한 뒤 같은 방향의 줄무늬로 깎음. 글자 크기 Q 로 한 번 만들어 두고 늘여 씀 → 크기 키프레임에도 다시 안 만듦
const raysGlyphCache = new Map();
function raysGlyphCanvas(clip, lines, px, ry) {
  const Q = Math.max(32, Math.min(160, Math.ceil(px / 32) * 32)), family = clip.font || 'GmarketSansTTFMedium';
  const font = `${Q}px "${family}", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`;
  const ang = ry.angle == null ? -15 : ry.angle, len = ry.len == null ? 1.1 : ry.len, density = ry.density == null ? 1 : ry.density, glow = ry.glow == null ? 0.45 : ry.glow, color = ry.color || '#ffffff';
  const ready = typeof document === 'undefined' || !document.fonts || document.fonts.check(font);   // 글꼴이 늦게 열리면 다시 만들게
  const key = JSON.stringify([lines.map(l => l.text), font, ready, ang, len, density, glow, color, clip.letterSpacing || 0, clip.lineSpacing || 0, clip.align, !!clip.italic, clip.bold || 0, clip.fontSpans && clip.fontSpans.length ? [lines.map(l => l.s), clip.fontSpans] : 0]);
  const hit = raysGlyphCache.get(key); if (hit) return hit;
  if (raysGlyphCache.size > 24) raysGlyphCache.clear();
  const mk = (w, h) => (typeof OffscreenCanvas !== 'undefined') ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const setFont = (g) => { g.font = font; g.letterSpacing = ((clip.letterSpacing || 0) * Q) + 'px'; g.textBaseline = 'middle'; g.lineJoin = 'round'; };
  const g0 = mk(1, 1).getContext('2d'); setFont(g0);
  const K0 = fontKit(g0, clip, Q, family), ws = lines.map(l => K0 ? K0.width(l.text, l.s) : g0.measureText(l.text).width), tw = Math.max(...ws, Q), lineH = Q * (1 + (clip.lineSpacing || 0)), pad = Math.ceil(Q * (len * 0.75 + 0.3));
  const w = Math.ceil(tw + pad * 2), h = Math.ceil(lineH * lines.length + pad * 2);
  let a = mk(w, h), b = mk(w, h), g = a.getContext('2d');
  setFont(g); g.fillStyle = g.strokeStyle = color; g.lineWidth = Q * 0.05;
  const K = fontKit(g, clip, Q, family);
  lines.forEach((l, i) => {
    g.save(); g.translate(w / 2, pad + lineH * (i + 0.5)); if (clip.italic) g.transform(1, 0, -ITALIC_SKEW, 1, 0, 0);
    const x = clip.align === 'left' ? -tw / 2 : clip.align === 'right' ? tw / 2 - ws[i] : -ws[i] / 2;
    if (K) { K.draw('fillText', l.text, x, l.s); K.draw('strokeText', l.text, x, l.s); } else { g.fillText(l.text, x, 0); g.strokeText(l.text, x, 0); } g.restore();
  });
  const r = ang * Math.PI / 180, ux = -Math.sin(r), uy = Math.cos(r);
  const mix = (d, al, side) => {   // 두 장을 d 만큼 벌려 겹침 (side = 줄에 수직으로)
    const vx = side ? uy : ux, vy = side ? -ux : uy;
    const c = b.getContext('2d'); c.globalCompositeOperation = 'source-over'; c.clearRect(0, 0, w, h); c.globalAlpha = al; c.globalCompositeOperation = 'lighter';
    c.drawImage(a, vx * d / 2, vy * d / 2); c.drawImage(a, -vx * d / 2, -vy * d / 2); c.globalAlpha = 1; [a, b] = [b, a];
  };
  for (const L of [len * Q, len * Q * 0.4]) for (let d = L / 2; d > 0.7; d /= 2) mix(d, 0.5);
  for (let d = 0.18 * Q; d > 0.7; d /= 2) mix(d, 0.5, true);   // 옆으로도 조금 번지게 — 글자 사이까지 빛이 이어짐
  mix(0, 0.85); mix(0, 0.8);   // 번지며 옅어진 만큼 밝게
  // 줄무늬: 줄에 수직인 방향으로만 바뀌는 밝기 한 줄을 길게 늘여 깎음
  const n = Math.ceil(Math.hypot(w, h)), st = mk(n, 1), sg = st.getContext('2d'), im = sg.createImageData(n, 1), base = 0.12 + 0.6 * glow;
  const sm = (x, s) => { const i = Math.floor(x), f = x - i, t = f * f * (3 - 2 * f); return hash01(i + s) * (1 - t) + hash01(i + 1 + s) * t; };
  for (let i = 0; i < n; i++) {
    const u = i / Q * density, v = 0.12 * sm(u * 7, 11) + 0.33 * sm(u * 34, 503) + 0.55 * sm(u * 110, 1709);
    im.data[i * 4 + 3] = 255 * Math.min(1, base + (1 - base) * Math.pow(Math.max(0, Math.min(1, (v - 0.22) * 1.8)), 1.3));
  }
  sg.putImageData(im, 0, 0);
  g = a.getContext('2d'); g.globalCompositeOperation = 'destination-in'; g.translate(w / 2, h / 2); g.rotate(r); g.drawImage(st, -n / 2, -n / 2, n, n);
  const out = { cv: a, k: 1 / Q, tw: tw / Q };
  raysGlyphCache.set(key, out);
  return out;
}
// 오른쪽 위 귀가 접힌 배경 상자: bg.cut(접힌 귀 크기) · cutColor(접힌 면) · cutShade(접힌 면 그늘) · drop { alpha, y, blur }(상자 그림자) · mark { kind: 'full'|'half'|'ring'|'dots', color, x, r }(상자 왼쪽 안의 동그라미). 길이는 모두 글자 크기 배수
function foldBox(ctx, x, y, w, h, px, bg) {
  const c = Math.min(bg.cut * px, w, h), X = x + w - c, d = bg.drop, m = bg.mark;
  const poly = (pts) => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); };
  ctx.save();
  if (d) { ctx.shadowColor = `rgba(0,0,0,${d.alpha})`; ctx.shadowOffsetY = d.y * px; ctx.shadowBlur = d.blur * px; }
  poly([[x, y], [X, y], [x + w, y + c], [x + w, y + h], [x, y + h]]); ctx.fill();
  ctx.restore();
  if (bg.cutColor) {
    const q = c * 0.15;
    ctx.fillStyle = bg.cutColor; ctx.beginPath(); ctx.moveTo(X, y); ctx.lineTo(x + w, y + c); ctx.lineTo(X + q, y + c); ctx.quadraticCurveTo(X, y + c, X, y + c - q); ctx.closePath(); ctx.fill();
    if (bg.cutShade) { ctx.fillStyle = bg.cutShade; poly([[X, y], [x + w, y + c], [x + w - c * 0.304, y + c]]); ctx.fill(); }
  }
  if (m) {
    const mx = x + m.x * px, my = y + h / 2, r = m.r * px, T = Math.PI * 2; ctx.fillStyle = ctx.strokeStyle = m.color; ctx.lineWidth = r * 0.294; ctx.beginPath();
    if (m.kind === 'full') { ctx.arc(mx, my, r, 0, T); ctx.fill(); }
    else if (m.kind === 'half') { ctx.arc(mx, my, r, T / 4, T * 3 / 4); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.arc(mx, my, r * 0.941, 0, T); ctx.stroke(); }
    else if (m.kind === 'ring') { ctx.arc(mx, my, r * 0.941, 0, T); ctx.stroke(); }
    else { ctx.lineCap = 'round'; ctx.setLineDash([r * 0.412, r * 0.382]); ctx.arc(mx, my, r * 0.941, 0, T); ctx.stroke(); ctx.setLineDash([]); }
  }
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
  ctx.font = `${px}px "${family}", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`;
  ctx.letterSpacing = ((clip.letterSpacing || 0) * px) + 'px';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const maxW = (clip.maxWidth || 0.82) * W * tf.scale;
  const K = fontKit(ctx, clip, px, family);   // 일부만 다른 글꼴 (없으면 null)
  const tw_ = (t, s) => K ? K.width(t, s) : ctx.measureText(t).width;
  const put_ = (m, t, x, s) => K ? K.draw(m, t, x, s) : ctx[m](t, x, 0);
  const lines = layoutLines(ctx, text, maxW, K);
  const lineH = px * (1 + (clip.lineSpacing || 0));
  const blockH = lineH * lines.length;
  const strokeW = clip.stroke && clip.stroke.w > 0 ? clip.stroke.w * px * STROKE_K : 0;
  // 바깥 테두리(clip.stroke2 = { color, w }) — 첫 테두리 바깥에 한 겹 더 (w 는 첫 테두리 바깥으로 더 나가는 두께)
  const stroke2W = clip.stroke2 && clip.stroke2.w > 0 ? strokeW + clip.stroke2.w * px * STROKE_K * 2 : 0;
  // 맨 바깥 얇은 선(clip.stroke3 = { color, w }) — 바깥 테두리보다 한 겹 더 (바깥 테두리가 있을 때만)
  const stroke3W = stroke2W && clip.stroke3 && clip.stroke3.w > 0 ? stroke2W + clip.stroke3.w * px * STROKE_K * 2 : 0;
  // 애니메이션: 글자마다 그림 (글자 자리는 다 쳤을 때와 같게 — 가운데 정렬이 흔들리지 않음)
  let A = null;
  if (clip._an) {
    const an = clip._an, chars = text.split('');
    const st = an.spec.state(an.k, { n: chars.length, chars, dir: an.dir }) || {};
    const curOn = st.cursor && an.cursor && (!an.idle || !an.blink || Math.floor(an.lt * 2.5) % 2 === 0);
    A = { reveal: st.reveal == null ? null : st.reveal, fx: st.fx || null, cursor: curOn ? an.cursor : null, pw: lines.map(l => { const a = [0]; for (let i = 1; i <= l.text.length; i++) a.push(tw_(l.text.slice(0, i), l.s)); return a; }) };
    // 커서 자리: 보이는 마지막 글자 바로 뒤 (그 줄)
    if (A.cursor) {
      const pos = A.reveal == null ? text.length : A.reveal;
      let cl = lines.length - 1;
      for (let li = 0; li < lines.length; li++) if (pos <= lines[li].s + lines[li].text.length) { cl = li; break; }
      A.curLine = cl; A.curIdx = Math.max(0, Math.min(lines[cl].text.length, pos - lines[cl].s));
    }
  }
  // 글자 하나 그리기 (애니메이션 값 반영)
  const drawCh = (ch, x, cw, gi, stroke) => {
    const f = A.fx ? A.fx(gi) : null;
    if (f && (f.a != null && f.a <= 0.002 || f.s != null && f.s <= 0.002)) return;
    if (!f || ((f.a == null || f.a >= 1) && !f.dy && (f.s == null || f.s === 1))) { put_(stroke ? 'strokeText' : 'fillText', ch, x, gi); return; }
    ctx.save();
    if (f.a != null) ctx.globalAlpha *= f.a;
    ctx.translate(x + cw / 2, (f.dy || 0) * px);
    if (f.s != null) ctx.scale(f.s, f.s);
    put_(stroke ? 'strokeText' : 'fillText', ch, -cw / 2, gi);
    ctx.restore();
  };
  // 배경(clip.bg = { color, alpha, padX, padY, radius, ox, oy, mode, lineW, lineColor, tail, tailSize }) — 여백·오프셋은 글자 크기 배수, radius 0~1(1=알약)
  // 메인의 상자 테두리 값도 읽음: bg.lineStyle 'solid'|'dashed'|'double' · lineAlpha — 둘 중 하나가 있고 말꼬리가 없으면 그쪽 방식(boxPath·drawLine)으로 그림
  // mode 'block' = 글자 전체를 한 상자, 'lines' = 줄마다 글자 폭에 맞춘 상자(겹친 곳은 한 번만 칠해 진해지지 않음). 그림자 안 받음
  // 빗살 빛(clip.rays = { color, alpha, w, h, angle, density, glow }) — 글자 뒤에 만화식 빗살 + 가운데 빛 번짐. w·h 는 글자 덩어리 폭·높이 배수. shape:'glyph' 면 글자 모양을 따라 뻗음(len)
  const ry = clip.rays;
  if (ry && ry.shape === 'glyph' && lines.length && (ry.alpha == null || ry.alpha > 0)) {
    const gc = raysGlyphCanvas(clip, lines, px, ry), k = gc.k * px, gw = gc.cv.width * k, gh = gc.cv.height * k;
    const gx = clip.align === 'left' ? -maxW / 2 + gc.tw * px / 2 : clip.align === 'right' ? maxW / 2 - gc.tw * px / 2 : 0;
    ctx.save();
    ctx.globalAlpha *= ry.alpha == null ? 1 : ry.alpha;
    ctx.drawImage(gc.cv, gx - gw / 2, -gh / 2, gw, gh);
    ctx.restore();
  } else if (ry && lines.length && (ry.alpha == null || ry.alpha > 0)) {
    const tw = Math.max(...lines.map(l => tw_(l.text, l.s)), px);
    const rw = Math.round(tw * (ry.w || 1.6)), rh = Math.round(blockH * (ry.h || 3.4));
    if (rw > 4 && rh > 4) {
      ctx.save();
      ctx.globalAlpha *= ry.alpha == null ? 1 : ry.alpha;
      ctx.drawImage(raysCanvas(rw, rh, ry.color || '#ffffff', ry.angle == null ? -22 : ry.angle, ry.density == null ? 1 : ry.density, ry.glow == null ? 0.45 : ry.glow), -rw / 2, -rh / 2);
      ctx.restore();
    }
  }
  const bg = clip.bg || (clip.box ? boxToBg(clip.box, clip) : null);   // 예전 「글자 뒤 상자」(clip.box)는 배경(줄마다)으로 그림
  if (bg && lines.length) {
    const padX = (bg.padX == null ? 0.14 : bg.padX) * px, padY = (bg.padY == null ? 0.14 : bg.padY) * px;
    const ox = (bg.ox || 0) * px, oy = -(bg.oy || 0) * px;   // Y 는 위가 +
    const rad = Math.max(0, Math.min(1, bg.radius || 0));
    const boxes = lines.map((line, li) => {
      const lw = tw_(line.text, line.s);
      const x0 = clip.align === 'left' ? -maxW / 2 : clip.align === 'right' ? maxW / 2 - lw : -lw / 2;
      return { l: x0, r: x0 + lw, t: -blockH / 2 + lineH * li, b: -blockH / 2 + lineH * (li + 1) };
    });
    const rects = bg.mode === 'lines' ? boxes.filter(b => b.r > b.l) : [{ l: Math.min(...boxes.map(b => b.l)), r: Math.max(...boxes.map(b => b.r)), t: -blockH / 2, b: blockH / 2 }];
    const box = (b) => { const w = b.r - b.l + padX * 2, h = b.b - b.t + padY * 2; ctx.roundRect(b.l - padX + ox, b.t - padY + oy, w, h, Math.min(w, h) / 2 * rad); };
    const bgA = bg.alpha == null ? 1 : bg.alpha, lw = (bg.lineW || 0) * px;
    // 말꼬리(bg.tail 'left'|'right' = 아래쪽 왼·오른쪽, 'sideL'|'sideR' = 옆, tailSize = 글자 크기 배수) — 아래쪽은 마지막 상자에서, 옆은 그쪽으로 가장 튀어나온 상자의 세로 가운데에서(위아래로 안 넘침). 상자와 같은 방향(시계)으로 그려야 겹친 곳이 안 뚫림
    const tail = !rects.length ? null : bg.tail === 'sideL' || bg.tail === 'sideR' ? () => {
      const left = bg.tail === 'sideL', out = (b) => left ? -b.l : b.r, mid = (b) => Math.abs((b.t + b.b) / 2), b = rects.reduce((p, q) => { const d = out(q) - out(p); return d > 0.5 || d > -0.5 && mid(q) < mid(p) ? q : p; });
      const w = b.r - b.l + padX * 2, h = b.b - b.t + padY * 2, s = (bg.tailSize == null ? 0.5 : bg.tailSize) * px, bw = Math.min(s * 0.8, h * 0.45), cy = (b.t + b.b) / 2 + oy, y0 = cy - bw / 2, y1 = cy + bw / 2;
      const d = left ? -1 : 1, x = left ? b.l - padX + ox : b.r + padX + ox, inn = x - d * Math.min(w, h) * 0.3, tx = x + d * s, ty = cy - bw * 0.45, c0 = [x + d * s * 0.45, cy - bw * 0.42], c1 = [x + d * s * 0.6, cy + bw * 0.1];   // 끝이 위를 향함.   // c0 = 윗변, c1 = 아랫변이 휘는 점
      const p = left ? [y1, c1, c0, y0] : [y0, c0, c1, y1];
      ctx.moveTo(inn, p[0]); ctx.lineTo(x, p[0]); ctx.quadraticCurveTo(...p[1], tx, ty); ctx.quadraticCurveTo(...p[2], x, p[3]); ctx.lineTo(inn, p[3]); ctx.closePath();
    } : bg.tail === 'left' || bg.tail === 'right' ? () => {
      const b = rects[rects.length - 1], w = b.r - b.l + padX * 2, h = b.b - b.t + padY * 2, l = b.l - padX + ox, y = b.b + padY + oy, s = (bg.tailSize == null ? 0.5 : bg.tailSize) * px;
      const bw = Math.min(s * 0.8, w * 0.45), at = Math.min(Math.max(Math.min(w, h) / 2 * rad, bw * 0.45), (w - bw) / 2), left = bg.tail === 'left';   // at = 상자 끝에서 띄우기 (둥근 모서리는 피함)
      const L = left ? l + at : l + w - at - bw, R = L + bw, tx = left ? L - s * 0.35 : R + s * 0.35, ty = y + s, near = left ? L + bw * 0.1 : R - bw * 0.1, far = left ? L + bw * 0.6 : R - bw * 0.6;
      ctx.moveTo(L, y - h * 0.3); ctx.lineTo(R, y - h * 0.3); ctx.lineTo(R, y);
      ctx.quadraticCurveTo(left ? far : near, y + s * (left ? 0.75 : 0.5), tx, ty); ctx.quadraticCurveTo(left ? near : far, y + s * (left ? 0.5 : 0.75), L, y); ctx.closePath();
    } : null;
    // 배경 테두리(bg.lineW = 글자 크기 배수, 0 = 없음) — 상자 바깥으로 두름. 불투명도는 안쪽 색에만. 줄마다 모드에서 겹친 줄은 바깥 윤곽만
    const styled = lw > 0 && !tail && (bg.lineStyle || bg.lineAlpha != null);
    if (lw > 0 && !styled) {
      ctx.save();
      if (bgA < 1) for (const b of rects) { ctx.beginPath(); ctx.rect(-1e5, -1e5, 2e5, 2e5); box(b); ctx.clip('evenodd'); }
      if (bgA < 1 && tail) { ctx.beginPath(); ctx.rect(-1e5, -1e5, 2e5, 2e5); tail(); ctx.clip('evenodd'); }   // 안이 비치면 상자 바깥에만 그림
      ctx.strokeStyle = bg.lineColor || '#ffffff'; ctx.lineWidth = lw * 2; ctx.lineJoin = rad > 0 ? 'round' : 'miter';
      ctx.beginPath(); for (const b of rects) box(b); ctx.stroke();
      if (tail) { ctx.lineJoin = 'round'; ctx.beginPath(); tail(); ctx.stroke(); }
      ctx.restore();
    }
    const linesMode = bg.mode === 'lines';
    // d = 상자를 바깥으로 넓히는 길이. 둥근 정도는 테두리까지 넣은 바깥 상자 기준
    const boxPath = (d) => { ctx.beginPath(); for (const b of rects) { const w = b.r - b.l + (padX + lw) * 2, h = b.b - b.t + (padY + lw) * 2, r = Math.min(w, h) / 2 * rad, i = lw - d; ctx.roundRect(b.l - padX - d + ox, b.t - padY - d + oy, w - i * 2, h - i * 2, Math.max(0, r - i)); } };
    const drawLine = () => {
      ctx.save();
      ctx.globalAlpha *= bg.lineAlpha == null ? 1 : bg.lineAlpha;
      ctx.strokeStyle = bg.lineColor || '#ffffff'; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter'; ctx.miterLimit = 10;
      if (linesMode) { boxPath(0); ctx.lineWidth = lw * 2; ctx.stroke(); }   // 줄마다 상자: 겹친 안쪽 선은 상자 색이 덮음
      else if (bg.lineStyle === 'double') { ctx.lineWidth = lw / 3; boxPath(lw * 5 / 6); ctx.stroke(); boxPath(lw / 6); ctx.stroke(); }
      else { if (bg.lineStyle === 'dashed') ctx.setLineDash([lw * 2, lw]); ctx.lineWidth = lw; boxPath(lw / 2); ctx.stroke(); }
      ctx.restore();
    };
    ctx.save();
    if (styled && linesMode) drawLine();
    ctx.save();
    ctx.globalAlpha *= bgA;
    ctx.fillStyle = bg.color || '#000000';
    if (bg.cut > 0 && !linesMode) foldBox(ctx, rects[0].l - padX + ox, rects[0].t - padY + oy, rects[0].r - rects[0].l + padX * 2, rects[0].b - rects[0].t + padY * 2, px, bg);
    else { if (styled) boxPath(linesMode ? 0 : lw); else { ctx.beginPath(); for (const b of rects) box(b); if (tail) tail(); } ctx.fill(); }
    ctx.restore();
    if (styled && !linesMode) drawLine();
    ctx.restore();
  }
  const sh = clip.shadow;
  // 글로우(clip.glow = { color, strength 0~100, range 0~100, ox, oy (-100~100) }) — 캡컷 「글로우」 부드러운 모양: 글로우 색 글자를 번지게 깔고 그 위에 글자
  const gl = clip.glow && (clip.glow.strength || 0) > 0 ? clip.glow : null;
  const passes = [];
  if (gl) passes.push('glow');
  if (stroke3W) passes.push('stroke3');
  if (stroke2W) passes.push('stroke2');
  if (strokeW) passes.push('stroke');
  passes.push('fill');
  const sp = (gl ? 1 : 0) + (sh && sh.over && stroke2W ? 1 : 0);   // 그림자는 글로우 다음 첫 단계(테두리가 있으면 테두리, 없으면 글자)에. shadow.over = 바깥 테두리 위에 그림자(안쪽 테두리에 붙음)
  const gRep = gl ? Math.max(1, Math.min(6, Math.round(1 + gl.strength / 20))) : 0;
  // clip.grad = { top, bottom } — 글자 위→아래 그라데이션 (CapCut 채우기 그라데이션, 각도 90). 부분 색(spans)이 없는 글자에만
  const gradFill = clip.grad ? (() => { const g = ctx.createLinearGradient(0, -px * 0.5, 0, px * 0.5); g.addColorStop(0, clip.grad.top || '#ffffff'); g.addColorStop(1, clip.grad.bottom || '#ffffff'); return g; })() : null;
  // clip.stroke2.grad = [색, 색, …] — 바깥 테두리 왼쪽→오른쪽 그라데이션 (제일 긴 줄 너비에 맞춰 모든 줄이 같은 색 자리를 씀)
  const st2Col = !stroke2W ? null : Array.isArray(clip.stroke2.grad) && clip.stroke2.grad.length > 1 ? (() => {
    const gw = Math.max(...lines.map(l => ctx.measureText(l.text).width)) + stroke2W, x0 = clip.align === 'left' ? -maxW / 2 - stroke2W / 2 : clip.align === 'right' ? maxW / 2 + stroke2W / 2 - gw : -gw / 2;
    const g = ctx.createLinearGradient(x0, 0, x0 + gw, 0), cs = clip.stroke2.grad; cs.forEach((c, i) => g.addColorStop(i / (cs.length - 1), c)); return g;
  })() : (clip.stroke2.color || '#808080');
  const fillRuns = (line, gp) => gp ? [{ color: gl.color || '#ffffff', text: line.text }]
    : colorRuns(line, clip.spans, clip.color || '#ffffff').map(r => gradFill && r.color === (clip.color || '#ffffff') ? { ...r, color: gradFill } : r);
  // 그림자를 여러 번 겹쳐 빛 번짐을 진하게 (clip.shadow.repeat, 기본 1) — 첫 단계(테두리가 있으면 테두리, 없으면 글자)에만
  const rep = sh && sh.repeat > 1 ? Math.min(6, Math.round(sh.repeat)) : 1;
  passes.forEach((pass, pi) => { const isS = pass === 'stroke' || pass === 'stroke2' || pass === 'stroke3', sCol = pass === 'stroke3' ? (clip.stroke3.color || '#ffffff') : pass === 'stroke2' ? st2Col : (clip.stroke && clip.stroke.color) || '#000000', sW = pass === 'stroke3' ? stroke3W : pass === 'stroke2' ? stroke2W : strokeW; const gp = pass === 'glow'; for (let ri = 0; ri < (gp ? gRep : pi === sp && rep > 1 ? rep + 1 : 1); ri++)   // 겹친 뒤 마지막 한 번은 그림자 없이(겹친 빛이 글자 위를 물들이지 않게)
    lines.forEach((line, li) => {
      const ly = -blockH / 2 + lineH * (li + 0.5);
      const lw = tw_(line.text, line.s);
      let x0 = clip.align === 'left' ? -maxW / 2 : clip.align === 'right' ? maxW / 2 - lw : -lw / 2;
      ctx.save();
      ctx.translate(0, ly);
      if (clip.italic) ctx.transform(1, 0, -ITALIC_SKEW, 1, 0, 0);
      if (gp) {
        ctx.shadowColor = gl.color || '#ffffff';
        ctx.shadowBlur = (gl.range || 0) / 100 * 1.2 * px;
        ctx.shadowOffsetX = (gl.ox || 0) / 100 * px; ctx.shadowOffsetY = -(gl.oy || 0) / 100 * px;
      } else if (sh && pi === sp && !(rep > 1 && ri === rep)) {
        ctx.shadowColor = hexToRgba(sh.color || '#000000', sh.alpha == null ? 0.8 : sh.alpha);
        ctx.shadowBlur = (sh.blur || 0) * px;
        const d = (sh.dist || 0) * px * 0.03;
        const ang = (sh.angle == null ? -45 : sh.angle) * Math.PI / 180;
        ctx.shadowOffsetX = Math.cos(ang) * d;
        ctx.shadowOffsetY = -Math.sin(ang) * d;
      }
      if (A) {   // 애니메이션: 글자마다
        const pw = A.pw[li], lim = A.reveal == null ? line.text.length : Math.max(0, Math.min(line.text.length, A.reveal - line.s));
        const isCur = A.cursor && A.curLine === li;
        if (isS) { ctx.strokeStyle = sCol; ctx.lineWidth = sW; }
        let i = 0;
        const runs = isS ? [{ color: null, text: line.text }] : fillRuns(line, gp);
        for (const run of runs) {
          if (!isS) { ctx.fillStyle = run.color; if (clip.bold > 0) { ctx.strokeStyle = run.color; ctx.lineWidth = clip.bold * px * STROKE_K * 2; } }
          for (const ch of run.text) {
            if (i < lim && !/\s/.test(ch)) {
              if (!isS && clip.bold > 0) drawCh(ch, x0 + pw[i], pw[i + 1] - pw[i], line.s + i, true);
              drawCh(ch, x0 + pw[i], pw[i + 1] - pw[i], line.s + i, isS);
            }
            i++;
          }
        }
        if (isCur) {   // 커서: 글자와 같은 글꼴·색·테두리
          const cx = x0 + pw[A.curIdx];
          if (isS) ctx.strokeText(A.cursor, cx, 0);
          else { ctx.fillStyle = clip.color || '#ffffff'; if (clip.bold > 0) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = clip.bold * px * STROKE_K * 2; ctx.strokeText(A.cursor, cx, 0); } ctx.fillText(A.cursor, cx, 0); }
        }
        if (pass === 'fill' && clip.underline && lim > 0) {
          const ul = clip.underline, uw = Math.max(1, (ul.w == null ? 0.04 : ul.w) * px), uy = (ul.gap == null ? 0.57 : ul.gap) * px;
          ctx.fillStyle = ul.color || clip.color || '#ffffff';
          ctx.fillRect(x0, uy - uw / 2, pw[lim], uw);
        }
      } else if (isS) {
        ctx.strokeStyle = sCol;
        ctx.lineWidth = sW;
        if (pass === 'stroke2' && clip.stroke2.blur > 0) ctx.filter = `blur(${clip.stroke2.blur * px}px)`;
        put_('strokeText', line.text, x0, line.s);
      } else {
        let x = x0, rs = line.s;
        if (gp && strokeW) { ctx.strokeStyle = gl.color || '#ffffff'; ctx.lineWidth = strokeW; put_('strokeText', line.text, x0, line.s); }   // 테두리 바깥부터 번지게
        for (const run of fillRuns(line, gp)) {
          ctx.fillStyle = run.color;
          if (clip.bold > 0) { ctx.strokeStyle = run.color; ctx.lineWidth = clip.bold * px * STROKE_K * 2; put_('strokeText', run.text, x, rs); }   // 굵게: 같은 색 얇은 테두리로 획을 두껍게 (CapCut bold_width)
          put_('fillText', run.text, x, rs);
          x += tw_(run.text, rs); rs += run.text.length;
        }
        // 밑줄(clip.underline = { w: 굵기, gap: 줄 가운데에서 선 가운데까지, 둘 다 글자 크기 배수, color? }) — 글자와 같은 그림자(빛 번짐)를 받음
        const ul = clip.underline;
        if (ul && !gp) {
          const uw = Math.max(1, (ul.w == null ? 0.04 : ul.w) * px), uy = (ul.gap == null ? 0.57 : ul.gap) * px;
          ctx.fillStyle = ul.color || clip.color || '#ffffff';
          ctx.fillRect(x0, uy - uw / 2, x - x0, uw);
        }
      }
      ctx.restore();
    });
  });
  ctx.restore();
}

// 배경 흐림 채우기: clip.bgBlur = { amt: 흐림 0~1, dim: 어둡게 0~1 }
// 같은 장면을 화면이 꽉 차게 키워 흐리게 깔고(검은 빈칸 대신), 그 위에 원래 클립을 그림. 클립의 위치·크기와 상관없이 화면 전체.
// 빠르게: 작은 캔버스에 줄여 그린 뒤 흐리고 다시 키움(큰 화면에 바로 blur를 걸면 프레임마다 무거움)
let bgCv = null, bgCv2 = null;
function drawBgBlur(ctx, src, sx, sy, sW, sH, bb, alpha, W, H) {
  if (typeof document === 'undefined') return;
  const amt = bb.amt == null ? 0.5 : bb.amt, dim = bb.dim == null ? 0.15 : bb.dim;
  const k = 8, w = Math.max(2, Math.round(W / k)), h = Math.max(2, Math.round(H / k));
  if (!bgCv) { bgCv = document.createElement('canvas'); bgCv2 = document.createElement('canvas'); }
  for (const c of [bgCv, bgCv2]) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = bgCv.getContext('2d'), g2 = bgCv2.getContext('2d');
  const cov = Math.max(w / sW, h / sH), dw = sW * cov, dh = sH * cov;   // 꽉 채우기(cover)
  g.setTransform(1, 0, 0, 1, 0, 0); g.filter = 'none'; g.globalAlpha = 1; g.globalCompositeOperation = 'copy';
  g.drawImage(src, sx, sy, sW, sH, (w - dw) / 2, (h - dh) / 2, dw, dh);
  const r = amt * Math.min(w, h) * 0.06;   // 흐림 100% = 짧은 변의 6%
  g2.setTransform(1, 0, 0, 1, 0, 0); g2.globalAlpha = 1; g2.globalCompositeOperation = 'copy';
  g2.filter = r > 0.05 ? `blur(${r.toFixed(2)}px)` : 'none';
  // 가장자리가 투명하게 빠지지 않게 조금 크게 그려 흐림
  const pad = Math.ceil(r * 2);
  g2.drawImage(bgCv, -pad, -pad, w + pad * 2, h + pad * 2);
  g2.filter = 'none';
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bgCv2, 0, 0, W, H);
  if (dim > 0) { ctx.fillStyle = `rgba(0,0,0,${Math.min(1, dim)})`; ctx.fillRect(0, 0, W, H); }
  ctx.restore();
}

// ───────── 색 조정 ─────────
// clip.adj = { bright, contrast, exposure, high, shadow, sat, temp, tint (-100~100), hue (-180~180도), sharp, noise (0~100) } — 0 인 값은 안 적음. 없으면 아무 일도 안 함(옛 프로젝트 그대로)
// 그래픽카드(WebGL)로 점마다 계산. 못 쓰는 컴퓨터에서는 같은 식을 adjCpu 로 (느리지만 색은 같음) — 식을 고치면 둘 다 고칠 것
const ADJ = {
  bright: { name: '밝기', g: '빛' }, contrast: { name: '대비', g: '빛' }, exposure: { name: '노출', g: '빛' }, high: { name: '밝은 부분', g: '빛' }, shadow: { name: '어두운 부분', g: '빛' },
  sat: { name: '채도', g: '색' }, temp: { name: '색온도', g: '색' },
  hue: { name: '색조', g: '색', min: -180, max: 180 }, tint: { name: '초록 ↔ 자홍', g: '색' },   // hue = 모든 색을 무지개를 따라 한 바퀴 돌림(±180° = 반대색)
  sharp: { name: '선명도', g: '세부', min: 0 }, noise: { name: '노이즈 제거', g: '세부', min: 0 }, vignette: { name: '비네트', g: '세부' },
  curve0: { name: '가장 어두운 곳', g: '커브' }, curve1: { name: '어두운 쪽', g: '커브' }, curve2: { name: '가운데', g: '커브' }, curve3: { name: '밝은 쪽', g: '커브' }, curve4: { name: '가장 밝은 곳', g: '커브' }
};
// HSL: 색 여섯 갈래마다 색상(±30°)·채도·밝기. 갈래 가운데 색상 = 0°, 60°, … (이웃 갈래와 겹쳐 부드럽게 넘어감)
const HSL_BANDS = [['red', '빨강'], ['yellow', '노랑'], ['green', '초록'], ['cyan', '청록'], ['blue', '파랑'], ['magenta', '자홍']];
for (const [b, nm] of HSL_BANDS) { ADJ[b + 'H'] = { name: '색상', g: 'HSL ' + nm }; ADJ[b + 'S'] = { name: '채도', g: 'HSL ' + nm }; ADJ[b + 'L'] = { name: '밝기', g: 'HSL ' + nm }; }
// LUT: adj.lutFile = .cube 파일 경로, adj.lut = 세기(0~100). 파일은 처음 쓸 때 한 번 읽어 둠
ADJ.lut = { name: '세기', g: 'LUT', min: 0 };
const adjOf = (clip) => { const a = clip.adj; return a && Object.keys(ADJ).some(k => +a[k]) ? a : null; };
// .cube 읽기 → { n, rgb: Uint8Array(가로 n*n · 세로 n, 파랑 조각이 가로로 이어짐) }
function parseCube(text) {
  let n = 0, lo = [0, 0, 0], hi = [1, 1, 1]; const v = [];
  for (const raw of text.split(/\r?\n/)) {
    const ln = raw.trim(); if (!ln || ln[0] === '#') continue;
    const w = ln.split(/\s+/);
    if (w[0] === 'LUT_3D_SIZE') n = +w[1];
    else if (w[0] === 'DOMAIN_MIN') lo = w.slice(1, 4).map(Number);
    else if (w[0] === 'DOMAIN_MAX') hi = w.slice(1, 4).map(Number);
    else if (/^[-+.\d]/.test(w[0]) && w.length >= 3) v.push(+w[0], +w[1], +w[2]);
  }
  if (!(n >= 2 && n <= 129) || v.length < n * n * n * 3) throw new Error('3D LUT(.cube)가 아니에요');
  const rgb = new Uint8Array(n * n * n * 3);
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const i = (r + g * n + b * n * n) * 3, o = (g * n * n + b * n + r) * 3;   // 줄 g, 칸 b*n + r
    for (let k = 0; k < 3; k++) rgb[o + k] = Math.round(Math.max(0, Math.min(1, (v[i + k] - lo[k]) / ((hi[k] - lo[k]) || 1))) * 255);
  }
  return { n, rgb };
}
const lutCache = new Map();   // 경로 → { n, rgb } · null = 못 읽음
function lutOf(file) {
  if (!file) return null;
  if (!lutCache.has(file)) {
    let L = null;
    try { L = parseCube(require('fs').readFileSync(file, 'utf8')); } catch (e) { console.warn('LUT 못 읽음', file, e.message); }
    lutCache.set(file, L);
  }
  return lutCache.get(file);
}
// 커브 다섯 점(0·¼·½·¾·1, 값 ±100 = 출력 ±0.25) → 256칸 표. 다 0 이면 null
const curveMemo = new Map();
function curveTable(a) {
  const ys = [0, 1, 2, 3, 4].map(i => i / 4 + Math.max(-1, Math.min(1, (+a['curve' + i] || 0) / 100)) * 0.25);
  if (ys.every((y, i) => Math.abs(y - i / 4) < 1e-9)) return null;
  const key = ys.join(); if (curveMemo.has(key)) return curveMemo.get(key);
  const P = (i) => ys[Math.max(0, Math.min(4, i))], t = new Uint8Array(256);
  for (let x = 0; x < 256; x++) {
    const f = x / 255 * 4, i = Math.min(3, Math.floor(f)), u = f - i;   // 캣멀-롬 (점 사이를 부드럽게)
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const y = 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
    t[x] = Math.round(Math.max(0, Math.min(1, y)) * 255);
  }
  if (curveMemo.size > 50) curveMemo.clear();
  curveMemo.set(key, t); return t;
}
// 막대 값 → 식에 들어가는 수
function adjParams(a) {
  const v = (k) => Math.max(ADJ[k].min == null ? -1 : ADJ[k].min, Math.min(1, (+a[k] || 0) / 100));
  let r = 1 + 0.2 * v('temp'), g = 1 - 0.15 * v('tint'), b = 1 - 0.2 * v('temp');
  const n = Math.pow(2, v('exposure') * 0.7) / (0.2126 * r + 0.7152 * g + 0.0722 * b);   // 색만 옮기고 밝기는 그대로
  const c = v('contrast'), s = v('sat'), h = v('high'), d = v('shadow');
  const hsl = HSL_BANDS.some(([bd]) => v(bd + 'H') || v(bd + 'S') || v(bd + 'L')) ? { H: HSL_BANDS.map(([bd]) => v(bd + 'H')), S: HSL_BANDS.map(([bd]) => v(bd + 'S')), L: HSL_BANDS.map(([bd]) => v(bd + 'L')) } : null;
  const hue = Math.max(-180, Math.min(180, +a.hue || 0)) / 360;   // 몇 바퀴
  const lut = v('lut') > 0 ? lutOf(a.lutFile) : null;
  return { gain: [r * n, g * n, b * n], gamma: Math.pow(2, -v('bright') * 0.8), con: c > 0 ? 1 + c : 1 + c * 0.7, sat: 1 + s, high: h * (h > 0 ? 0.95 : 1.6), shadow: d * (d > 0 ? 1.6 : 0.95), sharp: v('sharp') * 1.5, noise: v('noise'),
    vign: v('vignette'), hue, hsl: hsl || (hue ? { H: [0, 0, 0, 0, 0, 0], S: [0, 0, 0, 0, 0, 0], L: [0, 0, 0, 0, 0, 0] } : null), curve: curveTable(a), lut, lutAmt: lut ? v('lut') : 0 };
}
const ADJ_FS = `precision highp float;
uniform sampler2D tex, curveTex, lutTex; uniform vec2 px; uniform vec3 gain; uniform float gamma, con, sat, high, shadow, sharp, vign, useHsl, hue, useCurve, lutN, lutAmt;
uniform float hH[6], hS[6], hL[6]; varying vec2 uv;
const vec3 W = vec3(0.2126, 0.7152, 0.0722);
vec3 rgb2hsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), l = (mx + mn) * 0.5, d = mx - mn, h = 0.0, s = 0.0;
  if (d > 1e-5) {
    s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0); else if (mx == c.g) h = (c.b - c.r) / d + 2.0; else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  return vec3(h, s, l);
}
float hue2rgb(float p, float q, float t) { t = fract(t); if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t; if (t < 0.5) return q; if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0; return p; }
vec3 hsl2rgb(vec3 h) {
  if (h.y <= 0.0) return vec3(h.z);
  float q = h.z < 0.5 ? h.z * (1.0 + h.y) : h.z + h.y - h.z * h.y, p = 2.0 * h.z - q;
  return vec3(hue2rgb(p, q, h.x + 1.0 / 3.0), hue2rgb(p, q, h.x), hue2rgb(p, q, h.x - 1.0 / 3.0));
}
vec3 lutAt(vec3 c) {
  float n = lutN, b = c.b * (n - 1.0), b0 = floor(b), b1 = min(b0 + 1.0, n - 1.0), x = c.r * (n - 1.0) + 0.5, y = (c.g * (n - 1.0) + 0.5) / n;
  return mix(texture2D(lutTex, vec2((b0 * n + x) / (n * n), y)).rgb, texture2D(lutTex, vec2((b1 * n + x) / (n * n), y)).rgb, b - b0);
}
void main() {
  vec4 s = texture2D(tex, uv); vec3 c = s.rgb;
  if (sharp > 0.0) {
    vec3 m = (texture2D(tex, uv + vec2(px.x, 0.0)).rgb + texture2D(tex, uv - vec2(px.x, 0.0)).rgb + texture2D(tex, uv + vec2(0.0, px.y)).rgb + texture2D(tex, uv - vec2(0.0, px.y)).rgb) * 0.25;
    c = clamp(c + (c - m) * sharp, 0.0, 1.0);
  }
  c = pow(c * gain, vec3(gamma));
  c = clamp((c - 0.5) * con + 0.5, 0.0, 1.0);
  float l = dot(c, W);
  c *= 1.0 + shadow * (1.0 - l) * (1.0 - l) + high * l * (1.0 - l);
  l = dot(c, W);
  c = clamp(l + (c - l) * sat, 0.0, 1.0);
  if (useHsl > 0.5) {
    vec3 h = rgb2hsl(c);
    if (h.y > 1e-4) {
      float dh = 0.0, ds = 0.0, dl = 0.0;
      for (int i = 0; i < 6; i++) { float w = max(0.0, 1.0 - abs(fract(h.x - float(i) / 6.0 + 0.5) - 0.5) * 6.0); dh += w * hH[i]; ds += w * hS[i]; dl += w * hL[i]; }
      float k = min(1.0, h.y * 2.0);
      c = hsl2rgb(vec3(fract(h.x + dh / 12.0 + hue), clamp(h.y * (1.0 + ds), 0.0, 1.0), clamp(h.z + dl * 0.3 * k, 0.0, 1.0)));
    }
  }
  if (useCurve > 0.5) c = vec3(texture2D(curveTex, vec2((c.r * 255.0 + 0.5) / 256.0, 0.5)).r, texture2D(curveTex, vec2((c.g * 255.0 + 0.5) / 256.0, 0.5)).r, texture2D(curveTex, vec2((c.b * 255.0 + 0.5) / 256.0, 0.5)).r);
  if (lutAmt > 0.0) c = mix(c, lutAt(c), lutAmt);
  if (vign != 0.0) { float w = smoothstep(0.35, 1.0, length(uv - 0.5) * 1.41421356) * abs(vign) * 0.85; c = vign > 0.0 ? c * (1.0 - w) : mix(c, vec3(1.0), w); }
  gl_FragColor = vec4(c * s.a, s.a);
}`;
// 노이즈 제거: 색 조정·선명도보다 먼저. 그 프레임 하나만 봄(되감기·내보내기에서도 결과가 같음)
//  1) 길잡이 그림 = 살짝 흐린 밝기 · 가로/세로 기울기 · 흐린 색(빨강−파랑)   2) 둘레 9×9 점 중 길잡이가 비슷한 점끼리만 평균 → 얼굴 윤곽·눈·입은 남고 자글거림만 줄어듦
//  st = 원본 1080p 의 1px 이 지금 그림에서 몇 px 인지
const NR_R = 4, NR_SP = 3.2;
const nrK = (n) => { const s = 0.03 * Math.pow(n, 1.3); return 1 / (2 * s * s); };   // 막대(0~1) → 얼마나 다른 점까지 섞을지
const NR_GUIDE_FS = `precision highp float;
uniform sampler2D tex; uniform vec2 st; varying vec2 uv;
vec3 f(float x, float y) { return texture2D(tex, uv + vec2(x, y) * st).rgb; }
float Y(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec3 a = f(-1.0, -1.0), b = f(0.0, -1.0), c = f(1.0, -1.0), d = f(-1.0, 0.0), e = f(0.0, 0.0), g = f(1.0, 0.0), h = f(-1.0, 1.0), i = f(0.0, 1.0), j = f(1.0, 1.0);
  vec3 m = (a + c + h + j + 2.0 * (b + d + g + i) + 4.0 * e) / 16.0;
  float l = Y(a), r = Y(c), p = Y(h), q = Y(j);
  gl_FragColor = vec4(Y(m), 0.5 + (r + 2.0 * Y(g) + q - l - 2.0 * Y(d) - p) / 8.0, 0.5 + (p + 2.0 * Y(i) + q - l - 2.0 * Y(b) - r) / 8.0, 0.5 + (m.r - m.b) * 0.5);
}`;
const NR_FS = `precision highp float;
uniform sampler2D tex, guide; uniform vec2 st; uniform float k; varying vec2 uv;
void main() {
  vec4 s = texture2D(tex, uv), g = texture2D(guide, uv); vec3 sum = vec3(0.0); float ws = 0.0;
  for (int y = -${NR_R}; y <= ${NR_R}; y++) for (int x = -${NR_R}; x <= ${NR_R}; x++) {
    vec2 o = vec2(float(x), float(y)), p = uv + o * st; vec4 d = texture2D(guide, p) - g;
    float w = exp(-dot(d * d, vec4(1.0, 2.0, 2.0, 1.0)) * k - dot(o, o) / ${(2 * NR_SP * NR_SP).toFixed(3)});
    sum += texture2D(tex, p).rgb * w; ws += w;
  }
  gl_FragColor = vec4(sum / ws, s.a);
}`;
let adjGl = null;   // { cv, gl, main, tex, nr } · false = 못 씀
function adjInit() {
  const cv = document.createElement('canvas'), gl = cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
  if (!gl) return false;
  const sh = (type, code) => { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = (flip, fs, names) => {   // flip: 화면으로 낼 때만 위아래를 뒤집음
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `attribute vec2 a; varying vec2 uv; void main() { uv = ${flip ? 'vec2(a.x, 1.0 - a.y)' : 'a'}; gl_Position = vec4(a * 2.0 - 1.0, 0.0, 1.0); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; for (const k of names) u[k] = gl.getUniformLocation(p, k);
    return { p, u };
  };
  const main = prog(true, ADJ_FS, ['px', 'gain', 'gamma', 'con', 'sat', 'high', 'shadow', 'sharp', 'vign', 'useHsl', 'hue', 'useCurve', 'lutN', 'lutAmt', 'hH', 'hS', 'hL', 'tex', 'curveTex', 'lutTex']);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const newTex = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const tex = [0, 1, 2].map(i => { gl.activeTexture(gl.TEXTURE0 + i); return newTex(); })[0];   // 칸 0 = 영상, 1 = 커브 표, 2 = LUT (노이즈 제거 길잡이는 3)
  gl.activeTexture(gl.TEXTURE0); gl.useProgram(main.p);
  gl.uniform1i(main.u.tex, 0); gl.uniform1i(main.u.curveTex, 1); gl.uniform1i(main.u.lutTex, 2);
  return { cv, gl, prog, main, newTex, tex, nr: null, curve: null, lut: null, max: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
}
// 점 하나 (CPU 쪽 — 셰이더와 같은 식). c = [r,g,b] 0~1 을 고쳐 씀
function hsl2(c) {
  const mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]), l = (mx + mn) / 2, d = mx - mn; let h = 0, s = 0;
  if (d > 1e-5) { s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = (mx === c[0] ? (c[1] - c[2]) / d + (c[1] < c[2] ? 6 : 0) : mx === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4) / 6; }
  return [h, s, l];
}
const fract = (x) => x - Math.floor(x);
function h2r(p, q, t) { t = fract(t); return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; }
function hslTail(c, P, ux, uy) {
  const cl = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
  if (P.hsl) {
    const h = hsl2(c);
    if (h[1] > 1e-4) {
      let dh = 0, ds = 0, dl = 0;
      for (let i = 0; i < 6; i++) { const w = Math.max(0, 1 - Math.abs(fract(h[0] - i / 6 + 0.5) - 0.5) * 6); dh += w * P.hsl.H[i]; ds += w * P.hsl.S[i]; dl += w * P.hsl.L[i]; }
      const k = Math.min(1, h[1] * 2), H = fract(h[0] + dh / 12 + P.hue), S = cl(h[1] * (1 + ds)), L = cl(h[2] + dl * 0.3 * k);
      if (S <= 0) c[0] = c[1] = c[2] = L;
      else { const q = L < 0.5 ? L * (1 + S) : L + S - L * S, p = 2 * L - q; c[0] = h2r(p, q, H + 1 / 3); c[1] = h2r(p, q, H); c[2] = h2r(p, q, H - 1 / 3); }
    }
  }
  if (P.curve) for (let k = 0; k < 3; k++) { const f = c[k] * 255, i = Math.min(254, Math.floor(f)); c[k] = (P.curve[i] + (P.curve[i + 1] - P.curve[i]) * (f - i)) / 255; }
  if (P.lut) {
    const L = P.lut, n = L.n, at = (r, g, b, k) => L.rgb[(g * n * n + b * n + r) * 3 + k] / 255;
    const f = c.map(v => cl(v) * (n - 1)), i0 = f.map(v => Math.min(n - 2, Math.floor(v))), u = f.map((v, j) => v - i0[j]), o = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) s += at(i0[0] + dx, i0[1] + dy, i0[2] + dz, k) * (dx ? u[0] : 1 - u[0]) * (dy ? u[1] : 1 - u[1]) * (dz ? u[2] : 1 - u[2]);
      o[k] = s;
    }
    for (let k = 0; k < 3; k++) c[k] += (o[k] - c[k]) * P.lutAmt;
  }
  if (P.vign) {
    const d = Math.hypot(ux - 0.5, uy - 0.5) * Math.SQRT2, e = cl((d - 0.35) / 0.65), w = e * e * (3 - 2 * e) * Math.abs(P.vign) * 0.85;
    for (let k = 0; k < 3; k++) c[k] = P.vign > 0 ? c[k] * (1 - w) : c[k] + (1 - c[k]) * w;
  }
}
// 노이즈 제거 준비: 처음 쓸 때 한 번. 중간 그림은 되도록 소수(half float)로 — 8비트로 깎았다가 어두운 곳을 밝히면 띠가 짐
function nrInit(G) {
  const { gl } = G, hf = gl.getExtension('OES_texture_half_float'), ok = hf && gl.getExtension('OES_texture_half_float_linear') && gl.getExtension('EXT_color_buffer_half_float');
  const mk = () => ({ t: G.newTex(), f: gl.createFramebuffer() });
  return { guide: G.prog(false, NR_GUIDE_FS, ['tex', 'st']), clean: G.prog(false, NR_FS, ['tex', 'guide', 'st', 'k']), a: mk(), b: mk(), type: ok ? hf.HALF_FLOAT_OES : gl.UNSIGNED_BYTE, w: 0, h: 0 };
}
// G.tex(원본) → 노이즈를 지운 텍스처
function nrRun(G, w, h, n, st) {
  const { gl } = G, N = G.nr || (G.nr = nrInit(G));
  if (N.w !== w || N.h !== h) {
    const size = () => { for (const o of [N.a, N.b]) { gl.bindTexture(gl.TEXTURE_2D, o.t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, N.type, null); gl.bindFramebuffer(gl.FRAMEBUFFER, o.f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, o.t, 0); } return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE; };
    if (!size() && N.type !== gl.UNSIGNED_BYTE) { N.type = gl.UNSIGNED_BYTE; size(); }
    N.w = w; N.h = h;
  }
  const pass = (P, out, tex, guide) => {
    gl.useProgram(P.p); gl.bindFramebuffer(gl.FRAMEBUFFER, out.f);
    if (guide) { gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, guide); gl.uniform1i(P.u.guide, 3); gl.activeTexture(gl.TEXTURE0); gl.uniform1f(P.u.k, nrK(n)); }
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(P.u.tex, 0); gl.uniform2f(P.u.st, st / w, st / h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  gl.viewport(0, 0, w, h);
  pass(N.guide, N.a, G.tex); pass(N.clean, N.b, G.tex, N.a.t);
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);   // 다음에 이 그림에 다시 그릴 때 읽는 중으로 안 걸리게
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return N.b.t;
}
// 같은 식을 CPU 로 (그래픽카드를 못 쓸 때) — d: RGBA 8비트 → Float32 RGB(0~1)
function nrCpu(d, w, h, n, st) {
  const N = w * h, k = nrK(n), gd = new Float32Array(N * 4), out = new Float32Array(N * 3), s = Math.max(1, Math.round(st)), X = (x) => x < 0 ? 0 : x >= w ? w - 1 : x, Yc = (y) => y < 0 ? 0 : y >= h ? h - 1 : y;
  const L = new Float32Array(N), C = new Float32Array(N);
  for (let i = 0; i < N; i++) { const r = d[i * 4] / 255, g = d[i * 4 + 1] / 255, b = d[i * 4 + 2] / 255; L[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b; C[i] = r - b; }
  for (let y = 0, i = 0; y < h; y++) { const a = Yc(y - s) * w, b = y * w, c = Yc(y + s) * w; for (let x = 0; x < w; x++, i++) {
    const l = X(x - s), r = X(x + s), m = (T) => (T[a + l] + T[a + r] + T[c + l] + T[c + r] + 2 * (T[a + x] + T[b + l] + T[b + r] + T[c + x]) + 4 * T[b + x]) / 16;
    gd[i * 4] = m(L); gd[i * 4 + 1] = (L[a + r] + 2 * L[b + r] + L[c + r] - L[a + l] - 2 * L[b + l] - L[c + l]) / 8; gd[i * 4 + 2] = (L[c + l] + 2 * L[c + x] + L[c + r] - L[a + l] - 2 * L[a + x] - L[a + r]) / 8; gd[i * 4 + 3] = m(C) * 0.5;
  } }
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    let R = 0, G = 0, B = 0, W = 0; const g0 = gd[i * 4], g1 = gd[i * 4 + 1], g2 = gd[i * 4 + 2], g3 = gd[i * 4 + 3];
    for (let v = -NR_R; v <= NR_R; v++) { const row = Yc(y + v * s) * w; for (let u = -NR_R; u <= NR_R; u++) {
      const j = (row + X(x + u * s)) * 4, p = gd[j] - g0, q = gd[j + 1] - g1, r = gd[j + 2] - g2, t = gd[j + 3] - g3;
      const z = Math.exp(-(p * p + 2 * q * q + 2 * r * r + t * t) * k - (u * u + v * v) / (2 * NR_SP * NR_SP));
      R += d[j] * z; G += d[j + 1] * z; B += d[j + 2] * z; W += z * 255;
    } }
    out[i * 3] = R / W; out[i * 3 + 1] = G / W; out[i * 3 + 2] = B / W;
  }
  return out;
}
let adjCv = null;
function adjCpu(src, w, h, P, px, ns = 1) {
  const cv = adjCv || (adjCv = document.createElement('canvas')); cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h);
  const im = g.getImageData(0, 0, w, h), d = im.data, nr = P.noise > 0 ? nrCpu(d, w, h, P.noise, ns) : null, s = P.sharp > 0 ? (nr || Float32Array.from({ length: w * h * 3 }, (_, i) => d[(i / 3 | 0) * 4 + i % 3] / 255)) : null, c = [0, 0, 0], st = Math.max(1, Math.round(px)), cl = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
  const tail = P.hsl || P.curve || P.lut || P.vign;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    if (!d[i + 3]) continue;
    for (let k = 0; k < 3; k++) {
      let v = nr ? nr[(i >> 2) * 3 + k] : d[i + k] / 255;
      if (s) { const at = (X, Y) => s[(Math.max(0, Math.min(h - 1, Y)) * w + Math.max(0, Math.min(w - 1, X))) * 3 + k]; v = cl(v + (v - (at(x + st, y) + at(x - st, y) + at(x, y + st) + at(x, y - st)) / 4) * P.sharp); }
      c[k] = cl((Math.pow(v * P.gain[k], P.gamma) - 0.5) * P.con + 0.5);
    }
    const lum = () => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    let l = lum(); const m = 1 + P.shadow * (1 - l) * (1 - l) + P.high * l * (1 - l);
    c[0] *= m; c[1] *= m; c[2] *= m; l = lum();
    for (let k = 0; k < 3; k++) c[k] = cl(l + (c[k] - l) * P.sat);
    if (tail) hslTail(c, P, (x + 0.5) / w, (y + 0.5) / h);
    for (let k = 0; k < 3; k++) d[i + k] = cl(c[k]) * 255;
  }
  g.putImageData(im, 0, 0); return cv;
}
// 조정한 그림 (원본과 같은 픽셀 수). 다음에 부르면 덮어쓰므로 바로 그려야 함. px = 선명도가 비교할 이웃까지의 거리(원본 픽셀), st = 노이즈 제거가 볼 이웃 간격
function adjusted(src, w, h, a, px, st = 1) {
  const P = adjParams(a);
  if (adjGl && adjGl.gl.isContextLost()) adjGl = null;   // 그래픽 드라이버가 다시 켜진 뒤
  if (adjGl === null) { try { adjGl = adjInit(); } catch (e) { adjGl = false; console.warn('색 조정: 그래픽카드를 못 써서 CPU로 계산해요', e); } }
  if (!adjGl || w > adjGl.max || h > adjGl.max || (P.lut && P.lut.n * P.lut.n > adjGl.max)) return adjCpu(src, w, h, P, px, st);
  const G = adjGl, { cv, gl, main: { p, u } } = G;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  if (P.curve && G.curve !== P.curve) { gl.activeTexture(gl.TEXTURE1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 256, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, P.curve); G.curve = P.curve; }
  if (P.lut && G.lut !== P.lut) { gl.activeTexture(gl.TEXTURE2); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, P.lut.n * P.lut.n, P.lut.n, 0, gl.RGB, gl.UNSIGNED_BYTE, P.lut.rgb); G.lut = P.lut; }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  const from = P.noise > 0 ? nrRun(G, w, h, P.noise, st) : G.tex;
  gl.viewport(0, 0, w, h); gl.useProgram(p); gl.bindTexture(gl.TEXTURE_2D, from);
  gl.uniform2f(u.px, px / w, px / h); gl.uniform3fv(u.gain, P.gain);
  for (const k of ['gamma', 'con', 'sat', 'high', 'shadow', 'sharp', 'vign', 'lutAmt']) gl.uniform1f(u[k], P[k]);
  gl.uniform1f(u.useHsl, P.hsl ? 1 : 0); gl.uniform1f(u.hue, P.hue); gl.uniform1f(u.useCurve, P.curve ? 1 : 0); gl.uniform1f(u.lutN, P.lut ? P.lut.n : 2);
  if (P.hsl) { gl.uniform1fv(u.hH, P.hsl.H); gl.uniform1fv(u.hS, P.hsl.S); gl.uniform1fv(u.hL, P.hsl.L); }
  gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return gl.isContextLost() ? adjCpu(src, w, h, P, px, st) : cv;
}
// ── 도형: type 'image' 클립에 mediaId 대신 shape 가 있음 → 사진이 들어가는 일(자리·키프레임·마스크·전환)은 그대로 되고 그림만 여기서 그림
// shape = { kind: 'rect'|'circle'|'star', w, h (화면 가로에 대한 비율), fill, noFill, line (테두리 두께, 화면 가로 비율 · 안쪽으로), lineColor, round 0~1, points (별 꼭짓점 수), inner (별 안쪽 깊이 0~1) }
// shape.kind 'sticker' = 움직이는 손그림 { key, w, h, speed?, t0?, color?, color2? } — 그림은 assets/stickers, 움직임은 stickers.js
const ST = typeof require === 'function' ? require('./stickers.js') : { STICKERS: {}, ready: () => false, stickerCanvas: () => null };   // 폰 앱(브라우저)에는 render.js 만 있어서 그 그림만 안 보임
const SHAPES = { rect: '네모', circle: '동그라미', star: '별' };
const SHAPE_DEF = { kind: 'rect', w: 0.4, h: 0.4, fill: '#ffffff', line: 0, lineColor: '#000000', round: 0, points: 5, inner: 0.4 };
const shapeSize = (sh, W) => ({ w: Math.max(1, (sh.w ?? SHAPE_DEF.w) * W), h: Math.max(1, (sh.h ?? SHAPE_DEF.h) * W) });   // 100% 일 때 화면 px
// 원본 1px 이 화면에서 몇 px 인지(배율 100%) — 영상·사진은 화면에 맞추고, 도형은 적힌 크기 그대로
const fitOf = (clip, sw, sh, W, H) => clip.shape ? 1 : Math.min(W / sw, H / sh);
function shapePath(g, sh, w, h) {   // 원점 = 왼쪽 위
  const k = Math.max(0, Math.min(1, +sh.round || 0));
  g.beginPath();
  if (sh.kind === 'circle') g.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (sh.kind === 'star') {
    const n = Math.max(3, Math.min(30, Math.round(sh.points || SHAPE_DEF.points))), q = Math.max(0.05, Math.min(1, sh.inner ?? SHAPE_DEF.inner)), P = [];
    for (let i = 0; i < n * 2; i++) { const r = i % 2 ? q : 1, a = -Math.PI / 2 + i * Math.PI / n; P.push([Math.cos(a) * r, Math.sin(a) * r]); }
    const xs = P.map(p => p[0]), ys = P.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), s = 1 / Math.max(x1 - x0, y1 - y0);   // 비율은 그대로 두고 상자에 꽉 차게
    roundPoly(g, P.map(([x, y]) => [w * (0.5 + (x - (x0 + x1) / 2) * s), h * (0.5 + (y - (y0 + y1) / 2) * s)]), k, [0.75, 0.35]);
  } else g.roundRect(0, 0, w, h, Math.min(w, h) / 2 * k);
}
const shapeCache = new Map();
// 도형 그림판 (pw×ph = 실제로 보일 px, pW = 화면 가로가 몇 px 로 보이는지 — 테두리 두께용). 같은 값이면 다시 안 그림
function shapeCanvas(sh, pw, ph, pW) {
  const f = Math.min(1, 4096 / Math.max(pw, ph)), w = Math.max(1, Math.round(pw * f)), h = Math.max(1, Math.round(ph * f)), lw = Math.max(0, (+sh.line || 0) * pW * f);
  const key = JSON.stringify(sh) + w + 'x' + h;
  let cv = shapeCache.get(key); if (cv) { shapeCache.delete(key); shapeCache.set(key, cv); return cv; }
  cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  shapePath(g, sh, w, h);
  if (lw < 0.05) { if (!sh.noFill) { g.fillStyle = sh.fill || SHAPE_DEF.fill; g.fill(); } }
  else {   // 테두리는 안쪽으로 — 도형 크기가 안 변함. 테두리 색으로 다 칠하고, 테두리만큼 안으로 줄인 속을 따로 얹음(가장자리에 속 색이 안 비침)
    g.fillStyle = sh.lineColor || SHAPE_DEF.lineColor; g.fill();
    const iv = document.createElement('canvas'); iv.width = w; iv.height = h;
    const q = iv.getContext('2d'); shapePath(q, sh, w, h); q.fillStyle = sh.noFill ? '#000' : sh.fill || SHAPE_DEF.fill; q.fill();
    q.globalCompositeOperation = 'destination-out'; q.lineWidth = lw * 2; q.lineJoin = 'miter'; q.miterLimit = 40; q.stroke();
    g.globalCompositeOperation = sh.noFill ? 'destination-out' : 'source-atop'; g.drawImage(iv, 0, 0);
  }
  shapeCache.set(key, cv); while (shapeCache.size > 24) shapeCache.delete(shapeCache.keys().next().value);
  return cv;
}
// 영상/이미지 그리기. src 는 drawImage 가능한 것, sw/sh 는 원본 크기
// 화면 자르기: clip.crop = { l, r, t, b } (원본 가로·세로에 대한 비율 0~0.9)
function cropOf(clip) { const c = clip.crop; if (!c) return null; const l = c.l || 0, r = c.r || 0, t = c.t || 0, b = c.b || 0; return (l || r || t || b) ? { l, r, t, b } : null; }
function drawVisual(ctx, src, sw, sh, clip, tf, W, H, sub) {
  let stk = null;
  if (clip.shape) { const M = ctx.getTransform(), q = Math.abs(tf.scale) * (Math.hypot(M.a, M.b) || 1);
    if (clip.shape.kind === 'sticker') { if (clip.fxs && clip.fxs.length && clipFxOn(clip)) src = ST.ready() ? {} : null; else { stk = ST.stickerCanvas(clip.shape, sw * q, sh * q, tf.st || 0); src = stk && stk.cv; } }
    else src = shapeCanvas(clip.shape, sw * q, sh * q, W * q); }
  if (!src || !sw || !sh) return;
  if (clip.fxs && clip.fxs.length && typeof document !== 'undefined' && clipFxOn(clip)) { drawVisualFx(ctx, src, sw, sh, clip, tf, W, H, sub); return; }
  const cr = cropOf(clip), W0 = sw, H0 = sh;   // 원본 전체 크기
  const nw = src.videoWidth || src.naturalWidth || src.width || sw, nh = src.videoHeight || src.naturalHeight || src.height || sh;   // 실제 픽셀
  let sx = 0, sy = 0, sW = nw, sH = nh;
  if (cr) { sx = nw * cr.l; sy = nh * cr.t; sW = Math.max(1, nw * (1 - cr.l - cr.r)); sH = Math.max(1, nh * (1 - cr.t - cr.b)); sw = sw * (1 - cr.l - cr.r); sh = sh * (1 - cr.t - cr.b); }
  // sub = 내보내기에서 원본 일부만 받아 왔을 때 그 부분(원본 px) → 전체 그림 자리 중 그 칸에만 그림
  const blit = stk ? (g, x, y, w, h) => {   // 움직이는 그림은 상자 밖으로도 튀어나감 (자르기를 했으면 남긴 칸 안에서만)
      const c = cr || { l: 0, t: 0, r: 0, b: 0 }, fw = w / (1 - c.l - c.r), fh = h / (1 - c.t - c.b), X = x - c.l * fw, Y = y - c.t * fh;
      g.save(); if (cr) { g.beginPath(); g.rect(x, y, w, h); g.clip(); }
      g.drawImage(stk.cv, X + stk.x * fw, Y + stk.y * fh, stk.w * fw, stk.h * fh); g.restore();
    } : sub && !cr
    ? (g, x, y, w, h) => g.drawImage(src, 0, 0, nw, nh, x + sub.x / sw * w, y + sub.y / sh * h, sub.w / sw * w, sub.h / sh * h)
    : (g, x, y, w, h) => g.drawImage(src, sx, sy, sW, sH, x, y, w, h);
  const fit = fitOf(clip, sw, sh, W, H);
  const s = fit * tf.scale, dw = sw * s, dh = sh * s;
  const adj = adjOf(clip);
  if (adj) src = adjusted(src, nw, nh, adj, Math.max(1, (sub && !cr ? nw / (sub.w / sw) : sW) / dw), Math.max(1, nw / (sub ? sub.w : clip.shape ? nw : W0) * Math.min(W0, H0) / 1080));   // 선명도 폭 = 화면 1px (가로 1080 기준) — 원본 크기·미리보기 배율이 달라도 비슷하게   // 배경 흐림도 조정한 색으로
  if (clip.bgBlur && !sub) drawBgBlur(ctx, src, sx, sy, sW, sH, clip.bgBlur, tf.opacity, W, H);
  const [cx, cy] = clipCenter(W, H, tf);
  ctx.save();
  ctx.globalAlpha *= tf.opacity;
  if (clip.blur > 0) ctx.filter = `blur(${clip.blur * W * 0.02}px)`;   // 흐리게
  ctx.translate(cx, cy);
  if (tf.rot) ctx.rotate(tf.rot * Math.PI / 180);
  if (clip.flipX) ctx.scale(-1, 1);
  if (tf.masks && tf.masks.length) drawMasked(ctx, blit, dw, dh, tf.masks);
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
// 마스크 경로 — g 의 원점은 마스크 가운데, 이미 회전됨 (px, y 아래 +)
function maskPathOnly(g, m, dw, dh) {
  const w = Math.abs((m.w ?? 0.5) * dw), h = Math.abs((m.h ?? 0.5) * dh), L = (Math.abs(dw) + Math.abs(dh)) * 2;
  switch (m.type) {
    case 'split': g.rect(-L, 0, 2 * L, L); break;                           // 선 아래쪽이 보임
    case 'film': g.rect(-L, -h / 2, 2 * L, h); break;                        // 가로 띠
    case 'circle': g.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'rect': g.roundRect(-w / 2, -h / 2, w, h, Math.min(w, h) / 2 * clamp01(m.round || 0)); break;
    case 'star': {
      const P = []; for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.4 : 1, an = -Math.PI / 2 + i * Math.PI / 5; P.push([Math.cos(an) * r * w / 2, (Math.sin(an) * r + 0.1) * h / 2]); }
      roundPoly(g, P, clamp01(m.round || 0), [0.75, 0.35]); break;   // 100% 여도 별 모양이 남게: 뾰족한 끝은 75%, 안쪽 오목한 곳은 35%까지만
    }
    case 'heart': {
      const X = (v) => v * w / 2, Y = (v) => v * h / 2;
      g.moveTo(X(0), Y(0.95));
      g.bezierCurveTo(X(-0.55), Y(0.55), X(-1.05), Y(0.05), X(-1), Y(-0.4));
      g.bezierCurveTo(X(-0.95), Y(-0.95), X(-0.25), Y(-1.1), X(0), Y(-0.55));
      g.bezierCurveTo(X(0.25), Y(-1.1), X(0.95), Y(-0.95), X(1), Y(-0.4));
      g.bezierCurveTo(X(1.05), Y(0.05), X(0.55), Y(0.55), X(0), Y(0.95));
      g.closePath(); break;
    }
    default: g.rect(-w / 2, -h / 2, w, h);
  }
}
// 마스크 모양을 흰색으로 채움 — g 의 원점은 클립 상자 가운데
function maskShape(g, m, dw, dh) {
  g.translate((m.x || 0) * dw / 2, -(m.y || 0) * dh / 2); g.rotate((m.rot || 0) * Math.PI / 180);
  if (m.type === 'text') {
    const w = Math.abs((m.w ?? 0.5) * dw), h = Math.abs((m.h ?? 0.5) * dh);
    const txt = String(m.text || '텍스트').split('\n'), fam = m.font || '"Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
    g.font = `900 100px ${fam}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const tw = Math.max(1, ...txt.map(x => g.measureText(x).width)), th = 115 * txt.length;
    g.scale(w / tw, h / th);
    txt.forEach((x, i) => g.fillText(x, 0, (i - (txt.length - 1) / 2) * 115));
    return;
  }
  g.beginPath(); maskPathOnly(g, m, dw, dh); g.fill();
}
// 클립 상자 가운데 기준 (x, y)px 자리가 마스크로 가려졌나 — 흐린 가장자리는 가운데 선 기준 (2026-12-30 사용자: 잘린 빈 곳은 뒤 클립을 잡게)
let maskHitG = null;
function maskHides(masks, dw, dh, x, y) {
  if (!masks || !masks.length) return false;
  const g = maskHitG || (maskHitG = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true }));
  return !masks.some(m => {
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, 1, 1); g.translate(0.5 - x, 0.5 - y); g.fillStyle = '#fff'; maskShape(g, m, dw, dh);
    return (g.getImageData(0, 0, 1, 1).data[3] > 127) !== !!m.invert;
  });
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
// 꼭짓점을 둥글게 한 다각형 (k 0~1: 1 = 꼭짓점마다 옆 변 절반까지 닿는 가장 큰 둥글기)
function roundPoly(g, P, k0, ks) {   // ks = 꼭짓점 번갈아 곱할 값 (없으면 1)
  const kOf = (i) => k0 * (ks ? ks[i % ks.length] : 1), k = k0;
  const n = P.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (k < 0.001) { P.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); return; }
  const s0 = mid(P[n - 1], P[0]); g.moveTo(s0[0], s0[1]);
  for (let i = 0; i < n; i++) {
    const p = P[i], a = P[(i + n - 1) % n], b = P[(i + 1) % n];
    const ax = a[0] - p[0], ay = a[1] - p[1], bx = b[0] - p[0], by = b[1] - p[1], la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const th = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb || 1))));   // 꼭짓점 안쪽 각
    const r = kOf(i) * Math.min(la, lb) / 2 * Math.tan(th / 2);   // 닿는 점이 변 가운데를 넘지 않는 반지름
    g.arcTo(p[0], p[1], b[0], b[1], Math.max(0, r));
  }
  g.closePath();
}
const maskPool = [];
const poolCv = (i, w, h) => { const cv = maskPool[i] || (maskPool[i] = document.createElement('canvas')); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } const g = cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, w, h); return [cv, g]; };
function drawMasked(ctx, blit, dw, dh, masks) {
  const m0 = masks[0];
  if (masks.length === 1 && !m0.invert && (m0.feather || 0) < 0.002 && m0.type !== 'text') {   // 빠른 길: 그 모양으로 자르기만
    ctx.save();
    const tx = (m0.x || 0) * dw / 2, ty = -(m0.y || 0) * dh / 2, a = (m0.rot || 0) * Math.PI / 180;
    ctx.translate(tx, ty); ctx.rotate(a); ctx.beginPath(); maskPathOnly(ctx, m0, dw, dh); ctx.rotate(-a); ctx.translate(-tx, -ty);
    ctx.clip(); blit(ctx, -dw / 2, -dh / 2, dw, dh); ctx.restore();
    return;
  }
  const tm = ctx.getTransform(), k = Math.hypot(tm.a, tm.b) || 1;
  const cw = Math.max(2, Math.ceil(Math.abs(dw) * k)), ch = Math.max(2, Math.ceil(Math.abs(dh) * k));
  const [cv, c2] = poolCv(0, cw, ch);
  blit(c2, 0, 0, cw, ch);
  const [mc, mg] = poolCv(1, cw, ch);
  const blurK = Math.min(Math.abs(dw), Math.abs(dh)) * 0.2 * k;
  for (const m of masks) {                       // 여러 개면 보이는 곳을 합침
    const f = m.feather || 0, br = f > 0.002 ? f * blurK : 0, pad = Math.ceil(br * 3);   // 흐림이 캔버스 가장자리에서 옅어지지 않게 둘레를 넉넉히
    const [tc, tg] = poolCv(2, cw + 2 * pad, ch + 2 * pad);
    if (m.invert) { tg.fillStyle = '#fff'; tg.fillRect(0, 0, cw + 2 * pad, ch + 2 * pad); tg.globalCompositeOperation = 'destination-out'; }
    tg.setTransform(k, 0, 0, k, cw / 2 + pad, ch / 2 + pad);
    if (br) tg.filter = `blur(${br.toFixed(2)}px)`;
    tg.fillStyle = '#fff'; maskShape(tg, m, dw, dh);
    tg.setTransform(1, 0, 0, 1, 0, 0); tg.filter = 'none'; tg.globalCompositeOperation = 'source-over';
    mg.drawImage(tc, -pad, -pad);
  }
  c2.globalCompositeOperation = 'destination-in'; c2.drawImage(mc, 0, 0); c2.globalCompositeOperation = 'source-over';
  ctx.drawImage(cv, -dw / 2, -dh / 2, dw, dh);
}

// 한 프레임 합성.
// getSource(clip) → { src, w, h } 또는 null
// ── 효과 클립: 놓인 줄보다 아래 줄들(이미 그린 그림)에만 걸림 ──
// 새 효과는 여기 아래에 registerEffect(builtin: true)로 넣음(모두가 씀). 「내 전용」만 userData/my-effects.js 개인 파일 (그 컴퓨터에 없는 효과의 클립은 아무것도 안 그림)
// spec = { name, dur, def: {값: 기본}, draw(ctx, clip, lt), ui: [{ title, props: [{ key, label, min, max, step?, unit?, pct?, int?, dec? }] }], note? }
const EFFECTS = {};
function registerEffect(key, spec) { EFFECTS[key] = spec; }
// 효과 값 키프레임 (2026-12-23 사용자): 효과 줄 클립은 kfs['e:<값>'], 영상에 건 효과는 그 클립 kfs['f:<효과id>:<값>'] — [{t, v}]
// 그리는 동안 fxLt(클립 시작 기준 초)를 두고 effVal 이 그 시각 값을 읽음
let fxLt = null;
function effValAt(clip, k, lt) {
  const list = clip.kfs && clip.kfs[(clip.kfPre || 'e:') + k];
  if (list && list.length && lt != null) { const r = kfInterp(list, lt, ['v']); if (r) return r.v; }
  const e = clip.eff || {}, d = (EFFECTS[clip.fx] || {}).def || {}; return e[k] != null ? +e[k] : d[k];
}
const effVal = (clip, k) => effValAt(clip, k, fxLt);
const fxPool = [];
const fxCv = (i, w, h) => { const cv = fxPool[i] || (fxPool[i] = document.createElement('canvas')); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } const g = cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, w, h); return [cv, g]; };
// 정해진 씨앗의 난수 — 같은 클립·같은 프레임이면 늘 같은 값 (미리보기 = 내보내기)
function seeded(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const strHash = (str) => { let x = 2166136261; for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; };
// 아래 줄 그림이 실제로 있는 사각형 (위아래 검은 칸 빼고) — 작게 줄여 읽음
let fxRange = null;   // 효과 범위 칸(캔버스 픽셀) — 효과가 그림 자리를 찾을 때 이 칸을 씀
function pictureRect(src, w, h) {
  if (fxRange) return { ...fxRange };
  const sw = 108, sh = 192, [c, g] = fxCv(4, sw, sh);
  g.drawImage(src, 0, 0, sw, sh);
  let d; try { d = g.getImageData(0, 0, sw, sh).data; } catch { return { x: 0, y: 0, w, h }; }
  let x0 = sw, x1 = -1, y0 = sh, y1 = -1;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const i = (y * sw + x) * 4; if (d[i + 3] > 20 && Math.max(d[i], d[i + 1], d[i + 2]) > 14) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (x1 < 0 || (x1 - x0) < sw * 0.2 || (y1 - y0) < sh * 0.1) return { x: 0, y: 0, w, h };
  const kx = w / sw, ky = h / sh;
  return { x: Math.floor(x0 * kx), y: Math.floor(y0 * ky), w: Math.ceil((x1 - x0 + 1) * kx), h: Math.ceil((y1 - y0 + 1) * ky) };
}
const FX = { fxCv, effVal, seeded, strHash, pictureRect };
// ── 기본 효과(저장소에 들어 있음, 2026-12-20): 모자이크·흐림 — 정한 칸(range) 안만 가림. 칸은 키프레임(range)으로 움직일 수 있음
// 칸(캔버스 픽셀) = fxRange, 화면 전체면 캔버스 전체. 블록·흐림 크기는 1080 폭 기준 px → 지금 캔버스 배율로
function fxArea(ctx) { const cv = ctx.canvas; return fxRange ? { ...fxRange } : { x: 0, y: 0, w: cv.width, h: cv.height }; }
function drawMosaic(ctx, clip) {
  const A = fxArea(ctx), k = ctx.getTransform().a || 1, b = Math.max(2, effVal(clip, 'block') * k);
  const sw = Math.max(1, Math.round(A.w / b)), sh = Math.max(1, Math.round(A.h / b)), [c, g] = fxCv(5, sw, sh);
  g.imageSmoothingEnabled = true; g.drawImage(ctx.canvas, A.x, A.y, A.w, A.h, 0, 0, sw, sh);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
  ctx.imageSmoothingEnabled = false; ctx.drawImage(c, 0, 0, sw, sh, A.x, A.y, A.w, A.h); ctx.restore();
}
function drawBlurBox(ctx, clip) {
  const A = fxArea(ctx), cv = ctx.canvas, k = ctx.getTransform().a || 1, r = Math.max(0.5, effVal(clip, 'blur') * k), m = Math.ceil(r * 2);
  const x0 = Math.max(0, Math.floor(A.x - m)), y0 = Math.max(0, Math.floor(A.y - m)), x1 = Math.min(cv.width, Math.ceil(A.x + A.w + m)), y1 = Math.min(cv.height, Math.ceil(A.y + A.h + m));
  const w = x1 - x0, h = y1 - y0; if (w < 2 || h < 2) return;
  // 그림이 끝나는 곳(화면 끝, 클립에 건 효과면 클립 끝) 바깥은 투명이라, 그대로 흐리면 가장자리가 반투명해져 밑의 선명한 원본이 비침 → 바깥을 거울처럼 비춰 채워 놓고 흐림
  const [sx0, sy0, sx1, sy1] = clip.kfPre ? [Math.round(A.x), Math.round(A.y), Math.round(A.x + A.w), Math.round(A.y + A.h)] : [x0, y0, x1, y1], sw = sx1 - sx0, sh = sy1 - sy0;
  if (sw < 4 || sh < 4) return;
  const [p, pg] = fxCv(19, sw + 2 * m, sh + 2 * m), cut = (o, n) => { const e = Math.min(m, n); return [[o, e, 0, m, -1], [o + n - e, e, m + n, m, -1], [o, n, m, n, 1]]; };   // [원본 자리, 길이, 놓을 자리, 길이, 뒤집기]
  for (const [ix, iw, ox, ow, fx] of cut(sx0, sw)) for (const [iy, ih, oy, oh, fy] of cut(sy0, sh)) { pg.setTransform(fx, 0, 0, fy, fx < 0 ? 2 * ox + ow : 0, fy < 0 ? 2 * oy + oh : 0); pg.drawImage(cv, ix, iy, iw, ih, ox, oy, ow, oh); }
  pg.setTransform(1, 0, 0, 1, 0, 0);
  const [c, g] = fxCv(6, w, h); g.filter = `blur(${r}px)`; g.drawImage(p, sx0 - m - x0, sy0 - m - y0); g.filter = 'none';
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
  ctx.beginPath(); ctx.rect(A.x, A.y, A.w, A.h); ctx.clip();
  for (let i = 0; i < 2; i++) ctx.drawImage(c, x0, y0);   // 두 번 = 남은 투명한 번짐까지 채움
  ctx.restore();
}
const BOX_NOTE = '미리보기 점선 칸을 끌어 가릴 곳에 맞추세요. 움직이는 것을 따라가려면 「범위」의 ◇로 칸 키프레임을 넣어요.';
registerEffect('mosaic', { name: '모자이크', dur: 2, anchor: 'start', builtin: true, range: { x: 0, y: 0, w: 0.3, h: 0.18 }, draw: drawMosaic,
  def: { block: 28 }, ui: [{ title: '모자이크', props: [{ key: 'block', label: '블록 크기', min: 4, max: 120, unit: 'px', int: true }] }], note: BOX_NOTE });
registerEffect('blurBox', { name: '흐림 가리기', dur: 2, anchor: 'start', builtin: true, range: { x: 0, y: 0, w: 0.3, h: 0.18 }, draw: drawBlurBox,
  def: { blur: 24 }, ui: [{ title: '흐림', props: [{ key: 'blur', label: '흐림 세기', min: 2, max: 100, unit: 'px', int: true }] }], note: BOX_NOTE });
// ── 기본 효과 6종 (2026-12-20): 글로우·필름 그레인·색수차·방사형 흐림·모션 흐림·글리치 — 범위(기본 = 메인 영상 칸) 안에 걸림
// 크기 값은 1080 폭 기준 px → 지금 캔버스 배율(k)로. 난수는 클립 id·프레임으로 정해서 미리보기 = 내보내기
function fxGrab(ctx, i) {   // 칸 그림을 빈 판에 복사 → [판, 칸]
  const A = fxArea(ctx), [c, g] = fxCv(i, Math.max(1, A.w), Math.max(1, A.h));
  g.drawImage(ctx.canvas, A.x, A.y, A.w, A.h, 0, 0, A.w, A.h); return [c, g, A];
}
function fxPut(ctx, A, fn) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none'; ctx.beginPath(); ctx.rect(A.x, A.y, A.w, A.h); ctx.clip(); fn(ctx); ctx.restore(); }
const fxK = (ctx) => ctx.getTransform().a || 1;
const fxFrame = (lt) => Math.floor(lt * 30 + 1e-6);
function drawGlow(ctx, clip) {
  const [c, , A] = fxGrab(ctx, 7), r = Math.max(1, effVal(clip, 'size') * fxK(ctx)), s = effVal(clip, 'strength') / 100;
  const [b, h] = fxCv(8, c.width, c.height); h.filter = `contrast(1.6) brightness(${(0.85 + s * 0.5).toFixed(2)}) blur(${r.toFixed(1)}px)`; h.drawImage(c, 0, 0); h.filter = 'none';   // 밝은 곳만 남겨 번지게
  fxPut(ctx, A, (g) => { g.globalCompositeOperation = 'screen'; g.globalAlpha = Math.min(1, s); g.drawImage(b, A.x, A.y); });
}
let grainTile = null;
function drawGrain(ctx, clip, lt) {
  const A = fxArea(ctx), N = 256, amt = effVal(clip, 'amount') / 100, sz = Math.max(1, effVal(clip, 'size') * fxK(ctx));
  if (!grainTile) { grainTile = document.createElement('canvas'); grainTile.width = grainTile.height = N; }
  const g = grainTile.getContext('2d'), im = g.createImageData(N, N), rnd = seeded(strHash(String(clip.id)) + fxFrame(lt) * 7919);
  for (let i = 0; i < im.data.length; i += 4) { const v = (rnd() + rnd() + rnd()) / 3 * 255; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0);
  fxPut(ctx, A, (o) => {
    o.globalCompositeOperation = 'overlay'; o.globalAlpha = Math.min(1, amt); o.imageSmoothingEnabled = sz > 1.5;
    const step = N * sz; for (let y = A.y; y < A.y + A.h; y += step) for (let x = A.x; x < A.x + A.w; x += step) o.drawImage(grainTile, x, y, step, step);
  });
}
function splitRGB(ctx, c, A, dx, dy) {   // 빨강은 +, 파랑은 - 쪽으로 밀어 다시 더함
  const layer = (i, col) => { const [l, g] = fxCv(i, c.width, c.height); g.drawImage(c, 0, 0); g.globalCompositeOperation = 'multiply'; g.fillStyle = col; g.fillRect(0, 0, l.width, l.height); g.globalCompositeOperation = 'destination-in'; g.drawImage(c, 0, 0); g.globalCompositeOperation = 'source-over'; return l; };
  const R = layer(10, '#f00'), G = layer(11, '#0f0'), B = layer(12, '#00f');
  fxPut(ctx, A, (o) => { o.fillStyle = '#000'; o.fillRect(A.x, A.y, A.w, A.h); o.globalCompositeOperation = 'lighter'; o.drawImage(R, A.x + dx, A.y + dy); o.drawImage(G, A.x, A.y); o.drawImage(B, A.x - dx, A.y - dy); });
}
function drawChroma(ctx, clip) {
  const [c, , A] = fxGrab(ctx, 7), d = effVal(clip, 'shift') * fxK(ctx), an = effVal(clip, 'angle') * Math.PI / 180;
  splitRGB(ctx, c, A, Math.cos(an) * d, Math.sin(an) * d);
}
function drawZoomBlur(ctx, clip) {
  const [c, , A] = fxGrab(ctx, 7), s = effVal(clip, 'strength') / 100 * 0.25, n = 12;
  const cx = A.w * (0.5 + effVal(clip, 'cx') / 200), cy = A.h * (0.5 - effVal(clip, 'cy') / 200);
  const [b, g] = fxCv(8, c.width, c.height);
  for (let i = 0; i < n; i++) { const z = 1 + s * i / (n - 1); g.globalAlpha = 1 / (i + 1); g.setTransform(z, 0, 0, z, cx * (1 - z), cy * (1 - z)); g.drawImage(c, 0, 0); }
  fxPut(ctx, A, (o) => o.drawImage(b, A.x, A.y));
}
function drawMotionBlur(ctx, clip) {
  const [c, , A] = fxGrab(ctx, 7), L = effVal(clip, 'length') * fxK(ctx), an = effVal(clip, 'angle') * Math.PI / 180, n = 12;
  const [b, g] = fxCv(8, c.width, c.height);
  for (let i = 0; i < n; i++) { const f = (i / (n - 1) - 0.5) * L; g.globalAlpha = 1 / (i + 1); g.drawImage(c, Math.cos(an) * f, Math.sin(an) * f); }
  g.globalAlpha = 1; g.globalCompositeOperation = 'destination-over'; g.drawImage(c, 0, 0); g.globalCompositeOperation = 'source-over';   // 가장자리 빈 곳은 원래 그림으로
  fxPut(ctx, A, (o) => o.drawImage(b, A.x, A.y));
}
function drawGlitch(ctx, clip, lt) {
  const [c, , A] = fxGrab(ctx, 7), k = fxK(ctx), s = effVal(clip, 'strength') / 100, sp = Math.max(1, effVal(clip, 'speed'));
  const rnd = seeded(strHash(String(clip.id)) + Math.floor(lt * sp) * 104729);
  if (rnd() > 0.35 + 0.6 * s) return;   // 쉬는 순간도 있음
  const [b, g] = fxCv(8, c.width, c.height); g.drawImage(c, 0, 0);
  const cnt = 3 + Math.floor(rnd() * 8 * s + 2);
  for (let i = 0; i < cnt; i++) {
    const y = rnd() * c.height, hh = (4 + rnd() * 70) * k * s + 2, off = (rnd() - 0.5) * 2 * 90 * k * s;
    g.drawImage(c, 0, y, c.width, hh, off, y, c.width, hh);
  }
  const d = (rnd() - 0.5) * 24 * k * s;
  if (Math.abs(d) < 0.5) fxPut(ctx, A, (o) => o.drawImage(b, A.x, A.y));
  else splitRGB(ctx, b, A, d, 0);   // 빨강·파랑 어긋남
}
const FULL = '처음엔 메인 영상 칸에 걸려요. 화면 전체나 일부에만 걸려면 「범위」에서 바꿔요.';
registerEffect('glow', { name: '글로우', dur: 2, anchor: 'start', builtin: true, draw: drawGlow, note: FULL,
  def: { strength: 60, size: 30 }, ui: [{ title: '글로우', props: [{ key: 'strength', label: '세기', min: 0, max: 150, unit: '%', int: true }, { key: 'size', label: '번짐', min: 2, max: 120, unit: 'px', int: true }] }] });
registerEffect('grain', { name: '필름 그레인', dur: 2, anchor: 'start', builtin: true, draw: drawGrain, note: FULL,
  def: { amount: 35, size: 1 }, ui: [{ title: '그레인', props: [{ key: 'amount', label: '세기', min: 0, max: 100, unit: '%', int: true }, { key: 'size', label: '알갱이 크기', min: 1, max: 4, step: 0.5, dec: 1 }] }] });
registerEffect('chroma', { name: '색수차', dur: 2, anchor: 'start', builtin: true, draw: drawChroma, note: FULL,
  def: { shift: 8, angle: 0 }, ui: [{ title: '색수차', props: [{ key: 'shift', label: '어긋남', min: 0, max: 60, unit: 'px', int: true }, { key: 'angle', label: '방향', min: -180, max: 180, unit: '°', int: true }] }] });
registerEffect('zoomBlur', { name: '방사형 흐림', dur: 2, anchor: 'start', builtin: true, draw: drawZoomBlur, note: FULL,
  def: { strength: 40, cx: 0, cy: 0 }, ui: [{ title: '방사형 흐림', props: [{ key: 'strength', label: '세기', min: 0, max: 100, unit: '%', int: true }, { key: 'cx', label: '가운데 가로', min: -100, max: 100, int: true }, { key: 'cy', label: '가운데 세로', min: -100, max: 100, int: true }] }] });
registerEffect('motionBlur', { name: '모션 흐림', dur: 2, anchor: 'start', builtin: true, draw: drawMotionBlur, note: FULL,
  def: { length: 40, angle: 0 }, ui: [{ title: '모션 흐림', props: [{ key: 'length', label: '길이', min: 0, max: 200, unit: 'px', int: true }, { key: 'angle', label: '방향', min: -180, max: 180, unit: '°', int: true }] }] });
registerEffect('glitch', { name: '글리치', dur: 1, anchor: 'start', builtin: true, draw: drawGlitch, note: FULL,
  def: { strength: 60, speed: 12 }, ui: [{ title: '글리치', props: [{ key: 'strength', label: '세기', min: 0, max: 100, unit: '%', int: true }, { key: 'speed', label: '바뀌는 빠르기', min: 1, max: 30, unit: '/초', int: true }] }] });
// ── 부분 강조 (2026-12-23 사용자): 점선 칸 안 모양만 밝게 두고, 바깥은 검게 어둡게·흐리게. 색은 늘 검정(같은 날 사용자)
// 칸 밖도 그리는 효과라 spot: true — drawEffect 가 칸 밖을 되돌리지 않음
// 구멍은 따로 판에 흐리게 그린 뒤 destination-out (filter 를 켠 채 destination-out 으로 그리면 덜 뚫림)
function drawSpotlight(ctx, clip) {
  const cv = ctx.canvas, W = cv.width, H = cv.height, k = fxK(ctx);
  const A = fxRange ? { ...fxRange } : { x: W * 0.25, y: H * 0.35, w: W * 0.5, h: H * 0.3 };
  const dim = effVal(clip, 'dim') / 100, inDim = (effVal(clip, 'inDim') || 0) / 100, rnd = effVal(clip, 'round') / 100;
  const f = Math.max(0, effVal(clip, 'feather') * k), bl = Math.max(0, effVal(clip, 'blur') * k);
  const [o, g] = fxCv(17, W, H);   // 바깥에 씌울 판
  if (bl > 0.5) { g.filter = `blur(${bl.toFixed(1)}px)`; g.drawImage(cv, 0, 0); g.filter = 'none'; }
  g.fillStyle = `rgba(0,0,0,${dim})`; g.fillRect(0, 0, W, H);
  const [hc, hg] = fxCv(18, W, H), sh = f * 0.5, x = A.x + sh, y = A.y + sh, w = Math.max(2, A.w - 2 * sh), h = Math.max(2, A.h - 2 * sh);
  if (f > 0.5) hg.filter = `blur(${f.toFixed(1)}px)`;
  hg.fillStyle = '#fff'; hg.beginPath();
  if (rnd >= 0.999) hg.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);   // 100 = 타원
  else hg.roundRect(x, y, w, h, Math.min(w, h) / 2 * rnd);                            // 0 = 네모, 사이 = 둥근 네모
  hg.fill(); hg.filter = 'none';
  g.globalCompositeOperation = 'destination-out'; g.drawImage(hc, 0, 0); g.globalCompositeOperation = 'source-over';
  if (inDim > 0) { hg.globalCompositeOperation = 'source-in'; hg.fillStyle = '#000'; hg.fillRect(0, 0, W, H); hg.globalCompositeOperation = 'source-over'; }   // 안쪽도 어둡게: 뚫은 모양 그대로 검게
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none'; ctx.drawImage(o, 0, 0);
  if (inDim > 0) { ctx.globalAlpha = inDim; ctx.drawImage(hc, 0, 0); }
  ctx.restore();
}
registerEffect('spotlight', { name: '부분 강조', dur: 2, anchor: 'start', builtin: true, spot: true, range: { x: 0, y: 0, w: 0.5, h: 0.3 }, draw: drawSpotlight,
  def: { dim: 60, inDim: 0, feather: 60, blur: 0, round: 100 },
  ui: [{ title: '바깥', props: [{ key: 'dim', label: '어둡게', min: 0, max: 95, unit: '%', int: true }, { key: 'blur', label: '흐림', min: 0, max: 40, unit: 'px', int: true }] },
       { title: '강조 칸', props: [{ key: 'inDim', label: '안쪽 어둡게', min: 0, max: 95, unit: '%', int: true }, { key: 'round', label: '모양 (0 네모 · 100 원)', min: 0, max: 100, unit: '%', int: true }, { key: 'feather', label: '경계 번짐', min: 0, max: 200, unit: 'px', int: true }] }],
  note: '미리보기 점선 칸 안만 밝게 남아요. 칸을 끌어 옮기고 가장자리를 끌어 크기를 바꿔요. 움직이는 걸 따라가려면 「범위」의 ◇로 칸 키프레임을 넣어요.' });
// 효과 범위 (clip.range): 없음·'main' = 메인 영상이 화면에 차지하는 칸(템플릿 테두리·제목 칸은 그대로), 'full' = 화면 전체,
//   { x, y, w, h } = 직접 정한 칸 (가운데 x,y 는 -1~1·y 위가 +, w,h 는 화면 대비 0~2, 화면 밖으로 나가도 됨). 결과 = 프로젝트 px 칸, 화면 전체면 null
function effectRect(clip, project, t, getSource, W, H) {
  let r = clip.range;
  if (r === 'full') return null;
  if (r && typeof r === 'object') {
    const kr = clip.kfs && clip.kfs.range && clip.kfs.range.length ? kfInterp(clip.kfs.range, t - clip.start, KF_KEYS.range) : null; if (kr) r = { ...r, ...kr };   // 칸 키프레임
    const c2 = (v) => Math.max(0, Math.min(2, v)), w = c2(r.w == null ? 1 : +r.w) * W, h = c2(r.h == null ? 1 : +r.h) * H, cx = W / 2 + (+r.x || 0) * W / 2, cy = H / 2 - (+r.y || 0) * H / 2;
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  }
  let rr = mainRect(project, t, getSource, W, H);
  const hole = templateHole(project, t, getSource, W, H);   // 템플릿(영상 창 틀)이 있으면 그 창 안으로만
  if (hole) {
    const a = rr || { x: 0, y: 0, w: W, h: H }, x0 = Math.max(a.x, hole.x), y0 = Math.max(a.y, hole.y), x1 = Math.min(a.x + a.w, hole.x + hole.w), y1 = Math.min(a.y + a.h, hole.y + hole.h);
    rr = x1 - x0 > 2 && y1 - y0 > 2 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : hole;
  }
  return rr;
}
// 템플릿 영상 창: 지금 보이는 템플릿(tpl 복합 클립)을 작게 그려 비친(투명한) 곳의 네모 — 없으면 null
let holeCv = null;
function templateHole(project, t, getSource, W, H) {
  if (typeof document === 'undefined') return null;
  const tpls = project.clips.filter(c => c.tpl && c.type === 'compound' && isActive(c, t));
  if (!tpls.length) return null;
  const sw = 108, sh = Math.round(108 * H / W), k = sw / W;
  if (!holeCv) holeCv = document.createElement('canvas');
  if (holeCv.width !== sw || holeCv.height !== sh) { holeCv.width = sw; holeCv.height = sh; }
  const g = holeCv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, sw, sh); g.setTransform(k, 0, 0, k, 0, 0);
  for (const c of tpls) drawCompound(g, c, transformAt(c, t), t, getSource, { scale: k, prefix: 'hole:' }, W, H);
  let d; try { d = g.getImageData(0, 0, sw, sh).data; } catch { return null; }
  let x0 = sw, x1 = -1, y0 = sh, y1 = -1, opaque = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { if (d[(y * sw + x) * 4 + 3] < 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } else opaque++; }
  if (x1 < 0 || opaque < sw * sh * 0.08) return null;   // 비친 곳이 없거나 템플릿이 거의 투명(글자만)이면 창 없음
  return { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k };
}
// 컷이 놓인 영상 줄: 메인 줄에 영상이 있으면 메인 줄, 비어 있으면(2026-12-18부터 쇼츠는 메인 줄을 비우고 그 위 줄에서 편집)
// 영상·사진이 있는 줄 중 가장 아래 줄(템플릿 줄 빼고)
function baseVideoTrack(project) {
  const vis = (c) => c.type === 'video' || (c.type === 'image' && !c.shape) || (c.type === 'compound' && !c.tpl);
  const main = project.tracks.find(tr => tr.main);
  if (main && project.clips.some(c => c.track === main.id && vis(c))) return main;
  for (let i = project.tracks.length - 1; i >= 0; i--) {
    const tr = project.tracks[i]; if (tr.name === '템플릿') continue;
    if (project.clips.some(c => c.track === tr.id && vis(c))) return tr;
  }
  return main || null;
}
// 메인 영상이 화면에 차지하는 칸 (없으면 null)
function mainRect(project, t, getSource, W, H) {
  const main = baseVideoTrack(project);
  const mc = main && project.clips.find(c => c.track === main.id && c.type !== 'audio' && !c.shape && isActive(c, t));
  if (!mc || mc.type === 'compound' || mc.type === 'text') return null;
  const s = getSource(mc); if (!s || !s.w || !s.h) return null;
  const tf = transformAt(mc, t), cr = cropOf(mc);
  let sw = s.w, sh = s.h; if (cr) { sw *= 1 - cr.l - cr.r; sh *= 1 - cr.t - cr.b; }
  const k = Math.min(W / sw, H / sh) * tf.scale, dw = sw * k, dh = sh * k, [cx, cy] = clipCenter(W, H, tf), a = (tf.rot || 0) * Math.PI / 180;
  const bw = Math.abs(dw * Math.cos(a)) + Math.abs(dh * Math.sin(a)), bh = Math.abs(dw * Math.sin(a)) + Math.abs(dh * Math.cos(a));
  return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
}
let rangeCv = null;
function drawEffect(ctx, clip, lt, rect) {
  const E = EFFECTS[clip.fx], cv = ctx.canvas;
  if (!E || typeof E.draw !== 'function' || !cv.width || !cv.height) return;
  let R = null, F = null;   // F = 화면 밖까지 포함한 칸(직접 정한 칸이 화면 밖으로 나갔을 때) — 부분 강조·마스크 모양이 눌리지 않게
  if (rect && typeof document !== 'undefined') {   // 칸(캔버스 픽셀)으로 바꿔 잘라 냄 — 화면을 거의 다 덮으면 전체로
    const M = ctx.getTransform(), x0 = Math.max(0, Math.round(M.a * rect.x + M.e)), y0 = Math.max(0, Math.round(M.d * rect.y + M.f));
    const x1 = Math.min(cv.width, Math.round(M.a * (rect.x + rect.w) + M.e)), y1 = Math.min(cv.height, Math.round(M.d * (rect.y + rect.h) + M.f));
    if (x1 - x0 < 2 || y1 - y0 < 2) return;
    const f = { x: M.a * rect.x + M.e, y: M.d * rect.y + M.f, w: M.a * rect.w, h: M.d * rect.h };
    if (clip.range && typeof clip.range === 'object' && (f.x < -1 || f.y < -1 || f.x + f.w > cv.width + 1 || f.y + f.h > cv.height + 1)) F = f;
    if (x0 > 1 || y0 > 1 || x1 < cv.width - 1 || y1 < cv.height - 1) R = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  const keepOut = R && !E.spot;   // 부분 강조처럼 칸 밖도 그리는 효과는 되돌리지 않음
  if (keepOut) {   // 효과 전 그림을 두었다가, 칸 밖은 원래대로 되돌림
    if (!rangeCv) rangeCv = document.createElement('canvas');
    if (rangeCv.width !== cv.width || rangeCv.height !== cv.height) { rangeCv.width = cv.width; rangeCv.height = cv.height; }
    const g = rangeCv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'copy'; g.globalAlpha = 1; g.drawImage(cv, 0, 0); g.globalCompositeOperation = 'source-over';
  }
  const ms = masksAt(clip, clip.start + lt), A = F || R || { x: 0, y: 0, w: cv.width, h: cv.height };
  if (ms) fxPreCopy(cv);   // 마스크: 효과 전 그림을 두었다가 모양 밖은 되돌림
  fxRange = E.spot && F ? F : R; fxLt = lt;
  try { E.draw(ctx, clip, lt); } catch (e) { console.warn('효과 그리기 실패', clip.fx, e); }
  fxRange = null; fxLt = null;
  if (ms) fxMaskBlend(ctx, ms, { cx: A.x + A.w / 2, cy: A.y + A.h / 2, w: A.w, h: A.h, rot: 0, flip: false });
  if (keepOut) {
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    ctx.beginPath(); ctx.rect(0, 0, cv.width, cv.height); ctx.rect(R.x, R.y, R.w, R.h); ctx.clip('evenodd');
    ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(rangeCv, 0, 0);
    ctx.restore();
  }
}

// ── 효과 마스크 · 클립에 건 효과 (2026-12-20 사용자) ──
// 효과 클립의 clip.masks = 효과가 걸릴 모양 (틀 = 효과 범위 칸). 클립에 건 효과: clip.fxs = [{ id, fx, eff, masks?, maskOff?, off? }] — 그 클립에만 걸림 (틀 = 클립 상자)
// 마스크 키프레임은 마스크 id 로 clip.kfs['m:<id>:pos'] 등에 (클립 마스크와 같은 방식)
let fxPre = null;
function fxPreCopy(cv) {
  if (!fxPre) fxPre = document.createElement('canvas');
  if (fxPre.width !== cv.width || fxPre.height !== cv.height) { fxPre.width = cv.width; fxPre.height = cv.height; }
  const g = fxPre.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'copy'; g.globalAlpha = 1; g.filter = 'none'; g.drawImage(cv, 0, 0); g.globalCompositeOperation = 'source-over';
}
// 지금 캔버스(효과 뒤) 를 마스크 안에만 남기고 밖은 fxPre(효과 전)로. B = 틀(캔버스 px): 가운데·폭·높이·회전(rad)·좌우 반전
function fxMaskBlend(ctx, masks, B) {
  const cv = ctx.canvas, W = cv.width, H = cv.height, [mc, mg] = fxCv(13, W, H), blurK = Math.min(Math.abs(B.w), Math.abs(B.h)) * 0.2;
  for (const m of masks) {   // 여러 개면 합침
    const f = m.feather || 0, br = f > 0.002 ? f * blurK : 0, [tc, tg] = fxCv(14, W, H);
    if (m.invert) { tg.fillStyle = '#fff'; tg.fillRect(0, 0, W, H); tg.globalCompositeOperation = 'destination-out'; }
    tg.setTransform(1, 0, 0, 1, B.cx, B.cy); tg.rotate(B.rot || 0); if (B.flip) tg.scale(-1, 1);
    if (br) tg.filter = `blur(${br.toFixed(2)}px)`;
    tg.fillStyle = '#fff'; maskShape(tg, m, B.w, B.h);
    tg.setTransform(1, 0, 0, 1, 0, 0); tg.filter = 'none'; tg.globalCompositeOperation = 'source-over';
    mg.drawImage(tc, 0, 0);
  }
  const [ec, eg] = fxCv(15, W, H); eg.drawImage(cv, 0, 0); eg.globalCompositeOperation = 'destination-in'; eg.drawImage(mc, 0, 0); eg.globalCompositeOperation = 'source-over';
  const [oc, og] = fxCv(16, W, H); og.drawImage(fxPre, 0, 0); og.globalCompositeOperation = 'destination-out'; og.drawImage(mc, 0, 0); og.globalCompositeOperation = 'source-over';
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.filter = 'none';
  ctx.globalCompositeOperation = 'copy'; ctx.drawImage(oc, 0, 0); ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(ec, 0, 0); ctx.restore();
}
const clipFxOn = (clip) => clip.fxs.some(e => !e.off && EFFECTS[e.fx] && typeof EFFECTS[e.fx].draw === 'function');
let clipFxLayer = null;
function drawVisualFx(ctx, src, sw, sh, clip, tf, W, H, sub) {
  const cv = ctx.canvas, M = ctx.getTransform();
  if (!clipFxLayer) clipFxLayer = document.createElement('canvas');
  const L = clipFxLayer; if (L.width !== cv.width || L.height !== cv.height) { L.width = cv.width; L.height = cv.height; }
  const g = L.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, L.width, L.height);
  g.setTransform(M);
  drawVisual(g, src, sw, sh, { ...clip, fxs: null }, tf, W, H, sub);   // 클립만 빈 판에
  // 클립 상자 (캔버스 px) — drawVisual 과 같은 셈
  const cr = cropOf(clip); let bw = sw, bh = sh; if (cr) { bw = sw * (1 - cr.l - cr.r); bh = sh * (1 - cr.t - cr.b); }
  const s = fitOf(clip, bw, bh, W, H) * tf.scale, k = Math.hypot(M.a, M.b) || 1, [px, py] = clipCenter(W, H, tf);
  const B = { cx: M.a * px + M.c * py + M.e, cy: M.b * px + M.d * py + M.f, w: bw * s * k, h: bh * s * k, rot: (tf.rot || 0) * Math.PI / 180, flip: !!clip.flipX };
  const ex = Math.abs(B.w * Math.cos(B.rot)) / 2 + Math.abs(B.h * Math.sin(B.rot)) / 2, ey = Math.abs(B.w * Math.sin(B.rot)) / 2 + Math.abs(B.h * Math.cos(B.rot)) / 2;
  const x0 = Math.max(0, Math.floor(B.cx - ex)), y0 = Math.max(0, Math.floor(B.cy - ey)), x1 = Math.min(L.width, Math.ceil(B.cx + ex)), y1 = Math.min(L.height, Math.ceil(B.cy + ey));
  const lt = (tf.t != null ? tf.t : clip.start) - clip.start;
  if (x1 - x0 >= 2 && y1 - y0 >= 2) for (const e of clip.fxs) {
    const E = EFFECTS[e.fx]; if (e.off || !E || typeof E.draw !== 'function') continue;
    const ms = !e.maskOff && e.masks && e.masks.length ? e.masks.map(m => maskAt(clip, m, clip.start + lt)) : null;
    if (ms) fxPreCopy(L);
    fxRange = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; fxLt = lt;
    try { E.draw(g, { id: clip.id + ':' + e.id, fx: e.fx, eff: e.eff || {}, start: clip.start, dur: clip.dur, kfs: clip.kfs, kfPre: 'f:' + e.id + ':' }, lt); } catch (err) { console.warn('클립 효과 그리기 실패', e.fx, err); }
    fxRange = null; fxLt = null; g.setTransform(M);
    if (ms) { fxMaskBlend(g, ms, B); g.setTransform(M); }
  }
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(L, 0, 0); ctx.restore();
}

// ── 화면 전환 ──
// 뒤 컷에 적음: clip.trans = { type, dur, with: 앞 컷 id }. 같은 줄에서 바로 붙은 앞 컷과의 경계 한가운데에 걸림.
// 컷 길이·자리는 안 바뀜. 겹쳐 보이는 전환(mix)은 앞 컷의 마지막 장면과 뒤 컷의 첫 장면을 잡아 두고 겹침 — 잘라 낸 원본 장면이 끼어 보이지 않게.
// with 가 지금 앞 컷과 다르면(컷을 지우거나 옮김) 쉬고, 다시 붙이면 살아남. with 가 없으면 앞 컷이 누구든 걸림.
const TRANS = {
  flash: { name: '화이트 플래시', dur: 0.4 },
  white: { name: '화이트 디졸브', dur: 1 },
  cross: { name: '크로스 디졸브', dur: 0.6, mix: true },
  blur: { name: '블러 디졸브', dur: 0.8, mix: true },
  // 2026-12-20 추가: comp(g, A, B, e, w, h) = 앞 컷 A·뒤 컷 B 판을 e(0→1)만큼 넘어가게 g 에 그림
  black: { name: '블랙 디졸브', dur: 1, color: '#000' },
  push: { name: '밀기', dur: 0.5, mix: true, comp: (g, A, B, e, w) => { e = smooth(e); g.drawImage(A, -e * w, 0); g.drawImage(B, (1 - e) * w, 0); } },
  pushUp: { name: '위로 밀기', dur: 0.5, mix: true, comp: (g, A, B, e, w, h) => { e = smooth(e); g.drawImage(A, 0, -e * h); g.drawImage(B, 0, (1 - e) * h); } },
  cover: { name: '덮기', dur: 0.5, mix: true, comp: (g, A, B, e, w) => { e = smooth(e); g.drawImage(A, 0, 0); g.drawImage(B, (1 - e) * w, 0); } },
  wipe: { name: '와이프', dur: 0.6, mix: true, comp: (g, A, B, e, w, h) => {
    const [t, k] = transLayer(3, g.canvas), f = w * 0.15, x = e * (w + f) - f;
    k.drawImage(B, 0, 0); const gr = k.createLinearGradient(x, 0, x + f, 0); gr.addColorStop(0, '#000'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    k.globalCompositeOperation = 'destination-in'; k.fillStyle = gr; k.fillRect(0, 0, w, h); k.globalCompositeOperation = 'source-over';
    g.drawImage(A, 0, 0); g.drawImage(t, 0, 0);
  } },
  circle: { name: '원형 열기', dur: 0.6, mix: true, comp: (g, A, B, e, w, h) => {
    g.drawImage(A, 0, 0); g.save(); g.beginPath(); g.arc(w / 2, h / 2, smooth(e) * Math.hypot(w, h) / 2, 0, Math.PI * 2); g.clip(); g.drawImage(B, 0, 0); g.restore();
  } },
  zoomIn: { name: '줌 인 (겹치기)', dur: 0.5, mix: true, comp: (g, A, B, e, w, h) => {
    const z = (s, img, a) => { g.save(); g.globalAlpha = a; g.translate(w / 2, h / 2); g.scale(s, s); g.drawImage(img, -w / 2, -h / 2); g.restore(); };
    const q = smooth(e); z(1 + q * 0.8, A, 1); z(1.4 - 0.4 * q, B, q);
  } },
  spin: { name: '회전', dur: 0.6, mix: true, comp: (g, A, B, e, w, h) => {
    const q = smooth(e), ang = (q < 0.5 ? q : q - 1) * Math.PI, s = 1 + 0.9 * Math.sin(Math.PI * q);   // 반 바퀴 돌며 커졌다 돌아옴 (모서리 빈 곳 안 보이게)
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    g.save(); g.translate(w / 2, h / 2); g.rotate(ang); g.scale(s, s); g.drawImage(q < 0.5 ? A : B, -w / 2, -h / 2); g.restore();
  } },
  blinds: { name: '블라인드', dur: 0.7, mix: true, comp: (g, A, B, e, w, h) => {
    const n = 8, bw = w / n, q = smooth(e);
    g.drawImage(A, 0, 0); g.save(); g.beginPath(); for (let i = 0; i < n; i++) g.rect(i * bw, 0, Math.ceil(bw * q), h); g.clip(); g.drawImage(B, 0, 0); g.restore();
  } },
  glitch: { name: '글리치', dur: 0.4, mix: true, comp: (g, A, B, e, w, h) => {
    const src = e < 0.5 ? A : B, amt = Math.sin(Math.PI * e), rnd = seeded(1 + Math.floor(e * 24) * 7919), k = w / 1080;
    const [t, k2] = transLayer(3, g.canvas); k2.drawImage(src, 0, 0);
    for (let i = 0; i < 3 + Math.floor(amt * 9); i++) { const y = rnd() * h, hh = (6 + rnd() * 80) * k * amt + 2, off = (rnd() - 0.5) * 220 * k * amt; k2.drawImage(src, 0, y, w, hh, off, y, w, hh); }
    splitRGB(g, t, { x: 0, y: 0, w, h }, 26 * k * amt * (rnd() < 0.5 ? -1 : 1), 0);
  } },
  slide: { name: '슬라이드', dur: 0.3, mix: true, dir: true },   // 휙 넘기기 3가지. dir = 화면이 움직이는 쪽(left·right·up·down, 없으면 left)
  whip: { name: '휩 팬', dur: 0.3, mix: true, dir: true },
  zoom: { name: '줌 인', dur: 0.3, mix: true }
};
const TRANS_DIR = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
const transClip = (c) => c.type === 'video' || c.type === 'image';
function prevCut(scope, b) {   // 같은 줄에서 바로 앞에 붙은 영상·사진
  if (!transClip(b)) return null;
  let best = null, bd = 0.034;
  for (const a of scope.clips) {
    if (a === b || a.track !== b.track || !transClip(a) || a.start >= b.start) continue;
    const d = Math.abs(a.start + a.dur - b.start); if (d <= bd) { bd = d; best = a; }
  }
  return best;
}
function transPairs(scope) {
  const out = [];
  for (const b of scope.clips) {
    const x = b.trans; if (!x || !TRANS[x.type]) continue;
    const a = prevCut(scope, b); if (!a || (x.with && x.with !== a.id)) continue;
    const half = Math.min((+x.dur > 0 ? +x.dur : TRANS[x.type].dur) / 2, a.dur / 2, b.dur / 2);   // 짧은 컷이면 컷 반까지만 — 앞뒤 전환이 서로 안 겹침
    out.push({ a, b, type: x.type, cut: b.start, half, dir: TRANS_DIR[x.dir] ? x.dir : 'left' });
  }
  return out;
}
const smooth = (u) => { u = clamp01(u); return u * u * (3 - 2 * u); };
// u = 경계에서 -1(시작) ~ 0(경계) ~ 1(끝) → 흰색 진하기
function whiteAmount(type, u) {
  if (type === 'flash') return u < 0 ? clamp01((u + 0.35) / 0.35) : Math.pow(clamp01(1 - u), 1.6);   // 확 번쩍하고 천천히 빠짐
  return smooth(1 - Math.abs(u));
}
const easeIO = (u) => { u = clamp01(u); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(2 - 2 * u, 3) / 2; };   // 천천히 → 휙 → 천천히
const transCvs = [];
function transLayer(i, like) {
  const cv = transCvs[i] || (transCvs[i] = document.createElement('canvas'));
  if (cv.width !== like.width || cv.height !== like.height) { cv.width = like.width; cv.height = like.height; }
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, cv.width, cv.height);
  return [cv, g];
}
// 컷 그림이 차지하는 칸(화면 안쪽, 정수 px) — 위아래가 검은 가로 영상이면 그 띠 안에서만 넘어가게
function transBox(list, k, W, H, cw, ch) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [c, tf, s] of list) {
    if (c.bgBlur) return { x: 0, y: 0, w: cw, h: ch };   // 배경 흐림은 화면을 꽉 채움
    const cr = cropOf(c), sw = s.w * (cr ? 1 - cr.l - cr.r : 1), sh = s.h * (cr ? 1 - cr.t - cr.b : 1);
    const f = fitOf(c, sw, sh, W, H) * tf.scale, r = (tf.rot || 0) * Math.PI / 180, C = Math.abs(Math.cos(r)), S = Math.abs(Math.sin(r));
    const bw = (sw * C + sh * S) * f, bh = (sw * S + sh * C) * f, [cx, cy] = clipCenter(W, H, tf);
    x0 = Math.min(x0, cx - bw / 2); x1 = Math.max(x1, cx + bw / 2); y0 = Math.min(y0, cy - bh / 2); y1 = Math.max(y1, cy + bh / 2);
  }
  const x = Math.max(0, Math.floor(x0 * k + 0.01)), y = Math.max(0, Math.floor(y0 * k + 0.01)), w = Math.min(cw, Math.ceil(x1 * k - 0.01)) - x, h = Math.min(ch, Math.ceil(y1 * k - 0.01)) - y;
  return w > 1 && h > 1 ? { x, y, w, h } : { x: 0, y: 0, w: cw, h: ch };
}
// 그림을 여러 장 겹쳐 평균 — 번짐. step(g, 세기) 이 판을 조금 옮기거나 키움. 반씩 줄여 가며 5번 = 32장을 겹친 것과 같음
function transSmear(cv, size, step) {
  let from = cv;
  for (let i = 0, f = 0.5; i < 5; i++, f /= 2) {
    const [to, g] = transLayer(5 + i % 2, size);
    g.globalAlpha = 0.5;
    g.save(); step(g, -f / 2); g.drawImage(from, 0, 0); g.restore();
    g.globalCompositeOperation = 'lighter';
    g.save(); step(g, f / 2); g.drawImage(from, 0, 0); g.restore();
    from = to;
  }
  return from;
}
// 휙 넘기기: A·B = 앞뒤 컷을 그린 판, b = 넘어가는 칸
function drawSwipe(ctx, A, B, p, u, b) {
  const q = easeIO((u + 1) / 2), bell = smooth(1 - Math.abs(u));
  const cut = (g, cv, x, y) => g.drawImage(cv, b.x, b.y, b.w, b.h, x, y, b.w, b.h);
  // 칸 밖은 거울처럼 뒤집어 이어 붙임 — 번지거나 작아져도 빈 곳이 안 보임
  const tile = (g, cv, x, y, i, j) => { g.save(); g.translate(x + (i % 2 ? b.w : 0), y + (j % 2 ? b.h : 0)); g.scale(i % 2 ? -1 : 1, j % 2 ? -1 : 1); cut(g, cv, 0, 0); g.restore(); };
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.rect(b.x, b.y, b.w, b.h); ctx.clip();
  if (p.type === 'zoom') {
    // 앞 컷은 1 → 4배 쪽으로, 뒤 컷은 1/4 → 1배 쪽으로 같은 빠르기로 커지고, 가장 빠른 가운데서 바뀜
    const Z = Math.log(4), m = smooth((u / 0.2 + 1) / 2), size = { width: b.w, height: b.h }, cx = b.w / 2, cy = b.h / 2;
    const [cv, g] = transLayer(4, size);
    const put = (src, s, al) => {
      g.globalAlpha = al; g.setTransform(s, 0, 0, s, cx - cx * s, cy - cy * s);
      const n = Math.max(0, Math.ceil((1 / s - 1) / 2)); for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) tile(g, src, i * b.w, j * b.h, i, j);
    };
    const e = 0.5 * bell, mid = 0.484 * e;   // 번짐이 키우는 쪽으로만 가므로 그 평균만큼 미리 작게 — 움직임이 되돌아가지 않게
    if (m < 1) put(A, Math.exp(q * Z - mid), 1 - m);
    g.globalCompositeOperation = 'lighter';
    if (m > 0) put(B, Math.exp((q - 1) * Z - mid), m);
    const out = e > 0.004 ? transSmear(cv, size, (h, f) => { const s = Math.exp(e * (f + Math.abs(f))); h.translate(cx - cx * s, cy - cy * s); h.scale(s, s); }) : cv;   // 키우는 쪽으로만 번짐 — 가장자리가 비지 않게
    ctx.drawImage(out, b.x, b.y); ctx.restore(); return;
  }
  const [dx, dy] = TRANS_DIR[p.dir], len = dx ? b.w : b.h;
  if (p.type === 'slide') {
    const o = Math.round(q * len);
    if (o < len) cut(ctx, A, b.x + dx * o, b.y + dy * o);
    if (o > 0) cut(ctx, B, b.x + dx * (o - len), b.y + dy * (o - len));
    ctx.restore(); return;
  }
  // 휩 팬: 빠를수록 움직이는 쪽으로 길게 번짐
  const L = 0.6 * len * bell, o = q * len, mg = Math.ceil(0.3 * len) + 2, mx = dx ? mg : 0, my = dy ? mg : 0;
  const size = { width: b.w + mx * 2, height: b.h + my * 2 }, [cv, g] = transLayer(4, size);
  for (const [src, i] of [[A, -1], [A, 0], [B, 1], [B, 2]]) {   // 앞 컷(거울) · 앞 컷 · 뒤 컷 · 뒤 컷(거울)
    const at = o - i * len; if (Math.abs(at) >= len + mg) continue;
    const odd = i === -1 || i === 2;
    tile(g, src, mx + dx * at, my + dy * at, odd && dx ? 1 : 0, odd && dy ? 1 : 0);
  }
  const out = L > 0.5 ? transSmear(cv, size, (h, f) => h.translate(dx * f * L, dy * f * L)) : cv;
  ctx.drawImage(out, b.x - mx, b.y - my); ctx.restore();
}
function drawTransition(ctx, p, t, getSource, pre, k, W, H, fps) {
  const u = Math.max(-1, Math.min(1, (t - p.cut) / p.half)), like = ctx.canvas;
  const layer = (i, c, at, hold) => {   // 컷 하나를 빈 판에 그림 (그림 있는 곳만 채워짐 — 마스크·자르기·회전 그대로)
    const s = getSource({ ...c, id: pre + c.id, _hold: hold, _tr: true }); if (!s) return null;
    const [cv, g] = transLayer(i, like);
    g.save(); g.setTransform(k, 0, 0, k, 0, 0); drawVisual(g, s.src, s.w, s.h, c, transformAt(c, at), W, H, s.sub); g.restore();
    return cv;
  };
  const boxOf = (c, at) => { const s = getSource({ ...c, id: pre + c.id, _hold: c === p.a, _tr: true }); return s && [c, transformAt(c, at), s]; };
  const put = (cv) => { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.drawImage(cv, 0, 0); ctx.restore(); };
  if (!TRANS[p.type].mix) {
    const before = t < p.cut - EDGE_EPS, cv = layer(0, before ? p.a : p.b, t); if (!cv) return;
    const g = cv.getContext('2d'); g.globalCompositeOperation = 'source-atop'; g.globalAlpha = whiteAmount(p.type, u); g.fillStyle = TRANS[p.type].color || '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    put(cv); return;
  }
  const aEnd = p.a.start + p.a.dur - 1 / fps;
  const ta = Math.min(t, Math.max(p.a.start, aEnd)), tb = Math.max(t, p.b.start);
  const A = layer(0, p.a, ta, true), B = layer(1, p.b, tb);
  if (!A || !B) { if (A || B) put(A || B); return; }   // 한쪽이 아직 안 열렸으면 있는 쪽만
  if (TRANS[p.type].comp) { const [out, g] = transLayer(2, like); TRANS[p.type].comp(g, A, B, (u + 1) / 2, like.width, like.height); put(out); return; }
  if (p.type === 'slide' || p.type === 'whip' || p.type === 'zoom') { drawSwipe(ctx, A, B, p, u, transBox([boxOf(p.a, ta), boxOf(p.b, tb)].filter(Boolean), k, W, H, like.width, like.height)); return; }
  const m = p.type === 'blur' ? smooth((u / 0.7 + 1) / 2) : (u + 1) / 2;
  const [mix, g] = transLayer(2, like);
  g.globalAlpha = 1 - m; g.drawImage(A, 0, 0); g.globalCompositeOperation = 'lighter'; g.globalAlpha = m; g.drawImage(B, 0, 0);   // 더하기로 섞어야 가운데서 어두워지지 않음
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  const px = p.type === 'blur' ? 30 * k * (W / 1080) * smooth(1 - Math.abs(u)) : 0;
  if (px < 0.3) { put(mix); return; }
  const [bl, h] = transLayer(3, like);
  h.filter = `blur(${px.toFixed(2)}px)`; h.drawImage(mix, 0, 0); h.filter = 'none';
  for (let i = 0; i < 5; i++) h.drawImage(bl, 0, 0);   // 흐려지며 옅어진 가장자리를 겹쳐 채움 — 화면 끝이 어두워지지 않게
  h.globalCompositeOperation = 'destination-in'; h.drawImage(mix, 0, 0); h.globalCompositeOperation = 'source-over';
  put(bl);
}

function renderFrame(ctx, project, t, getMedia, opts = {}) {
  const W = project.width, H = project.height;
  const getSource = (c) => c.shape ? { src: null, ...shapeSize(c.shape, W) } : getMedia(c);   // 도형은 파일이 없음 — 그림은 drawVisual 이 그때 크기로 만듦
  ctx.save();
  const k = opts.scale || 1;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.globalAlpha = 1;
  if (!opts.transparent) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  const pre = opts.prefix || '';
  // 트랙 배열 앞쪽이 위에 그려짐 → 뒤에서부터 그림
  const tracks = project.tracks, fps = project.fps || opts.fps || 30;
  const trs = transPairs(project).filter(p => t >= p.cut - p.half - EDGE_EPS && t < p.cut + p.half - EDGE_EPS);
  for (let ti = tracks.length - 1; ti >= 0; ti--) {
    const tr = tracks[ti];
    if (tr.hidden) continue;
    const clips = project.clips.filter(c => c.track === tr.id && isActive(c, t) && !trs.some(p => p.a === c || p.b === c));
    clips.sort((a, b) => a.start - b.start);
    for (const clip of clips) {
      if (clip.type === 'audio') continue;
      const tf = transformAt(clip, t);
      if (clip.type === 'effect') { drawEffect(ctx, clip, t - clip.start, effectRect(clip, project, t, pre ? (c) => getSource({ ...c, id: pre + c.id }) : getSource, W, H)); continue; }   // 아래 줄들을 다 그린 뒤라 그 그림에만 걸림
      if (clip.type === 'text') drawText(ctx, clip, tf, W, H, t - clip.start);
      else if (clip.type === 'compound') drawCompound(ctx, clip, tf, t, getSource, { ...opts, fps }, W, H);
      else {
        const s = getSource(pre ? { ...clip, id: pre + clip.id } : clip);
        if (s) drawVisual(ctx, s.src, s.w, s.h, clip, tf, W, H, s.sub);
      }
    }
    for (const p of trs) if (p.b.track === tr.id) drawTransition(ctx, p, t, getSource, pre, k, W, H, fps);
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
  const mw = (clip.maxWidth || 0.82) * W * tf.scale;
  const K = fontKit(ctx, clip, px, clip.font || 'GmarketSansTTFMedium');
  const lines = layoutLines(ctx, String(clip.text || ' '), mw, K);
  let w = 0; for (const l of lines) w = Math.max(w, K ? K.width(l.text, l.s) : ctx.measureText(l.text).width);
  ctx.restore();
  const h = px * (1 + (clip.lineSpacing || 0)) * lines.length;
  // boxW: 좌우 손잡이로 상자 폭을 정했으면 상자 = 줄 바꿈 폭 (글자가 더 길면 글자 폭)
  return { w: clip.boxW ? Math.max(mw, w) : w + px * 0.3, h: h * (clip.scaleY > 0 ? +clip.scaleY : 1) };
}

if (typeof module !== 'undefined') module.exports = { STICKERS: ST.STICKERS, loadStickers: ST.load, stickersReady: ST.ready, stickersFile: ST.file, stickerColors: ST.colorsOf, stickerShape: ST.stickerShape, stickerCanvas: ST.stickerCanvas, SHAPES, SHAPE_DEF, shapeSize, shapeCanvas, ADJ, HSL_BANDS, parseCube, lutOf, lutCache, adjOf, adjParams, adjCpu, adjusted, TRANS, transClip, prevCut, transPairs, effectRect, baseVideoTrack, TEXT_ANIMS, registerTextAnim, ANIM_DEF, ANIM_FULL, animLen, textAnimAt, EFFECTS, registerEffect, FX, effVal, effValAt, cropOf, splitGeom, masksOf, maskAt, masksAt, maskHides, maskPathOnly, kfKeys, MASK_DEF, compoundCanvases, renderFrame, transformAt, volumeAt, leafClips, innerDuration, trimToWindow, shiftKfs, migrateKf, boxToBg, kfInterp, KF_KEYS, isActive, projectDuration, drawText, drawVisual, textBounds, fontPxOf, TEXT_K, setStrokeK: (k) => { STROKE_K = k; } };
