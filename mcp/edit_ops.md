# 강냉컷 edit 도구 — ops 자세한 값

도구 설명에는 자주 쓰는 것만 있다. 아래는 드문 값까지 전부. 필요한 항목만 Grep 으로 찾아 읽을 것.

## set — {op:"set", id, ...바꿀 값}
- id: 템플릿·복합 클립 안쪽 클립 id도 됨(안쪽은 글자·모양·위치만). clips 결과의 inner 에 안쪽 자막 id. parent?: 안쪽이면 바깥 복합 클립 id(확인용).
- 시간: start, dur, in(원본 시작), speed. 소리: volume(1 = 100%), muted, noAudio(영상 자체 소리 없음 — 오디오 분리된 상태).
- 화면: x, y(-1~1, 가운데 0, y 위가 +), scale, rot, opacity, track.
- 글자: text, color, size, maxWidth(줄바꿈 폭, 화면 폭 비율).
- stroke: 글자 테두리 {color, w(글자 크기 배수, 보통 0.06)}
- shadow: 그림자 {color, alpha, dist, blur(글자 크기 배수), angle, repeat(겹쳐 번짐 진하게 1~6)}
- bg: 배경 {color, alpha(0~1), padX·padY(여백, 글자 크기 배수 — 기본 0.14), radius(0~1, 1=알약 모양, 기본 0), ox·oy(옮김, 글자 크기 배수, y 위가 +), mode("block"=전체 한 상자 | "lines"=줄마다), lineW(테두리 두께, 글자 크기 배수, 기본 0=없음), lineColor(테두리 색), tail(말꼬리 "left"|"right"=상자 아래쪽 왼·오른쪽, "sideL"|"sideR"=왼·오른쪽 옆, ""=없음), tailSize(말꼬리 크기, 글자 크기 배수, 기본 0.5)}
- glow: 글로우 {color, strength(채도 0~100), range(범위 0~100), ox·oy(-100~100)}
- stroke·shadow·bg·glow: null = 빼기, 객체면 준 값만 바꿈.
- anim: 글자 애니메이션 {in?, out?(state 의 text_anims 의 key, null=빼기), inDur?, outDur?(초, 기본 0.8·0.5), cursor?("_"|"|"|""), blink?} — anim:null 이면 전부 빼기.
- 효과 클립: eff(null 이면 기본값으로)·range·range_kfs(null 이면 칸 키프레임 빼기).

## 옮기기·자르기·지우기
- {op:"shift", ids, by(초, -는 앞으로)}
- {op:"split", id, t}
- {op:"delete", ids}
- 메인 영상 길이·속도를 바꾸면 뒤 컷·자막이 따라 당겨짐(연동 설정대로).

## 넣기
- {op:"add_text", text, start, dur?, like?(글자 모양 따올 자막 id — 그 자막에 등장 효과가 있으면 새 자막에도 넣음), track?, fx?(true=등장 효과 넣기, false=안 넣기)}
- {op:"add_audio", path(소리 파일 절대 경로), start, in?(파일 안 시작 초), dur?(없으면 파일 끝까지), track?(없으면 빈 오디오 트랙), volume?}
- {op:"reload_media", path | media(미디어 id) | id(그 파일을 쓰는 클립 id)} = 파일을 바꾼 뒤 길이·파형·미리듣기 다시 읽기.

## 등장 효과 — {op:"text_fx", ids, pop?, bang?, remove?}
- pop?(기본 true: 0.8→1.08→1배 등장), bang?(기본 true: 「!」 자막 위치 떨림), remove?(true=효과 빼기). 앱 「등장 효과」 버튼과 같은 값.
- 자른(split) 뒷조각은 효과가 빠지니 필요하면 text_fx 로 다시.

## 전체 배속 — {op:"global_speed", to}
- 빌드가 건 x_speedup(state 의 speedup)을 바꿈. 모든 클립(템플릿 안쪽 포함)을 한 번에 시각 ×(지금/to)·배속 ×(to/지금), 컷편집 배속은 그대로. 예: 1.2배 판을 1배로 = {op:"global_speed", to:1}

## 효과 클립 — {op:"add_effect", fx?, at | start, dur?, track?, eff?, range?, range_kfs?}
- fx: 효과 이름 — state 결과의 effects 에 이름·기본 길이·값 목록, 없으면 첫 효과.
- at: 가운데 시각(컷 전환 시각을 주면 감쌈) 또는 start.
- eff: 그 효과의 값들(effects 의 def 키).
- range: "main"=메인 영상 칸(기본) · "full"=화면 전체 · {x,y,w,h} 직접 칸(w·h 는 화면 대비 0.02~2, 화면 밖으로 나가도 됨).
- range_kfs: 칸 키프레임 [{at(타임라인 초), x,y,w,h}] — 칸이 시간에 따라 움직임, 빠진 값은 range 값.
- 가리기 효과 = fx "mosaic"(모자이크, eff.block 블록 크기 px) · "blurBox"(흐림, eff.blur px) — 기본 range 가운데 작은 칸, 칸 안만 가림. 이 둘은 at·start 가 시작 시각(기본 2초).
- 효과 줄(기본: 메인 영상 줄 바로 위)보다 아래 줄에만 걸려서 자막·제목은 그대로.
