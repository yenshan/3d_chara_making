#!/bin/bash
# 歩行＋布シミュ試作を起動する
#   ./start.sh               Electron アプリとして起動
#   ./start.sh --web [PORT]  ブラウザで開く（ローカルサーバー、既定ポート 8765）
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [ ! -d node_modules/electron ] || [ ! -d node_modules/three ]; then
  echo "初回セットアップ: npm install を実行します"
  npm install
fi

if [ "$1" != "--web" ]; then
  exec npx electron .
fi

PORT="${2:-8765}"
URL="http://127.0.0.1:${PORT}/"
cd web
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "ポート ${PORT} は既に使用中です。起動済みのサーバーを使って開きます: ${URL}"
  open "$URL"
  exit 0
fi
echo "起動中: ${URL}  (止めるには Ctrl+C)"
( sleep 1; open "$URL" ) &
exec python3 -m http.server "$PORT" --bind 127.0.0.1
