# v43 の実装とローカル検証（2026-12-29）

**独立監査は第 2 回で承認。** 全件回帰は失敗 0 件、型検査 3 範囲と両 Worker の配備 dry-run は合格した。

[研究計画](../../dialogue-model/README.md)と[決定 0015](../../dialogue-model/decisions/0015-p5-intervention.md)に基づく、次善的合意（P5）への条件介入と命名制限の検証記録。対象は管理画面で `participant_dialogue_v43_p5_intervention` を明示選択した新規受付である。既定は v36 のままとし、承認済みの受付や保存済みの試行は v43 に移行しない。

[確定設計書](../../dialogue-model/proposals/2026-12-29-p5-intervention-design.md)は全 509 行を受領時のまま採用した。[先行の設計監査](../../dialogue-model/reviews/2026-12-29-astra-p5-design-audit.md)は改訂前の案を対象としている。実装の判定は[独立監査報告](../../dialogue-model/reviews/2026-12-29-astra-v43-impl-audit.md)を参照。

## 確認した範囲

- 合成入力と固定応答を使い、A の状況認定、B の進展評価、C の方略選択、条件による実行計画の変更、D の発話生成、公開が確定した手番の研究記録を照合した。実 API、実対話、個人情報は使用していない。
- 両条件の比較は、同じ履歴に対する A・B・C の要求のバイト列と呼び出しの有無を含む。D の要求は、実行計画と入力が等しい場面で一致することを確認した。
- 実モデルでの認定の妥当性、公開発話の自然さ、本番切り替えと切り戻し、本実験での使用は未検証。参加者を入れる前の確認項目は[設計書 §5.3](../../dialogue-model/proposals/2026-12-29-p5-intervention-design.md#53-最小検証計画)に残る。

## 判定

[決定 0003](../../dialogue-model/decisions/0003-independent-test-audit.md) に従い、独立監査者が合成場面の期待値を作成前に確認した。独立実行は第 1 回が 34 件、第 2 回が指摘 2 点に対応する 6 件。[最終判定](../../dialogue-model/reviews/2026-12-29-astra-v43-impl-audit.md#第2回の最終判定2026-12-29)の対象は実装と合成検証である。

| 段階 | コミット |
|---|---|
| 実装の比較元 | `29fb7d0717946ffc7c4d0045aa4c00dd1908ab0f` |
| 第 1 回の監査対象、型修正後 | `4671162b3facaed1a0aed811782e81ec8758db20` |
| 合成場面 7a・8 の入力修正 | `38f0fe14eaf28cd98e6327e409ca3dbc7f488df2` |
| 未評価の論点を修復に使う処理と回帰テスト | `05a72659c2793e97a468cb7366ec78ebc9de6165` |
| 第 2 回の監査対象 | `5702893f13e31763e49fb81ff620fee694970c40` |
| 独立監査報告の最終版 | `923be5b9ee21d8e978763cda920e73cf58711b0e` |
| 監査報告を含む最初の全件回帰の対象 | `b44fe30b7c424b835c8dc78732276f3675c94a5c` |
| 管理画面の検査で v43 の追加と保存を確認 | `d5b5b8b5e446f5c35791bb38c156e39bac2cfd3f` |
| 失敗経路の固定記録を更新した再検証の対象 | `e33fa5361c8b12618f9634dfc8aa22a1d3cd6567` |

## 実行記録

Node.js 24.22.1、TypeScript 7.0.2 を使用した。各行の件数には重複があり、全件に局所テストを加算しない。

| 対象 | 結果 |
|---|---|
| `node --test tests/v43-wiring.test.ts tests/v42-int-workerd.test.ts` | 7 件合格 |
| `node --test tests/v43-scenarios.test.ts tests/v43-metrics.test.ts` | 23 件合格 |
| `node --test tests/v43-wiring.test.ts tests/v42-d-naming.test.ts` | 19 件合格 |
| `node --test .github/scripts/test-shards.test.ts .github/scripts/test-scope.test.ts` | 15 件合格 |
| 場面 7a・8 の入力修正直後に対象 3 件を抽出 | 3 件合格 |
| `node --test tests/v43-scenarios.test.ts tests/v43-metrics.test.ts tests/v42-c-candidates.test.ts tests/v43-wiring.test.ts` | 修正統合後、合成 21 件、集計 2 件、候補・介入 36 件、受付・復元 6 件の計 65 件合格 |
| `npm run typecheck:runtime` | 合格 |
| `./node_modules/.bin/tsc -p workers/tangram-experiment/tsconfig.json` | 合格 |
| `./node_modules/.bin/tsc -p workers/research-ai-proxy/tsconfig.json` | 合格 |
| `node --test tests/i139-protocol-settings-admin.test.ts tests/parity-failure-fixture.test.ts` | 固定記録と管理画面の検査を更新後、20 件合格 |
| `npm test` | 最終結果は 7,693 件中、合格 7,673 件、失敗 0 件、中断 0 件、スキップ 12 件、TODO 8 件（419.75 秒） |
| `npm run deploy:tangram:dry` | `build:tangram` と Wrangler の dry-run が終了コード 0。4,378.15 KiB、gzip 807.53 KiB。静的ファイル 4 点はコピー元とバイト一致 |
| `npm run deploy:research-proxy:dry` | Wrangler の dry-run が終了コード 0。1,069.51 KiB、gzip 71.73 KiB |

Wrangler は 4.151.1 をオフラインで使用し、両方で `--dry-run: exiting now.` を確認した。配備は行っていない。

### スキップと TODO の扱い

標準の実行でスキップした 12 件のうち、回転別メモの 7 件は次のコマンドで別に実行し、全件合格した。30 図形の 4 方向を通した検査と、送信文などを読み込み時に 1 字変更して再現検査が不一致を検出する対照を含む。

```sh
AUDIT_REQUIRE_ROTATION_MEMORY=1 AUDIT_S4_FULL=1 AUDIT_REPO_ROOT="$PWD" \
  node --test --test-concurrency=1 --test-name-pattern='^(必須指定のとき|S1 |S2 )' \
  tests/rotation-memory-audit-budget.test.ts tests/rotation-memory-audit-old-template.test.ts \
  tests/rotation-memory-audit-projection.test.ts tests/rotation-memory-audit-s4.test.ts \
  tests/rotation-memory-audit-source-paths.test.ts
```

- 未実行の 5 件は[ブラウザを使う 3 件](../../tests/adaptive-human-e2e.test.ts)、[研究者の承認待ちの追加の意味判定 1 件](../../tests/p5-independent-acceptance.test.ts)、[非公開の v34 比較記録を要する 1 件](../../tests/v34-comparison.test.ts)。
- 既存の TODO は[質問と指示対象の扱い](../../tests/issue203-question-grounding-acceptance.test.ts)の 6 件と[公開前の過大断定の扱い](../../tests/p5-independent-acceptance.test.ts)の 2 件。研究者の判断を待つ項目で、合格に含めていない。

## 全件回帰で見つかった 2 件

最初の `npm test` は 7,693 件中、合格 7,671 件、失敗 2 件、スキップ 12 件、TODO 8 件だった。実装と研究上の判定はこの時点から変更していない。次の 2 件を修正し、該当ファイルの計 20 件とランタイムの型検査を通した。

1. [管理画面の検査](../../tests/i139-protocol-settings-admin.test.ts)で、許可するプロフィールの固定リストが v42 までの 4 件だった。採用済みの v43 を末尾に足した。ボタンの個数と順序の厳密な照合、保存に使う版番号の確認、無効な設定の拒否は維持した。
2. [失敗経路の検査](../../tests/parity-failure-fixture.test.ts)で、生成元のファイルが変わり、記録された SHA-256 と一致しなかった。既存の [ローカル生成器](../../tests/support/generate-failure-fixture.ts)で 5 場面を `b44fe30b` から再取得した。従来の記録を残し、新しい [生成元の記録](../../tests/fixtures/parity-verify/current/failure-path-v43-b44fe30b/capture-metadata.json)に切り替えた。v42 の更新時（`734d81b5`）と同様、生成器が固定値 `3071720` を書く `baseCommit` だけは取得元の完全な SHA に直した。

生成元は 173 ファイルから 175 ファイルに増え、既存ファイルのうち 13 件でハッシュが変わった。全 175 件のハッシュを取得元の Git オブジェクトに照合した。v42 の記録と比較し、比較から除くと定めた実行 ID 15 か所以外のバイトはすべて一致した。新しい `producer-records.json` の SHA-256 は `9aed211247369fe800a2eebe4f61d3c88d010991c5aa787862c942a838e0cd19`。

## 記録と集計の読み方

[合成場面](../../tests/v43-scenarios.test.ts)では 13 場面の分岐を含めて検証した。場面 8 の追加例では、旗の向きに未解消の食い違いがある舟について、角の数は未確定のまま人が同じ呼び名で進めるかを尋ねる。修復優先条件では、人主導 P5 の置換を角の論点 ID で 1 件と数える。角は `in_progress` のまま残し、旗の向きだけを修復する。外した命名操作がないため、命名制限は 0 件となる。

- `summarizeV43(record)` は[集計処理](../../dialogue-model/runtime/jev-strategy-trial/v43-metrics.ts)で 1 試行ごとに呼ぶ。v43 のプロフィールと手番の実行版を照合し、`committed` だけを数える。v42 との合算を避けるため、別のプロフィールには `null` を返す。
- P5 の実行は `planIssues`、置換は `intervention` の論点 ID と `research.plan.issues` の元の主導者を使う。命名制限は 1 手番・1 図形で 1 件と数える。
- 人の確定伝達は、図形と引用が公開済みの合意に一致した `publication.humanSettledNaming` だけを数える。未確定の提案、D の見送り、再試行で公開されなかった応答は成立に含めない。

## 検証中に対応した点

- 新規論点 ID の固定値を、公開発話の引用を先に採番する[既存の規則](../../dialogue-model/runtime/jev-strategy-trial/evidence.ts)に合わせた。この訂正では発話内容と期待する行動を維持し、ID は履歴からあらかじめ求めた。
- 前述の場面 8 で `practical → gather` が生じ、置換先ごとの集計から脱落する経路を再現し、修正した。独立した事前確認を経て、置換元と実際の修復先を区別する回帰テストを加えた。
- 実装担当の作業環境で `esbuild` が見つからず読み込みに失敗した Worker 試験は、依存関係を導入した統合環境で再実行し、承認から提出までの両順序と復元を確認した。中断した試験は合格数に含めていない。
- [独立監査](../../dialogue-model/reviews/2026-12-29-astra-v43-impl-audit.md)の第 1 回で 2 点の差し戻しを受けた。場面 7a と 8 の計 3 件では、判断が未確定な理由を人の発話と A の認定にそろえた。判定条件、固定 ID、分岐の数は変えていない。
- もう 1 点は、旗の向きのずれと未確定の角についての人主導 P5 が同じ手番にあり、B または C が不成立になる場合である。移動のない手番が相手の移動として記録されていた。[回帰テスト](../../tests/v42-c-candidates.test.ts)を追加し、旗の既存の行で修復するようにした。P5 がなければ、通常の不成立時の扱いを維持する。

同じ履歴と公開済みの AI の提案を使い、参加者ランタイムでも両条件の要求、実行後の記録、D の指示、公開確定後の集計を比較した。B が不成立なら C を呼ばず、C が不成立なら B の評価を保持する。どちらの不成立でも次の結果だった。

| 条件と版 | 旗の向き | 角の数 | 人主導 P5 の修復への置換 | 相手の進行を優先した置換 | D の旗の修復指示 |
|---|---|---|---:|---:|---|
| 許可、修正前後 | `in_progress` | `practical` | 0 | 0 | なし |
| 修復優先、修正前 | `in_progress` | `in_progress` | 0 | 1 | なし |
| 修復優先、修正後 | `repair_now` | `in_progress` | 1 | 0 | あり |

別の対照で、人が旗の向きの保留を明示した場合には、その求めに応じて修復を見送った。集計の `left_open_for_partner_move` には、このように明示的な保留を優先した件数と移動を優先した件数が含まれる。個別に数えるときは[版一覧の記録の読み方](../dialogue-profile-versions.md#v40v43-の記録を読むとき)に従って実行計画を照合する。

## 版の固定と条件間の比較

比較元は `29fb7d0717946ffc7c4d0045aa4c00dd1908ab0f`。次の 74 点は、統合前後で同じ固定入力を使った v42 の個別比較であり、テスト件数には加えていない。

| 対象 | 条件と入力 | 比較したもの | 差分 |
|---|---|---|---|
| v42 の手番 | 両条件 × `practical`、`repair_now`、`hold` | A〜D の要求、保存状態、実行計画への投影、認定記録の各ハッシュ | 42 点中 0 |
| v42 の参加者ランタイム | 両条件 × `practical`、`hold` | 呼出列、保存状態、復元状態、確定記録、中間保存、および A・B・C 各段階から再開した結果の各ハッシュ | 32 点中 0 |

[受付テスト](../../tests/v43-wiring.test.ts)の固定入力による `profileSha256` は次の値だった。この値はモデルや回転条件に依存する。

| 版 | `profileSha256` |
|---|---|
| `v42_pin_v1` | `6144793ba26ce3776c17935d5f6c14a95fa157ff2c64308c0058d9cc4093a57d` |
| `v43_pin_v1` | `efda50939338d2393f26bc6e6d31a9485721808b63b13415630506d75b0473e0` |

- v42 の指示ファイルは比較元と同一。v42 で操作範囲 `p3_p4_p5` を拒否する既存の扱いを維持した。v43 では A の出力形を含む全文、D の修復 2 文と命名制限の共通部・分岐 2 文を固定した。
- v43 の固定入力のうち、通常の 3 組と A・B・C が個別に不成立になる 3 組で両条件の A〜C の要求が一致した。通常の 3 組で B・C の要求は v42 とも一致した。判断権の値は B・C・D に渡らなかった。
- 判断権が必須の命名と人主導 P5 で、欠落と範囲外をそれぞれ検査した。訂正成功と再度不正の場合を含む両条件 8 組で A に一度だけ訂正を求め、再度不正なら A を不成立とした。いずれも手番を公開できた。
