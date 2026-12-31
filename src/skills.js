'use strict';
/* 강냉컷 — 스킬: 자주 하는 일을 버튼으로 모아 둔 왼쪽 「클로드」 탭 (C 키, 2026-12-30 사용자)
   · 목록은 userData/skills.json — 껐다 켜도 그대로. run = 고급 기능(src/advanced/ 의 파일, 앱이 바로 함), tpl = 내 템플릿 깔기, ops = 적어 둔 편집 명령을 앱이 바로 함(셋 다 토큰 0), ask = Claude 가 함(요금제 사용량), ask + pick = Claude 가 문구 후보를 내고 사용자가 골라 넣음(skillSuggest)
   · 「+ 새 스킬」에 말로 적으면 Claude 가 이름을 짓고 ops 나 ask 로 만들어 버튼으로 저장(makeSkill). 다른 Claude 세션은 MCP skill_add 로 더함
   · ask 는 Claude Code 명령줄을 한 번 돌리고 끝 — 이 창의 프로젝트 편집·화면 확인만. 요금제 로그인으로만(API 키로 붙으면 끔) */

// ── 고급 기능: src/advanced/ 의 파일 하나 = 버튼 하나. 폴더에 넣으면 저절로 뜸 (넣는 법 = src/advanced/README.md) ──
const SKILL_BASE = [], SKILL_BROKEN = [];
function addSkill(d) {
  const f = document.currentScript ? decodeURIComponent(document.currentScript.src.split('/').pop()) : d && d.id;
  const bad = !d || !/^[a-z][a-z0-9-]*$/.test(d.id || '') ? 'id 는 영어 소문자로' : SKILL_BASE.some(b => b.id === d.id) ? '같은 id 가 이미 있음: ' + d.id : !d.name ? 'name 이 없음' : (typeof d.run === 'function') === !!d.ask ? 'run 이나 ask 중 하나만' : '';
  if (bad) { SKILL_BROKEN.push(`${f}: ${bad}`); console.error('고급 기능', f, bad); return; }
  SKILL_BASE.push({ order: 100, ...d, file: f }); SKILL_BASE.sort((x, y) => x.order - y.order);
}
(() => {
  const dir = path.join(__dirname, 'advanced'); let l = []; try { l = fs.readdirSync(dir).filter(f => /^[^_.].*\.js$/.test(f)).sort(); } catch { }
  for (const f of l) {
    const s = document.createElement('script'); s.src = 'advanced/' + encodeURIComponent(f); s.async = false;   // 하나가 틀려도 나머지는 그대로 뜸
    s.onload = s.onerror = () => { if (!SKILL_BASE.some(b => b.file === f) && !SKILL_BROKEN.some(x => x.startsWith(f + ':'))) SKILL_BROKEN.push(f + ': 파일이 틀려서 못 읽음'); };
    document.body.appendChild(s);
  }
})();
// 고급 기능의 run(cs, k) 이 받는 도구 상자
const SKILL_KIT = {
  busy: (text) => skillBusy(text),                       // 오래 걸리면 알림줄 (끝나면 저절로 꺼짐)
  async edit(fn) {                                       // 고치기는 전부 이 안에서 — ⌘Z 한 번에 돌아가고, 틀리면 통째로 취소
    const b = snapshot();
    try { await fn(); } catch (e) { root = JSON.parse(b); applyScope(); afterLoad(); throw e; }
    commit(b); renderTimeline(); renderInspector(); requestDraw();
  },
};

// ── 저장: 고급 기능은 바꾼 것(이름·할 일·뺌)만 적어 둠 → 파일을 고치면 버튼도 새것으로. 내 스킬·템플릿은 통째로 ──
const skillFile = () => path.join(PATHS.userData, 'skills.json');
function loadSkills() {
  let l = null; try { l = JSON.parse(fs.readFileSync(skillFile(), 'utf8')); } catch { }
  if (!Array.isArray(l)) l = [];
  const own = l.filter(s => s.tpl || s.ops || (s.ask && !s.base));
  return [...SKILL_BASE.map(b => ({ ...b, ...l.find(s => s.base === b.id) })), ...own, ...l.filter(s => s.base && !SKILL_BASE.some(b => b.id === s.base)).map(s => ({ ...s, gone: true }))];
}
function saveSkills(l) {
  const out = l.map(s => {
    if (s.gone) return { ...s, gone: undefined };   // 이 판에 없는 고급 기능의 설정도 남겨 둠
    const b = SKILL_BASE.find(b => b.id === s.id); if (!b) return s;
    const d = { base: b.id, ...(s.name !== b.name ? { name: s.name } : {}), ...(s.ask !== b.ask ? { ask: s.ask } : {}), ...(s.off ? { off: true } : {}) };
    return Object.keys(d).length > 1 ? d : null;
  }).filter(Boolean);
  const f = skillFile(); fs.writeFileSync(f + '.tmp', JSON.stringify(out, null, 1)); fs.renameSync(f + '.tmp', f);
}

