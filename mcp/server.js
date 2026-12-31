#!/usr/bin/env node
'use strict';
/* 강냉컷 MCP 서버 — Claude가 켜져 있는 강냉컷을 읽고 고치는 통로.
   앱이 켜지면 %APPDATA%\ShortsStudio\control.json 에 {port, token}을 적는다. 이 서버는 그걸 읽어 127.0.0.1로만 요청한다.
   의존 패키지 없음 (MCP stdio = 줄 단위 JSON-RPC). 등록: claude mcp add gangnaengcut -s user -- node <이 파일> */
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');

const CTL = process.env.GANNYEONGCUT_CONTROL || path.join(process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')   // 맥
  : (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')), 'ShortsStudio', 'control.json');
const CTL_DIR = path.join(path.dirname(CTL), 'control');

/* 창 여러 개 (2026-12-18): 앱 창마다 control/w<창>.json. 이 서버(= 클로드 세션 하나)는 open 한 프로젝트의 창을 기억해(bound)
   그 뒤 명령은 그 창에만 보냄 → 다른 세션·사용자가 다른 창에서 다른 프로젝트를 열어도 안 섞임.
   open 규칙: 그 프로젝트가 이미 어느 창에 열려 있으면 그 창을 같이 씀 / 아니면 새 창 (창이 하나뿐이고 홈 화면이면 그 창) */
// 앱의 스킬 버튼(skills.js)이 띄운 서버는 처음부터 그 창·그 프로젝트에 붙박이 — 끊겨도 다른 창으로 안 넘어감 (2026-12-30)
const PIN = process.env.GANNYEONGCUT_WIN && process.env.GANNYEONGCUT_FOLDER ? { win: +process.env.GANNYEONGCUT_WIN, folder: process.env.GANNYEONGCUT_FOLDER } : null;
let bound = PIN;   // { win, folder }
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sameFolder = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function windows() {
  let names = []; try { names = fs.readdirSync(CTL_DIR); } catch { }
  const out = [];
  for (const n of names) { if (!/^w\d+\.json$/.test(n)) continue; try { const j = JSON.parse(fs.readFileSync(path.join(CTL_DIR, n), 'utf8')); if (pidAlive(j.pid)) out.push(j); } catch { } }
  if (!out.length) { try { const c = JSON.parse(fs.readFileSync(CTL, 'utf8')); if (c.port) out.push(c); } catch { } }   // 예전 앱
  return out.sort((a, b) => (b.focus || 0) - (a.focus || 0));
}
function target() {
  const ws = windows();
  if (!ws.length) throw new Error('강냉컷이 안 켜져 있어요 — 앱을 먼저 켜 주세요');
  if (!bound) return ws[0];   // 아직 open 안 했으면 마지막으로 앞에 있던 창
  const w = ws.find(x => x.win === bound.win);
  if (!w) { bound = PIN; throw new Error('연결된 강냉컷 창이 닫혔어요 — open 으로 프로젝트를 다시 열어 주세요'); }
  if (!sameFolder(w.folder, bound.folder)) { const f = bound.folder; bound = PIN; throw new Error('연결된 창에서 다른 프로젝트를 열었거나 홈으로 갔어요(원래: ' + f + ') — open 으로 다시 열어 주세요'); }
  return w;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function openBound(params) {
  const any = windows()[0];
  if (!any) throw new Error('강냉컷이 안 켜져 있어요 — 앱을 먼저 켜 주세요');
  if (any.win == null) { const r = await rpc(any, 'open', params); return r; }   // 예전 앱(창 하나)
  const hit = await rpc(any, 'find_project', params);
  let ws = windows();
  let w = ws.find(x => sameFolder(x.folder, hit.folder))            // 이미 열린 창 → 같이 씀
    || (bound && ws.find(x => x.win === bound.win && x.home))      // 내가 쓰던 창이 홈 화면이면 그 창
    || null;
  if (!w && ws.length === 1 && ws[0].home) { const me = await rpc(ws[0], 'whoami', {}); if (me.home) w = ws[0]; }   // 창 하나뿐이고 지금도 홈 화면이면 그 창
  if (!w) {
    const { win } = await rpc(any, 'new_window', { folder: hit.folder });
    for (let i = 0; i < 120 && !w; i++) { await sleep(250); w = windows().find(x => x.win === win && sameFolder(x.folder, hit.folder)); }
    if (!w) throw new Error('새 창에서 프로젝트를 열지 못했어요');
  }
  const r = await rpc(w, 'open', { folder: hit.folder });
  bound = { win: w.win, folder: hit.folder };
  await rpc(w, 'claude_bind', {});
  return { ...r, window: w.win, windows: windows().length };
}
async function newBound(params) {   // 홈 화면인 창에서 새 프로젝트를 만들고 그 창에 연결
  const w = windows().find(x => x.home);
  if (!w) throw new Error('홈 화면인 강냉컷 창이 없어요 — 창 하나를 홈 화면으로 두거나 새 창을 열어 주세요');
  const r = await rpc(w, 'new_project', params);
  bound = { win: w.win, folder: r.folder };
  await rpc(w, 'claude_bind', {});
  return { ...r, window: w.win };
}
function call(method, params) {
  if (method === 'open') return openBound(params);
  if (method === 'new_project') return newBound(params);
  let c; try { c = target(); } catch (e) { return Promise.reject(e); }
  return rpc(c, method, params).then(r => (method === 'state' && r && typeof r === 'object' && !Array.isArray(r)) ? { ...r, window: c.win, bound: !!bound, windows: windows().map(w => ({ win: w.win, name: w.name || null, home: !!w.home, claude: !!w.claude })) } : r);
}
function rpc(c, method, params) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ method, params: params || {} });
    const req = http.request({ host: '127.0.0.1', port: c.port, path: '/rpc', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: 'Bearer ' + c.token }, timeout: method === 'export_phone' ? 900000 : 120000 }, (res) => {
      let d = ''; res.setEncoding('utf8');
      res.on('data', x => d += x);
      res.on('end', () => { try { const j = JSON.parse(d); j.ok ? resolve(j.result) : reject(new Error(j.error)); } catch (e) { reject(new Error('응답을 못 읽음: ' + d.slice(0, 200))); } });
    });
    req.on('error', () => reject(new Error('강냉컷에 연결하지 못했어요 — 앱이 꺼졌거나 다시 켜는 중이에요')));
    req.on('timeout', () => req.destroy(new Error('시간 초과')));
    req.end(body);
  });
}

