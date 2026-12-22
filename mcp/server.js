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
let bound = null;   // { win, folder }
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
  if (!w) { bound = null; throw new Error('연결된 강냉컷 창이 닫혔어요 — open 으로 프로젝트를 다시 열어 주세요'); }
  if (!sameFolder(w.folder, bound.folder)) { const f = bound.folder; bound = null; throw new Error('연결된 창에서 다른 프로젝트를 열었거나 홈으로 갔어요(원래: ' + f + ') — open 으로 다시 열어 주세요'); }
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
const TOOLS = [
  { name: 'state', desc: '지금 열린 프로젝트 요약: 이름·길이·재생 위치·고른 클립·트랙·메모 수. 홈 화면이면 최근 프로젝트 목록.', props: {} },
  { name: 'clips', desc: '클립 목록(시작 순). 각 클립: id·종류·트랙·시작/끝/길이·원본 시작(in)·속도·음량·자막 글자·위치(x,y: -1~1, 가운데 0, y 위가 +)·크기·키프레임 종류. 범위·종류로 거를 수 있음.', props: { from: num, to: num, type: { type: 'string', enum: ['video', 'audio', 'text', 'image', 'compound'] }, track: str, ids: { type: 'array', items: str } } },
  { name: 'clip', desc: '클립 하나의 전체 데이터(키프레임·글자 모양 포함).', props: { id: str }, req: ['id'] },
  { name: 'seek', desc: '재생 위치 옮기기(초). 재생 중이면 멈춤.', props: { t: num }, req: ['t'] },
  { name: 'select', desc: '클립 고르기(사용자 화면에서도 골라지고 그 클립으로 타임라인이 옮겨감).', props: { ids: { type: 'array', items: str } }, req: ['ids'] },
  { name: 'snapshot', desc: '미리보기 화면을 그림으로 받기(완성 영상과 같은 그리기). t를 주면 그 시각으로 옮긴 뒤 찍음. width 기본 540.', props: { t: num, width: num }, image: true },
  { name: 'edit', desc: '여러 고치기를 한 번에(사용자 쪽에서 Ctrl+Z 한 번에 되돌아감). 하나라도 틀리면 전부 취소. ops 항목: {op:"set", id(템플릿·복합 클립 안쪽 클립 id도 됨 — 안쪽은 글자·모양·위치만, clips 결과의 inner 에 안쪽 자막 id), parent?(안쪽이면 바깥 복합 클립 id 확인용), start?, dur?, in?, speed?, volume?, muted?, noAudio?(영상 자체 소리 없음 — 오디오 분리된 상태), text?, x?, y?, scale?, rot?, opacity?, color?, size?, maxWidth?(글자 줄바꿈 폭, 화면 폭 비율), track?, stroke?(글자 테두리 {color, w(글자 크기 배수, 보통 0.06)}), shadow?(그림자 {color, alpha, dist, blur(글자 크기 배수), angle, repeat(겹쳐 번짐 진하게 1~6)}), bg?(배경 {color, alpha(0~1), padX·padY(여백, 글자 크기 배수 — 기본 0.14), radius(0~1, 1=알약 모양, 기본 0), ox·oy(옮김, 글자 크기 배수, y 위가 +), mode("block"=전체 한 상자 | "lines"=줄마다)}), glow?(글로우 {color, strength(채도 0~100), range(범위 0~100), ox·oy(-100~100)}) — 넷 다 null=빼기, 객체면 준 값만 바꿈, anim?(글자 애니메이션 {in?, out?(state 의 text_anims 의 key, null=빼기), inDur?, outDur?(초, 기본 0.8·0.5), cursor?("_"|"|"|""), blink?} — anim:null 이면 전부 빼기)} · {op:"shift", ids, by(초, -는 앞으로)} · {op:"split", id, t} · {op:"delete", ids} · {op:"add_text", text, start, dur?, like?(글자 모양 따올 자막 id — 그 자막에 등장 효과가 있으면 새 자막에도 넣음), track?, fx?(true=등장 효과 넣기, false=안 넣기)} · {op:"text_fx", ids, pop?(기본 true: 0.8→1.08→1배 등장), bang?(기본 true: 「!」 자막 위치 떨림), remove?(true=효과 빼기)} — 앱 「등장 효과」 버튼과 같은 값. 자른(split) 뒷조각은 효과가 빠지니 필요하면 text_fx 로 다시 · {op:"add_audio", path(소리 파일 절대 경로), start, in?(파일 안 시작 초), dur?(없으면 파일 끝까지), track?(없으면 빈 오디오 트랙), volume?} · {op:"reload_media", path | media(미디어 id) | id(그 파일을 쓰는 클립 id)} = 파일을 바꾼 뒤 길이·파형·미리듣기 다시 읽기. · {op:"global_speed", to} = 전체 배속 바꾸기(빌드가 건 x_speedup, state 의 speedup) — 모든 클립(템플릿 안쪽 포함)을 한 번에 시각 ×(지금/to)·배속 ×(to/지금), 컷편집 배속은 그대로. 예: 1.2배 판을 1배로 = {op:"global_speed", to:1} · {op:"add_effect", fx?(효과 이름 — state 결과의 effects 에 이름·기본 길이·값 목록, 없으면 첫 효과), at(가운데 시각 — 컷 전환 시각을 주면 감쌈) 또는 start, dur?, track?, eff?(그 효과의 값들 — effects 의 def 키), range?("main"=메인 영상 칸(기본)·"full"=화면 전체·{x,y,w,h} 직접 칸), range_kfs?(칸 키프레임 [{at(타임라인 초), x,y,w,h}] — 칸이 시간에 따라 움직임, 빠진 값은 range 값)} = 효과 클립. 가리기 효과 = fx "mosaic"(모자이크, eff.block 블록 크기 px) · "blurBox"(흐림, eff.blur px) — 기본 range 가운데 작은 칸, 칸 안만 가림. 이 둘은 at·start 가 시작 시각(기본 2초). 효과 줄(기본: 메인 영상 줄 바로 위)보다 아래 줄에만 걸려서 자막·제목은 그대로. 값 바꾸기는 set 의 eff(null 이면 기본값으로)·range·range_kfs(null 이면 칸 키프레임 빼기). 메인 영상 길이·속도를 바꾸면 뒤 컷·자막이 따라 당겨짐(연동 설정대로). label은 사용자 화면에 잠깐 뜨는 설명.', props: { ops: { type: 'array', items: { type: 'object' } }, label: str }, req: ['ops'] },
  { name: 'undo', desc: '되돌리기 한 번(Ctrl+Z와 같음).', props: {} },
  { name: 'redo', desc: '다시 하기 한 번.', props: {} },
  { name: 'notes', desc: '사용자가 M 키로 남긴 타임라인 메모(처리 안 된 것만, all=true면 전부). 각 메모: id·t(초)·text·done·reply.', props: { all: { type: 'boolean' } } },
  { name: 'note_done', desc: '메모를 처리 완료로 표시하고 무엇을 했는지 한 줄 남김(사용자가 핀을 열면 보임). done=false면 다시 할 일로.', props: { id: str, reply: str, done: { type: 'boolean' } }, req: ['id'] },
  { name: 'note_add', desc: '타임라인에 메모 남기기(사용자에게 확인을 부탁할 자리 등).', props: { t: num, text: str }, req: ['t', 'text'] },
  { name: 'edit_log', desc: '손봄 기록: 되돌리기 단계마다 바뀐 것(클립·필드·전→후). source="user"면 사용자가 직접 바꾼 것만, "claude"면 이 통로로 바꾼 것만.', props: { limit: num, source: { type: 'string', enum: ['user', 'claude'] } } },
  { name: 'new_project', desc: '새 프로젝트 만들고 열기(홈 화면인 강냉컷 창에서). 이 뒤 도구는 그 창으로 감.', props: { name: str } },
  { name: 'import_media', desc: '영상·소리·그림 파일(절대 경로)을 미디어로 가져오고, 기본으로 타임라인 「영상」 줄(메인 위)에 차례로 이어 놓음. timeline=false면 미디어 목록에만. start=놓기 시작 초(기본: 지금 영상 끝).', props: { paths: { type: 'array', items: str }, timeline: { type: 'boolean' }, start: num }, req: ['paths'] },
  { name: 'save', desc: '지금 프로젝트를 바로 저장(평소엔 앱이 몇 초마다 알아서 저장).', props: {} },
  { name: 'export_phone', desc: '강냉컷 폰 앱(안드로이드)용 파일 만들기 — 앱 「메뉴 → 폰으로 보내기」와 같음. 프로젝트 + 쓰는 구간만 720p로 줄인 영상·소리·그림·글꼴·내 효과를 .kangcut.zip 하나로(압축 없음). 끝날 때까지 기다리고 { file, mb } 를 돌려줌. out 없으면 사용자 동영상 폴더/<프로젝트 이름>.kangcut.zip. 폰 앱 「가져오기」로 엶.', props: { out: str } },
  { name: 'open', desc: '홈 화면의 프로젝트를 이름(일부도 됨)으로 열기. 사본을 만들지 않고 그 프로젝트를 그대로 다시 엶(이미 열려 있어도 저장 뒤 다시 읽음). 길이가 바뀐 소리·영상 파일은 다시 재서 refreshed 로 알려 줌. 강냉컷은 창이 여러 개일 수 있음: 그 프로젝트가 이미 어느 창에 열려 있으면(사용자가 편집 중이어도) 그 창을 같이 쓰고, 아니면 새 창을 띄워 엶 — 사용자 창의 프로젝트를 바꾸지 않음. 이 뒤 모든 도구는 그 창에만 감. 그 창이 닫히거나 다른 프로젝트로 바뀌면 도구가 실패하니 open 을 다시. 작업 시작 때 꼭 먼저 open.', props: { name: str }, req: ['name'] },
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
