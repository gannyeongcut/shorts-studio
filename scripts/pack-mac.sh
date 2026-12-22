#!/bin/bash
# 맥(Apple Silicon)용 ShortsStudio.app 만들기 — electron-packager 가 Node 26 에서 압축 풀다 멈춰서 직접 묶음.
# node_modules/electron 의 Electron.app 을 복사하고 앱 파일을 Contents/Resources/app 에 넣음. ffmpeg 는 homebrew 것을 씀.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/ShortsStudio-darwin-arm64; APP="$OUT/ShortsStudio.app"
rm -rf "$OUT"; mkdir -p "$OUT"
ditto node_modules/electron/dist/Electron.app "$APP"
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/ShortsStudio"
R="$APP/Contents/Resources"; mkdir -p "$R/app"
cp -R main.js package.json src assets mcp "$R/app/"
cp assets/icon.icns "$R/electron.icns"
P="$APP/Contents/Info.plist"
plutil -replace CFBundleExecutable -string ShortsStudio "$P"
plutil -replace CFBundleName -string ShortsStudio "$P"
plutil -replace CFBundleDisplayName -string ShortsStudio "$P"
plutil -replace CFBundleIdentifier -string com.local.shortsstudio "$P"
# 보이는 이름(독·Finder·메뉴)만 「강냉컷」. 폴더·실행 파일·앱 자료 이름은 ShortsStudio 그대로 (경로가 바뀌면 연결이 끊김)
plutil -replace LSHasLocalizedDisplayName -bool true "$P"
for l in ko en; do mkdir -p "$R/$l.lproj"; printf '"CFBundleDisplayName" = "강냉컷";\n"CFBundleName" = "강냉컷";\n' > "$R/$l.lproj/InfoPlist.strings"; done
codesign --force --deep --sign - "$APP" 2>/dev/null || true   # 로컬용 임시 서명
touch "$APP"   # 앱 날짜가 늘 1980년이면 맥이 바뀐 줄 모르고 독에 옛 아이콘을 계속 보여 줌
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$PWD/$APP" 2>/dev/null || true
echo "만듦: $APP"
