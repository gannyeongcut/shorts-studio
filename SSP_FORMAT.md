# 쇼츠 스튜디오(강냉컷) 프로젝트 파일 형식 — `.ssp` v2

> 2026-12-14 고정. 다른 도구(쇼츠 세션의 .ssp 쓰기 도구 등)가 이 문서를 기준으로 읽고 쓴다.
> 형식을 바꿀 때는 `version`을 올리고, 앱은 옛 버전을 열 때 새 형식으로 바꿔 읽는다(지금: v1 → v2 자동).
> 모르는 필드는 앱이 그대로 두거나 무시한다 — 도구가 자기 필드를 더 넣어도 된다(이름 앞에 `x_` 권장).
> **이 형식을 쓰는 바깥 도구**: `youtube-shorts-maker` 저장소 `work/tools/build_ssp.py`(쓰기·--open·--export)와 `project_io.py`(읽기 — watch_check·hand_diff·sync_measure·anchor). 그쪽 필드 = `x_plan`·`x_label`·`x_why`(앱은 그대로 둠). **형식을 바꾸면 그 도구도 같이 고쳐야 하니 사용자에게 알린다.**

## 맨 위

```js
{
  format: 'shorts-studio-ssp',   // 고정
  version: 2,                    // 이 문서 버전
  name: '1214 그시절학교',        // 프로젝트 이름(홈 목록에 나옴)
  width: 1080, height: 1920, fps: 30,
  media:  [ Media ],
  tracks: [ Track ],             // 배열 앞쪽이 화면 위쪽(가장 위에 그려짐)
  clips:  [ Clip ],
  // 앱이 붙이는 것 (도구는 안 써도 됨)
  capcutSource?: string,         // CapCut 에서 가져왔으면 그 폴더
  sourceSsp?: string             // 명령줄로 연 원래 .ssp 경로
}
```

## Media
```js
{ id: 'm1', path: 'C:/…/원본.mkv', name: '원본.mkv', type: 'video'|'audio'|'image',
  duration: 초, w: 가로px, h: 세로px, hasAudio: bool, audioCodec?: 'eac3',
  thumb?: 'data:image/jpeg;base64,…',   // 없어도 됨(앱이 만듦)
  builtin?: '템플릿 그림 파일 이름'       // 앱 안 템플릿 그림이면 path 대신 이것 }
```

## Track
```js
{ id: 't1', name: '글자 1', main?: true, magnet?: true, hidden?: true, muted?: true }
```
- `main` 트랙은 하나(메인 영상). `magnet: true`면 메인 트랙 클립을 0초부터 빈틈 없이 붙인다 — **도구가 시간을 정확히 줬다면 `magnet: false`** 로.
- 트랙 이름에 「효과음」이 들어가면 그 트랙 소리는 효과음으로 본다(효과음 음량 맞추기·꼬리 페이드).

## Clip (공통)
```js
{ id: 'c1', type: 'video'|'audio'|'image'|'text'|'compound', track: 't1',
  start: 초,      // 타임라인 시작
  dur: 초,        // 타임라인 길이
  // 화면 (video·image·text·compound)
  x: 0, y: 0,     // -1~1, 가운데 0, y 는 위쪽이 + (캡컷과 같음). 화면 px = (W/2 + x·W/2, H/2 − y·H/2)
  scale: 1,       // 1 = 화면 안에 꼭 맞게(contain). 글자는 글자 크기 배율
  rot: 0,         // 도, 시계 방향 +
  opacity: 1, flipX?: true,
  // 키프레임 (값마다 따로) — t 는 클립 시작 기준 초, 사이는 직선 보간
  kfs?: { scale?: [{t, v}], pos?: [{t, x, y}], rot?: [{t, v}], opacity?: [{t, v}], volume?: [{t, v}] },
  // 묶음
  linkId?: 'L…'   // 같은 값끼리 같이 움직임(분리한 소리 ↔ 영상) }
```
- 키프레임이 있는 값은 그 키프레임이 정답이고, 같은 이름의 기본값(`x`·`scale` 등)은 키프레임이 없어질 때 쓰인다.
- 옛 v1 의 `kf: [{t, x, y, scale, rot}]`(값 묶음)는 열 때 `kfs` 로 바뀐다. **새로 쓸 때는 `kfs`만.**

