# 강냉컷 (ShortsStudio)

**유튜브 드라마 쇼츠를 만드는 Windows 영상 편집기.** 9:16 · 1080×1920 · 45~60초 쇼츠 한 편을 자르고, 자막을 얹고, 소리를 맞추고, 내보내는 데 필요한 것만 담았어요.
CapCut과 화면 배치·조작이 거의 같아서 CapCut을 써 봤다면 바로 쓸 수 있고, CapCut보다 가볍고 빠르며 **Claude(AI)가 켜 둔 채로 같이 편집**할 수 있어요.

> 사용법은 **[설명서.md](설명서.md)** — 처음 한 편 만들기 5단계, CapCut과 다른 점, 단축키가 다 있어요.

---

## 무엇을 하나

| 분야 | 기능 |
|---|---|
| **편집** | 트랙 여러 개 · 메인 영상 트랙(자석) · 자르기/합치기/지우기 · 속도 · 음량 · 페이드 · 장면 분할 · 오디오 분리 · 복합 클립(더블클릭으로 안에서 고치기) |
| **타임라인** | 스페이스+끌기(손으로 미는 방향) · + 줄 추가 · 끌어서 새 줄 만들기 · 줄 잠금(빗금) · 줄 볼륨·음소거 · 빈 칸 우클릭 간격 채우기 · G 빈자리 당기기 · H 1초 밀기 · Shift+Z 한 화면 맞추기 |
| **미리보기** | 재생 배속 0.25~2배 · 끝까지 재생하면 마지막 프레임에서 멈춤 · 재생 중 직접 스크롤하면 따라가기 멈춤 · 고른 클립 끝에 재생선을 대면 마지막 프레임 표시(키프레임도 거기) |
| **화면** | 값마다 따로 거는 키프레임(위치·크기·회전·불투명도·음량) · 크롭 · 마스크 · 꽉 채우기 · 좌우 반전 |
| **자막** | 글꼴(추가 가능 · 초성 검색)·색(글자 일부만)·테두리·그림자·기울임 · 텍스트 프리셋 · 등장 효과 · 사전 설정(템플릿: 위아래 띠·제목·해시태그) |
| **점검** | 검사 버튼 — 말 도중 끊긴 컷 · 1~2프레임 조각 · 빈틈 · 화면 밖/영상 끝 밖 자막 · 너무 짧은 자막 · 소리 크기 |
| **내보내기** | MP4(H.264 + AAC) · **4K(2160×3840)** / 1080P / 720P · 그래픽카드 인코더 자동 사용 · **유튜브 음량(−14 LUFS) 자동 맞춤** · 명령줄로도 내보내기 |
| **CapCut** | CapCut 프로젝트 가져오기 / CapCut 프로젝트로 내보내기 (CapCut 파일은 건드리지 않음) |
| **Claude와 협업** | MCP 연결 통로로 Claude가 켜진 앱을 읽고 고침 · M 키 타임라인 메모 · 손봄 기록(사용자/Claude 구분) |

### CapCut과 비교 (같은 PC에서 잰 값, 2026-12)

| | CapCut | 강냉컷 |
|---|---|---|
| 켜는 시간 | 약 4.7초 | 약 0.3초 |
| 켠 직후 메모리 | 약 1.9GB | 약 0.36GB |
| 설치 크기 | 약 3.4GB | 약 0.44GB |
| Claude에게 맡길 때 | 앱을 꺼야 함 | **켜 둔 채로** (Ctrl+Z로 되돌리기 가능) |
| 저장 | 자동 | 자동 + 5분마다 백업(최근 10개) |

---

## 시작하기

### 쓰는 사람
저장소 주인이 나눠 준 설치 파일로 설치하면 `ShortsStudio.exe`로 켜져요. 나머지는 [설명서.md](설명서.md).