// ── Claude 가 하는 것 (한 번 돌리고 끝) ──
const SKILL_TOOLS = ['state', 'clips', 'clip', 'seek', 'select', 'snapshot', 'edit', 'undo', 'check'];
const SKILL_NO = ['open', 'new_project', 'import_media', 'export', 'export_phone', 'export_status', 'notes', 'note_done', 'note_add', 'edit_log', 'redo', 'save', 'skill_add'];
const SKILL_PROMPT = `너는 쇼츠 편집기 「강냉컷」의 스킬 버튼이 부른 편집 도우미다. 사용자가 저장해 둔 일을 지금 열린 프로젝트에 한 번 하고 끝낸다. 되물을 수 없다.
- 답은 한국어 한 문장(60자 안쪽). 마크다운·클립 id·도구 이름은 쓰지 않는다.
- [지금] 줄은 앱이 붙인 것: 재생 위치와 고른 클립. 「고른 컷」「이거」는 그걸 가리킨다.
- 시킨 것만 한다. 고치기는 edit 한 번에 묶는다(되돌리기 한 번으로 돌아가게).
- 고치기 전에 그 자리 clips(from, to)로 지금 값을 본다. 화면이 바뀌면 snapshot(width 360)으로 확인한다.
- 정할 수 없으면 고치지 말고 왜 못 했는지 말한다. 확인한 대로만 말한다.`;
const skillHome = () => ['shorts-work', ''].map(d => path.join(os.homedir(), d)).find(d => fs.existsSync(d));   // 쇼츠 규칙 문서(*.md)가 있는 작업 폴더
function skillSpawn(args) {
  const win = process.platform === 'win32', home = os.homedir();
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) delete env[k];
  if (process.platform === 'darwin') env.PATH = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), env.PATH].join(':');   // Finder·Dock 으로 켜면 PATH 에 없음
  const cwd = skillHome();
  return spawn(process.env.SHORTS_CLAUDE_CMD || 'claude', args, { cwd, env, shell: win, windowsHide: true });
}
function skillWatch(proc, name, say, done, make) {   // 돌아가는 동안 알림줄, 끝나면 done(결과)
  const r = skillRun = { proc, folder: projFolder, name, make, since: Date.now(), doing: '생각하는 중' }; let buf = '', err = '', out = null;
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8'); proc.stdin.on('error', () => { });
  proc.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      let j = null; try { j = JSON.parse(buf.slice(0, i)); } catch { } buf = buf.slice(i + 1); if (!j) continue;
      if (j.type === 'system' && j.subtype === 'init' && j.apiKeySource && j.apiKeySource !== 'none') { err = 'APIKEY'; skillStop(); }
      else if (j.type === 'assistant') for (const b of j.message.content || []) { if (b.type === 'tool_use') r.doing = { snapshot: '화면 보는 중', edit: '고치는 중' }[b.name.replace('mcp__gangnaengcut__', '')] || '살펴보는 중'; }
      else if (j.type === 'result') out = j;
    }
  });
  proc.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
  proc.on('error', (e) => { err = e.code || e.message; if (e.code === 'ENOENT') proc.emit('close', 1); });
  proc.on('close', () => {
    if (skillRun !== r) return; skillRun = null; skillBusy('');
    if (err === 'APIKEY') toast('API 키로 연결돼서 껐어요 — 터미널에서 「claude auth login」으로 요금제 계정에 로그인해 주세요', 8000);
    else if (r.stopped) toast(make ? '멈췄어요' : '멈췄어요 — 그때까지 고친 건 남아 있어요', 3000);
    else if (out && !out.is_error) done(out);
    else toast(skillWhy(String(out && (out.result || (out.errors || []).join(' ') || out.subtype) || err)), 8000);
  });
  proc.stdin.write(say); proc.stdin.end(); skillTick();
}
let skillRun = null;   // { proc, folder, name, since, doing, stopped }
const winQ = (x) => process.platform === 'win32' && /[\s()*]/.test(x) ? `"${x}"` : x;   // 윈도우는 claude.cmd 라 shell 로
const winJson = (o) => process.platform === 'win32' ? JSON.stringify(JSON.stringify(o)) : JSON.stringify(o);
const skillTmp = (name, data) => { const f = path.join(PATHS.userData, name); fs.writeFileSync(f, data); return winQ(f); };
function skillArgs(prompt, tools, effort) {   // 열린 프로젝트에 붙어서 도는 Claude 한 번
  const folder = projFolder;
  const mcp = skillTmp(`skill_mcp_${PATHS.winId}.json`, JSON.stringify({ mcpServers: { gangnaengcut: { type: 'stdio', command: 'node', args: [path.join(__dirname, '..', 'mcp', 'server.js')], alwaysLoad: true, env: { GANNYEONGCUT_CONTROL: path.join(PATHS.userData, 'control.json'), GANNYEONGCUT_WIN: String(PATHS.winId), GANNYEONGCUT_FOLDER: folder } } } }));   // 이 창·이 프로젝트에만 붙게 (mcp/server.js 의 PIN)
  return ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--model', CLAUDE_MODELS.sonnet.id, '--append-system-prompt-file', prompt,
    '--strict-mcp-config', '--mcp-config', mcp, '--settings', skillTmp('skill_settings.json', '{"disableAllHooks":true}'), '--permission-mode', 'default', '--disable-slash-commands', '--max-budget-usd', '1', '--effort', effort, '--tools', 'Read', '--add-dir', winQ(path.join(__dirname, '..', 'mcp')),
    '--allowedTools', ...tools.map(t => 'mcp__gangnaengcut__' + t), '--disallowedTools', ...[...SKILL_TOOLS, ...SKILL_NO].filter(t => !tools.includes(t)).map(t => 'mcp__gangnaengcut__' + t)];
}
function skillAsk(s) {
  if (skillRun) { toast('앞의 스킬이 아직 돌고 있어요'); return; }
  skillWatch(skillSpawn(skillArgs(skillTmp('skill_prompt.md', SKILL_PROMPT), SKILL_TOOLS, 'low')), s.name, skillNow() + '\n' + skillTexts() + '\n[시킨 일] ' + s.ask, (out) => toast(`${s.name}: ${String(out.result || '끝났어요').trim().slice(0, 160)}`, 7000));
}
// ── 문구 후보를 받아 골라 넣기 (제목·번역·자막 문구 — 바로 안 고치고 먼저 보여 줌) ──
const PICK_SCHEMA = { type: 'object', additionalProperties: false, required: ['say', 'options'], properties: { say: { type: 'string' }, options: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'note', 'ops'], properties: { text: { type: 'string' }, note: { type: 'string' }, ops: { type: 'array', items: { type: 'object' } } } } } } };
const PICK_PROMPT = `너는 쇼츠 편집기 「강냉컷」의 스킬 버튼이 부른 글쓰기 도우미다. 직접 고치지 못한다. 후보를 내면 앱이 보여 주고, 사용자가 누른 것만 앱이 넣는다. 되물을 수 없다.
- options: 서로 다른 후보. 시킨 일에 개수가 없으면 5개(전체 번역처럼 답이 하나로 모이는 일은 1~2개).
  - text: 화면에 보일 문구 그대로. 여러 자막을 한꺼번에 바꾸는 후보면 줄마다 하나씩.
  - note: 한국어가 아닌 문구면 한국어 뜻, 아니면 고른 까닭 짧게(30자 안쪽).
  - ops: 누르면 할 편집. 글 바꾸기 {"op":"set","id":"자막 id","text":"새 글"}, 새 자막 {"op":"add_text","text":"…","start":초,"dur":초,"like":"모양 따올 자막 id"}. 두 줄로 된 제목이 자막 둘이면 둘 다. 바꿀 글과 비슷한 길이로 쓴다. 타임라인에 넣는 글이 아니면(태그, 유튜브 제목) [] — 누르면 복사된다.
- [지금] 고른 클립이 있으면 그것이 대상이다. 없으면 [자막] 목록에서 시킨 일에 맞는 것을 찾는다. 목록의 id 만 쓴다.
- 사실은 [자막]·파일 이름·화면에서 확인된 것만 쓴다. 이름·날짜·행동을 지어내지 않는다. 글만으로 모자랄 때만 snapshot(width 360)으로 화면을 본다(세 장까지).
- say: 사용자에게 할 말 한 문장. 할 수 없으면 options 를 비우고 까닭을 적는다.`;
let skillOut = null;   // { skill, folder, say, options, on: 넣은 후보, at: 그때 되돌리기 칸 수, root: 그때 모습 }
function skillTexts() {
  const f = (v) => +v.toFixed(2), l = [], walk = (cs, t0, tag) => { for (const c of [...cs].sort((a, z) => a.start - z.start)) { if (c.type === 'text') l.push(`${c.id} ${f(t0 + c.start)}~${f(t0 + c.start + c.dur)}초 ${tag}${JSON.stringify(c.text || '')}`); else if (c.clips) walk(c.clips, t0 + c.start, '(묶음 안) '); } };
  walk(project.clips, 0, '');
  const v = [...new Set(project.clips.map(c => mediaById(c.mediaId)).filter(m => m && m.type !== 'audio').map(m => m.name))];
  return `[작업 이름] ${root.name || ''}\n[영상 파일] ${v.slice(0, 20).join(' | ') || '없음'}\n[자막]\n${l.slice(0, 150).join('\n') || '없음'}`;
}
function skillSuggest(s) {
  if (skillRun) { toast('앞의 스킬이 아직 돌고 있어요'); return; }
  const t0 = time, folder = projFolder;
  skillWatch(skillSpawn([...skillArgs(skillTmp('skill_pick.md', PICK_PROMPT), ['clips', 'clip', 'snapshot'], 'medium'), '--json-schema', winJson(PICK_SCHEMA)]), s.name, skillNow() + '\n' + skillTexts() + '\n[시킨 일] ' + s.ask, (out) => {
    if (time !== t0) seek(t0);   // 화면을 보느라 옮긴 재생 위치를 제자리로
    const r = skillJson(out); if (!r || !Array.isArray(r.options)) { toast(s.name + ': 후보를 못 받았어요 — 다시 눌러 주세요', 5000); return; }
    const options = r.options.filter(o => o && o.text && (o.ops || []).every(x => x && SKILL_OPS.includes(x.op)));
    if (!options.length) { toast(`${s.name}: ${r.say || '낼 후보가 없어요'}`, 7000); return; }
    skillOut = { skill: s, folder, say: r.say || '', options, on: -1 }; openSkills();
  });
}
const skillJson = (out) => { if (out.structured_output) return out.structured_output; try { return JSON.parse(String(out.result).replace(/^[^{]*|[^}]*$/g, '')); } catch { return null; } };
async function skillTake(i) {   // 후보 누름: 편집이면 넣기(다른 후보를 누르면 앞의 것은 빼고 바꿔 넣음), 아니면 복사
  const o = skillOut, p = o.options[i];
  if (!p.ops || !p.ops.length) { navigator.clipboard.writeText(p.text); o.on = i; renderSkills(); toast('복사했어요'); return; }
  if (o.on >= 0 && o.at === undoStack.length && o.root === JSON.stringify(root)) undo();
  try {
    await SKILL_KIT.edit(() => {
      const ids = []; for (const x of clone(p.ops)) applyOp(x, ids);
      for (const id of new Set(ids)) { const c = project.clips.find(k => k.id === id) || (innerClip(id) || {}).clip; if (c) shrinkText(c); }
    });
    o.on = i; o.at = undoStack.length; o.root = JSON.stringify(root); toast('넣었어요'); } catch (e) { o.on = -1; toast('못 넣었어요: ' + e.message, 5000); }
  renderSkills();
}
function shrinkText(c) {   // 새 글이 화면 폭을 넘으면 글자만 줄임 (짧으면 그대로)
  if (c.type !== 'text' || !(c.text || '').trim()) return;
  const b = R.textBounds(sctx, { ...c, boxW: 0 }, { x: 0, y: 0, scale: c.scale == null ? 1 : c.scale, rot: 0, opacity: 1 }, project.width, project.height), max = project.width * 0.95;
  if (b && b.w > max) c.size = +(c.size * max / b.w).toFixed(2);
}
function renderPick(pane) {
  const o = skillOut;
  pane.innerHTML = `<div class="lib-cap">${escapeHtml(o.skill.name)} · ${escapeHtml(o.say)}</div><div class="sk-pick">${o.options.map((p, i) => `<div class="sk-op${i === o.on ? ' on' : ''}" data-i="${i}"><b>${escapeHtml(p.text)}</b>${p.note ? `<p>${escapeHtml(p.note)}</p>` : ''}<i>${i === o.on ? (p.ops.length ? '넣음' : '복사함') : p.ops.length ? '넣기' : '복사'}</i></div>`).join('')}</div><div class="sk-foot"><button class="ms-b" data-a="again">다시 받기</button><button class="ms-b" data-a="close">닫기</button></div>`;
  pane.querySelectorAll('.sk-op').forEach(el => el.onclick = () => skillTake(+el.dataset.i));
  pane.querySelector('[data-a="again"]').onclick = () => runSkill(o.skill); pane.querySelector('[data-a="close"]').onclick = () => { skillOut = null; renderSkills(); };
}

