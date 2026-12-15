# v40 の対話・保存復元・最終提出を通す対話ブリッジ

人間役の発話は外部の担当者が自分側の盤面と公開対話から決める。台詞の先読み、正解対応、モデルの私的判断を渡さない。`createNamingTaskV2` と `createWorkerParticipantRuntime` を用い、本番用のキュー、v40 の判断と生成、各手番後の保存復元、`submitHuman` からの AI 最終提出と既存 `scoreTrial` まで通す。ブラウザ UI、実際の受付、本番配備を含む試験とは記録しない。

## 起動する人向け

実 API の許可済み診断として、新しい出力ディレクトリを使う。

```sh
node dialogue-model/runtime/diagnostics/v40-longrun/server.ts --execute-live --out /Users/Shogo/Research/dialogue-grounding/private-runs/v40-long-dialogues-20261215/run --port 48741 --max-calls 8999 --max-human-turns 120
```

標準計画は5盤面×両条件の10試行。6図形を実験用生成器で選び、相対回転は90・180・270度とする。同じ組の2試行は同じ画像と初期観察メモを持つが、対話・内部記憶・最終提出は独立する。初期メモの読込時刻は同じ準備バッチ内で固定する。静的な観察bundleを読むため、起動時には生成APIを呼ばない。

`--plan /absolute/path/plan.json` を指定する場合は、以下の研究者用配列を渡す。

```json
[
  {"caseLabel":"pair-1","seed":40121501,"strategy":"bypass-enabled"},
  {"caseLabel":"pair-1","seed":40121501,"strategy":"repair-first"}
]
```

起動後の `manifest.json` は研究者専用。条件と不透明なセッションIDの対応、actor用の接続ファイルへのパスを記録する。各人間役には本人の `actor/<session>/connection.json` と `board.png` のパスだけを渡す。別試行の原文や同一盤面の反対条件の結果を共有しない。

API の全体上限は8999回（変更しても9000未満）。判断の形式修復、生成の再試行、最終提出も同じ送信器で計数する。120手番は診断の上限で、アプリに新たな文字数停止条件を設けるものではない。時間切れや上限到達、通信失敗は完了とせず、そのまま研究記録に残す。各対話は人間役が終了を判断して提出した時点で早く終えられる。

## 人間役の操作

自分の接続ファイルを `CONFIG` と呼ぶ。ここで使う ID は自分の画面の入力欄に対応し、相手には伝えない。盤面画像と `view` の図形の中心座標から、自分の呼び名をどの欄に入力するかを決める。

```sh
node dialogue-model/runtime/diagnostics/v40-longrun/actor.ts --config /absolute/path/connection.json view
```

発話をUTF-8テキストファイルへ書き、そのファイルを渡す。シェルの文字列展開を介して発話本文を組み立てない。

```sh
node dialogue-model/runtime/diagnostics/v40-longrun/actor.ts --config /absolute/path/connection.json step --text-file /absolute/path/utterance.txt --client-id human-turn-01
```

一つの手番が終了するまで待つ。受信結果が不明なときは `view` で公開済みか確認し、同じ送信を再度届けるなら同じ `--client-id` を用いる。既に処理した ID で再送してもモデルをもう一度呼ばない。

終了時は、自分の6欄の名称をJSONで提出する。未命名は `null`。`reason` は自分の判断に応じて `declared_complete` または `cannot_continue` とする。診断の手番上限に到達した場合は `turn_limit` を使う。

```json
{
  "names":{"s-0001":"名前","s-0002":null,"s-0003":null,"s-0004":null,"s-0005":null,"s-0006":null},
  "done":true,
  "reason":"declared_complete"
}
```

上のIDは形式例なので、実際の `view` にある自分のIDへ置き換える。

```sh
node dialogue-model/runtime/diagnostics/v40-longrun/actor.ts --config /absolute/path/connection.json submit --input /absolute/path/submission.json
```

返る `status=submitted` は提出手続きが完了したことを表し、正解を意味しない。人間役に採点結果や相手の対応表は返さない。

## 記録と評価

| 場所 | 内容 |
| --- | --- |
| `actor/<session>/` | 本人の盤面、接続先、公開対話だけのJSON |
| `researcher/<session>/setup.json` | 条件・刺激・対応表・モデルなどの実行条件 |
| `researcher/<session>/record.json` | 本番用キューの保存記録、判断・縮約trace、公開対話、両提出、既存の暫定採点 |
| `researcher/<session>/diagnostics.json` | 公開成否、手番時間、保存復元回数、途中失敗 |
| `researcher/<session>/human-finish.json` | 人間役の終了判断と最終入力。モデルへ渡さない |
| `researcher/<session>/request-*.json`・`response-*.json` | 実際の要求と応答。非公開の調査用資料 |
| `calls.jsonl` | 全APIの開始・完了・再送、量、時間、モデル、Fastの実提供 |

提出完了、全図形の命名、両者の対応一致、会話の自然さは別に評価する。既存の採点はNFKC・空白・かなの正規化を用いる暫定値で、意味的な同義語を自動で同一視しない。会話の終結前に採点結果を人間役へ渡して修正を誘導しない。

データはGitの外へ置く。APIキーをローカルへコピーせず、既存の診断専用Service bindingを使う。HTTPサーバーは127.0.0.1だけで待ち受ける。新しい版の配備前のため、`visual_decision` は論理段階として記録し、既存配備の Fast 対応段階 `local_extraction` で転送する。会話ごとの予備試験であり、人間被験者の実験結果として扱わない。
