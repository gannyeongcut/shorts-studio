# 쇼츠 스튜디오 — 인수인계 지시서

> 2026-12-13 작성. 새 세션은 이 문서를 처음부터 끝까지 읽고 시작한다.

## 1. 무엇을 만드는가
- 사용자의 **캡컷 구독을 대체하는 윈도우용 개인 쇼츠 편집 앱**이다. 유튜브 드라마 쇼츠를 45~60초, 9:16 비율로 만든다.
- Electron 데스크톱 앱(.exe)이며 출력은 MP4(H.264 + AAC, 1080×1920)다.
- **넘지 않을 선:** 캡컷 앱을 디컴파일하거나, 캡컷 코드를 참고하거나, 유료 기능을 우회하지 않는다. 사용자에게 이미 이 내용을 설명했다.
  - 가능한 것: UI 배치(소재/미리보기/속성/타임라인)를 참고하는 것, 사용자 본인의 캡컷 데이터(사전 설정, 프로젝트 JSON)를 읽는 것
  - 하지 않는 것: 캡컷의 로고, 아이콘, 이름을 쓰는 것
- 사용자 PC: Windows x64.

## 2. 사용자 작업 방식 (설계 기준)
**매 편 쓰는 것**
- 컷 나누기, 배율·위치로 화면 꽉 채우기
- 「나의 사전 설정」 템플릿을 1 → 5 → 13 순서로 사용: 제목, 검은 띠, #작품명
- 자막: 대사는 흰 글자 + 검은 테두리(G마켓산스), 나레이션은 노랑, 가끔 분홍·빨강·주황
- 특수 자막: 기울이고, 위치 키프레임으로 인물을 따라가게
- 소리: ElevenLabs 나레이션, 효과음 4~8개, 원본 소리를 떼어서 컷마다 음량 조절

**자주 쓰는 기술**
- 슬로 0.42~0.86배(반응 컷), 빠르게 1.2배, 0.94~0.99배(나레이션 길이에 맞추기)
- 슬로 화면 아래에 원래 소리를 따로 깔기
- 넓은 화면을 위치 키프레임으로 인물 쪽으로 옮기기(팬)
- 「분할」 마스크

**한두 번만 쓰는 것:** HSL 색 보정, 「흔들림」 효과, 타임마크, 비트

**전혀 안 쓰는 것:** 전환, 필터, 스티커, 글자 애니메이션, 글자 템플릿, CapCut TTS, 음성 변조, 크로마키, 인물 추적, 노이즈 제거
→ 이 기능들은 만들지 않는다. (전환은 회상 장면용 4가지 + 휙 넘기기 3가지(슬라이드·휩 팬·줌 인)만 만듦 — 2026-12-19·20 사용자. 도형은 네모·동그라미·별 3가지만 — 2026-12-20 사용자)

## 3. 현재 상태 (1차 버전 완료)
배포: 설치 스크립트(`ShortsStudio_install.bat`)와 조각 8개 → 설치하면 `Downloads\ShortsStudio\ShortsStudio.exe`
- **실제 윈도우에서는 아직 실행 확인을 못 했다.** 리눅스에서 같은 Electron 45.7.0으로 끝까지(가져오기 → 편집 → 템플릿 → 내보내기) 자동 시험만 통과했다. 첫 작업은 사용자에게 실행 결과를 묻는 것이다.
- 아이콘은 Electron 기본값이다(rcedit 미적용). `npm run pack:win`을 윈도우에서 돌리면 `assets/icon.ico`가 들어간다.

**완료한 기능**
- 미디어 가져오기: 버튼, 파일 끌어다 놓기, 누락 파일 다시 연결
- 타임라인
  - 트랙 여러 개, 끌기(트랙 간 이동), 양끝 트림, 자석(스냅)
  - 메인 트랙 자석: 빈틈 없이 붙이고, 놓으면 끼워 넣기
  - 자르기(S / Ctrl+B), 삭제, 복사·붙여넣기, 되돌리기 200단계, Ctrl+휠 확대
  - 트랙 숨기기, 음소거, 이름 바꾸기