// ── 적어 둔 편집 명령 (토큰 0) : "$id" 는 고른 클립마다, "$start+0.2" 처럼 그 클립의 지금 값에 더하기·빼기·곱하기·나누기 ──
const SKILL_OPS = ['set', 'shift', 'split', 'delete', 'add_text', 'add_effect', 'text_fx', 'global_speed'];
const SKILL_VAR = /^\$(id|ids|time|total|end|start|dur|in|speed|volume|x|y|scale|rot|opacity|size)(?:([+\-*/])(\d+(?:\.\d+)?))?$/;
function skillOps(s, cs) {
  const val = (v, c) => {
    if (Array.isArray(v)) return v.flatMap(x => x === '$ids' ? cs.map(k => k.id) : [val(x, c)]);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x, c)]));
    const m = typeof v === 'string' && v.match(SKILL_VAR); if (!m) return v; if (m[1] === 'id') return c.id; if (m[1] === 'ids') return cs.map(k => k.id);
    const n = m[1] === 'time' ? time : m[1] === 'total' ? contentEnd() : m[1] === 'end' ? clipEnd(c) : c[m[1]] ?? ({ speed: 1, volume: 1, scale: 1, opacity: 1 }[m[1]] || 0), k = +m[3];
    return !m[2] ? n : m[2] === '+' ? n + k : m[2] === '-' ? n - k : m[2] === '*' ? n * k : n / k;
  };
  const each = /"\$(id|end|start|dur|in|speed|volume|x|y|scale|rot|opacity|size)\b/;   // 클립마다 도는 명령
  return s.ops.flatMap(o => each.test(JSON.stringify(o)) ? cs.map(c => val(o, c)) : [val(o, cs[0])]);
}
const SKILL_KIND = { text: '글자', video: '영상', image: '이미지', audio: '소리', effect: '효과', compound: '묶음' };
function skillPick(s) {   // 스킬이 쓰는 종류의 고른 클립만. 모자라면 null
  const ty = s.types && s.types.length ? s.types : null, cs = selClips().filter(c => !ty || ty.includes(c.type)).sort((a, z) => a.start - z.start);
  if (cs.length < (+s.need || 0)) { toast(`${ty ? ty.map(t => SKILL_KIND[t] || t).join('·') + ' ' : ''}클립을 ${+s.need > 1 ? s.need + '개 이상' : '먼저'} 골라 주세요`); return null; }
  return cs;
}
function checkSkill(s) {   // 저장해도 되는 모양인지 — 틀리면 까닭
  if (!s || !String(s.name || '').trim()) return '이름이 없어요';
  if (!!(s.ops && s.ops.length) === !!String(s.ask || '').trim()) return 'ops 나 ask 중 하나만 있어야 해요';
  if (!s.ops || !s.ops.length) return '';
  if (s.pick) return 'pick 은 ask 와만 써요';
  for (const o of s.ops) if (!o || !SKILL_OPS.includes(o.op)) return '못 쓰는 명령: ' + (o && o.op);
  const bad = (JSON.stringify(s.ops).match(/"\$[^"]*"/g) || []).find(v => !SKILL_VAR.test(v.slice(1, -1)));
  if (bad) return '모르는 값: ' + bad;
  return !s.need && /"\$(?!time|total)/.test(JSON.stringify(s.ops)) ? '고른 클립을 쓰는데 need 가 꺼져 있어요' : '';
}
function putSkill(s, id) {   // 더하기(또는 id 자리 바꾸기). 버튼 이름을 돌려줌
  const bad = checkSkill(s); if (bad) throw new Error(bad);
  const l = loadSkills(), v = { id: id || 's' + uid(), name: String(s.name).trim().slice(0, 20), ...(s.tip ? { tip: String(s.tip) } : {}), ...(s.wish ? { wish: s.wish } : {}), need: !!s.need, ...(s.types && s.types.length ? { types: s.types } : {}), ...(s.ops && s.ops.length ? { ops: s.ops } : { ask: String(s.ask).trim(), ...(s.pick ? { pick: true } : {}) }) };
  const i = l.findIndex(x => x.id === id); if (i < 0) l.push(v); else l[i] = v; saveSkills(l); if (!$('#tab-claude').classList.contains('hidden') && !$('#skAsk')) renderSkills(); return v;
}
const MAKE_SCHEMA = { type: 'object', additionalProperties: false, required: ['name', 'tip', 'need', 'types', 'ops', 'ask', 'pick', 'docs'], properties: { pick: { type: 'boolean' }, docs: { type: 'array', items: { type: 'string' } }, name: { type: 'string' }, tip: { type: 'string' }, need: { type: 'boolean' }, types: { type: 'array', items: { type: 'string', enum: Object.keys(SKILL_KIND) } }, ops: { type: 'array', items: { type: 'object' } }, ask: { type: 'string' } } };
const MAKE_PROMPT = `너는 쇼츠 편집기 「강냉컷」의 스킬 버튼을 만든다. 사용자가 적은 「하고 싶은 일」을 다음에도 클릭 한 번으로 되는 버튼 하나로 만든다. 답은 정해진 JSON 하나.
- name: 버튼 이름, 한국어 8자 안팎. tip: 무엇을 하는지 한 줄(존댓말 해요체).
- ops 와 ask 중 하나만 채우고 다른 하나는 비운다([] 또는 "").
- ops = 앱이 바로 하는 편집 명령(누를 때 Claude 를 안 부름). 화면이나 내용을 볼 필요 없이 값이 정해지는 일이면 반드시 ops.
- ask = 누를 때마다 Claude 에게 줄 일. 화면을 봐야 하거나(인물 위치, 가려짐) 글 내용을 이해해야 하는(번역, 뜻 단위로 나누기) 일만. 시킨 것·건드리지 말 것·정할 수 없을 때 할 일을 두세 문장으로 분명히.
- pick: 문구를 새로 쓰는 일(제목, 번역, 자막 문구, 태그, 나레이션)은 true — 바로 고치지 않고 후보를 보여 주면 사용자가 골라 넣는다. 사용자가 「바로 넣어줘」라고 적었거나, 있는 글을 나누기만 하거나, 화면을 보고 맞추는 일은 false. ops 를 채우면 false.
- 글을 쓰거나 고치는 ask 면 먼저 [규칙 문서]에서 이름이 맞는 문서를 골라 Grep 으로 그 일에 해당하는 절을 찾고 그 부분만 Read 로 읽는다. 지킬 규칙과 본보기 문구 두세 개를 ask 에 그대로 옮겨 적고(누를 때는 문서를 안 보므로 ask 만 읽고도 할 수 있게, 1200자 안쪽), 읽은 문서 이름을 docs 에 적는다. 맞는 문서가 없거나 글 쓰는 일이 아니면 읽지 않고 docs 는 [].
- need: 고른 클립이 있어야 하면 true. 문구 후보를 내는 일은 앱이 자막 전체를 같이 주니, 「고른」이라는 말이 없으면 false. types: 쓰는 클립 종류(상관없으면 []). 글자=text 영상=video 이미지=image 소리=audio 효과=effect 묶음=compound.
- ops 에 쓸 수 있는 명령은 ${SKILL_OPS.join(', ')} 뿐. 값에 "$id"(고른 클립마다 한 번씩), "$ids"(고른 클립 전부), "$time"(재생 위치), "$total"(영상 끝), 그리고 그 클립의 지금 값 "$start" "$end" "$dur" "$in" "$speed" "$volume" "$x" "$y" "$scale" "$rot" "$opacity" "$size" 를 쓸 수 있고, 뒤에 숫자 하나를 더하거나 곱할 수 있다. set 은 font 도 된다("$volume*0.5", "$start+0.2"). 그 밖의 계산은 못 한다.
- 「이거처럼」「지금 모양으로」는 [고른 클립]의 값을 숫자 그대로 ops 에 옮겨 적는다(글 내용은 옮기지 않음).
- 할 수 없는 일(파일 받기, 내보내기, 업로드, 새 프로젝트)이면 name 을 빈 글자로 두고 tip 에 왜 못 하는지 적는다.
- 보기: 「고른 소리 반으로」 = need true, types ["audio","video"], ops [{"op":"set","id":"$id","volume":"$volume*0.5"}]

편집 명령 자세히:
`;
function makeSkill(wish, id, keepName) {
  if (skillRun) { toast('앞의 스킬이 아직 돌고 있어요'); return false; }
  const doc = fs.readFileSync(path.join(__dirname, '..', 'mcp', 'edit_ops.md'), 'utf8');
  const keep = ['type', 'start', 'dur', 'speed', 'volume', 'x', 'y', 'scale', 'rot', 'opacity', 'text', 'color', 'size', 'font', 'maxWidth', 'stroke', 'shadow', 'bg', 'glow', 'anim', 'fx', 'eff', 'range'];
  const sel = selClips().slice(0, 3).map(c => Object.fromEntries(keep.filter(k => c[k] != null).map(k => [k, c[k]])));
  const home = skillHome(), docs = fs.readdirSync(home).filter(f => f.endsWith('.md')).slice(0, 60);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--model', CLAUDE_MODELS.sonnet.id, '--effort', 'low', '--append-system-prompt-file', skillTmp('skill_make.md', MAKE_PROMPT + doc), '--strict-mcp-config', '--settings', skillTmp('skill_settings.json', '{"disableAllHooks":true}'), '--permission-mode', 'default', '--disable-slash-commands', '--max-budget-usd', '1', '--tools', 'Read,Grep', '--json-schema', winJson(MAKE_SCHEMA)];
  skillWatch(skillSpawn(args), '스킬 만들기', `[규칙 문서] ${home}: ${docs.join(', ') || '없음'}\n[고른 클립] ${sel.length ? JSON.stringify(sel) : '없음'}\n[하고 싶은 일] ${wish}`, (out) => {
    const s = skillJson(out);
    if (!s) { toast('스킬로 못 만들었어요 — 조금 더 자세히 적어 주세요', 5000); return; }
    if (!String(s.name || '').trim()) { toast('버튼으로 못 만드는 일이에요: ' + (s.tip || ''), 7000); return; }
    try { const v = putSkill({ ...s, wish, name: keepName || s.name }, id); toast(`「${v.name}」 버튼을 만들었어요 — 클로드 탭에 있어요${v.ops ? ' (토큰 0)' : ''}${s.docs && s.docs.length ? ' · 따른 규칙: ' + s.docs.map(d => path.basename(d)).join(', ') : ''}`, 7000); } catch (e) { toast('스킬로 못 만들었어요: ' + e.message, 6000); }
  }, true);
  return true;
}

function skillWhy(s) {
  if (/ENOENT|not found|not recognized/i.test(s)) return 'Claude Code 를 못 찾았어요 — 명령줄 Claude Code 와 Node.js 가 설치돼 있어야 해요';
  if (/authenticat|OAuth|log ?in/i.test(s)) return '명령줄 Claude Code 로그인이 풀렸어요 — 터미널에서 「claude auth login」을 한 번 실행해 주세요';
  return 'Claude 가 못 끝냈어요' + (s.trim() ? ': ' + s.trim().split('\n').pop().slice(0, 160) : '');
}
function skillStop() { const r = skillRun; if (!r) return; r.stopped = true; try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(r.proc.pid), '/t', '/f'], { windowsHide: true }); else r.proc.kill(); } catch { } }
function skillNow() {
  const cs = selClips(), f = (v) => +v.toFixed(3);
  return `[지금] 재생 위치 ${f(time)}초${scopePath.length ? ' (복합 클립 안)' : ''} · 고른 클립 ${cs.length ? cs.length + '개: ' + cs.slice(0, 12).map(c => `${c.id}(${c.type} 「${clipLabel(c, root)}」 ${f(c.start)}~${f(clipEnd(c))}초)`).join(', ') + (cs.length > 12 ? ' …' : '') : '없음'}`;
}
function skillTick() {
  const r = skillRun; if (!r) return;
  if (!r.make && (homeOpen || projFolder !== r.folder)) { skillStop(); return; }   // 다른 프로젝트로 가면 멈춤
  skillBusy(`${r.name} · ${r.doing} ${Math.round((Date.now() - r.since) / 1000)}초`, true); setTimeout(skillTick, 500);
}
function skillBusy(text, stop) {
  let el = $('#skillBusy'); if (!text) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'skillBusy'; el.innerHTML = '<span class="ask-spin"></span><span></span><button class="ms-b">그만</button>'; el.querySelector('button').onclick = skillStop; document.body.appendChild(el); }
  el.children[1].textContent = text; el.children[2].classList.toggle('hidden', !stop);
}

