# 歩行（MotionBricks）＋布シミュ 試作（three.js）

## 起動
初回の `./start.sh` は、npm パッケージ、MotionBricks MLX 本体（`third_party/`）、重みとクリップ（約0.8GB）、MLX 版の Python 環境（`uv sync`。uv は事前にインストールしておく）を自動で準備する。`./start.sh --rust` は Python 環境の代わりに Rust（rustup があれば）を準備してエンジンをビルドする（Xcode は事前にインストールしておく）。2回目以降は、そろっているものを飛ばす。エンジンの準備に失敗しても、リアルタイム生成以外は使える。
```
./start.sh                 # Electron アプリとして起動。リアルタイム生成は MLX 版（Python）
./start.sh --rust          # 同上。リアルタイム生成は Rust 版（初回はビルドに約5分）
./start.sh --build-engine  # Rust 版エンジンの環境を準備して、必ずビルドする
./start.sh --web           # ブラウザで開く（http://127.0.0.1:8765/。リアルタイム生成は使えない）
npm test                   # ブラウザ無しで再生精度・布の安定性・エンジン（MLX 版。CHARA_ENGINE_BACKEND=rust で Rust 版）を検証
```

## キャラの表示
設定の「表示モード」または M キーで、PS2風の冒険者と骨格を切り替えられる。どちらも同じ77関節を使い、再生位置は変わらない。初期表示は冒険者とマント。スカートと当たり判定は設定で個別に表示できる。

## リアルタイム生成（操作できる）
「歩き方」の既定。操作に合わせて MotionBricks がその場で動きを生成する（M1で1回あたり約13〜19ms、1回で約1秒分）。
- 矢印キー（キャラ基準）: ↑ 前進／↓ 後ろに振り返る／← 左に30度／→ 右に30度。長押しすると標準速度で0.6秒ごとに30度ずつ旋回する。停止中は曲がる側の足から踏み替え、移動中は進行方向を変える。
- 初期位置から ↑ を押し続けると、前方4m、11m、18mの順に箱を越える。30cmは左足を天板に置いて右足から向こう側へ降り、75cmと90cmは左手をついて脚を横に抜く。着地後に移動操作に戻る。
- Space: 腰を落とした右ストレート。アプリが「構えて拳を引いたポーズ」と「打ち終わりのポーズ」（`web/js/punchpose.js`）を作り、MotionBricks がそれらを順にたどる動きを生成する（エンジンの `action` 要求）。打つ瞬間を速くするため、打ち終わりの目標は「伸び切ってすぐ引き戻す」動きのあるポーズにし、そこへ向かう区間だけ1.8倍速で再生する（`web/js/main.js` の `STRIKE_AT` / `PUNCH_RATES`）。少し保持してから立ち姿勢か歩きに戻る。歩きながらでも出せる
  （録画済みモーションの再生中は、腕だけを動かす簡易版 `web/js/punch.js`）
- WASD: カメラから見た向きに歩く。Shift を押している間は走る（「走る」をオンにすると逆）
- 地面をクリック: そこまで歩いて止まる
- 何も押さない: 立ち止まる
- 歩く速さ・走る速さはパネルで変更

仕組み: 画面（`web/`）は Electron のプリロード（`electron/preload.cjs`）経由で、Electron が裏で起動する
生成エンジンと JSON 行でやり取りする。既定は `engine_mlx/`（Python、MotionBricks の MLX 版を使用）。`--rust` では `engine/`（Rust、Metal 実装の `model-rs` を使用。生成は約2倍速い）。どちらも同じ要求に同じ形式で答える。
画面は数フレーム先まで先読みして補間再生し、足りなくなる前に次を要求する。
three.js はローカル（`web/vendor/three` → `node_modules/three`）から読み込むのでオフラインで動く。