- 미리보기: 720×1280 캔버스. 화면에서 끌면 위치, 휠은 배율, Shift+휠은 회전, 가운데 붙기
- 속성 패널
  - 배율, X, Y, 회전, 불투명, 키프레임(◆ 넣기/빼기, 이전/다음 이동)
  - 꽉 채우기, 맞추기, 좌우 반전
  - 속도 칩(0.42~2), 볼륨 0~200%, 페이드
- 글자: 글자 일부만 골라 색 바꾸기(spans), 글꼴(PC 폰트 폴더 자동 검색), 크기, 자간, 줄간격, 기울임, 밑줄(`underline`), 테두리, 그림자(`shadow.repeat`로 겹쳐 빛 번짐 진하게), 정렬
- 글자 프리셋 8종: 대사, 나레이션·심리, 효과음, 분홍, 빨강, 빨간 띠 대사, 특수 자막(회전 -8°), 제목 2줄
- 템플릿: 캡컷 사전 설정 1, 5, 13을 변환해 넣음. 로고 자리는 「이미지 바꾸기」. 선택한 클립을 내 템플릿으로 저장(`userData/my-templates.json`). 앱에 든 자막 프리셋(강냉이식·카드형·랭킹공식)은 `assets/presets/text-presets.json`, 내 자막 프리셋은 `userData/my-text-presets.json`(text-presets.json 과 같은 모양, 있으면 뒤에 붙여 읽음)
- 버튼: 소리 분리, 슬로+원래 소리(1배속 소리를 같은 길이로 깔고 영상은 음소거), 길이 맞추기(영상+오디오를 함께 선택 → 영상 속도 자동 계산)
- 길이 배지: 45~60초 범위인지 표시. 타임라인에 60초 빨간 선
- 저장: `.ssp`(JSON) 저장·열기, 20초마다 자동 저장(`userData/autosave.ssp`)과 복구, 닫을 때 저장 확인
- 내보내기
  - 소리: ffmpeg 필터(atrim, atempo로 음 높이 유지, volume, afade, adelay, amix)로 wav 생성
  - 화면: 프레임마다 캔버스로 그려서 ffmpeg(libx264)로 보냄
  - 영상 클립은 ClipDecoder가 ffmpeg로 순서대로 디코딩(setpts/speed, fps, scale, rgba 파이프)한다. 미리보기와 같은 render.js를 쓴다.

## 4. 구조
```
main.js            Electron 메인. IPC(open-files, save-file, confirm, paths, really-close, show-item)
                   userData = %APPDATA%\ShortsStudio (app.setPath로 고정. 안 하면 한글 이름 때문에 AppData 루트가 됨)
                   SHORTS_TEST=<js> 환경변수: 페이지에서 시험 스크립트 실행. SHORTS_SHOT=<jpg>: 화면 캡처
src/index.html     화면 뼈대
src/style.css      어두운 테마 (강조색 #2fd3b4)
src/render.js      합성기 (미리보기와 내보내기 공용) — renderFrame, transformAt, drawText, drawVisual
src/app.js         편집기 전부 (상태, 타임라인, 재생기, 속성 패널, 저장, 내보내기)
assets/presets/    presets.json(변환된 사전 설정) + 띠·로고 이미지
tools/             캡컷 사전 설정 → presets.json 변환 스크립트 (파이썬)
test/render_test.js  사전 설정 하나를 PNG로 그려서 캡컷 미리보기와 비교하는 도구
vendor/ffmpeg.exe  개발용 (git 제외, README 참고)
```
- nodeIntegration=true, contextIsolation=false, webSecurity=false: 로컬 파일 재생과 WebAudio 때문이다. 원격 콘텐츠는 불러오지 않는다.
- 미리보기 소리: 클립마다 video/audio 요소를 만들어 MediaElementSource → GainNode로 연결한다. 재생 위치 ±1.5초 안의 클립만 요소를 유지한다.

