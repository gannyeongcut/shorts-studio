# 간녕컷 (ShortsStudio)

유튜브 드라마 쇼츠(9:16, 1080×1920, 45~60초)를 만드는 개인용 Windows 영상 편집기 (Electron).

## 실행

```powershell
npm i
npm start
```

- `vendor/ffmpeg.exe`가 필요합니다(용량 때문에 저장소에는 없음). ffmpeg Windows 빌드(gpl, 64비트)의 `ffmpeg.exe`를 `vendor/`에 넣으세요.
- 문서: `HANDOFF.md`(전체 구조), `SSP_FORMAT.md`(프로젝트 파일 형식).

## 함께 작업하는 법

`main`에는 직접 올릴 수 없습니다. 저장소 주인의 승인을 거쳐야 합니다.

1. 이 저장소를 자기 계정으로 **Fork** 합니다.
2. 자기 Fork에서 브랜치를 만들어 고칩니다.
3. 이 저장소로 **Pull Request**를 보냅니다. 무엇을 왜 바꿨는지 적어 주세요.
4. 저장소 주인이 확인하고 합칩니다.