### 箱の乗り越え
NVIDIA の [Smart Primitives と IK Pins](https://github.com/NVlabs/motionbricks/blob/main/docs/smart_primitive_editor.md#ik-pins) を使う。30cmでは MotionBricks の通常歩行に脚のIKを適用し、片足が地面か天板に残るようにする。走っている場合も段差では歩行に切り替える。75cmと90cmには `jump_0_75m` の片手を使う動作を適用する。アプリ側で箱の高さと奥行きに合わせて目標姿勢と着地点を調整し、生成した姿勢に対して靴底と左手のめり込みを補正する。

`./start.sh` は不足している公式サンプルのBVHファイルをダウンロードする（初回はネット接続が必要）。サンプルは[評価用ライセンス](https://github.com/NVlabs/motionbricks/blob/main/assets/motions/LICENSE.txt)に従い、リポジトリには含めない。

### スクリーンショット（動作確認用）
```
CHARA_SCREENSHOT=/tmp/shot.png CHARA_VIEWS=front,side,back npx electron .
```
起動6秒後（`CHARA_SCREENSHOT_DELAY` ミリ秒で変更）に指定の視点（front/side/back/top/legs/face/hand）で撮影して終了する。
`CHARA_MOTION=<歩き方の名前の一部>` で歩き方を選び、`CHARA_DEMO=1` でリアルタイム生成を決まったルート（歩く→曲がる→走る→止まる）で動かす。
`CHARA_DEMO=vault ./start.sh` で3つの箱に向かって自動で直進する。

## MotionBricks（NVIDIAのモーション生成AI）でモーションを作る
MLX版（Apple Silicon用）を `third_party/` に入れて使う。本体、重み、Python 環境は `./start.sh` が用意する。
（Rust 版エンジンだけを使う場合は Python は不要。そのビルドには Rust 1.88 以上と Xcode が必要）

あらかじめ決めたシナリオを BVH として生成する場合（`web/data/mb_*.bvh` に書き出し。M1で1回の生成あたり約26ms）:
```
uv run --project third_party/motionbricks-mlx --package motionbricks-mlx python scripts/mb_generate.py
```
シナリオ（進む向き・歩き/走り・速度の時間変化）は `scripts/mb_generate.py` の `SCENARIOS` で編集する。

## 構成
| ファイル | 役割 |
|---|---|
| `web/js/bvh.js` | BVH読み込み（関節ごとのローカル回転と、ワールド位置）・ループ区間の自動検出 |
| `web/js/adventurer.js` | SOMA骨格に合わせて生成する冒険者のメッシュとマントの模様 |
| `web/js/stickman.js` | MotionBricks（SOMA）の77関節すべてを持つ棒人間。BVHの骨格から組み立て、関節ごとに独立したパーツ（棒＋関節球、頭は球＋目・鼻・あご）。BVHの関節回転をそのまま再生する |
| `web/js/cloth.js` | 布ソルバー（XPBD・サブステップ・テーパー付きカプセル衝突・摩擦）とスカート／マント生成 |
| `web/js/live.js` | リアルタイム生成の受け口（エンジンへの要求・先読みキュー・補間再生） |
| `web/js/main.js` | シーン・UI・操作（キー・クリック）・ループ |
| `electron/main.cjs` | Electron本体。`app://` プロトコルで `web/` を配信（サンドボックス有効、外部リンクは既定ブラウザで開く）。生成エンジンを子プロセスとして起動・中継 |
| `electron/preload.cjs` | 画面に `window.engine`（start / send / onLine）だけを公開する |
| `engine_mlx/` | 生成エンジン（Python、MLX 版 MotionBricks。既定）。操作（向き・歩き/走り/停止・速さ）を受け、SOMA 77関節のフレームを返す |
| `engine/` | 同じ生成エンジンの Rust 版（`./start.sh --rust`） |
| `electron/engine-command.cjs` | 起動するエンジンの選択（`CHARA_ENGINE_BACKEND=mlx`/`rust`）。アプリとテストで共通 |
| `scripts/mb_generate.py` | MotionBricksで移動モーションを生成し、SOMA骨格のBVHに書き出す |
| `scripts/test_sim.mjs` | ブラウザ無しで77関節の再生精度・接地・布の安定性を検証 (`node scripts/test_sim.mjs`) |

## ライセンス
- 棒人間: 自作
- 生成モーション（`mb_*.bvh`）: NVIDIA MotionBricks で生成（モデル: NVIDIA Open Model Agreement、MLX版コード: Apache-2.0）