## 5. 데이터 모델 (`.ssp`)
**→ `SSP_FORMAT.md` 가 정본 (v2, 2026-12-14 고정).** 다른 도구(쇼츠 세션)가 이 형식으로 .ssp 를 직접 쓰고, 명령줄로 열고·내보낸다. 형식을 바꾸면 `version`을 올리고 옛 버전 변환을 넣을 것(지금: v1 `kf` 묶음 → v2 `kfs` 값별). **바깥 도구가 이 형식에 기대고 있다**(`youtube-shorts-maker/work/tools/build_ssp.py`·`project_io.py`, 2026-12-14) — 형식을 바꾸면 사용자에게 알려 그쪽도 고치게 할 것.

## 6. 캡컷 좌표와 보정값 (사용자 사전 설정 미리보기 이미지와 픽셀로 비교해 맞춤)
- 위치: x, y는 -1~1, 가운데 0, **y는 위쪽이 +**. 화면 px = (W/2 + x·W/2, H/2 − y·H/2)
- 배율 1 = 화면 안에 꼭 맞게(contain). 꽉 채우기 = max(W/w, H/h) / min(W/w, H/h)
- 글자 크기: px = size × 6.2 × (W/1080) × scale (`TEXT_K`)
- 자간: px = letterSpacing × 글자 px
- 줄 높이: 글자 px × (1 + lineSpacing)
- 테두리 선 굵기: stroke.w × 글자 px × 2 (`STROKE_K`) — 2026-12-14 캡컷 화면과 픽셀 대조로 4→2 (4는 눈대중 값이라 두 배 두꺼웠음)
- 기울임: 가짜 이탤릭으로 skewX 0.2
- 자동 줄바꿈 폭: maxWidth × W × scale (배율 반영. 반영하지 않으면 사전 설정 13의 제목이 세 줄로 깨짐)
- 그림자: 오프셋 = dist × 글자 px × 0.03, 흐림 = blur × 글자 px. 캡컷보다 조금 더 퍼져 보이므로 미세 조정 여지가 있다.
- 캡컷 데이터 위치(읽기 전용으로 쓴다):
  - 사전 설정: `%LOCALAPPDATA%\CapCut\User Data\Presets\Combination\Presets\<이름>\preset_draft\draft_content.json`
  - 실제 레이어는 `materials.drafts[0].draft` 안에 들어 있는 중첩 구조다.
  - 글자 스타일은 `content` JSON 문자열 안의 `styles`(range, fill, font.path, strokes, shadows, size, italic)에 있다.
- 폰트: G마켓산스는 사용자 폰트 폴더(`%LOCALAPPDATA%\Microsoft\Windows\Fonts\GmarketSansTTFBold.ttf` / `Medium.ttf`)에 있다. 앱은 그 폴더와 `C:\Windows\Fonts`, `userData\fonts`를 자동으로 검색한다.

## 7. 다음 할 일 (우선순위 순)
1. **윈도우 실행 확인과 버그 수정.** 확인할 것:
   - 한글 경로 파일 재생
   - .mov(아이폰) 미리보기 — Chromium에서 HEVC가 안 될 수 있다. 안 되면 가져올 때 ffmpeg로 H.264 미리보기용 사본(프록시)을 만든다.
   - 내보내기 속도
   - 폰트 목록이 많을 때 속도
2. **2차 기능**
   - 「분할」 마스크: render.js에 `mask.type='split'` 뼈대만 있다. 각도·위치·흐림 UI를 붙인다.
   - HSL 색 보정: 내보내기는 캔버스 픽셀 처리 또는 ffmpeg 단계, 미리보기는 CSS filter 근사
   - 「흔들림」 효과: 시간에 따른 x/y/rot 노이즈 오프셋
   - 타임마크(마커)와 비트 표시
   - 자동 자막: Whisper로 SRT를 만들어 불러오기. SRT 가져오기 기능부터 만든다.
3. **편의 기능:** 타임라인 영상 썸네일 필름스트립, 오디오 파형, 클립 그룹(템플릿 레이어 한 번에 늘리기/옮기기), 미리보기 화질 설정, 내보내기 하드웨어 인코더(h264_nvenc/qsv) 옵션
4. 나머지 사전 설정(1분, 2~4, 6~12, 자막크기 10/16)도 원하면 `tools/convert_presets.py`로 변환한다(현재는 1, 5, 13만 들어 있음).