const num = { type: 'number' }, str = { type: 'string' };
const EDIT_DOC = path.join(__dirname, 'edit_ops.md').replace(/\\/g, '/');   // edit 의 드문 값은 문서로 (2026-12-21 사용자 「도구 설명 줄이기」 — 맡기기 처음 맥락 줄이려고)
const TOOLS = [
  { name: 'state', desc: '지금 열린 프로젝트 요약: 이름·길이·재생 위치·고른 클립·트랙·메모 수. 홈 화면이면 최근 프로젝트 목록.', props: {} },
  { name: 'clips', desc: '클립 목록(시작 순). 각 클립: id·종류·트랙·시작/끝/길이·원본 시작(in)·속도·음량·자막 글자·위치(x,y: -1~1, 가운데 0, y 위가 +)·크기·키프레임 종류. 범위·종류로 거를 수 있음.', props: { from: num, to: num, type: { type: 'string', enum: ['video', 'audio', 'text', 'image', 'compound'] }, track: str, ids: { type: 'array', items: str } } },
  { name: 'clip', desc: '클립 하나의 전체 데이터(키프레임·글자 모양 포함).', props: { id: str }, req: ['id'] },
  { name: 'seek', desc: '재생 위치 옮기기(초). 재생 중이면 멈춤.', props: { t: num }, req: ['t'] },
  { name: 'select', desc: '클립 고르기(사용자 화면에서도 골라지고 그 클립으로 타임라인이 옮겨감).', props: { ids: { type: 'array', items: str } }, req: ['ids'] },
  { name: 'snapshot', desc: '미리보기 화면을 그림으로 받기(완성 영상과 같은 그리기). t를 주면 그 시각으로 옮긴 뒤 찍음. width 기본 540.', props: { t: num, width: num }, image: true },
  { name: 'edit', desc: '여러 고치기를 한 번에(Ctrl+Z 한 번에 되돌아감, 하나라도 틀리면 전부 취소). 메모를 처리하는 고치기면 note 에 그 메모 id 를 꼭(메모별 되돌리기용). ops: {op:"set", id, start?·dur?·in?·speed?·volume?·muted?·text?·x?·y?·scale?·rot?·opacity?·color?·size?·track?} · {op:"shift", ids, by(초, -는 앞으로)} · {op:"split", id, t} · {op:"delete", ids} · {op:"add_text", text, start, dur?, like?(모양 따올 자막 id)} · {op:"add_audio", path, start, in?, dur?, volume?} · text_fx(등장 효과)·reload_media·global_speed(전체 배속)·add_effect(효과·모자이크) 와 set 의 stroke·shadow·bg·glow·anim·maxWidth·noAudio·안쪽 클립은 「' + EDIT_DOC + '」에. 메인 영상 길이·속도를 바꾸면 뒤 컷·자막이 따라 당겨짐. label = 사용자 화면에 잠깐 뜨는 설명.', props: { note: str, ops: { type: 'array', items: { type: 'object' } }, label: str }, req: ['ops'] },
  { name: 'undo', desc: '되돌리기 한 번(Ctrl+Z와 같음).', props: {} },
  { name: 'redo', desc: '다시 하기 한 번.', props: {} },
  { name: 'notes', desc: '타임라인 메모. 기본 = 사용자가 남긴 「요청」 메모 중 처리 안 된 것(ask 로 고른 게 있으면 그것만). who=claude 면 Claude가 남긴 「보고」(확인 필요·Claude), all 이면 둘 다. all=true면 완료한 것까지. 각 메모: id·t·t2(구간 끝)·text·done·reply·kind(fix·decision·brief)·re(사용자가 답한 보고 메모 id)·area(edit 자막·소리·화면(옛 sub·sound·screen) · narr 나레이션 · plan 전체 지시(옛 etc·없음) — 그 항목 클립만 보면 됨). 소리·나레이션은 화면을 안 찍고 음량·시각으로 확인. narr 는 ElevenLabs 를 묻지 않고 바로 써도 됨.', props: { all: { type: 'boolean' }, who: { type: 'string', enum: ['user', 'claude', 'all'] } } },
  { name: 'skill_add', desc: '앱의 왼쪽 「클로드」 탭 「내 스킬」에 사용자 버튼을 하나 더함 — 사용자가 「이거 버튼으로/스킬로 만들어줘」 할 때. ops(편집 명령, 누르면 앱이 바로 함·토큰 0)와 ask(누를 때마다 Claude 가 할 일, 화면·내용을 봐야 할 때만) 중 하나만. 문구를 새로 쓰는 일(제목·번역·태그)은 ask 에 pick:true — 후보를 보여 주고 사용자가 골라 넣음, 지킬 규칙과 본보기는 ask 안에 적을 것. ops 는 set·shift·split·delete·add_text·add_effect·text_fx·global_speed, 값에 "$id"(고른 클립마다)·"$ids"·"$time"·"$total"·"$start"·"$end"·"$dur"·"$volume"·"$x"·"$y"·"$scale"·"$size" 등과 "$volume*0.5" 같은 셈 하나.', props: { name: str, tip: str, need: { type: 'boolean', description: '고른 클립이 있어야 하면 true' }, types: { type: 'array', items: str, description: 'text·video·image·audio·effect·compound (상관없으면 빼기)' }, ops: { type: 'array', items: { type: 'object' } }, ask: str, pick: { type: 'boolean' } }, req: ['name'] },
  { name: 'note_done', desc: '메모를 처리 완료로 표시하고 무엇을 했는지 한 줄 남김(사용자가 핀을 열면 보임). done=false면 다시 할 일로.', props: { id: str, reply: str, done: { type: 'boolean' } }, req: ['id'] },
  { name: 'note_add', desc: '메모 남기기(사용자에게 확인을 부탁할 자리 등). area: edit 자막·소리·화면 · narr 나레이션 · plan 전체 지시. kind 핀 색: fix=확인 필요(주황) · decision=Claude가 대신 정한 것(보라) · brief=시킨 일(파랑, 보통 0초 한 개), 없으면 노랑.', props: { t: num, text: str, kind: { type: 'string', enum: ['fix', 'decision', 'brief'] }, area: { type: 'string', enum: ['edit', 'narr', 'plan', 'sub', 'sound', 'screen', 'etc'] } }, req: ['t', 'text'] },
  { name: 'edit_log', desc: '손봄 기록: 되돌리기 단계마다 바뀐 것(클립·필드·전→후). source="user"면 사용자가 직접 바꾼 것만, "claude"면 이 통로로 바꾼 것만.', props: { limit: num, source: { type: 'string', enum: ['user', 'claude'] } } },
  { name: 'new_project', desc: '새 프로젝트 만들고 열기(홈 화면인 강냉컷 창에서). 이 뒤 도구는 그 창으로 감.', props: { name: str } },
  { name: 'import_media', desc: '영상·소리·그림 파일(절대 경로)을 미디어로 가져오고, 기본으로 타임라인 「영상」 줄(메인 위)에 차례로 이어 놓음. timeline=false면 미디어 목록에만. start=놓기 시작 초(기본: 지금 영상 끝).', props: { paths: { type: 'array', items: str }, timeline: { type: 'boolean' }, start: num }, req: ['paths'] },
  { name: 'save', desc: '지금 프로젝트를 바로 저장(평소엔 앱이 몇 초마다 알아서 저장).', props: {} },
  { name: 'export_phone', desc: '강냉컷 폰 앱(안드로이드)용 파일 만들기 — 앱 「메뉴 → 폰으로 보내기」와 같음. 프로젝트 + 쓰는 구간만 720p로 줄인 영상·소리·그림·글꼴·내 효과를 .kangcut.zip 하나로(압축 없음). 끝날 때까지 기다리고 { file, mb } 를 돌려줌. out 없으면 사용자 동영상 폴더/<프로젝트 이름>.kangcut.zip. 폰 앱 「가져오기」로 엶.', props: { out: str } },
  { name: 'open', desc: '홈의 프로젝트를 이름(일부도 됨)으로 열기 — 작업 시작 때 꼭 먼저. 사본 없이 그대로 다시 엶(열려 있어도 저장 뒤 다시 읽음, 길이가 바뀐 파일은 refreshed). 이미 어느 창에 열려 있으면 그 창을 같이 쓰고 아니면 새 창 — 이 뒤 도구는 그 창에만 감. 그 창이 닫히거나 다른 프로젝트로 바뀌면 open 을 다시.', props: { name: str }, req: ['name'] },
  { name: 'export', desc: '영상 내보내기 시작(1080×1920, 유튜브 음량 맞춤). 바로 돌아오고, 끝났는지는 export_status로 봄. out 없으면 사용자 동영상 폴더/<프로젝트 이름>.mp4.', props: { out: str } },
  { name: 'check', desc: '자동 점검: 말 도중 끊긴 컷(가운데 채널 목소리가 컷 경계 앞뒤로 이어짐 — 쇼츠 도구 tlvoice.edge_voiced와 같은 기준, msg에 원본 시각)·1~2프레임 조각·메인 영상 빈틈·영상 끝 밖으로 나간 자막·0.5초 미만 자막·화면 밖 자막·너무 크거나 작은 소리. 각 항목: t(초)·kind·msg·id(클립). 고친 뒤 다시 돌려 0개인지 확인.', props: {} },
  { name: 'export_status', desc: '내보내기 진행 상황: state(running/done/failed/cancelled)·progress(0~1)·msg·out.', props: {} }
];

