# 歩行（MotionBricks）＋布シミュ 試作（three.js）

## 起動
```
./start.sh              # Electron アプリとして起動（初回は自動で npm install）
./start.sh --web        # ブラウザで開く（http://127.0.0.1:8765/、別ポートは ./start.sh --web 9000）
npm test                # ブラウザ無しでリターゲットと布の安定性を検証
```
three.js はローカル（`web/vendor/three` → `node_modules/three`）から読み込むのでオフラインで動く。

### スクリーンショット（動作確認用）
```
CHARA_SCREENSHOT=/tmp/shot.png CHARA_VIEWS=front,side,back npx electron .
```
起動6秒後に指定の視点（front/side/back/top/legs）で撮影して終了する。

## MotionBricks（NVIDIAのモーション生成AI）でモーションを作る
MLX版（Apple Silicon用）を `third_party/` に入れて使う。初回のみ:
```
git clone --depth 1 https://github.com/natchster/motionbricks-mlx.git third_party/motionbricks-mlx
cd third_party/motionbricks-mlx
uv sync --package motionbricks-mlx
uv run --package motionbricks-mlx motionbricks-mlx download --model soma --clips   # 重み約0.8GB
cd ../..
```
生成（`web/data/mb_*.bvh` に書き出し。M1で1回の生成あたり約26ms）:
```
uv run --project third_party/motionbricks-mlx --package motionbricks-mlx python scripts/mb_generate.py
```
シナリオ（進む向き・歩き/走り・速度の時間変化）は `scripts/mb_generate.py` の `SCENARIOS` で編集する。

## 構成
| ファイル | 役割 |
|---|---|
| `web/js/bvh.js` | BVH読み込み（関節ごとのローカル回転と、ワールド位置）・ループ区間の自動検出 |
| `web/js/stickman.js` | MotionBricks（SOMA）の77関節すべてを持つ棒人間。BVHの骨格から組み立て、関節ごとに独立したパーツ（棒＋関節球、頭は球＋目・鼻・あご）。BVHの関節回転をそのまま再生する |
| `web/js/cloth.js` | 布ソルバー（XPBD・サブステップ・テーパー付きカプセル衝突・摩擦）とスカート／マント生成 |
| `web/js/main.js` | シーン・UI・ループ |
| `electron/main.cjs` | Electron本体。`app://` プロトコルで `web/` を配信（サンドボックス有効、外部リンクは既定ブラウザで開く） |
| `scripts/mb_generate.py` | MotionBricksで移動モーションを生成し、SOMA骨格のBVHに書き出す |
| `scripts/test_sim.mjs` | ブラウザ無しで77関節の再生精度・接地・布の安定性を検証 (`node scripts/test_sim.mjs`) |

## ライセンス
- 棒人間: 自作
- 生成モーション（`mb_*.bvh`）: NVIDIA MotionBricks で生成（モデル: NVIDIA Open Model Agreement、MLX版コード: Apache-2.0）
