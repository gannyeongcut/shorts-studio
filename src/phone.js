'use strict';
/* 강냉컷 — 폰 앱과 주고받기 (PC 쪽)
   「폰으로 보내기」: 지금 프로젝트 + 폰에서 재생할 가벼운 영상(쓰는 구간만 720p H.264) + 소리(m4a) + 그림 + 글꼴 + 내 효과(my-effects.js)
                    → 파일 하나(<이름>.kangcut.zip, 압축 없이 묶음). 폰 앱 「가져오기」로 엶.
   「폰에서 고친 것 가져오기」: 폰 앱이 「PC로 보내기」로 만든 .json → 지금 프로젝트의 줄·클립·메모를 그걸로 바꿈(되돌리기 가능).
   원본 영상 경로는 PC 것을 그대로 두고, 폰 쪽 파일은 media 의 x_phone 에만 적음. */
const zlibP = require('zlib');

// ── 압축 없는(store) zip 쓰기: 큰 영상도 메모리에 다 안 올리고 파일에서 바로 이어 씀 ──
async function writeStoreZip(outFile, entries) {   // entries: [{ name, file? , data?(Buffer) }]
  const crcOf = async (e) => {
    if (e.data) return { crc: zlibP.crc32(e.data) >>> 0, size: e.data.length };
    let crc = 0, size = 0;
    for await (const ch of fs.createReadStream(e.file, { highWaterMark: 1 << 20 })) { crc = zlibP.crc32(ch, crc); size += ch.length; }
    return { crc: crc >>> 0, size };
  };
  const out = fs.openSync(outFile, 'w');
  let pos = 0;
  const put = (buf) => { fs.writeSync(out, buf, 0, buf.length, pos); pos += buf.length; };
  const cd = [];
  try {
    for (const e of entries) {
      const { crc, size } = await crcOf(e);
      if (pos + size > 0xFFFFFFF0) throw new Error('파일이 4GB를 넘어요 — 쓰는 영상 구간을 줄여 주세요');
      const name = Buffer.from(e.name, 'utf8'), off = pos;
      const h = Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8);
      h.writeUInt32LE(0, 10); h.writeUInt32LE(crc, 14); h.writeUInt32LE(size, 18); h.writeUInt32LE(size, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
      put(h); put(name);
      if (e.data) put(e.data);
      else for await (const ch of fs.createReadStream(e.file, { highWaterMark: 1 << 20 })) put(ch);
      cd.push({ name, crc, size, off });
    }
    const cdStart = pos;
    for (const c of cd) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(0, 10);
      h.writeUInt32LE(0, 12); h.writeUInt32LE(c.crc, 16); h.writeUInt32LE(c.size, 20); h.writeUInt32LE(c.size, 24); h.writeUInt16LE(c.name.length, 28);
      h.writeUInt32LE(c.off, 42);
      put(h); put(c.name);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(cd.length, 8); end.writeUInt16LE(cd.length, 10); end.writeUInt32LE(pos - cdStart, 12); end.writeUInt32LE(cdStart, 16);
    put(end);
  } finally { fs.closeSync(out); }
}

// 클립이 쓰는 원본 구간 → 미디어마다 합친 구간 (앞뒤 2초 여유, 8초 안쪽 틈은 이어 붙임)
function phoneRanges(rootP) {
  const by = new Map();
  for (const c of allClipsDeep(rootP.clips)) {
    if (c.type !== 'video' && c.type !== 'audio') continue;
    const s = Math.max(0, (c.in || 0) - 2), e = (c.in || 0) + c.dur * (c.speed || 1) + 2;
    if (!by.has(c.mediaId)) by.set(c.mediaId, []);
    by.get(c.mediaId).push([s, e]);
  }
  for (const [k, list] of by) {
    list.sort((a, b) => a[0] - b[0]);
    const m = [];
    for (const r of list) { const l = m[m.length - 1]; if (l && r[0] - l[1] < 8) l[1] = Math.max(l[1], r[1]); else m.push([...r]); }
    by.set(k, m);
  }
  return by;
}

