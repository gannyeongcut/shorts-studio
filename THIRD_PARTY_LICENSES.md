# 함께 쓰는 남의 코드 · 라이선스

강냉컷에 들어 있거나 생각을 빌려 온 오픈소스 목록. 판매·배포할 때 이 파일과 각 라이선스 문구를 함께 넣는다.
새 라이브러리를 넣거나 남의 코드를 복사하면 여기에 한 줄 적는다(무엇 · 라이선스 · 어디에 · 고쳤는지).

## 앱에 들어 있는 것

| 무엇 | 판 | 라이선스 | 어디에 | 고쳤나 | 원본 |
|---|---|---|---|---|---|
| mediabunny | 1.66.8 | MPL-2.0 | `src/lib/mediabunny.cjs` (라이선스 `src/lib/mediabunny.LICENSE`) | 안 고침 | https://github.com/Vanilagy/mediabunny |
| onnxruntime-web | 1.31.1 | MIT | `src/lib/onnxruntime/` (라이선스 같은 폴더 `LICENSE`) | 안 고침 | https://github.com/microsoft/onnxruntime |
| TransNetV2 (장면 분할 AI 모델) | ONNX 변환본 | MIT | `assets/models/transnetv2.onnx` (라이선스 `assets/models/transnetv2.LICENSE`) | 안 고침 | https://github.com/soCzech/TransNetV2 · 변환본 https://huggingface.co/edgetools/transnetv2 |
| Electron (Chromium 포함) | 45.7.0 | MIT (+ Chromium 라이선스들) | 배포본 | 안 고침 | https://github.com/electron/electron |

- **MPL-2.0 조건**: 그 파일을 고치면 고친 파일을 공개해야 함. 앱의 나머지 코드는 공개 안 해도 됨. 배포할 때 「mediabunny 원본은 위 주소」라고 알림.

## 따로 실행하는 프로그램

| 무엇 | 라이선스 | 메모 |
|---|---|---|
| ffmpeg (`vendor/ffmpeg.exe`, git 에는 없음) | 빌드에 따라 GPL 또는 LGPL | 판매 전 확인: 어떤 빌드인지, 라이선스·소스 받는 곳 안내. x264 가 들어 있으면 GPL |

## 생각을 빌려 온 것 (코드 복사 없음)

| 무엇 | 라이선스 | 빌린 생각 |
|---|---|---|
| OpenReel (Augani/openreel-video) | MIT | 소리 시계 하나로 재생, (소리 시계, 타임라인 시각) 한 쌍으로 모든 컷 예약, 중간부터 틀 때 20ms 겹치기, 소리 장치 미리 깨우기, 끌기용 장면 링 버퍼, 넘칠 소리를 앞서 보고 줄이기(리미터) |
| FreeCut (walterlow/freecut) | MIT | 소리 장치가 멈추면 컴퓨터 시계로 이어 가기, 끌기 저장소 한도 = 메모리 6.25%, 끄는 쪽으로 몇 장 먼저 풀기 |

- MIT 코드를 복사하게 되면: 복사한 파일 위에 원래 저작권 문구를 남기고 위 표를 「앱에 들어 있는 것」으로 옮긴다.
- 피할 것: LGPL·GPL 라이브러리를 앱 코드에 섞어 넣기(예: FreeCut 안의 SoundTouch 는 LGPL-2.1).
