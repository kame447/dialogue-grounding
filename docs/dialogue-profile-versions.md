# 対話プロフィールの版の対応表

対象は v34 以降の共同命名用プロフィール。研究計画は[正本](../dialogue-model/README.md)、試用手順は[受付の設定](../workers/tangram-experiment/README.md#新しい受付で-v42-を試す)、確認できた範囲は[v42 の検証・配備記録](validation/v42-release.md)に示す。

## 新規受付の選択と本番導入日

**v42 は研究者が明示して選ぶ試用版。** 2026-12-20 の配備前に確認した本番の環境変数 `PARTICIPANT_DIALOGUE_PROFILE` の既定は v36。管理画面で保存した選択は未確認である。選択を保存すると、その後に許可する受付に適用する。許可済みの受付はそれぞれの計画を使う。

v43 は、v42 に P5 の条件介入と命名制限を加えた版である（[決定 0015](../dialogue-model/decisions/0015-p5-intervention.md)）。[小規模な実モデル確認](validation/v43-local-verification.md#小規模な実モデル確認)を経て、[研究者が明示選択する試用版](../workers/tangram-experiment/README.md#新しい受付で-v43-を試す)として本番反映の承認を得た。既定は v36 のまま。

| 版 | profile ID（`participantDialogueProfile`） | v43 登録版で新規選択 | 環境の既定 | 本番への初回配備（JST） |
|---|---|---|---|---|
| v34 | `participant_dialogue_v34_jev_strategy_trial` | 不可、ローカル試験用 | いいえ | 受付への導入なし |
| v36 | `participant_dialogue_v36_jev_strategy` | 可 | はい | 2026-12-11 |
| v37 | `participant_dialogue_v37_jev_strategy` | 不可、保存済みの値を読める | いいえ | 2026-12-14（保存対応） |
| v38 | `participant_dialogue_v38_jev_strategy` | 不可、保存済みの値を読める | いいえ | 2026-12-14（保存対応） |
| v39 | `participant_dialogue_v39_jev_strategy` | 可 | いいえ | 2026-12-14 |
| v40 | `participant_dialogue_v40_visual_strategy` | 可 | いいえ | 2026-12-15 |
| v41 | `participant_dialogue_v41_staged_strategy` | 不可、開発時の版 | いいえ | 未導入 |
| v42 | `participant_dialogue_v42_staged_strategy` | 可、明示選択 | いいえ | 配備前。初回配備の記録は[PR #351](https://github.com/kame447/dialogue-grounding/pull/351)のコメントを参照 |
| v43 | `participant_dialogue_v43_p5_intervention` | 可、明示選択 | いいえ | 初回配備の結果は v43 導入 PR の配備記録を参照 |

v35 は対象の実装にプロフィールの定義がない。選択肢と保存可能な値は [reception-settings.ts](../workers/tangram-experiment/src/admin/reception-settings.ts) で別々に定める。管理画面のボタンには ID から `participant_dialogue_` を除いた文字列を表示する。未保存のまま選択扱いになるのは環境の既定が v36 の場合だけで、旧設定の `default` や v37・v38 では選び直す。v39・v40・v42・v43 は [受付プロトコル v3 と明示選択](../workers/tangram-experiment/src/participant-configuration.ts) が必要である。

導入日は main へのマージと同じコミットで [配備ジョブ](../.github/workflows/deploy-tangram.yml) の `Deploy only the Tangram Worker` が成功した日とした。各版で実際に受付を許可した日は確認していない。

| 導入した経路 | main の変更 | 配備ステップ完了（JST） |
|---|---|---|
| v36 | [#331](https://github.com/kame447/dialogue-grounding/pull/331)　`6c97dfc1` | [2026-12-11 21:16](https://github.com/kame447/dialogue-grounding/actions/runs/48780724683) |
| v36・v39 の選択、v37・v38 の保存対応 | [#342](https://github.com/kame447/dialogue-grounding/pull/342)　`8c8e396b` | [2026-12-14 17:14](https://github.com/kame447/dialogue-grounding/actions/runs/49242154771) |
| v40 の選択 | [#345](https://github.com/kame447/dialogue-grounding/pull/345)　`5bda3399` | [2026-12-15 13:54](https://github.com/kame447/dialogue-grounding/actions/runs/49466636881) |

## 運用と切り戻し

管理画面では `v42_staged_strategy` を選ぶ。ボタンが保存する値は `participant_dialogue_v42_staged_strategy`。表示は[受付一覧と記録詳細](../workers/tangram-experiment/src/admin/render.ts)で確認できる。新規受付だけを従来の版に戻すときは選択を戻す。許可済みの受付に影響はない。

Worker を `5bda3399` に戻す場合は、未完了の v42 受付と進行中の試行がないことを確認する。これは旧版で v42 を開始・再開できないためで、すべての受付を終えても一覧の制限は残る。**切り戻す前に、v42 に対応した Worker の管理画面で、受付の設定を旧版でも選べる値に保存し、再読込で確かめる。** 旧版で選べるのは v36・v39・v40。

候補 `734d81b5` と旧版 `5bda3399` を同じ保存状態で切り替えた。ローカルの workerd（Node 24・22）で次の結果を確認した。切り戻し前に保存し直した版は v36。本番の切り戻しは未検証。

- v42 の選択を残して旧版に戻すと、設定画面の取得、v36 の保存、待機中の受付の許可はすべて 503。別の参加者の新規受付は 409（`reception_unavailable`）。
- 先に v36 に保存し直すと、旧版の設定画面は 200 で、新規の v36 を許可・開始できた。既存の v42 は許可済みの開始も途中の復元も 409。候補に戻すと同じ受付を開始・再開でき、提出まで進んだ。
- 許可済み・進行中の v42 の受付を含むページは、HTML が 200 でも一部を取得できず、`Accept: application/json` では 503 になった。

**受付は完了・中断しても自動では消えない。** 旧版は一覧を100件ずつ読み、許可済みの v42 の受付（開始前・進行中・完了・中断）を1件でも含むページで上記の制限が続く。取り消した受付は一覧に出ず、許可前の受付には計画がないため、いずれも対象外となる。受付は削除せず、全機能の復旧には v42 対応の Worker を再配備する。[切り戻しの手順と検証範囲](validation/v42-release.md#切り戻し)を参照。

v43 も、対応した Worker を反映してから選び、旧版へ戻す前に旧版でも選べる値へ選択を戻す。上の確認結果は v42 のもので、v43 の切り替えと切り戻しは未検証。

## 実行・生成・判断・固定の識別子

| 版 | runtimeVersion | generationVersion |
|---|---|---|
| v34 | `dialogue_v34_jev_strategy_v5` | `terra_generation_v34_jev_strategy_v2` |
| v36 | `dialogue_v36_jev_strategy_v1` | `terra_generation_v36_jev_strategy_v1` |
| v37 | `dialogue_v37_jev_strategy_v1` | `terra_generation_v37_jev_strategy_v1` |
| v38 | `dialogue_v38_jev_strategy_v1` | `terra_generation_v38_jev_strategy_v1` |
| v39 | `dialogue_v39_jev_strategy_v1` | `terra_generation_v39_jev_strategy_v1` |
| v40 | `dialogue_v40_visual_strategy_v1` | `terra_generation_v40_visual_strategy_v1` |
| v41 | `dialogue_v41_staged_strategy_v1` | `terra_generation_v41_staged_strategy_v1` |
| v42 | `dialogue_v42_staged_strategy_v1` | `terra_generation_v42_staged_strategy_v1` |
| v43 | `dialogue_v43_p5_intervention_v1` | `terra_generation_v43_p5_intervention_v1` |

| 版 | 判断の版（段階型は A、B、C の順） | プロフィール固有の pin |
|---|---|---|
| v34 | Jev | 専用 pin なし、[ローカル承認](../dialogue-model/runtime/jev-strategy-trial/local-trial.ts) |
| v36 | Jev | 専用 pin なし |
| v37 | Jev | 専用 pin なし |
| v38 | Jev | 専用 pin なし |
| v39 | Jev、実行の土台は v38 | `v39_pin_v1` |
| v40 | `terra_visual_decision_v1` | `v40_pin_v1` |
| v41 | `terra_v41_recognition_v1`<br>`terra_v41_evaluation_v1`<br>`terra_v41_selection_v1` | `v41_pin_v1` |
| v42 | `terra_v42_recognition_v1`<br>`terra_v42_evaluation_v1`<br>`terra_v42_selection_v1` | `v42_pin_v1` |
| v43 | `terra_v43_recognition_v1`<br>B・C は v42 と同じ | `v43_pin_v1` |

Jev の各版には独立した `decisionVersion` がない。v34 の方略は `v34_scoped_hold_carry_intervention_v2`。v36 以降は共通の `v36_scoped_hold_carry_intervention_v1` だけでは対話の版を特定できない。[v34〜v38 の定数](../dialogue-model/runtime/jev-strategy-trial/contract.ts)、[v39 の定数](../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts)、[画像判断の定数](../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts)と、記録のプロフィール・実行部・生成の版を照合する。

[受付計画](../dialogue-model/runtime/v2/reception.ts)の `participant_model_pin_v3` はモデルの固定に使う。v39・v40・v42・v43 はさらに版固有の pin に `version` と `profileSha256` を持つ。例えば v42 は計画の `v42Pin` と試行の `v42Snapshot` のハッシュを照合する。スナップショット自体の形式名は `candidate_snapshot_v1` である。

## 教示と検証の参照先

| 版 | 主な教示・組立箇所 | 検証文書または関連試験 |
|---|---|---|
| v34 | [前段](../dialogue-model/runtime/jev-strategy-trial/prestage.ts)・[計画](../dialogue-model/runtime/jev-strategy-trial/plan.ts)・[生成](../dialogue-model/runtime/jev-strategy-trial/generation.ts) | [ローカル試験の範囲](jev-strategy-trial-v34-20261204.md) |
| v36 | v34 と同じファイルの参加者経路。[実行設定](../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts) | [本番用経路の試験](../tests/v36-production-integration.test.ts) |
| v37 | v36 の共通処理と [命名](../dialogue-model/runtime/jev-strategy-trial/naming.ts)の修正 | [命名の試験](../tests/v37-naming.test.ts) |
| v38 | [進展](../dialogue-model/runtime/jev-strategy-trial/transition-v38.ts)・[命名](../dialogue-model/runtime/jev-strategy-trial/naming-v38.ts)・[生成](../dialogue-model/runtime/jev-strategy-trial/generation.ts) | [生成](../tests/v38-generation.test.ts)・[記録](../tests/v38-records.test.ts) |
| v39 | [構成の固定](../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts)・[抽出](../dialogue-model/runtime/diagnostics/v38-combo-extraction.ts)・[次の作業](../dialogue-model/runtime/diagnostics/v38-combo-next-text.ts)・[生成](../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts) | [受付](../tests/v39-approval.test.ts)・[復元](../tests/v39-recovery.test.ts) |
| v40 | [一括判断](../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts)・[ずれ](../dialogue-model/runtime/jev-strategy-trial/options.ts)・[命名](../dialogue-model/runtime/jev-strategy-trial/naming-v38.ts)・[生成](../dialogue-model/runtime/jev-strategy-trial/generation.ts) | [実装結果](validation/v40-implementation-results.md)・[通し模擬試験](validation/v40-long-dialogue-results.md) |
| v41 | 統合時点 `90b2abb2` の `dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts` と `generation.ts` | [合成場面](validation/v41-scene-validation.md)・[D の改修と統合試験](validation/v41-d-generation.md) |
| v42 | [A〜D の教示](../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts)・[命名](../dialogue-model/runtime/jev-strategy-trial/naming-v38.ts)・[判断材料と方略の候補](../dialogue-model/runtime/jev-strategy-trial/v42-visual-decision.ts)・[生成時の指示](../dialogue-model/runtime/jev-strategy-trial/generation.ts) | [登録・照合・試験・配備](validation/v42-release.md) |
| v43 | [A の差分と、修復・命名制限の文](../dialogue-model/runtime/jev-strategy-trial/v43-instructions.ts)・[条件介入](../dialogue-model/runtime/jev-strategy-trial/intervention.ts)・[構成の固定](../dialogue-model/runtime/jev-strategy-trial/v43-profile.ts)。ほかは v42 と共通 | [合成場面](../tests/v43-scenarios.test.ts)・[介入の規則](../tests/v42-c-candidates.test.ts)・[集計](../tests/v43-metrics.test.ts)・[受付・保存・復元](../tests/v43-wiring.test.ts)・[ローカル検証結果](validation/v43-local-verification.md) |

## v40〜v43 の記録を読むとき

- **v40** は本番の `5bda3399` を基準にする。開発時の[分割案の試験](validation/v40-decision-split-validation.md)は `terra_visual_decision_v2` の記録である。同じプロフィール ID と pin の版名でも、教示やハッシュが異なる。
- **v41** は [#348](https://github.com/kame447/dialogue-grounding/pull/348) の `ffed53b9` から改修を重ねた。v42 は改修を統合した `90b2abb2` の A〜D を引き継ぎ、同じ入力に対してモデルへ送る system・user メッセージをバイト単位で同じに保つ。開発時の記録には測定したコミットを併記し、v41 名義の資料を一括して v42 の実測に読み替えない。
- **v42** の記録では [manifest](../dialogue-model/runtime/jev-strategy-trial/v42-profile.ts) の `decisionVersion`、`evaluationVersion`、`selectionVersion` と手番の判断記録に上表の v42 の識別子を使う。A のモデル入力の `material.version` には、[入力形式名](../dialogue-model/runtime/jev-strategy-trial/v42-visual-decision.ts)として `terra_v41_recognition_v1` を残す。統合時に検証した要求とバイトをそろえるためである。受付や集計の版はプロフィールと pin から判定する。入力方針も `full_public_history_v1` を維持する。[要求の照合範囲](validation/v42-release.md#要求と保存記録の照合)を参照。
- **v43** はプロフィール、`v43Pin`、`v43Snapshot` で見分ける。B・C は指示と入力の形が v42 と同じなので、`evaluationVersion` と `selectionVersion` に v42 の値を使う。A の `material.version` も v42 と同じ入力形式名を残す。条件で変わる範囲が違うため、v42 の記録と合算しない。
  - P5 の置き換えは `intervention` の行で数える。判断未確定の論点の P5 を修復に置き換えた手番では、その論点の実行行は `in_progress` になり、修復は同じ図形の未解決の論点の行に入る。B または C が不成立で、修復先の論点が今回の計画に未評価のまま残っていれば、その行を修復に使う。
  - `left_open_for_partner_move` には、相手が同じ図形のずれについて明示的に保留を求め、それに応じて修復を見送った手番も含まれる。移動と保留を分けるには、実行計画の `root` と論点ごとの人主導の `hold` を照合する。
