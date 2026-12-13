# 강냉컷 (ShortsStudio)

유튜브 드라마 쇼츠(9:16, 1080×1920, 45~60초)를 만드는 개인용 Windows 영상 편집기 (Electron).

## 실행

```powershell
npm i
npm start
```

- `vendor/ffmpeg.exe`가 필요합니다(용량 때문에 저장소에는 없음). ffmpeg Windows 빌드(gpl, 64비트)의 `ffmpeg.exe`를 `vendor/`에 넣으세요.
- 문서: **`설명서.md`(사용법 — CapCut과 다른 점)**, `HANDOFF.md`(전체 구조), `SSP_FORMAT.md`(프로젝트 파일 형식).

## 함께 작업하는 법

`main`에는 직접 올릴 수 없습니다. 저장소 주인의 승인을 거쳐야 합니다.

1. 이 저장소를 자기 계정으로 **Fork** 합니다.
2. 자기 Fork에서 브랜치를 만들어 고칩니다.
3. 이 저장소로 **Pull Request**를 보냅니다. 무엇을 왜 바꿨는지 적어 주세요.
4. 저장소 주인이 확인하고 합칩니다.

## Claude와 같이 쓰기

- **M 키**: 재생 위치에 메모(「여기 말끝 잘림」). 눈금 줄에 노란 핀 → Claude가 처리하면 초록.
- **MCP 조작 통로**: 앱이 켜지면 `%APPDATA%\ShortsStudio\control.json`(127.0.0.1 포트 + 비밀 키)을 남기고, `mcp/server.js`가 그걸로 앱을 읽고 고친다.
  등록: `claude mcp add gangnaengcut -s user -- node "<앱 폴더>\resources\app\mcp\server.js"`
- **손봄 기록**: 프로젝트 폴더의 `edits.jsonl` (형식은 `SSP_FORMAT.md`).
