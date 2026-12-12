#!/bin/bash
# 歩行＋布シミュ試作を起動する
#   ./start.sh               Electron アプリとして起動
#   ./start.sh --web [PORT]  ブラウザで開く（ローカルサーバー、既定ポート 8765。リアルタイム生成は使えない）
#   ./start.sh --build-engine  リアルタイム生成エンジン（engine/, Rust）をビルドする
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [ "$1" == "--build-engine" ]; then
  bash scripts/fetch_vaults.sh
  # model-rs needs Rust >= 1.88: use the first rustc on PATH or in rustup's toolchains that is new enough
  pick=""
  for rc in "$(command -v rustc)" "$HOME"/.rustup/toolchains/*/bin/rustc; do
    [ -x "$rc" ] || continue
    v="$("$rc" --version | awk '{print $2}')"
    if [ "$(printf '%s\n1.88.0\n' "$v" | sort -V | head -1)" == "1.88.0" ]; then pick="$rc"; break; fi
  done
  if [ -z "$pick" ]; then
    echo "Rust 1.88 以上が必要です（rustup toolchain install stable など）"; exit 1
  fi
  echo "rustc: $pick ($("$pick" --version))"
  export RUSTC="$pick"; CARGO="$(dirname "$pick")/cargo"
  [ -x "$CARGO" ] || CARGO=cargo
  cd engine
  exec "$CARGO" build --release
fi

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
