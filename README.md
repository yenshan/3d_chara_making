# 歩行（モーキャプ）＋布シミュ 試作（three.js）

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

## 構成
| ファイル | 役割 |
|---|---|
| `web/js/bvh.js` | BVH読み込み・ループ区間の自動検出（無限に歩かせる） |
| `web/js/stickman.js` | 棒人間（骨ごとに独立したパーツ：棒＋関節球、頭は球）。**現在の表示モデル** |
| `web/js/character.js` | BVH→骨格へのリターゲット（棒人間・MakeHuman共通） |
| `web/js/cloth.js` | 布ソルバー（XPBD・サブステップ・テーパー付きカプセル衝突・摩擦）とスカート／マント生成 |
| `web/js/main.js` | シーン・UI・ループ |
| `electron/main.cjs` | Electron本体。`app://` プロトコルで `web/` を配信（サンドボックス有効、外部リンクは既定ブラウザで開く） |
| `scripts/test_sim.mjs` | ブラウザ無しでリターゲット精度と布の安定性を検証 (`node scripts/test_sim.mjs`) |

## ライセンス
- 棒人間: 自作
- 歩行モーション: Bandai-Namco-Research-Motiondataset, **CC BY-NC 4.0（非商用のみ）**