### 고치는 사람 (개발)
준비물: Windows 10/11 · [Node.js](https://nodejs.org) 20 이상 · ffmpeg

```powershell
git clone https://github.com/gannyeongcut/shorts-studio.git
cd shorts-studio
npm i
```

**ffmpeg 넣기** — 용량 때문에 저장소에는 없어요. ffmpeg Windows 64비트 빌드(예: gyan.dev의 *release full* 또는 *essentials*)를 받아 압축 안의 `bin\ffmpeg.exe`를 `vendor\ffmpeg.exe`로 넣으세요. (없으면 PC에 설치된 `ffmpeg`를 찾아 씀)

```powershell
npm start            # 개발판 실행
npm run pack:win     # 설치판 폴더 만들기 → dist\ShortsStudio-win32-x64\
```

---

## 폴더 구조

```
main.js            Electron 메인 — 창, 파일 열기/저장 창, 명령줄(--open/--new/--export), 한 번만 켜지기
src/
  index.html       화면 뼈대
  app.js           편집기 본체 — 타임라인, 미리보기, 속성 창, 내보내기, 프로젝트·CapCut 가져오기/내보내기
  render.js        화면 그리기 — 미리보기와 내보내기가 같이 씀 (둘이 다르게 나오지 않게 한 곳)
  control.js       Claude 협업 — M 메모, 손봄 기록(edits.jsonl), 조작 통로(127.0.0.1), 검사, G 빈자리 당기기
  keys.js          단축키 — 자판 위치로 판단(한글 입력 상태 OK), 설정에서 바꾸기
  style.css        화면 꾸밈
mcp/server.js      Claude MCP 서버 (의존 패키지 없음)
assets/            아이콘, 사전 설정 이미지·값
test/              성능 측정(bench.js), 글자 그리기 비교(render_test.js)
tools/             CapCut 사전 설정 → 강냉컷 값 바꾸는 스크립트
설명서.md          사용법 (사용자용)
SSP_FORMAT.md      프로젝트 파일(.ssp) 형식 — 바깥 도구가 프로젝트를 만들 때 기준
HANDOFF.md         전체 구조·결정 이력 (개발자용)
```

## 문서

| 문서 | 누가 읽나 | 내용 |
|---|---|---|
| [설명서.md](설명서.md) | 쓰는 사람 | 시작 5단계, CapCut과 다른 점, Claude와 같이 쓰기, 단축키, 파일 위치, 문제 해결 |
| [SSP_FORMAT.md](SSP_FORMAT.md) | 도구 만드는 사람 | `.ssp` 형식, 메모(`notes`), 손봄 기록(`edits.jsonl`), 명령줄 |
| [HANDOFF.md](HANDOFF.md) | 고치는 사람 | 구조, 렌더·내보내기 흐름, 지금까지의 결정 |

---

## Claude와 같이 쓰기

강냉컷이 켜지면 `%APPDATA%\ShortsStudio\control.json`에 이 PC 안에서만 열리는 주소(127.0.0.1)와 비밀 키를 남기고, `mcp/server.js`가 그걸로 앱에 붙어요.

```powershell
claude mcp add gangnaengcut -s user -- node "<설치 폴더>\resources\app\mcp\server.js"
```

도구: `state` · `clips` · `clip` · `seek` · `select` · `snapshot`(화면 그림) · `edit`(set/shift/split/delete/add_text — 한 번에, Ctrl+Z 한 번에 되돌아감) · `undo`/`redo` · `notes`/`note_done`/`note_add` · `edit_log` · `check` · `save` · `open` · `export`/`export_status`

흔한 흐름: 사용자가 보면서 **M**으로 메모 → Claude에게 「메모 처리해」 → 핀이 초록으로 바뀌면 끝.

---

## 함께 작업하는 법

협업자는 이 저장소에 **쓰기 권한**이 있어서 브랜치를 바로 올릴 수 있어요. 단, `main`은 보호돼 있어서 직접 올릴 수 없고 **저장소 주인의 승인을 거친 PR로만** 합쳐져요.

1. `main`에서 자기 브랜치를 만들어 고치기 (`강냉` 브랜치는 저장소 주인 작업용이에요)
2. 커밋 제목은 아래 규칙대로
3. 자기 브랜치를 올리고 `main`으로 **Pull Request** — 무엇을 왜 바꿨는지, 어떻게 확인했는지 적어 주세요
4. 저장소 주인이 확인하고 합침

**커밋 제목 규칙**

```
add- 짧은단어: 자세한 내용     ← 새로 넣었을 때
fix- 짧은단어: 자세한 내용     ← 고쳤을 때
del- 짧은단어: 자세한 내용     ← 지웠을 때
```
예: `add- 글꼴검색: 초성·띄어쓰기 무시 검색 목록` · 종류가 섞이면 커밋을 나눠 주세요.

고칠 때 지킬 것:
- **미리보기와 내보내기는 `src/render.js` 하나를 같이 써요.** 화면 모양을 바꾸면 둘 다 바뀌니 둘 다 확인해 주세요.
- 바꾼 뒤엔 `npm start`로 켜서 직접 써 보고, 가능하면 설치판(`npm run pack:win`)으로도 한 번 켜 보세요(켜지는 순서 문제는 설치판에서만 드러나기도 해요).
- CapCut을 디컴파일하거나 CapCut 코드를 참고하지 않아요. 사용자 본인의 CapCut 프로젝트 파일만 읽어요.
- 화면에 보이는 글은 쉬운 한국어로.