## 8. 실행·빌드 (사용자 PC)
```
cd <이 폴더>
npm i
copy ..\ShortsStudio\resources\ffmpeg.exe vendor\     (또는 vendor/README.txt 참고)
npm start          개발 실행 (F12 개발자 도구)
npm run pack:win   dist\ShortsStudio-win32-x64\ 에 배포본
```

## 9. 사용자 응대 메모
- 한국어로 대화하고, 짧고 바로 쓸 수 있게 답한다.
- 사용자는 기능보다 **실제 작업 속도**를 중요하게 본다. 반복 작업을 버튼 하나로 줄이는 쪽을 우선한다.
- 사용자 PC의 다른 작업 폴더는 허락 없이 건드리지 않는다.
- **이 저장소는 공개다.** 개인 설정(설치 경로·작업 폴더·구독·비용·세션 운영), 실제 작품·프로젝트 이름, 내 템플릿 이름은 문서·주석·커밋 메시지에 적지 않는다(2026-12-22 사용자). 그런 인계는 `%APPDATA%\ShortsStudio\HANDOFF.private.md` 에 — 있으면 이 문서 다음에 읽는다.

## 10. 2026-12-20~22 넣은 것

- **새 재생기(시험)** — 설정 「새 재생기」(기본 꺼짐). 영상 `src/vplayer.js`(mediabunny `src/lib`, MPL-2.0 — 고치지 말 것), 소리 `src/vaudio.js`(컷마다 ffmpeg atempo → Web Audio 예약, 소리 시계). 두 재생기는 `sourceFor(clip)` 한 곳에서 갈림. 끌기 장면 모음 = 원본 화질, 한도 = 그래픽 메모리 1/6(설정 「새 재생기 — 그래픽카드 쓰는 양」). README 「새 재생기(시험)」 장.
- **홈**: 하위 폴더(`folders.json` folders[].parent), 홈 카드 시킨 일 한 줄·「메모 N개 남음」·썸네일 자동, 「강냉컷 다시 켜기」 단추, 켤 때 마지막 프로젝트 폴더로.
- **메모 탭**(왼쪽 「미디어·텍스트·효과·메모」): 위 칸 = 시킨 일(.ssp `brief`), 아래 칸 = 요청·보고 전환(요청 = 사용자 메모, 보고 = by claude·kind fix/decision) · 남은/완료 · 항목 3가지(area edit 자막·소리·화면 / narr 나레이션 / plan 전체 지시, 옛 sub·sound·screen·etc 는 읽을 때 묶음) · 구간 메모(눈금 줄 Shift+끌기, t2) · Q/E 이전·다음 · 오른쪽 단추 줄 · 처리 메모 접기·✕ 지우기 · 위/아래 칸 따로 Ctrl+휠·경계 끌기. 형식 = `SSP_FORMAT.md` 「타임라인 메모」·「시킨 일」·「메모별로 바뀐 것」.
- **메모별 되돌리기**: Claude 고치기마다 `root.noteEdits[메모]`에 전·후(MCP edit 의 `note`), 완료 칸 「↶ 바뀐 것 되돌리기」(control.js revertNote).
- **Claude에게 맡기기**(메모 탭 아래 단추, app.js askClaude): `claude -p` 를 창 없이 쇼츠 작업 폴더에서(없으면 홈 폴더). 고른 메모(ask)만 또는 전부, 모델 고르기(Sonnet 5.6·Opus 5.6·Fable 5.2 — 버전은 app.js `CLAUDE_MODELS` 한 곳), 항목별로 읽을 부분만(자막·소리·화면은 `mcp/memo_guide.md`만), 전체 지시는 설계 기록(brief.files) 읽고 맨 마지막, 이어 쓰기(`claude_worker.json`, 모델별, 마지막 실행 55분 안·쌓인 대화가 기준 안·20번까지. 기준은 앱이 재서 `userData/claude_base.json` 에. 둘 다 modelId 를 적어 버전이 바뀌면 옛 대화·잰 값을 안 씀), `--strict-mcp-config`(강냉컷 도구만, alwaysLoad) · `--tools Read,Grep,Glob,Bash,Write` · `--add-dir`(mcp 폴더) · `--disable-slash-commands` · `--max-budget-usd 5` · 허락 = 강냉컷 도구 + `python tools/tts.py` + tts 폴더 안 파일 쓰기만. 기록 `claude_runs.log`(이번 몫 비용). 옛 명령줄 버전이라 모델을 못 쓰면 앱이 「claude update」 를 안내. 명령줄 로그인이 풀리면 `claude auth login`.
- **메모**: 보고에 「↪ 답하기」(요청 칸 새 메모, `re` = 답한 보고 id) · 구간 메모 띠 양끝 끌기(control.js noteBandDrag) · 홈 「요청 남은」(meta.reqOpen) · MCP edit 의 드문 값은 `mcp/edit_ops.md`.
- **가로 16:9 썸네일**: 템플릿의 `w`·`h`, 사진 칸 `slot`, 글자 `fitHeight` — 형식은 `SSP_FORMAT.md` 「가로 화면과 사진 칸」. 가로 템플릿은 저장소에 없고 각자 `my-templates.json` 에.

