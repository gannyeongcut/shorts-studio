// ───────────────────────── 무거운 구간 미리 그려 두기 (2026-12-22 사용자) ─────────────────────────
// 효과가 겹쳐 재생이 버벅이는 구간을 render.js 로 미리 그려 짧은 영상으로 저장해 두고, 「재생 중에만」 그걸 틂.
// 멈춰 있을 때와 내보내기는 늘 그 자리에서 그림. 구간 내용이 바뀌면 이름(key)이 달라져 저절로 안 쓰임 (되돌리면 다시 쓰임)
// OpenReel 의 render cache 생각을 빌림 (코드 복사 없음)
const PRE = (() => {
  const CHUNK = 4, MAX_BYTES = 2e9;                        // 4초씩 나눠 그림 — 한 곳을 고쳐도 그 언저리만 다시
  const dir = () => path.join(PATHS.userData, 'render-cache');
  const range = (k) => { const F = fps(), end = R.projectDuration(project), a = Math.round(k * CHUNK * F) / F; return [a, Math.min(Math.round((k + 1) * CHUNK * F) / F, Math.round(end * F) / F)]; };
  const count = () => Math.ceil(R.projectDuration(project) / CHUNK - 1e-6);
  let files = null, keys = new Map(), keyProj = null, dirtyKeys = true;
  const heavy = new Map();                                  // 칸 → 버벅였을 때의 key
  const list = () => { if (!files) { try { files = new Set(fs.readdirSync(dir()).filter(f => /^[0-9a-f]+\.mp4$/.test(f))); } catch { files = new Set(); } } return files; };
  let codeStamp = '';
  // 이 칸의 그림을 정하는 것 전부 (앞뒤 2초 = 전환까지). 소리만 바뀐 건 안 넣음
  const SKIP = new Set(['volume', 'muted', 'noAudio', 'name']);
  function keyOf(k) {
    if (dirtyKeys || keyProj !== project) { keys = new Map(); keyProj = project; dirtyKeys = false; }
    if (keys.has(k)) return keys.get(k);
    if (!codeStamp) codeStamp = [path.join(__dirname, 'render.js'), R.stickersFile()].filter(Boolean).map(f => fs.statSync(f).mtimeMs).join();
    const [a, b] = range(k), ids = new Set();
    const clips = project.clips.filter(c => c.type !== 'audio' && c.start < b + 2 && c.start + c.dur > a - 2);
    const json = JSON.stringify([codeStamp, stageScale(), project.width, project.height, fps(), a, b, project.tracks.map(t => [t.id, !!t.hidden]), clips],
      (n, v) => { if (n[0] === '_' || SKIP.has(n)) return undefined; if (n === 'mediaId' && v) ids.add(v); return v; });
    const med = [...ids].map(id => { const m = mediaById(id); return m ? proxyPathFor(resolveMediaPath(m)) : id; });   // 경로·크기·고친 시각이 들어간 이름
    const key = require('crypto').createHash('sha1').update(json + med.join()).digest('hex').slice(0, 24);
    keys.set(k, key); return key;
  }
  const ready = (k) => list().size > 0 && list().has(keyOf(k) + '.mp4');
  const isHeavy = (k) => heavy.has(k) && heavy.get(k) === keyOf(k);

  // ── 재생: 그려 둔 칸이면 그 영상을 재생 시각에 맞춰 돌림 ──
  const els = new Map();                                    // key → <video>
  const dropEls = (keep) => { for (const [k, v] of els) if (!keep || !keep.has(k)) { v.pause(); v.removeAttribute('src'); v.load(); els.delete(k); } };
  let last = 0, slowK = -1, slowN = 0, playSince = 0, used = false;
  function tick() {
    if (!player.playing) { if (els.size) dropEls(); last = 0; playSince = 0; used = false; return; }
    const now = performance.now(), k = Math.floor(time / CHUNK + 1e-6);
    if (!playSince) playSince = now;
    // 실제로 화면이 밀린 칸을 표시 (막 틀었을 때·원본 찾느라 기다릴 때·창을 가렸을 때는 뺌)
    const gap = last ? now - last : 0; last = now;
    if (gap > Math.max(55, 1800 / fps()) && gap < 1000 && !used && !player.holding && !document.hidden && now - playSince > 500) {
      if (slowK !== k) { slowK = k; slowN = 0; }
      if (++slowN >= 3 && !isHeavy(k)) { heavy.set(k, keyOf(k)); paint(); }
    }
    const keep = new Set();
    for (const i of [k, k + 1]) {
      if (i >= count() || !ready(i)) continue;
      const [a] = range(i), key = keyOf(i); if (i !== k && a - time > 2) continue;
      keep.add(key);
      let v = els.get(key);
      if (!v) { v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = fileUrl(path.join(dir(), key + '.mp4')); els.set(key, v); }
      const want = Math.max(0, time - a) + (i === k ? 0.5 / fps() : 0);      // 칸 가운데를 겨눔 — 경계에서 앞뒤 장면이 안 섞이게
      if (i !== k || player.holding) { if (!v.paused) v.pause(); continue; }
      const off = v.currentTime - want;
      if (v.paused) { if (Math.abs(off) > 0.03 && !v.seeking) v.currentTime = want; v.play().catch(() => { }); }
      else if (Math.abs(off) > 0.25 && !v.seeking) v.currentTime = want;
      v.playbackRate = player.rate * (Math.abs(off) > 0.02 && Math.abs(off) < 0.25 ? (off > 0 ? 0.94 : 1.06) : 1);
    }
    dropEls(keep);
  }
  // 지금 칸의 그려 둔 장면. 아직 준비 전이거나 시각이 어긋났으면 null → 평소처럼 그 자리에서 그림
  function source() {
    used = false;
    if (!player.playing || !els.size) return null;
    const k = Math.floor(time / CHUNK + 1e-6), v = els.get(keyOf(k));
    if (!v || v.seeking || v.readyState < 2 || Math.abs(v.currentTime - (time - range(k)[0]) - 0.5 / fps()) > 1.6 / fps()) return null;
    used = true; return v;
  }

  // ── 그리기: 내보내기와 같은 방법(ClipDecoder + render.js)으로 한 칸씩 ──
  let job = null;
  async function renderChunk(k, j) {
    const key = keyOf(k), [a, b] = range(k), F = fps(), W = stage.width, H = stage.height;
    const snap = JSON.parse(JSON.stringify({ width: project.width, height: project.height, fps: project.fps, tracks: project.tracks, clips: project.clips }));
    const media = new Map();
    const leaf = R.leafClips(snap).filter(c => c.start - (c._pre || 0) < b && c.start + c.dur + (c._post || 0) > a);
    for (const c of leaf) if (c.mediaId) media.set(c.mediaId, mediaById(c.mediaId));
    for (const c of leaf) if (c.type === 'image' && media.get(c.mediaId)) await loadImage(resolveMediaPath(media.get(c.mediaId)));
    const hw = await hwEncoder(), out = path.join(dir(), key + '.mp4'), tmp = path.join(dir(), key + '.' + process.pid + '.part');
    const vc = hw === 'h264_nvenc' ? ['-c:v', hw, '-preset', 'p4', '-rc', 'vbr', '-cq', '18', '-b:v', '0'] : hw === 'h264_qsv' ? ['-c:v', hw, '-global_quality', '18']
      : hw === 'h264_amf' ? ['-c:v', hw, '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20'] : hw === 'h264_videotoolbox' ? ['-c:v', hw, '-q:v', '78', '-allow_sw', '0'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16'];
    const enc = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(F), '-i', 'pipe:0',
      '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709', ...vc, '-g', '15', '-bf', '0', '-an', '-movflags', '+faststart', '-f', 'mp4', tmp], { windowsHide: true });
    let closed = false, err = ''; enc.stderr.on('data', d => err += d); enc.stdin.on('error', () => { });
    const done = new Promise(r => { enc.on('error', (e) => { closed = true; err += e; r(-1); }); enc.on('close', c => { closed = true; r(c); }); });
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true }), decs = new Map();
    let ok = false;
    try {
      const n0 = Math.round(a * F), n1 = Math.round(b * F);
      for (let n = n0; n < n1; n++) {
        while (player.playing && !j.stop) await new Promise(r => setTimeout(r, 200));   // 재생 중엔 쉼 — 재생이 먼저
        if (j.stop || closed) break;
        const t = n / F, src = new Map();
        for (const c of leaf) {
          if (c.type !== 'video' || c._hidden || (snap.tracks.find(x => x.id === c.track) || {}).hidden) continue;
          if (t < c.start - (c._pre || 0) - 1e-3 || t >= c.start + c.dur + (c._post || 0) - 1e-3) continue;
          const m = media.get(c.mediaId); let d = decs.get(c.id);
          if (!d && m && m.w && fs.existsSync(resolveMediaPath(m))) {
            const skip = clamp(a - c.start, 0, Math.max(0, c.dur - 0.1));   // 칸이 컷 중간에서 시작하면 거기서부터 읽음
            d = new ClipDecoder({ ...c, in: c.in + skip * (c.speed || 1), dur: c.dur - skip }, m, F, visibleRegion(c, m, snap.width, snap.height), 1, await guessMatrix(resolveMediaPath(m)));
            d.skip = skip; decs.set(c.id, d); j.procs.add(d.p); d.p.on('close', () => j.procs.delete(d.p));
          }
          if (d) src.set(c.id, await Promise.race([d.frameAt((c._post && t >= c.start + c.dur - 1e-3 ? c.dur - 1 / F : t - c.start) - d.skip), j.stopP]));
        }
        if (j.stop) break;
        R.renderFrame(ctx, snap, t, (c) => {
          if (c.type === 'video') return src.get(c.id) || null;
          const m = media.get(c.mediaId), im = m && imageNow(resolveMediaPath(m)); return im ? { src: im, w: im.naturalWidth, h: im.naturalHeight } : null;
        }, { scale: stageScale() });
        const data = ctx.getImageData(0, 0, W, H).data;
        if (!enc.stdin.write(Buffer.from(data.buffer, data.byteOffset, data.length))) await Promise.race([new Promise(r => enc.stdin.once('drain', r)), done, j.stopP]);
        await new Promise(r => setTimeout(r, 0));             // 그리는 동안에도 편집할 수 있게
      }
      ok = !j.stop && !closed;
    } finally {
      for (const d of decs.values()) d.kill();
      if (ok) enc.stdin.end(); else enc.kill();
    }
    const code = await done;
    if (!ok || code !== 0) { try { fs.unlinkSync(tmp); } catch { } if (!j.stop) throw new Error(err.slice(-200) || 'ffmpeg ' + code); return; }
    await renameRetry(tmp, out); list().add(key + '.mp4');
  }
  async function run(ks) {
    if (job || !ks.length) return;
    let stopRes; const j = job = { stop: false, procs: new Set(), stopP: new Promise(r => { stopRes = r; }) };
    j.cancel = () => { j.stop = true; stopRes(null); for (const p of j.procs) try { p.kill(); } catch { } };
    const where = projFolder + '|' + scopePath.length;
    try {
      fs.mkdirSync(dir(), { recursive: true });
      const free = await ipcRenderer.invoke('free-space', PATHS.userData);
      if (free >= 0 && free < 1e9) { toast('디스크 공간이 모자라서 미리 그려 두지 못해요', 5000); return; }
      await ensureAllFonts();
      for (let i = 0; i < ks.length && !j.stop; i++) {
        if (homeOpen || projFolder + '|' + scopePath.length !== where) { j.cancel(); break; }   // 다른 프로젝트로 갔으면 그만
        if (ks[i] >= count() || ready(ks[i])) continue;
        j.now = ks[i]; paint(); toast(`미리 그리는 중 ${i + 1}/${ks.length}`, 60000);
        await renderChunk(ks[i], j); paint();
      }
      toast(j.stop ? '미리 그리기를 멈췄어요' : '미리 그리기 끝 — 초록 줄이 있는 곳은 가볍게 재생돼요', 3000);
      trim();
    } catch (e) { console.warn(e); toast('미리 그리지 못했어요: ' + e.message, 5000); }
    finally { job = null; paint(); }
  }
  // 오래 안 쓴 것부터 지움. 창을 여러 개 켜면 다른 창이 만든 것도 있어서 목록을 새로 읽음
  function trim() {
    files = null; let sum = 0;
    const fl = [...list()].map(f => { try { const s = fs.statSync(path.join(dir(), f)); return { f, n: s.size, t: s.mtimeMs }; } catch { return null; } }).filter(Boolean).sort((x, y) => y.t - x.t);
    for (const x of fl) { sum += x.n; if (sum > MAX_BYTES) { try { fs.unlinkSync(path.join(dir(), x.f)); list().delete(x.f); } catch { } } }
  }
  function clear() { dropEls(); for (const f of [...list()]) try { fs.unlinkSync(path.join(dir(), f)); } catch { } files = null; heavy.clear(); paint(); toast('그려 둔 것을 지웠어요'); }

  // ── 시간자 위 줄: 노랑 = 버벅였던 곳, 초록 = 그려 둔 곳 ──
  function paint() {
    tlRuler.querySelectorAll('.pre-bar').forEach(e => e.remove());
    if (homeOpen || !project || (!heavy.size && !list().size && !job)) return;
    for (let k = 0, n = count(); k < n; k++) {
      const st = ready(k) ? 'ok' : job && job.now === k ? 'busy' : isHeavy(k) ? 'heavy' : ''; if (!st) continue;
      const [a, b] = range(k), d = document.createElement('div'); d.className = 'pre-bar ' + st;
      d.style.left = a * pps + 'px'; d.style.width = (b - a) * pps + 'px'; tlRuler.appendChild(d);
    }
  }
  let staleT = null;
  function stale() { dirtyKeys = true; clearTimeout(staleT); staleT = setTimeout(paint, 250); }
  const chunksOf = (a, b) => { const o = []; for (let k = Math.floor(a / CHUNK + 1e-6); k < Math.min(count(), Math.ceil(b / CHUNK - 1e-6)); k++) o.push(k); return o; };
  $('#tPre').onclick = () => {
    const r = $('#tPre').getBoundingClientRect(), todo = (ks) => ks.filter(k => !ready(k));
    const hv = todo([...heavy.keys()].filter(k => k < count() && isHeavy(k)).sort((x, y) => x - y));
    const cs = project.clips.filter(c => selection.includes(c.id));
    const sel = cs.length ? todo(chunksOf(Math.min(...cs.map(c => c.start)), Math.max(...cs.map(clipEnd)))) : [];
    const all = todo(chunksOf(0, R.projectDuration(project)));
    popMenu(job ? [['미리 그리기 멈추기', '', true, () => job && job.cancel()]] : [
      [`버벅인 곳 미리 그리기${hv.length ? ` (약 ${hv.length * CHUNK}초)` : ''}`, '', hv.length > 0, () => run(hv)],
      [`고른 클립 구간 미리 그리기${sel.length ? ` (약 ${sel.length * CHUNK}초)` : ''}`, '', sel.length > 0, () => run(sel)],
      ['전체 미리 그리기', '', all.length > 0, () => run(all)],
      '-', ['그려 둔 것 모두 지우기', '', list().size > 0, clear]], r.left, r.bottom + 4);
  };
  return { tick, source, paint, stale, run, clear, ready, isHeavy, keyOf, range, get busy() { return !!job; }, get els() { return els; } };
})();