## video / audio
```js
{ mediaId: 'm1',
  in: 초,             // 원본에서 시작 위치. 원본 위치 = in + (t − start) × speed
  speed: 1,           // 음 높이 유지
  volume: 1,          // 1 = 원래 크기 (0.5 ≈ −6dB, 2 ≈ +6dB)
  muted?: true,       // 소리 끔(다시 켤 수 있음)
  noAudio?: true,     // video 만: 소리를 떼어 냄(오디오 분리) — 이 클립 소리는 영원히 없음
  fadeIn?: 초, fadeOut?: 초,
  sfx?: true,         // audio 만: 효과음으로 취급
  crop?: { l, r, t, b },                                  // video·image: 원본 비율 0~0.9
  bgBlur?: { amt, dim },                                  // video·image: 배경 흐림 채우기 — 같은 장면을 화면 꽉 차게 키워 흐리게 뒤에 깖. amt 흐림 0~1(기본 0.5), dim 어둡게 0~1(기본 0.15)
  mask?: { type: 'split', x, y, rot, feather, invert },   // video·image·compound: 분할 마스크
  adj?: { bright, contrast, exposure, high, shadow, sat, temp, tint, sharp, noise },   // video·image·compound: 색 조정(밝기·대비·노출·밝은 부분·어두운 부분·채도·색온도·색조·선명도·노이즈 제거). 값은 −100~100 정수(sharp·noise 는 0~100), 0 인 값은 안 적음, 없으면 원본 그대로. temp + = 따뜻하게(노랑), tint + = 자홍·− = 초록. 식은 render.js 의 adjParams. 강냉컷 전용(CapCut 내보내기는 무시)
  trans?: { type: 'flash'|'white'|'cross'|'blur'|'slide'|'whip'|'zoom', dur: 초, dir?: 'left'|'right'|'up'|'down'(slide·whip 만 — 화면이 움직이는 쪽, 없으면 left), with?: '앞 컷 id' }   // video·image: 같은 줄에서 바로 앞에 붙은 컷과의 화면 전환(경계 한가운데, 컷 길이는 그대로). 뒤 컷에 적음. with 가 지금 앞 컷과 다르면 안 걸림, 없으면 앞 컷이 누구든 걸림. 강냉컷 전용(CapCut 내보내기는 무시) }
```

## image — 도형
`image` 클립에 `mediaId` 대신 `shape` 가 있으면 도형이다. 자리·크기·키프레임·마스크·전환은 사진과 같고, 파일이 없으니 `media` 에 안 적는다. `scale` 1 = 아래에 적힌 크기 그대로(화면에 맞춰 키우지 않음). 강냉컷 전용(CapCut 내보내기에서는 빠짐).
```js
{ type: 'image', name: '별',
  shape: { kind: 'rect'|'circle'|'star',
    w, h,                 // 크기. 둘 다 화면 가로에 대한 비율 (0.5 = 1080 화면에서 540px)
    fill: '#ffffff', noFill?: true,        // 채우기 색 · 속 비움
    line?: 0.012, lineColor?: '#000000',   // 테두리 굵기(화면 가로 비율, 안쪽으로) · 색. 0 이거나 없으면 테두리 없음
    round?: 0~1,          // rect: 모서리 둥글기 · star: 끝 둥글기
    points?: 5, inner?: 0.4 } }             // star: 꼭짓점 수(3~20) · 안쪽 꼭짓점 거리(작을수록 뾰족)
```

## text
```js
{ text: '첫 줄\n둘째 줄',          // 줄바꿈은 \n
  font: 'GmarketSansTTFBold',     // 글꼴 파일 이름(확장자 빼고). PC 글꼴 폴더에서 찾음
  size: 14,                        // 글자 px = size × 6.2 × (W/1080) × scale
  color: '#ffffff',
  spans?: [{ s: 시작글자, e: 끝글자(안 포함), color: '#faff03' }],   // 일부만 다른 색 (JS 문자열 위치)
  italic: true, letterSpacing: -0.1, lineSpacing: 0.02,
  maxWidth: 0.82,                  // 자동 줄바꿈 폭 = maxWidth × W × scale
  scaleY?: 1.05,                   // 세로만 늘리기 (없으면 1). scale 그대로 두고 세로만 그 배수 — 글자 가운데 기준, 글자 회전 방향을 따라. 가로 폭·줄바꿈 폭은 그대로. 강냉컷 전용(CapCut 내보내기는 무시)
  align: 'left'|'center'|'right',
  stroke: { color: '#000000', w: 0.06 } | null,
  shadow: { color, alpha, dist, blur, angle } | null,
  special?: true                   // 특수 자막 (등장 효과 안 넣음)
  underline?: { w: 0.04, gap: 0.64, color? }   // 밑줄: 줄마다 글자 폭만큼. w = 굵기, gap = 줄 가운데→선 가운데, 둘 다 글자 px 배수. 색 없으면 글자 색. 글자와 같은 그림자(빛 번짐)를 받음. 강냉컷 전용(CapCut 내보내기는 무시)
  // shadow.repeat?: 2               // 그림자를 그 횟수만큼 겹쳐 빛 번짐을 진하게(최대 6). 겹친 뒤 글자는 한 번 더 그림자 없이 그려 글자 위가 물들지 않음. 강냉컷 전용
  fitWidth?: 0.95                  // 제목: 가장 긴 줄이 화면 폭 × 이 값이 되게 앱이 scale·maxWidth 를 맞춤 }
```
- 실제 쓰는 대사 값(아빠짜증7 46개 실측): Bold · 14 · scale 0.846 · 자간 −0.1 · 줄 0.02 · 기울임 · 테두리 0.06 · y −0.396. 나레이션 = 같은 값 + `#faff03`. 특수 자막 = 나레이션 모양 + scale 0.761.
- 자막 효과(앱 버튼과 같은 값 = 쇼츠 `add_text_motion.py` 그대로, 2026-12-14 정정):
  - 등장: `kfs.scale = [{t:0,v:s*0.8},{t:0.05,v:s*1.08},{t:0.083,v:s}]` (위아래 이동 없음). ~~0.042~~ 는 틀린 값이었음.
  - 「!」(분홍 빼고): **크기가 아니라 위치 떨림.** `kfs.pos` = 등장 3점(t 0·0.05·0.083, 제자리) + t=0.1 부터 1/60초마다 `WOBBLE_X/Y`(30점, add_text_motion 실측 px) 의 평균과의 차 × 0.85 (x: /540, y: −/960) 를 자막 끝까지 반복. ~~0.25초마다 ×0.85 크기~~ 는 틀린 설명이었음.
  - 특수 자막(`special: true` 또는 트랙 이름에 floats·특수)은 등장 효과 없음 (add_floats 규칙).
