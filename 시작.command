#!/bin/bash
# 맥용 실행. 처음엔 npm i 로 Electron 을 받음
cd "$(dirname "$0")"
[ -d node_modules/electron ] || npm i || exit 1
exec npm start
