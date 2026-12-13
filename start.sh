#!/bin/bash
# 歩行＋布シミュ試作を起動する。足りない環境は自動で準備し、揃っているものは飛ばす
#   ./start.sh                 Electron アプリとして起動（npm パッケージとリアルタイム生成エンジンを準備）
#   ./start.sh --web [PORT]    ブラウザで開く（ローカルサーバー、既定ポート 8765。リアルタイム生成は使えない）
#   ./start.sh --build-engine  リアルタイム生成エンジン（engine/, Rust）の環境を準備してビルドする
#   ./start.sh --setup-engine  同上。ただしビルド済みで最新ならビルドを飛ばす（通常起動が内部で使う）
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

MB="third_party/motionbricks-mlx"
MB_URL="https://github.com/natchster/motionbricks-mlx.git"
MB_REF="729dc0466f32f16eca78580b136b77875c34e85c"   # 動作確認済みのコミット
ENGINE_BIN="$MB/model-rs/target/release/chara-engine"
XCODE_DEV="/Applications/Xcode.app/Contents/Developer"   # engine/.cargo/config.toml の DEVELOPER_DIR と同じ

# MotionBricks MLX 本体（engine が依存する model-rs）を取得する
setup_motionbricks() {
  if [ -f "$MB/model-rs/Cargo.toml" ]; then echo "MotionBricks: $MB (取得済み)"; return; fi
  echo "MotionBricks を取得します: $MB_URL"
  local tmp="$MB.tmp"
  rm -rf "$tmp"
  git init -q "$tmp"
  git -C "$tmp" remote add origin "$MB_URL"
  git -C "$tmp" fetch -q --depth 1 origin "$MB_REF"
  git -C "$tmp" checkout -q FETCH_HEAD
  # 先にダウンロード済みの重みやクリップ（checkpoints/）があれば引き継ぐ
  if [ -d "$MB" ]; then
    rsync -a "$MB/" "$tmp/"
    rm -rf "$MB"
  fi
  mv "$tmp" "$MB"
}

# マニフェストの各ファイルがそろっているか（サイズだけ見る。中身の検証はダウンロードスクリプトが行う）
files_present() {  # manifest dest prefix strip
  local sha size path file
  while read -r sha size path; do
    [ -z "$sha" ] && continue
    case "$sha" in \#*) continue ;; esac
    case "$path" in "$3"*) ;; *) continue ;; esac
    file="$2/${path#"$4"}"
    [ -f "$file" ] && [ "$(wc -c < "$file" | tr -d '[:space:]')" == "$size" ] || return 1
  done < "$1"
}

# モデルの重み（soma、約0.8GB）と歩行クリップ
setup_weights() {
  local assets="$MB/model/motionbricks_mlx/assets"
  if files_present "$assets/checkpoints.sha256" "$MB/checkpoints/MotionBricks" "soma/" ""; then
    echo "重み: $MB/checkpoints/MotionBricks/soma (取得済み)"
  else
    echo "重みをダウンロードします（約0.8GB）"
    bash "$MB/model-rs/scripts/download_weights.sh" soma
  fi
  if files_present "$assets/clips.sha256" "$MB/checkpoints/motions" "" "assets/motions/"; then
    echo "クリップ: $MB/checkpoints/motions (取得済み)"
  else
    echo "サンプルクリップをダウンロードします"
    bash "$MB/model-rs/scripts/download_weights.sh" clips
  fi
  bash scripts/fetch_vaults.sh   # 箱を越える動作のBVH（取得済みなら飛ばす）
}

# Xcode と Metal ツールチェーン（MLX の Metal シェーダのビルドに必要）
check_xcode() {
  if [ ! -d "$XCODE_DEV" ]; then
    echo "Xcode が必要です（App Store からインストールして一度起動してください）: $XCODE_DEV"; exit 1
  fi
  if ! DEVELOPER_DIR="$XCODE_DEV" xcrun -sdk macosx metal --version >/dev/null 2>&1; then
    echo "Metal ツールチェーンをダウンロードします"
    DEVELOPER_DIR="$XCODE_DEV" xcodebuild -downloadComponent MetalToolchain
  fi
}

# Rust 1.88 以上（model-rs の要件）。PATH か rustup のツールチェーンから探し、無ければ rustup で入れる
find_rustc() {
  local rc v
  for rc in "$(command -v rustc)" "$HOME"/.rustup/toolchains/*/bin/rustc; do
    [ -x "$rc" ] || continue
    v="$("$rc" --version | awk '{print $2}')"
    if [ "$(printf '%s\n1.88.0\n' "$v" | sort -V | head -1)" == "1.88.0" ]; then echo "$rc"; return; fi
  done
}
setup_rust() {
  RUSTC_PICK="$(find_rustc)"
  if [ -z "$RUSTC_PICK" ] && command -v rustup >/dev/null; then
    echo "Rust stable をインストールします（rustup）"
    rustup toolchain install stable --profile minimal
    RUSTC_PICK="$(find_rustc)"
  fi
  if [ -z "$RUSTC_PICK" ]; then
    echo "Rust 1.88 以上が必要です（https://rustup.rs からインストールしてください）"; exit 1
  fi
  echo "rustc: $RUSTC_PICK ($("$RUSTC_PICK" --version))"
}

# エンジンのバイナリがソースより新しいか
engine_fresh() {
  [ -x "$ENGINE_BIN" ] || return 1
  [ -z "$(find engine/src engine/Cargo.toml engine/Cargo.lock engine/.cargo "$MB/model-rs/src" "$MB/model-rs/Cargo.toml" \
           -newer "$ENGINE_BIN" -print -quit)" ]
}

if [ "$1" == "--build-engine" ] || [ "$1" == "--setup-engine" ]; then
  setup_motionbricks
  setup_weights
  if [ "$1" == "--setup-engine" ] && engine_fresh; then
    echo "エンジン: $ENGINE_BIN (ビルド済み)"; exit 0
  fi
  check_xcode
  setup_rust
  export RUSTC="$RUSTC_PICK"; CARGO="$(dirname "$RUSTC_PICK")/cargo"
  [ -x "$CARGO" ] || CARGO=cargo
  echo "エンジンをビルドします（初回は約5分）"
  cd engine
  exec "$CARGO" build --release
fi

if [ ! -d node_modules/electron ] || [ ! -d node_modules/three ]; then
  echo "初回セットアップ: npm install を実行します"
  npm install
fi

if [ "$1" != "--web" ]; then
  # エンジンの準備に失敗してもアプリは起動する（リアルタイム生成以外は使える）
  if ! bash "$ROOT/start.sh" --setup-engine; then
    echo "警告: リアルタイム生成エンジンを準備できませんでした。上のメッセージを確認し、./start.sh --build-engine で再試行してください"
  fi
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
