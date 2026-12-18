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
codesign --force --deep --sign - "$APP" 2>/dev/null || true   # 로컬용 임시 서명
echo "만듦: $APP"
