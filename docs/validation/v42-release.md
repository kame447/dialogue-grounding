# v42 の登録・検証・配備記録

2026-12-20（JST）。研究者が[タングラム共同命名の研究用環境](https://tangram-grounding-experiment.kame-website.workers.dev/)で、新しい受付を選んで試用するための変更。[研究計画](../../dialogue-model/README.md)・[判断と教示](../../dialogue-model/decisions/0014-staged-strategy.md)・[版の対応表](../dialogue-profile-versions.md)・[操作手順](../../workers/tangram-experiment/README.md#新しい受付で-v42-を試す)を参照。

**確認範囲**　本書はマージ前に、配備前の本番の版と設定、統合元の仕様、候補の実装と試験結果を記録した。未検証の項目は成功件数に含めない。配備とスモーク試験については[本番環境](#本番環境)を参照。

## 登録と比較の基準

候補 `734d81b5` は、v40 の一括判断を戻した `666cd530`、段階型を v42 として登録した `2772b6b1`、配備前の試験を追加した `57766cef`、文書を更新した `a70ac85d` を含む。続く `5ca9e7c1` で手番表を修正した。検証したコミットと本番に配備したコミットは区別する。

| 対象 | 基準と確認する内容 |
|---|---|
| 新規受付 | 研究者が `v42_staged_strategy` を選び、参照メモリ ON の `reception_protocol_v3` で許可する。許可時の `participant_dialogue_v42_staged_strategy` と `v42Pin` を両条件と再開に引き継ぐ。 |
| v42 の判断と発話 | `90b2abb2` で v41 と呼んだ統合後の経路。A の入力形式名 `terra_v41_recognition_v1` を含めてモデルへの要求を維持し、記録上は v42 とする。開発時の v41 は本番に導入していない。 |
| v34〜v40 | [#345](https://github.com/kame447/dialogue-grounding/pull/345) の `5bda3399` が基準。v40 は `terra_visual_decision_v1` による一括判断。開発時だけの[分割案](../../dialogue-model/decisions/0013-decision-split.md)は比較の基準から外す。 |
| 既定と保存 | 環境変数の既定は v36 のまま。承認済みの受付や保存済みの試行を v42 に移行しない。 |

**コードで確認した範囲**　[設定画面](../../workers/tangram-experiment/src/admin/render.ts)の表示は `v42_staged_strategy`、[保存する値](../../workers/tangram-experiment/src/admin/reception-settings.ts)は `participant_dialogue_v42_staged_strategy`。[許可時の処理](../../workers/tangram-experiment/src/index.ts)が受付計画に `v42Pin` を固定し、開始・復元時に照合する。[通常の手番](../../dialogue-model/runtime/jev-strategy-trial/turn.ts)は v40 なら一括判断、v42 なら[段階型の判断](../../dialogue-model/runtime/jev-strategy-trial/v42-visual-decision.ts)に進む。A の入力に使う `V42_RECOGNITION_INPUT_TAG` と、判断記録の `V42_RECOGNITION_VERSION` は別に定める。

## 要求と保存記録の照合

v42 は同じ入力から組み立てた system・user メッセージのバイトを、統合元の段階型と比較する。統合計画に含まれる v40 の行は分け、旧版の要求、pin、記録は本番の `5bda3399` を基準に比較する。

v42 は `v42_pin_v1` を使い、`v42Snapshot.profileSha256` と `options.profileSha256` を受付計画の値と照合する。pin に含まれるのは[登録した教示と設定](../../dialogue-model/runtime/jev-strategy-trial/v42-profile.ts)のハッシュで、H0 や情報収集など D の手番別指示のすべてを網羅しない。D の要求自体も照合する。

### 登録と要求の照合（11項目）

**候補 `734d81b5` の照合は全体で不合格。** Node 24.22.1 で `verify-tree` を実行し、11項目のうち10項目が合格した。改名検査で対照試験用の2ファイルが残った。合格した項目の出力ハッシュは統合元と v40 の復元後のものに一致した。表中の計画件数は要求を組み直した際の件数で、実 API への新規送信はない。

| 対象 | 確認方法 | 状態 | 結果 |
|---|---|---|---|
| 版名 | 改名の対象に残った差分と用途を点検 | 不合格 | 変更候補は対照試験の `tests/support/release-workerd/run.ts` と `turns.ts` の2件。v41 と v42 を使い分けるため、確認後に改名対象から除外。 |
| A・B | 非公開の検証用スクリプト `run-ab.ts --verify` で統合時の場面を再構成 | 合格 | 37場面、84試行で差分0。 |
| C の標準場面 | [`c-live.ts --plan`](../../dialogue-model/runtime/diagnostics/v41-validation/c-live.ts) でメッセージと要求を比較 | 合格 | 12場面、初回の計画36件。メッセージと要求の差分はともに0。 |
| C の P3 追加対照 | 同じ処理で判断保留の追加場面を指定して比較 | 合格 | 4場面、初回の計画12件。メッセージと要求の差分はともに0。 |
| A〜D の接続と復元 | [`int-plan.ts`](../../dialogue-model/runtime/diagnostics/v41-validation/int-plan.ts) の `dryRun` で段階型の要求を比較 | 合格 | 段階型161行でメッセージと行の差分はともに0。v40 の9行は別集計。 |
| モデルに見える版名 | A の user メッセージの入力形式名と、それ以外での出現を調べる | 合格 | `terra_v41_recognition_v1` は A の user メッセージで42か所、それ以外は0。 |
| D の H0 比較 | [`d-compare.ts --plan`](../../dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts) で最初の比較計画の要求を再構成 | 合格 | 8組中8組が一致。計画24件、要求の差分0。 |
| D の追加比較 | 同じ処理で H0 の追加計画の要求を再構成 | 合格 | 8組中8組が一致。計画16件、要求の差分0。 |
| D の動作確認 | 同じ処理で再訪などの参考場面の要求を再構成 | 合格 | 6組中6組が一致。計画6件、要求の差分0。 |
| pin | 各版の固定情報とプロフィールのハッシュを照合 | 合格 | 回転の3設定と処理階層の方針の有無を組み合わせた6通りを確認。旧版との比較は別に実施。 |
| 照合中の変更 | 対象のソースと照合用スクリプトに変更がないか確認 | 合格 | 対象のソースと照合用スクリプトの変更はともに0。 |

## 試験と解釈

[失敗経路の再現試験](../../tests/parity-failure-fixture.test.ts)で参照する記録は `tests/fixtures/parity-verify/current/failure-path-v42-a70ac85d`。候補 `734d81b5` で、`a70ac85d` から取り直した記録を使う。[配備前の workerd 試験](../../tests/support/release-workerd/README.md)はローカルで上流を模擬する。実 API への送信と本番の設定・画面は別に確認する。

旧版の比較と workerd 試験は候補 `734d81b5` を Node 24.22.1 と 22.23.4 で確認した。両方で結果が一致したので、表には各環境での件数を示す。

| 確認項目 | 状態 | 結果 |
|---|---|---|
| CI 相当の回帰試験（`734d81b5`、Node 22） | 失敗0 | 全7,652件。成功7,632、失敗0、取消0、skip 12、todo 8。 |
| CI 相当の回帰試験（`734d81b5`、Node 24） | 失敗0 | 全7,652件。成功7,632、失敗0、取消0、skip 12、todo 8。 |
| 型検査・配備の dry-run・ビルド | 合格 | 型検査2件、dry-run 2件、ビルド1件。 |
| 旧版（v34・v36〜v40）の要求、pin、記録を `5bda3399` と比較 | 合格 | 要求19,615件を含む19,751項目の差分0。旧版試験は比較元・候補とも745/745、候補の追加試験は261/261。 |
| `workerd` の `upgrade` で旧版の受付を候補に引き継いで継続 | 合格 | 18/18。v36・v39・v40 で許可済みの開始、途中の再開、完了後の取得などを各6件確認。 |
| `workerd` の `selection` で v42 の選択・許可・開始・復元・書き出し | 合格 | 3/3。許可時に v42 を固定し、設定を v39 に変えた後も両条件で v42 を使用。 |
| `workerd` の `rollback` で v42 の選択を残した場合と、旧版で選べる値に保存し直した場合の[切り戻し](#切り戻し)を比較 | 合格 | 2/2。旧版での拒否と、候補に戻した後の復旧を確認。 |
| v42 の試験用入力による実 API の短い対話、モデルの実返却 ID | 未検証 | |
| 公開前の検査（機密情報、個人情報、実対話の本文の混入） | 合格 | `7829a926` までの166コミットで問題なし。検証用の記録番号と H0 例文の対応は研究者が公開を承認済み。 |

**Node 22・24 の skip と todo**　両環境とも対象は、環境変数で有効にする監査、研究者の判断待ちの項目、Chrome を使う画面試験に限られる。いずれも従来からあり、v42 に関する項目は含まれない。

**旧版の比較範囲**　v34 はローカル承認に相当する構成と pin、v36〜v38 はプロフィールや記録設定とそのハッシュを比較した。保存した試行記録10件と復元4件の比較は v40 が対象で、両条件の公開後と処理中の状態から再開した。

**workerd 試験の内訳**　各環境で計23/23。未保存時の既定は v36。v41 の保存は 400、版を変える前のフォームによる許可は 409（`protocol_changed`）で拒否された。

v42 の両条件とも2往復後に workerd を再起動し、各5イベントを復元した。復元時のモデルへの再送は0件。3往復目、提出、質問紙まで進み、各7イベントの個別・一括 JSON が一致した。書き出し時に加わる `participantRole` を除いて保存元とも一致した。RPC stub の解放に関する警告は各環境で4回出た。実行は正常終了したが、警告の発生元は未特定。

### 手番表の表示

候補 `734d81b5` で見つかった2件の誤表示は **`5ca9e7c1` で修正済み**。保存した JSON は正しかった。[手番表](../../workers/tangram-experiment/src/admin/turn-sheet.ts)では、受付で固定した `record.options.participantDialogueProfile` から v42 を判別する。

- `undetermined` は「判断が未確定」、`explicit` と `suspected` は「認識のずれ」と表示する。
- 実行していない「前段のJev判断」の時間を表示していた。修正後は「段階型の判断」「条件介入・発話生成」「合計」の時間を表示する。B・C の計測値がある場合は「うち進展評価」「うち方略選択」として示す。両方とも「段階型の判断」に含まれるため、重ねて加算しない。

合成記録を使い、Node 24・22 でそれぞれ[手番表の試験](../../tests/admin-turn-sheet.test.ts)17/17、関連試験5/5 が合格。Node 24 で比較した旧版の HTML は12件すべてが `5bda3399` とバイト単位で一致した。`7829a926` では手番表を使う10ファイルを再検査し、Node 22・24 ともに95/95 が合格した。

**独立監査2件の最終判定**　WintryVesalius（GPT-6.3-Astra）と LoyalWatt（Claude Opus 5.5）は、それぞれ `734d81b5` で手番表の表示を必須の修正として1件挙げた。両者が指摘した問題は `5ca9e7c1` で解消し、残る必須の修正は0件。v40 の手番表で「認識のずれ」の行が表示されない件は `5bda3399` でも発生していた。今回の修正範囲から外し、[Issue #350](https://github.com/kame447/dialogue-grounding/issues/350) に記録した。

### 統合元で確認した範囲

開発時の検証には、[模擬上流](v41-mock-validation.md)、[合成場面](v41-scene-validation.md)、[P5 の評価](v41-p5-evaluation.md)、[P5 の選択](v41-p5-selection.md)、[修復と判断保留](v41-repair-and-hold.md)、[D の発話生成と統合試験](v41-d-generation.md)がある。各文書には異なる時点の試験が含まれる。v42 に引き継ぐ根拠は比較した要求ごとに判断し、旧応答の再利用を新たな実送信に数えない。

実 A の応答から初回の AI 主導の判断保留が候補に入った例はある。統合時に初回の保留を選んで実行計画に記録した例は A を固定した試験である。実 A から続けて初回の保留を選び、発話で実現したことは未確認。C の選択、条件介入後の実行計画、発話の適切さ、共同命名の成績はそれぞれ別の評価を要する。

## 本番環境

**配備前に確認済み**　2026-12-20 21:35（JST）時点で、Tangram Worker は [`5bda3399` の配備](https://github.com/kame447/dialogue-grounding/actions/runs/49466636881)（`1bc58e23`、12月15日）。環境変数の既定は `participant_dialogue_v36_jev_strategy`。管理画面で保存した選択は未確認。未認証の応答は `/` が 200、`/admin` と `/api/state` が 401 だった。

[参加者用のプロキシ](../../workers/research-ai-proxy/README.md#参加者用の対話プロフィール)は `f923be19`（12月13日）。この版と受付の方針 `terra_tier_pre_publication_fast_v1` から、v42 の A〜C（`visual_decision`）は Standard、D（`generation`）は Fast を要求する構成と分かる。上流が実際に返した処理階層は試行記録で別に確認する。

**配備前の時点では次の4項目は未検証。** 配備とスモーク試験の記録先は [PR #351](https://github.com/kame447/dialogue-grounding/pull/351) のコメント。確認できた項目と、管理権限などの理由で確認できなかった項目を区別する。

1. main のコミット、CI、配備日時、Tangram Worker の稼働版
2. 環境変数の既定と稼働設定、公開資産
3. 未認証時の応答（`/`、`/admin`、`/api/state`）
4. 認証した管理画面での保存値の確認、試験用受付の許可と対話

### 切り戻し

新規受付だけを従来の経路に戻す場合は、管理画面で対話バージョンを選び直す。許可済みの受付は元の計画を使う。

**旧版での受付一覧の制限**　受付は完了・中断しても自動では消えない。旧 Worker は[受付の状態にかかわらず保存済みの計画を検証する](https://github.com/kame447/dialogue-grounding/blob/5bda339979b6a3cc0bea72423be72bbe77c70e30/dialogue-model/runtime/v2/reception.ts#L427-L445)。許可済みの v42 の受付（開始前・進行中・完了・中断）が1件でもあると、その受付を含むページ（100件ずつ）では、[HTML に一部を取得できなかった旨が表示され、JSON は 503 になる](https://github.com/kame447/dialogue-grounding/blob/5bda339979b6a3cc0bea72423be72bbe77c70e30/workers/tangram-experiment/src/admin/routes.ts#L650-L665)。v42 の受付をすべて終えても、この制限は v42 対応の Worker を再配備するまで続く。

受付を[取り消せるのは試行の作成前に限る](https://github.com/kame447/dialogue-grounding/blob/5bda339979b6a3cc0bea72423be72bbe77c70e30/dialogue-model/runtime/v2/reception.ts#L570-L573)。取り消した受付は[一覧をページに分ける前に除外する](https://github.com/kame447/dialogue-grounding/blob/5bda339979b6a3cc0bea72423be72bbe77c70e30/workers/tangram-experiment/src/admin/reception-adapter.ts#L128-L162)。許可前の受付には計画がない（`plan: null`）。この2種類の受付は上記の制限の原因にならない。

Worker 自体を戻す場合は次の順で行う。

1. 旧 Worker は v42 を開始・再開できない。参加者の試行を中断させないよう、未完了の v42 受付と進行中の試行がないことを確認する。すべて完了していても上記の一覧の制限は残る。
2. **切り戻す前に、v42 に対応した Worker の管理画面で、受付の設定を旧版でも選べる値に保存し、再読込で確かめる。** `5bda3399` で選べる版は v36・v39・v40。受付がゼロでも v42 の選択が残ると、[旧版の設定読込処理](https://github.com/kame447/dialogue-grounding/blob/5bda339979b6a3cc0bea72423be72bbe77c70e30/workers/tangram-experiment/src/admin/reception-settings.ts#L103-L147)が値を受け付けない。新規受付の許可も設定の再保存もできなくなる。
3. 対象のマージを main で取り消して CI と自動配備を通す。緊急時に戻す配備前の版は `1bc58e23`。切り戻し後は、稼働版、設定、公開資産、受付の継続を確かめる。

#### 旧版と同じ保存状態を使った試験

**確認済み**　ローカルの workerd（Node 24・22）で、候補 `734d81b5` の v42 と旧版 `5bda3399`（#345）を同じ保存状態で切り替えた。設定を保存し直した試験には v36 を使った。**未検証**　v39・v40 に保存し直した場合と、本番での切り戻し。

| 操作 | 結果 |
|---|---|
| v42 の選択を残したまま旧版に戻す | 設定画面の取得、v36 の保存、待機中の受付の許可はすべて 503。候補に戻すと待機中の受付は未許可のままだった。別の参加者の新規受付は旧版で 409（`reception_unavailable`）。 |
| 候補で v36 を保存し、再読込で確かめてから旧版に戻す | 設定画面は 200。新規の v36 は許可・開始とも成功。既存の v42 は許可済みの開始が 409（`reception_unavailable`）、途中の復元が 409（`trial_unavailable`）。 |
| 許可済みで開始前の v42 と進行中の v42 を含むページを旧版で開く | HTML は 200 でも一部を取得できず、`Accept: application/json` は 503。 |
| 再び候補に戻す | 同じ v42 受付を開始・再開でき、提出まで進んだ。 |

旧版では受付一覧の HTML の 200 だけで復旧と判断しない。**受付は削除せず、全機能を復旧するには v42 対応の Worker を再配備する。**

## 研究判断を残した点

統合時の未決事項（§6）は試用のために確定しない。

- 初回の判断保留が生じる条件と頻度、相手が開始した作業を A が同定できない場合の扱い。
- 判断保留が命名を制限する範囲、修復する手番での命名提案、同じ図形の見立てから命名へ移ることの独立性。
- 再訪を試みた時点と実際の着手のどちらを次の再訪の起点にするか。作業履歴のない旧保存状態の補完と、委任後を含む移行の成立の測り方。
- D の H0 改訂前後の盲検評価、命名を申告する私用行の扱い、対象外の論点・他の図形の扱い、P5 を拒否するとした場合の代替。

発話の自然さ、判断保留が実質的な確認質問になっていないか、実参加者の負担と課題達成への効果は、要求の一致や疎通だけでは判定できない。