- 효과음 음량(앱 「효과음으로 맞추기」 = 쇼츠 `sfx_level.py`): 대사 기준 = 메인 트랙 첫 컷 원본 영상 **전체** 평균 LUFS, 효과음 최대 순간 음량 = 그 값 −3dB, 최대 3배.

## compound (복합 클립)
```js
{ type: 'compound', name: '나의 사전 설정13',
  in: 0,                 // 안쪽 시간 = in + (t − start)
  tracks: [Track], clips: [Clip],   // 안쪽 (시간은 복합 클립 안 기준, 0부터)
  tpl?: true, autoFit?: true,       // 템플릿: 바깥 영상 길이에 자동으로 맞춤(안쪽 레이어도 같이 늘어남)
  volume?: 1, muted?: true }
```
- 복합 클립 화면 = 안쪽을 화면 크기(W×H) 그림으로 그린 뒤 바깥 x·y·scale·rot·opacity 를 적용.

## 명령줄 (도구에서 쓰기)
```
ShortsStudio.exe "x.ssp"  (또는 --open "x.ssp")  켜져 있는 앱(없으면 새로 켜서)에서 엶. 같은 .ssp 를 다시 넘기면 그 프로젝트를 새 내용으로 바꿈(전 내용은 백업)
ShortsStudio.exe --new="이름"                  새 프로젝트 (--new "이름" 도 됨)
ShortsStudio.exe --export "x.ssp" "y.mp4" [--encoder auto|cpu] [--no-loudnorm] [--fps 30|auto] [--res 1|0.6667] [--crf 18]
                                               창 없이 내보내기만. 끝 코드 0=성공 1=실패, 결과는 "y.mp4.result.json"
```
- 조정(`adj`)을 하나라도 쓴 프로젝트는 원본 색 규칙을 미리보기와 똑같이 읽고 결과 mp4 에 bt709 표시를 적는다. 안 쓴 프로젝트는 전과 똑같이 나온다.
- 내보내기는 소리를 유튜브 기준(−14 LUFS, 최고 −1 dBTP)에 맞춘다(`--no-loudnorm`으로 끔).
- 창 없이 내보내기는 따로 설정 폴더를 써서 켜져 있는 앱과 부딪치지 않는다.


## 타임라인 메모 (`notes`, 2026-12-14)

최상위(root)에만 있음. 사용자가 M 키로 남기고, Claude가 처리하면 `done`·`reply`를 채운다.

```json
"notes": [ { "id": "n1a2b3c", "t": 4.0, "text": "여기 말끝 잘림", "done": false, "reply": "", "at": 1797184731356, "by": "claude"? } ]
```

## 손봄 기록 (`edits.jsonl`, 프로젝트 폴더)

`%APPDATA%\ShortsStudio\projects\<id>\edits.jsonl` — 되돌리기 한 단계마다 한 줄(바뀐 클립이 없으면 안 적음).

```json
{"ts":"2026-12-14T02:40:01.123Z","source":"user","t":5.53,"changes":[
  {"op":"set","id":"c34","type":"text","label":"금명에게…","field":"start","from":3.9,"to":3.7},
  {"op":"add","id":"c99","type":"text","label":"…","parent":null,"start":5,"dur":2,"track":"자막"},
  {"op":"remove","id":"c12","type":"video","label":"원본.mkv","parent":null,"start":10,"dur":1.5}]}
```

- `source`: `user` = 사용자가 앱에서 직접, `claude` = MCP 조작 통로로.
- `how`: `undo`·`redo`면 되돌리기·다시 하기로 생긴 변화(앞 줄을 무르는 것). 없으면 보통 편집.
- `field`: track·start·dur·in·speed·volume·x·y·scale·rot·opacity·text·color·size·font·fx·noAudio·mediaId·kfs(키프레임은 종류 목록만).
- `parent`: 복합 클립 안 클립이면 그 복합 클립 id.
- 연동(메인 컷을 옮기면 자막이 따라감)으로 함께 움직인 클립도 같은 줄에 들어간다.