// ── 클로드 탭 ──
// 템플릿 스킬: 0초에 새로 깔고, 템플릿 내내 떠 있던 글자·그림은 영상 끝까지 늘림
function layTemplate(t) {
  if (scopePath.length) { toast('복합 클립 안에서 나와서 눌러 주세요'); return; }
  const end = contentEnd(), had = new Set(root.clips); applyTemplate(t, 0);
  const c = root.clips.find(x => !had.has(x)); if (!c) return;
  if (t.cc && end > 0.1) {
    for (const k of c.clips) if (k.start < 1e-3 && k.dur >= c.dur - 1e-3 && !['audio', 'video', 'compound'].includes(k.type)) k.dur = end;
    c.dur = Math.min(end, R.innerDuration(c)); renderTimeline(); renderInspector(); requestDraw();
  }
  toast('「' + t.name + '」을(를) 넣었어요');
}
async function runSkill(s) {
  if (homeOpen) return;
  const cs = skillPick(s); if (!cs) return;
  try {
    if (s.run) {
      if (skillOn || skillRun) { toast('앞의 스킬이 아직 돌고 있어요'); return; } skillOn = true;
      try { const msg = await s.run(cs, SKILL_KIT); if (msg) toast(String(msg), 4500); } finally { skillOn = false; skillBusy(''); }
    }
    else if (s.tpl) { const t = TEMPLATES.find(x => x.name === s.tpl); if (t) layTemplate(t); else toast('템플릿 「' + s.tpl + '」이 없어요 — 미디어 → 나의 사전 설정에서 확인해 주세요', 4000); }
    else if (s.ops) { await rpc('edit', { ops: skillOps(s, cs) }); toast(s.name + ' — 했어요'); }
    else if (s.pick) skillSuggest(s);
    else skillAsk(s);
  } catch (e) { toast('못 했어요: ' + e.message, 5000); }
}

