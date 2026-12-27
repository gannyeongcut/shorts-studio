// 움직이는 그림(「애니메이션」 탭)을 개인 폴더에서 읽어 오는 곳 — 그림과 움직임은 저장소에 없음. 폴더가 없으면 탭이 안 보임
// <설정 폴더>/my-stickers/stickers.js 가 내놓는 것: STICKERS { 키: { name, dur, still, box, colors, draw } } · load() · ready() · colorsOf(shape) · stickerShape(키) · stickerCanvas(shape, 폭, 높이, 초)
'use strict';
const path = require('path'), fs = require('fs');
const STICKERS = {};
let my = null, file = '';
async function load(dirs) {
  if (my) return my.load();
  file = (dirs || []).filter(Boolean).map(d => path.join(d, 'my-stickers', 'stickers.js')).find(f => fs.existsSync(f)) || '';
  if (!file) return false;
  try { my = require(file); if (await my.load()) { Object.assign(STICKERS, my.STICKERS); return true; } } catch (e) { console.warn('개인 애니메이션(my-stickers)을 못 읽음', e); }
  return false;
}
module.exports = {
  STICKERS, load, ready: () => !!(my && my.ready()), file: () => file,
  colorsOf: (sh) => STICKERS[sh.key] ? my.colorsOf(sh) : [],
  stickerShape: (key) => my.stickerShape(key),
  stickerCanvas: (sh, w, h, t) => STICKERS[sh.key] ? my.stickerCanvas(sh, w, h, t) : null,
};