async function exportForPhone(outPath) {   // outPath 를 주면 저장 창 없이 (MCP export_phone) — 결과 { file, mb } (실패면 throw)
  if (homeOpen || !root) { if (outPath) throw new Error('프로젝트가 안 열려 있어요'); toast('프로젝트를 연 뒤에 보낼 수 있어요'); return; }
  const out = outPath || await ipcRenderer.invoke('save-file', { title: '폰으로 보낼 파일 저장', defaultPath: path.join(PATHS.videos, (root.name || '프로젝트').replace(/[\\/:*?"<>|]/g, '_') + '.kangcut.zip'), filters: [{ name: '강냉컷 폰 파일', extensions: ['zip'] }] });
  if (!out) return;
  const work = path.join(PATHS.userData, 'cache', 'phone_' + uid());
  fs.mkdirSync(path.join(work, 'media'), { recursive: true });
  const p = JSON.parse(serialize());
  const used = new Set(allClipsDeep(p.clips).map(c => c.mediaId).filter(Boolean));
  const ranges = phoneRanges(p);
  const entries = [];
  const jobs = [];
  for (const m of p.media) {
    if (!used.has(m.id)) continue;
    const src = resolveMediaPath(m);
    if (!src || !fs.existsSync(src)) continue;
    if (m.type === 'image') {
      const f = 'media/' + m.id + path.extname(src).toLowerCase();
      entries.push({ name: f, file: src }); m.x_phone = { file: f };
    } else if (m.type === 'audio') {
      const f = 'media/' + m.id + '.m4a';
      jobs.push({ label: m.name, args: ['-y', '-i', src, '-vn', '-c:a', 'aac', '-b:a', '128k', path.join(work, f)], f });
      m.x_phone = { file: f };
    } else if (m.type === 'video') {
      const segs = [];
      (ranges.get(m.id) || []).forEach(([s, e], i) => {
        e = Math.min(e, m.duration || e);
        if (e - s < 0.05) return;
        const f = `media/${m.id}_${i}.mp4`;
        const vf = "scale='if(gt(iw,ih),min(1280,iw),-2)':'if(gt(iw,ih),-2,min(1280,ih))'" + ((m.fps || 30) > 31 ? ',fps=30' : '');
        jobs.push({ label: `${m.name} (${i + 1})`, args: ['-y', '-ss', s.toFixed(3), '-t', (e - s).toFixed(3), '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-g', '15', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', path.join(work, f)], f });
        segs.push({ s: +s.toFixed(3), e: +e.toFixed(3), file: f });
      });
      m.x_phone = { segs };
    }
  }
  // 글꼴: 자막이 쓰는 이름 → 파일
  const fams = new Set();
  for (const c of allClipsDeep(p.clips)) if (c.type === 'text') { fams.add(c.font || 'GmarketSansTTFMedium'); for (const x of c.fontSpans || []) fams.add(x.font); }
  const fonts = [];
  let fi = 0;
  for (const fam of fams) { const fp = fontFiles.get(fam); if (fp && fs.existsSync(fp)) { const f = `fonts/${fi++}${path.extname(fp).toLowerCase()}`; entries.push({ name: f, file: fp }); fonts.push({ family: fam, file: f }); } }
  const myFx = path.join(PATHS.userData, 'my-effects.js');
  if (fs.existsSync(myFx)) entries.push({ name: 'my-effects.js', file: myFx });
  try {
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      toast(`폰용 파일 만드는 중 ${i + 1}/${jobs.length} — ${j.label}`, 60000);
      const r = await run(j.args);
      if (r.code !== 0) throw new Error(`${j.label} 변환 실패: ${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
      entries.push({ name: j.f, file: path.join(work, j.f) });
    }
    p.x_phoneFrom = { folder: projFolder ? path.basename(projFolder) : null, name: root.name, made: Date.now() };
    entries.unshift({ name: 'manifest.json', data: Buffer.from(JSON.stringify({ app: 'kangcut', v: 1, name: root.name, fonts, made: Date.now() })) });
    entries.unshift({ name: 'project.json', data: Buffer.from(JSON.stringify(p)) });
    toast('파일 하나로 묶는 중…', 60000);
    await writeStoreZip(out, entries);
    const mb = (fs.statSync(out).size / 1048576).toFixed(0);
    toast(`폰으로 보낼 파일을 만들었어요 (${mb}MB): ${path.basename(out)} — 폰에 옮긴 뒤 강냉컷 앱 「가져오기」로 여세요`, 8000);
    if (!outPath) try { require('electron').shell.showItemInFolder(out); } catch { }
    return { file: out, mb: +mb };
  } catch (e) {
    reportError('phone-export', e); toast('폰으로 보내기 실패: ' + (e.message || e), 8000);
    if (outPath) throw e;
  } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch { } }
}

async function importFromPhone() {
  if (homeOpen || !root) { toast('폰에서 고친 프로젝트를 먼저 PC에서 연 뒤에 가져오세요'); return; }
  const [f] = await ipcRenderer.invoke('open-files', { title: '폰에서 고친 파일 (.json)', filters: [{ name: '강냉컷 폰에서 고친 것', extensions: ['json'] }], defaultPath: PATHS.videos });
  if (!f) return;
  let d;
  try { d = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch (e) { toast('파일을 못 읽었어요: ' + e.message); return; }
  const p = d && d.format === 'kangcut-phone' ? d.project : null;
  if (!p || !Array.isArray(p.clips) || !Array.isArray(p.tracks)) { toast('폰 앱 「PC로 보내기」로 만든 파일이 아니에요'); return; }
  const from = p.x_phoneFrom || {}, here = projFolder ? path.basename(projFolder) : null;
  if (from.folder && here && from.folder !== here) {
    const r = await ipcRenderer.invoke('confirm', { type: 'warning', buttons: ['그래도 가져오기', '취소'], defaultId: 1, cancelId: 1, message: `이 파일은 「${from.name || '다른 프로젝트'}」에서 보낸 거예요.`, detail: `지금 연 프로젝트는 「${root.name}」이에요. 가져오면 지금 프로젝트의 클립이 폰 것으로 바뀌어요(되돌리기 가능).` });
    if (r !== 0) return;
  }
  const missing = allClipsDeep(p.clips).filter(c => c.mediaId && !mediaById(c.mediaId));
  if (missing.length) { toast(`이 프로젝트에 없는 영상·소리를 쓰는 클립이 ${missing.length}개 있어요 — 보낸 프로젝트에서 가져오세요`, 6000); return; }
  const before = snapshot();
  if (scopePath.length) setRoot(root);
  root.tracks = p.tracks; root.clips = p.clips; if (Array.isArray(p.notes)) root.notes = p.notes;
  undoStack.push(before); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0;   // 줄 연동(applyLinkage)은 건너뜀 — 폰에서 고친 그대로
  setDirty();
  selection = []; renderTimeline(); renderInspector(); requestDraw();
  toast(`폰에서 고친 것을 가져왔어요 (클립 ${p.clips.length}개) — Ctrl+Z 로 되돌릴 수 있어요`, 5000);
}

{ const b = document.getElementById('btnToPhone'); if (b) b.onclick = () => { $('#menuPop').classList.add('hidden'); exportForPhone(); }; }
{ const b = document.getElementById('btnFromPhone'); if (b) b.onclick = () => { $('#menuPop').classList.add('hidden'); importFromPhone(); }; }