**작업 방법**
- 시험: `SHORTS_TEST=<js> SHORTS_USERDATA=<따로 만든 폴더> [SHORTS_SHOT=<jpg>] timeout N npx electron .` — 실제 프로젝트는 사본으로. 「맡기기」 시험은 가짜 claude: `SHORTS_CLAUDE_CMD="node <가짜.js> <기록.json>"`(진짜는 켜진 강냉컷을 고치고 사용량을 씀).
- **설치 폴더 복사는 바뀐 파일만 말고 저장소 전체와 비교해서 맞춘다** — 옛 `render.js` 가 남아 홈이 안 그려진 일이 있음. 맞춘 뒤 설치본 코드로 시험 창을 한 번 띄워 홈이 그려지는지 본다.
- 켜진 강냉컷은 사용자가 끄거나 홈의 「다시 켜기」를 누르게 한다.

**내보낸 색(2026-12-28 고침)**: 기존 방식도 「그래픽카드로 빠르게 뽑기」처럼 늘 bt709로 만들고 표시를 적음. 전에는 조정을 안 쓴 프로젝트만 bt601로 나가 초록이 어두웠음(색판 최대 오차 21 → 3).

- **그래픽카드로 빠르게 뽑기**(2026-12-26, app.js `gpuReady`·`GpuEncoder`·`exportVideo`→`exportOnce`): 그린 캔버스를 `getImageData` 없이 WebCodecs `VideoEncoder`(하드웨어)로 바로 H.264 → ffmpeg는 소리만 붙임(`-c:v copy`). 원본은 NV12로 읽음(투명 원본만 RGBA). 쓰기 전에 24장을 뽑아 도로 풀어 장수·차례·색을 확인하고, 안 맞거나 뽑다가 실패하면 기존 방식으로 처음부터 다시. 설정 = `localStorage.exFast`(기본 켬), 명령줄 `--encoder classic` = 기존 방식. 시험용 환경변수 `SSP_NO_GPU=1`(카드 없는 척)·`SSP_GPU_FAIL_AT=60`(그 장에서 실패). **NVIDIA 윈도우에서만 확인했음. 인텔·AMD·맥에서는 확실하지 않으니, 그 컴퓨터를 쓰는 사람이 따로 시험하고 쓴다**: 같은 프로젝트를 체크를 켜고 한 번, 끄고 한 번 뽑아서 ① 완료 카드에 「그래픽카드로 뽑음」이라고 나오나 ② 색 · 자막 · 효과 · 전환이 같나 ③ 길이와 끝 장면, 소리 맞음이 같나 ④ 걸린 시간이 줄었나를 본다. 이상하면 체크를 끄고 쓰고, 어느 컴퓨터에서 무엇이 달랐는지 여기에 적는다.
  - 잰 값(2026-12-26, 윈도우 · RTX 3080 Ti · 코어 20개, 하나씩 따로 뽑음):

    | 영상 | 기존 방식 | 빠른 방식 | |
    |---|---|---|---|
    | 세로 1080p 59초 | 31초 | 15초 | 2.1배 |
    | 세로 1080p 1분 15초 | 44초 | 25초 | 1.8배 |
    | 세로 1080p 2분 29초(사진 · 효과 많음) | 100초 | 55초 | 1.8배 |
    | 가로 1080p 18분 34초(영상 한 줄 + 자막 · 효과음) | 15분 49초 | 4분 57초 | 3.2배 (넣기 전 시험판으로 잼) |

  - 어디서 줄었나(가로 60초, 화면 만드는 시간만): 41.1초 → 메모리로 꺼내지 않기 21.1초 → 원본을 NV12로 읽기 12.7초. 남은 시간은 거의 원본 읽기를 기다리는 것.
  - 화면은 효과 23가지 · 전환 17가지 · 조정 17가지 · 원본 6가지를 두 방식으로 뽑아 한 장씩 견줌: 차이는 255단계에서 평균 2 이하(눈으로 구별 안 됨).