const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
async function handle(m) {
  const { id, method, params } = m;
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'gangnaengcut', version: '1.0.0' }, instructions: '강냉컷(쇼츠 편집기)이 켜져 있어야 씀. 시간 단위는 초. 위치 x,y는 -1~1(가운데 0, y는 위가 +), 1080×1920 기준 1픽셀 = x 2/1080, y 2/1920. 고친 뒤 snapshot으로 확인하고, 메모를 처리했으면 note_done으로 무엇을 했는지 남길 것. 쇼츠 편집에선 「메인 영상」 줄은 비워 두고 영상 컷은 그 위 「영상」 줄에 둘 것(메인 줄에 넣거나 옮기지 않음).' } });
  if (method === 'notifications/initialized' || (method && method.startsWith('notifications/'))) return;
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(t => ({ name: t.name, description: t.desc, inputSchema: { type: 'object', properties: t.props, required: t.req || [] } })) } });
  if (method === 'tools/call') {
    const t = TOOLS.find(x => x.name === params.name);
    if (!t) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: '모르는 도구: ' + params.name } });
    try {
      const r = await call(t.name, params.arguments || {});
      if (t.image) return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'image', data: r.png, mimeType: 'image/png' }, { type: 'text', text: `t=${r.time}s ${r.width}×${r.height}` }] } });
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }] } });
    } catch (e) { return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '실패: ' + e.message }], isError: true } }); }
  }
  if (id != null) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
}
let buf = '', pending = 0, ended = false;
const maybeExit = () => { if (ended && !pending) process.exit(0); };
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; } pending++; handle(m).finally(() => { pending--; maybeExit(); }); }
});
process.stdin.on('end', () => { ended = true; maybeExit(); });