let skillOn = false;
function openSkills() { if (!homeOpen) { showLeftTab('claude'); renderSkills(); } }
function renderSkills() {
  if (skillOut && skillOut.folder !== projFolder) skillOut = null;
  const l = loadSkills(), on = l.filter(s => !s.off && !s.gone), pane = $('#skillPane');
  if (skillOut) { renderPick(pane); return; }
  const card = (s) => `<div class="sk" data-id="${s.id}" title="${escapeHtml(s.tip || s.ask || '')}"><b>${escapeHtml(s.name)}</b><p>${escapeHtml(s.tip || (s.tpl ? '템플릿을 깔아요' : s.wish || s.ask || ''))}</p>${s.ask ? '<i title="누를 때마다 Claude 가 해요 — 요금제 사용량을 써요">' + (s.pick ? '클로드 · 골라 넣기' : '클로드') + '</i>' : ''}<span><button data-a="ed" title="고치기">✎</button><button data-a="rm" title="빼기">✕</button></span></div>`;
  const grid = (list) => `<div class="sk-grid">${list.map(card).join('')}</div>`;
  pane.innerHTML = '<div class="lib-tools"><button class="imp" id="skNew"><svg class="ic"><use href="#i-plus"/></svg>새 스킬</button></div>' + grid(on.filter(s => !s.file))
    + '<div class="sk-line">고급 기능</div>' + grid(on.filter(s => s.file)) + SKILL_BROKEN.map(x => `<div class="sk-bad">${escapeHtml(x)}</div>`).join('') + (l.some(s => s.off) ? '<button class="ms-b sk-back">뺀 기능 다시 넣기</button>' : '');
  pane.querySelectorAll('.sk').forEach(el => el.onclick = (e) => {
    const s = l.find(x => x.id === el.dataset.id), a = e.target.dataset.a;
    if (a === 'rm') { if (s.file) s.off = true; else l.splice(l.indexOf(s), 1); saveSkills(l); renderSkills(); } else if (a === 'ed') skillForm(l, s); else runSkill(s);
  });
  $('#skNew').onclick = () => skillForm(l, null);
  const bk = pane.querySelector('.sk-back'); if (bk) bk.onclick = () => { l.forEach(s => delete s.off); saveSkills(l); renderSkills(); };
}
function skillForm(l, s) {   // 새로 = 할 일만 적으면 Claude 가 만듦 · 고치기 = 이름만 바꾸면 바로, 할 일을 바꾸면 다시 만듦
  const fixed = s && (s.run || s.tpl), was = s ? s.wish || s.ask || '' : '', p = $('#skillPane');
  p.innerHTML = `<div class="sk-form"><div class="lib-cap">${s ? '스킬 고치기' : '하고 싶은 일을 말로 적어 주세요 · 클립을 고르고 「지금 모양으로」라고 하면 그 모양을 기억해요'}</div>${s ? '<input id="skName" placeholder="버튼 이름" maxlength="20">' : ''}${fixed ? '' : '<textarea id="skAsk" rows="4" placeholder="예: 고른 자막을 노란색으로 · 고른 소리 반으로 · 고른 자막을 뜻이 끊기는 곳에서 두 줄로"></textarea>'}<div><button class="ms-b" data-a="no">취소</button><button class="ms-b pri" data-a="ok">${s ? '저장' : '만들기'}</button></div></div>`;
  const nm = p.querySelector('#skName'), ak = p.querySelector('#skAsk'); if (nm) nm.value = s.name; if (ak) ak.value = was;
  const ok = () => {
    const name = nm ? nm.value.trim() : '', want = ak ? ak.value.trim() : ''; if ((nm && !name) || (ak && !want)) { toast(nm && !name ? '버튼 이름을 적어 주세요' : '하고 싶은 일을 적어 주세요'); return; }
    if (!s || (s.wish && want !== was)) { if (makeSkill(want, s ? s.id : null, s && name !== s.name ? name : '')) renderSkills(); return; }
    s.name = name; if (ak && !s.wish) s.ask = want; saveSkills(l); renderSkills();   // 고급 기능·손으로 쓴 스킬의 할 일은 적은 그대로
  };
  p.querySelectorAll('input, textarea').forEach(t => t.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') renderSkills(); else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (t === nm && ak) ak.focus(); else ok(); } }));
  p.querySelector('[data-a="no"]').onclick = renderSkills; p.querySelector('[data-a="ok"]').onclick = ok; setTimeout(() => (ak || nm).focus(), 0);
}
document.querySelector('.tabs [data-tab="claude"]').addEventListener('click', renderSkills);
window.addEventListener('beforeunload', skillStop);