- **내보낼 때 원본 시각은 `showinfo` 의 정수 `pts` × `time_base`** 로 읽음. `pts_time` 은 여섯 자리까지만 적혀 100초 뒤로 30fps 원본의 세 장에 한 장이 앞 장으로 되풀이됐음.

## 11. 효과 작업 (브랜치 feat/effects-wip, 2026-12-20~23)

**들어 있는 것**
- 효과·색 보정(OpenReel 기능을 참고해 강냉컷에 추가): `src/render.js` — LUT(.cube), 커브, HSL, 글로우, 그레인, 색수차, 줌·모션 블러, 글리치. 미리보기·내보내기 같은 그리기 코드.
- 효과 거는 곳 두 가지: 효과 줄에 두면 그 아래 줄 전부, **영상 클립 위로 끌어 놓거나 「동영상」 탭 「효과」 칸에서 고르면 그 클립에만**. 걸린 클립엔 보라색 `fx` 표시. (`src/app.js` clipFx…, fxDropClip, clipFxPaneHtml)
- **효과 마스크**: 효과가 마스크 모양 안에만 걸림. 모양·반전·페더·키프레임은 영상 마스크와 같음. 마스크 편집 코드(tndbrhkddud-byte·사용자가 만든 부분)를 클립 마스크·효과 마스크 둘 다 다루게 고침 — 클립 마스크 동작은 그대로.
- **소리 분리**: 4K 영상에서 뽑은 소리도 소리 파일만 따로 열어 다룸(ensureAudioOnly, audioOnlyPathFor). 영상에 붙어 있는 느낌을 없애려는 것.
- 새로고침 키 **Cmd+R**(저장하고 다시 불러오기) — `main.js` 파일 메뉴.
- 클립 길이 손잡이 6px → 12px, 검은 화면 전환 모양 — `src/style.css`.
- `PREVIEW_ENGINE.md`: 4K·8K 원본을 사본 없이 WebCodecs로 바로 쓰는 새 미리보기 엔진 설계 초안. 아직 코드 없음.

**다음에 할 것**
1. `npm start` 로 켜서 직접 확인: 효과 칸을 클립 위로 끌어 놓기, 「효과」 칸 단추(빼기·끄기·겹치기), 미리보기에서 효과 마스크 끌기.
2. 효과 넣은 프로젝트를 내보내서 미리보기와 같게 나오는지.
3. 괜찮으면 「작업 중」 커밋을 제대로 된 커밋 메시지로 정리(남의 동작을 바꾼 곳이 있으면 `바꿈:` 줄).
4. 제안만 해 둔 것: 새 재생기에서 VP9만 소프트웨어로 풀기(M4에서 VP9는 CPU가 1.5배 빠름) — tndbrhkddud-byte 코드라 그 사람과 상의.
