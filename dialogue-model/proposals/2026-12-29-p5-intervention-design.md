# P5（次善的合意）の条件介入と命名制限：設計書（確定版）

> 文書区分：設計の提案。実験計画の唯一の正本は[現行計画（SSOT）](../README.md)で、本書はそれを上書きしない。実装より先に、正本と [decisions/](../decisions/README.md) を改める（1.5 節）。

- 作成：2026-12-29。基準は `origin/main` の `29fb7d07`。v42（[決定 0014](../decisions/0014-staged-strategy.md)）の後続を対象にする。
- 改訂：同日。研究者の最終判断（6.1 節）と、Astra 6.3 の設計監査（`dialogue-model/reviews/2026-12-29-astra-p5-design-audit.md`、監査担当の作業ツリー上）の Must-fix 3 件・Should-fix 3 件・前提の検証結果（6.2 節）を反映した。
- 範囲：設計の大枠。コード・テスト・正本は変更していない。
- 指示文の文言と項目名は案である。文言は v43 の pin に固定されるので、実装で確定した文を pin の対象にする（5.1 節）。

## 0. 要約

1. 新しいプロフィール v43 として切る（研究者の承認済み）。v42 の定数・pin・保存記録・要求バイトは一切変えない。操作範囲は `p3_p4_p5` で固定する（5 章）。
2. A（両条件共通）は、相手の命名に関する発話ごとに「判断権の所在」`judgmentRight`（`ai_retained`／`human_settled`）を記す。`status=resolved` の基準を指示に明記する（2 章）。
3. 修復優先条件だけで、AI 主導の P5 を `repair_now` に置き換える。主導権の移譲だけの手番も同じで、任された移動を取り消して修復する。相手の明示的な移行（`explicitLeave`）と重なる手番では P5 を実行せず、論点を未解消のまま残して移行する（3.3 節）。
4. 修復優先条件だけで、未解消の `explicit`／`suspected` がある図形について、AI に判断権が残る命名操作を外す。今回の発話がそのズレに触れていなければ、既存論点の修復行を実行計画に足して D に渡す（3.4 節、3.5 節）。
5. 相手が確定事項として伝えた命名は、既存の対象共有の基準を満たせば両条件で同じように通す。その手番では、修復優先条件でも同じ図形の AI 主導 P5 を修復に置き換えず、未解消のまま残す。修復行も足さない。名前が決まったのに確認が続く、という矛盾を避ける（3.4 節）。
6. 下位のズレは解消済みにしない。公開済みの合意と照合して記録行を残し、「人間単独の命名確定回数」を数える。指標はすべて、確定した（`committed`）手番の記録だけから数える（3.7 節）。
7. D は `repair_now` の指示を `explicit`（修復）と `suspected`（有無の確認）で出し分け、命名を制限した手番に「名前を承諾しない」指示を一つだけ足す。共通指示（`V42_COMMON` を含む）は変えない（4 章）。

## 1. 目的と変更範囲の境界

### 1.1 目的

v42 は P3・P4 だけを条件で操作し、P5 は両条件で共通に実行している（`V42ManipulationScope` は `"p3_p4"` で固定）。今回、修復優先条件（`repair-first`）では AI 主導の P5 を修復に置き換え、ズレが残る図形の命名を AI の判断では進めないようにする。人が主導した保留・移行・終了と、人が確定事項として伝えた命名は、これまでどおり両条件で受け止める。

P5 の置換だけでは発話が変わらないことが既に分かっている。v41 の合成 24 場面 × 3 回の比較（[D15](../../docs/validation/v41-p5-selection.md)）では、C の P5 が D14 の 12 件から D15 の 4 件に減っても、差を残したまま名前を提案した発話は各条件 20 件のままだった。D15 で C が P1 を選んだ 22 件のうち 11 件には同じ図形の命名許可があり、その 10 件で両条件とも名前を提案した。したがって条件差を作るのは、図形単位の命名制限（3.4 節）と D への指示（4.2 節）である。この数字は合成場面を検証担当の AI が単独で分類したもので、実対話の結果ではない。

### 1.2 維持するもの（変更しない）

| 維持するもの | 現在の実装 |
|---|---|
| A・B・C・条件介入・D の責務分離。A・B・C は条件を知らない | `v42PrepareVisualDecision`（[v42-visual-decision.ts](../runtime/jev-strategy-trial/v42-visual-decision.ts)）、`projectExecution`（[intervention.ts](../runtime/jev-strategy-trial/intervention.ts)）、`captureGeneration`（[generation.ts](../runtime/jev-strategy-trial/generation.ts)） |
| B・C の指示と、C の候補の作り方 | `candidatesFor`。P5 の候補条件は `namingImpact === 'can_proceed' && shared(id)` のまま |
| 共通基盤の部分更新、未解消論点の保持、上位問題による下位問題の包含 | `TrialMemory.issues`、`issueStatus`、`parentCoverage`（[memory.ts](../runtime/jev-strategy-trial/memory.ts)） |
| 対象共有の判定基準 | A の `handling: adopt`、`proposeNamesFor`、P5 の `shared(id)` |
| 命名後のズレ・改名・撤回 | `decodeSemanticNaming`（[naming-v38.ts](../runtime/jev-strategy-trial/naming-v38.ts)）、`v42SettleNaming` の対の扱い |
| A のズレ認定の感度 | `gap`（`explicit`／`suspected`／`undetermined`）の定義文 |
| 人主導の保留・移行・終了 | `gaps[].humanLed`、`figurePass`、`passHeld`、`explicitLeave`、`close` |
| P3・P4 の条件介入 | `ifRefused` による置換（v42 と同じ） |
| `undetermined` の情報収集 | `gather`、`V42_GATHER_DIRECTIVE` |
| D の共通指示。採用を見送れる余地（「見送っても構いません」）も両条件でそのまま | `V42_PARTICIPANT_INSTRUCTIONS`（`V42_COMMON` を含む）、`captureGeneration` |
| AI の判断保留による命名の見送り | `v42HeldNamingFigures`、`v42SettleNaming` の挙動 |
| 停止経路・発話後の検査を増やさない方針 | 本書でも追加しない |

### 1.3 今回の最小差分

| 段 | 差分 | 適用 | 主な変更箇所 |
|---|---|---|---|
| A | 判断権の所在 `judgmentRight` を出力に追加。`status=resolved` の基準を指示に明記 | 両条件 | v43 用の指示・出力形（新定数）、`decodeSemanticNaming`、`decodeDecision` |
| 条件介入 | 確定伝達の採用が残る図形で、重複する新規提案の許可（`may_propose`）を除く | 両条件 | `projectExecution` の冒頭 |
| 条件介入 | AI 主導 P5 を `repair_now` に置換。`explicitLeave` の手番と、同じ図形で確定伝達の命名が通る手番は、未解消のまま残す | 修復優先のみ | `projectExecution` |
| 条件介入 | 未解消の `explicit`／`suspected` がある図形で、AI に判断権が残る命名操作を外す。必要なら既存論点の修復行を足す | 修復優先のみ | `projectExecution`、`v42SettleNaming` の対の扱いの共用、[turn.ts](../runtime/jev-strategy-trial/turn.ts) の受け渡し |
| D | `repair_now` の指示を `explicit`／`suspected` で出し分け | 両条件（実行計画と認定で決まる） | `issueDirective` |
| D | 命名を制限した手番に、名前を承諾しない指示を一つ足す | 実行計画に制限がある手番（修復優先でだけ生じる） | `captureGeneration` |
| 記録 | 置換、制限、人の確定伝達による命名成立を手番記録に残す | 両条件 | `turn.ts`、[participant-runtime.ts](../runtime/jev-strategy-trial/participant-runtime.ts) の手番記録 |
| 版 | 新プロフィール v43 | — | 5 章 |

### 1.4 作らないもの

- 制限した命名を覚えておく新しい状態。制限した人の案は既存の「未採用の人の案」（`keep_human_proposal`）と公開履歴に残るだけにする。
- 新しい対象共有の認定項目。`judgmentRight` は対象共有の判定ではなく、`handling` の基準を変えない。
- あいまいな発話を一律に修復側へ倒す規則と、プログラムによる既定値の補完。
- 発話後の検査・再生成・停止。本文での口頭承諾は D への指示で防ぎ、実モデル確認で件数を見る。
- B・C の指示や候補の変更、受付設定の新しい項目。

### 1.5 正本との関係

本書の内容は、次の現行の記載と食い違う。研究者は v43 の方針を承認したが、正本と決定記録はまだ改められていない。実装の前に、正本に v43 の節を加え、決定記録（0015）を新設する。

- 正本：「次善的合意（P5）は両条件で共通とする」「命名と実用的採用（P5）は両条件で共通とする」。
- 決定 0014：「P5 を拒否する場合の代替は未決であり、`p3_p4_p5` では参加者用の対話を実行しない」。
- 研究者方針 #31614（修復を扱っている図形も、そのことだけでは新しい命名提案から締め出さない。[tests/v42-d-naming.test.ts](../../tests/v42-d-naming.test.ts) の D-2）。v43 の修復優先条件で、`explicit`／`suspected` が未解消の図形に限り、今回の確定仕様がこれを上書きする。許可条件と `undetermined` には #31614 がそのまま残る。

[v42 の反映記録](../../docs/validation/v42-release.md)で未決だった「P5 を拒否するとした場合の代替」は本書が扱う。「判断保留が命名を制限する範囲」は扱わない（`v42SettleNaming` の挙動は変えない）。

## 2. A（状況認定）の設計

### 2.1 判断権の所在を表す項目

相手の命名に関する発話ごとに、判断権の所在を二値で記す。A の出力の `naming[]` の行と、折り合いの求め（`gaps[].humanLed = practical`）の行に同じ名前の項目を足す。

```ts
// naming.ts（既存の NamingAuthority = "jev_permit" | "jev_command" とは別の型。名前を紛れさせない）
export type JudgmentRight = 'ai_retained' | 'human_settled';

// naming-v38.ts
export type SemanticNamingAct = Readonly<{
  // …既存の項目…
  judgmentRight?: JudgmentRight;   // v43 だけが渡す
}>;

// v43-instructions.ts（新規。V42_RECOGNITION_SHAPE は変更しない）
naming: [{ /* …既存の項目… */ judgmentRight: 'ai_retained|human_settled' }],  // kind=withdraw の行は null
gaps:   [{ /* …既存の項目… */ humanLed: 'none|hold|carry|practical', humanLedQuoteId: null,
           judgmentRight: null }],  // humanLed=practical の行だけ 'ai_retained|human_settled'
```

| 値 | 意味 | 発話の例 |
|---|---|---|
| `ai_retained` | その名前にするかどうかの判断が AI にも残されている | 「〜にしない？」「〜でいい？」 |
| `human_settled` | 人が決めたこととして伝え、先へ進もうとしている | 「〜って呼ぼう」「〜で決まり」 |

固定する点は次のとおり。

- 二値の閉じた項目にする。「不明」の値は置かない。置けばその扱いを決める機械的な規則が要り、確定仕様（あいまい時に一律で修復側へ倒さない）に反する。A が文脈から通常の読み取りで決める。
- 値の欠落や範囲外は、同じ行の既存の閉じた項目（`handling`、`humanLed`）と同じ扱いにする。プログラムは既定値で補わない。
- AI の新規提案（`proposeNamesFor` → `may_propose`）は人の発話を伴わないので項目を持たない。常に AI に判断権がある操作として扱う。

プログラム内の流れは次のとおり。

- `decodeSemanticNaming` は、その行から作る `adopt_human_proposal` と `agree` に `judgmentRight` を写す（`NamingChoice` のこの二つの形に任意項目を足す）。`applyNamingChoices` は合意を項目ごとに組み立てるので、台帳（`NamingLedger`）の形は変わらない。
- `decodeDecision` は、`humanLed = practical` の行から作る `{ kind: 'practical', origin: human }` に `judgmentRight` を写す（`IssueAction` の `practical` に任意項目を足す）。
- 保存する認定（`latestRecognition`、`V42SavedRecognition`）には転記しない。`participant-runtime.ts` の `validateV42History` がこの記録の項目の完全一致を求めるためである。`judgmentRight` は研究記録（`jevTraces` の A の認定と、計画・実行後の命名操作）にだけ残す。
- B・C に渡す `recognized` には含めない。B・C の指示は v42 と同文で、この項目の説明を持たない。`recognized.naming` は v42 の項目一覧で絞り、`recognized.gaps` からは除く。
- D にも値そのものは渡さない。D が受け取るのは実行計画から作る指示だけである（4 章）。

### 2.2 適用対象

| 相手の発話 | A の行 | `judgmentRight` |
|---|---|---|
| 命名の提案 | `naming[]` の `propose` | 必須 |
| 以前の案の再確認 | `naming[]` の `reconfirm` | 必須 |
| 案や対象の訂正 | `naming[]` の `correct` | 必須 |
| 名称変更 | `naming[]` の `rename` | 必須 |
| AI の案への受諾 | `naming[]` の `accept` | 必須 |
| 取り下げ | `naming[]` の `withdraw` | `null` |
| 折り合いの求め（人主導 P5） | `gaps[]` の `humanLed = practical` | 必須 |
| 人主導の保留・移行 | `gaps[]` の `humanLed = hold`／`carry` | `null` |

一つの発話が命名の行と折り合いの行の両方になることがある。プログラムは行ごとの値をそのまま使い、二つを突き合わせて書き換えない。

### 2.3 指示の文言案（判断権）

v43 の A の指示に次を加える。

> naming の各行（withdraw を除く）と、humanLed=practical の gaps 行には judgmentRight を記す。相手の命名に関する発話（命名案、以前の案の再確認、訂正、名称変更、こちらの案への受け入れ、細部の違いを残して名前を決めようとする求め）について、その名前にするかどうかの判断がこちらにも残されているなら ai_retained、相手が決めたこととして伝えて先へ進もうとしているなら human_settled とする。
>
> 「〜にしない？」「〜でいい？」は ai_retained、「〜って呼ぼう」「〜で決まり」は human_settled に当たることが多い。ただし語尾だけで決めず、発話全体と前後の流れから、ふつうに読んで判断する。どちらとも読める発話を一律にどちらかへ寄せない。
>
> judgmentRight は handling とは別の判断である。handling は対象を共有できていて採用可能かどうかを、judgmentRight は決める判断が誰に残っているかを表す。judgmentRight によって handling や対象共有の基準を変えない。

### 2.4 `status=resolved` の解消基準の文言案

現行の文（既存論点にだけ使う、`existingIssueId` を指定する、解消を支える異なる公開引用 ID が二つ以上要る、新規論点には使わない）は残し、その後に次を加える。

> 解消（status=resolved）は、その論点の対応関係が互いに共有され、その点について共通基盤が成立したと判断できたときに記す。自分と相手の内部の捉え方が完全に一致している必要はない。
>
> 解消前の認定が explicit の論点は、食い違っていた点について、どれがどれに当たるかの対応が互いに共有されたと、公開のやり取りから判断できた場合に解消とする。
>
> 解消前の認定が suspected の論点は、確かめた結果、食い違いがないと判断できた場合、またはその点の共有が成立した場合に解消とする。
>
> 対象の図形を共有できていること、命名に支障がないこと、名前が決まったことだけを理由に、解けていない下位の論点を解消済みにしない。その場合は open のままにし、上位の問題に含めてよいかは parentCoverage で別に判断する。

`undetermined` の論点の解消基準は確定仕様にないので、現行のままにする。

### 2.5 両条件で完全に共通であること

A の要求は条件を含まない。`v42-visual-decision.ts` の `textRequest`・`decode`・`candidatesFor` は条件を受け取らず、A・B・C の要求ハッシュは両条件で一致する。v43 でも A の指示・出力形・入力は条件によらず同一にし、条件は `projectExecution` より前のどこにも渡さない。合成場面の検証で A・B・C の要求バイトの一致を確かめる（5.3 節）。

## 3. 条件介入と命名制限の設計

### 3.1 全体の流れ

```text
A（v43 の指示）── naming[].judgmentRight／gaps[].judgmentRight
   │  decodeSemanticNaming → NamingChoice.judgmentRight（adopt_human_proposal、agree）
   │  decodeDecision      → 人主導 practical の judgmentRight
   │  未解消のズレ論点 openGaps（介入前の集合。条件を見ない）
B → C（v42 と同じ指示、同じ候補）
   ▼
projectExecution(plan, strategy, { manipulation: "p3_p4_p5", openGaps })   ← 条件が実行計画を変える唯一の場所
   ├ 両条件：確定伝達の採用が残る図形の、重複する may_propose を除く
   ├ P3・P4：v42 と同じ
   ├ 修復優先：AI 主導 P5 を repair_now に。explicitLeave の手番と、確定伝達の命名が通る図形は in_progress
   ├ 修復優先：命名制限（判断権が AI に残る操作を execution.naming から外す）
   ├ 修復優先：修復行の追加（今回の計画に行がない未解消のズレ論点）
   └ AI 主導の移動の取り消しと、既存の整合検査（invalid_v42_execution）
   ▼
v42SettleNaming（既存。挙動は変えない）
   ▼
captureGeneration（D）：実行計画から指示を作る
```

命名制限と修復行の追加は、移動（root）の扱いと整合検査に関わる。そのため `turn.ts` の `settledProjection` に後段として足すのではなく、`projectExecution` の中で一度に決める。こうすると、条件が実行計画を変える場所は一か所のままで、root を書き換える処理も整合検査も二重にならない。`turn.ts` の二つの経路（`generateStagedTurn`、`runTurn`）はどちらも「投影 → `v42SettleNaming` → `captureGeneration`」の順で、この順序は変えない。

### 3.2 受け渡す型（案）

```ts
// intervention.ts
export type V43OpenGap = Readonly<{ subject: PlanSubject; gap: "explicit" | "suspected" }>;
export type V42Projection = Readonly<{
  manipulation: V42ManipulationScope;
  /** p3_p4_p5（v43）で必須。介入前の、未解消の explicit／suspected の論点（3.4 節）。条件を見ずに作る。 */
  openGaps?: readonly V43OpenGap[];
}>;
export type NamingRestriction = Readonly<{
  figureId: FigureId;               // 1 手番・1 図形で 1 行
  blockedBy: readonly string[];     // 制限の根拠になった論点 ID
  operations: readonly Readonly<{ from: "may_propose" | "adopt_human_proposal" | "agree" | "retract"; quoteId?: QuoteId }>[];
  repairAdded: readonly string[];   // この制限のために実行計画へ足した修復行の論点 ID
}>;
// ExecutionPlan に namingRestricted?: readonly NamingRestriction[] を足す。
// InterventionChange.to に "left_open_for_partner_move" と "left_open_for_settled_naming" を足す。
// "p5_alternative" と V42P5Alternative は削除する。
```

- `openGaps` は `v42-visual-decision.ts` で作り、`turn.ts` の `v42Projection(prepared)` が `projectExecution` に渡す。`p3_p4_p5` なのに `openGaps` がなければ、現在の `v42_p5_alternative_unapproved` と同じく実行しない。
- `V42P5Alternative` は「論点一つを別の行為に写す」形で、移動や命名に及ぶ今回の規則を表せない。本番で使われたことがないので削除する（5.2 節）。

### 3.3 AI 主導 P5 の置換と、相手の明示的な移行

修復優先条件で、計画の `{ kind: "practical", origin: ai }` を次のように実行する。上の行から順に当てはめる。許可条件ではそのまま実行する。

| 手番の状況 | 修復優先条件での実行 | 記録（`InterventionChange`） |
|---|---|---|
| その論点の対象図形で、確定伝達の命名が通る（3.4 節の S） | P5 を実行しない。`repair_now` にもしない。行為を `in_progress` にして論点を未解消のまま残す | `from: "practical"`、`to: "left_open_for_settled_naming"` |
| 相手の明示的な移行（`explicitLeave`：移譲に、離れる論点か図形の指定がある） | P5 を実行しない。行為を `in_progress` にして論点を未解消のまま残し、相手の移動を保つ。修復もしない | `from: "practical"`、`to: "left_open_for_partner_move"` |
| 主導権の移譲だけ（`delegate_to_ai`。離れる論点・図形の指定なし） | `repair_now`。任された移動は AI 主導なので取り消し、root を `stay` にする。相手の依頼は `requestDirection` に残る | `from: "practical"`、`to: "repair_now"` |
| 相手主導の移動（移譲なし） | `repair_now`。相手の移動は保つ | 同上 |
| 移動なし（root が `stay`） | `repair_now` | 同上 |

- 確定伝達の命名が通る図形の行は、研究者の確定判断である。名前が決まったのに確認が続く、という矛盾を避ける。D には確認・修復の指示を出さない。
- `explicitLeave` の手番では、v42 が相手の移動と矛盾しない候補として `practical` だけを残している（`candidatesFor`）。ここを `repair_now` に置き換えると相手の移動と矛盾し、既存の整合検査が `invalid_v42_execution` を返す。そこで、C が候補なしで保留した論点（`held`）と同じ `in_progress` にする。
- `in_progress` にした論点について、D には既存の中立の行（「この点への対応は未評価です…」）がそのまま出る。文言は「未評価」だが、実行内容が同じなので流用する。論点は未解消のまま `TrialMemory.issues` に残り、以後の手番で 3.4 節の制限の根拠になる。
- 主導権の移譲だけの手番を AI 主導として扱うのは、研究者決定 #31541 と、拒否された P4 の既存の扱い（`removedAiMove`）のとおりである。離れる指定がないので、研究者はこの扱いを確定した。
- 相手主導の移動（移譲なし）では、相手が離れると A が認定した図形の論点は、既に `passHeld`（候補なし）か人主導の `carry` になっていて、AI 主導の P5 は生じない。P5 が生じうるのはそれ以外の論点（行き先の図形の論点など）で、そこでの `repair_now` は v42 でも C が選べる候補である。追加の規則は要らない。
- `explicitLeave` の定義は `v42-visual-decision.ts` の式（`handover.moveRequest.leave.length > 0 || !!handover.moveRequest.figures?.length`）を唯一のものとし、`projectExecution` は `plan.handover` から同じ関数で求める。

### 3.4 図形単位の命名制限

**(1) 両条件共通の整理：確定伝達の採用と重複する新規提案の許可を除く。** v43 の投影の最初に、`human_settled` の `adopt_human_proposal`（対象は `source.figureId`）が計画に残る図形 F について、同じ図形の `may_propose(F)` を除く。両条件で同じに行う。

- `decodeDecision` は `proposeNamesFor` の重複を直下の `figureId` でしか見ない。人の案の採用は対象を `source.figureId` に持つので、同じ図形の `may_propose` と並び得る。
- そのままだと、修復優先条件で `may_propose(F)` だけが制限され、D に「採用可」と「採用しない」が同時に出て、確定伝達の扱いが条件で変わる。
- この整理は制限でも修復でもない。`namingRestricted` に行を作らず、修復行も足さない。計画の `naming` と実行後の `naming` の差として残るだけである。その図形で AI が別の名前を提案する余地はなくなる。

**(2) 確定伝達の命名が通る図形（研究者の確定判断）。** 計画の `naming` に `human_settled` の `adopt_human_proposal`（`source.figureId`）か `agree`（`figureId`）がある図形の集合を S とする。修復優先条件でも、S の図形については次のとおりにする。

- 命名操作を制限しない。人主導 P5 も置き換えない。
- 対象図形に S の図形を含む論点の AI 主導 P5 は、`repair_now` にせず未解消のまま残す（3.3 節の 1 行目）。
- 3.5 節の修復行を足さない。

下位のズレ論点は open のまま残る。命名が公開で成立すれば、`humanSettledNaming` に `openGapIssueIds` 付きで残る（3.7 節）。C 自身が `repair_now` を選んだ場合と、P3・P4 の介入は、この規則の対象ではない（前者は両条件共通、後者は v42 のまま）。

**(3) 制限の根拠になる論点（未解消のズレ論点）。** 次のどちらかに当たる論点を `openGaps` とし、その `figures` の和集合を制限図形 R とする。

- 今回の A が `gaps` で認定した論点のうち、今回の認定が `status=open` で、`gap` が `explicit` か `suspected` のもの（新規・既存を問わない）。
- それ以外の既存論点（`prior.issues` から、今回の `gaps` に ID がある論点だけを除いたもの）のうち、`issueStatus(issue, prior.naming) === 'open'`、`latestRecognition.status === 'open'`、`latestRecognition.gap` が `explicit` か `suspected` のもの。

二つ目の判定には、手番開始時の台帳（`prior.naming`）と保存済みの包含だけを使う。今回の命名を前提にした仮の包含は使わない。

- `decodeDecision` は今回の受諾（`agree`）を反映した台帳で `buildParentCoverageBasis` を呼び、人の案の採用を前提にした包含は `coverIfAdopted` として仮に持つ。`decode` の `touched` はこの仮の包含も含む。したがって `eligibleRevisit` の条件（`!touched`、`recognition.namingLedger`）は流用しない。流用すると、今回の命名を根拠に制限対象が先に消え、修復優先条件でも命名でき、人の確定時の「ズレあり」の集計も失う。
- 今回の命名に依存する包含は、公開されて保存された後、次の手番から効く。

補足は次のとおり。

- 種別は起票時の値（`PlanSubject.gap.origin`）ではなく、最新の認定で決める。今回の A の `gaps[].gap` があればそれを、なければ `latestRecognition.gap` を使う。
- 今回の認定がある論点の対象図形は、計画の `subject`（今回の対象の訂正を反映したもの）から取る。
- 今回 `resolve` になった論点、保存済みの包含がある論点、`undetermined` の論点、`figures` が空の論点は R を作らない。
- `openGaps` は条件を見ずに作る。この介入前の集合を、両条件の記録（`openGapFigures`）にもそのまま使う（3.7 節）。

**(4) 制限する操作。** 修復優先条件で、対象図形が R に入り S に入らない次の操作を、外すか置き換える。

| 操作 | もとになる A の認定 | 制限の条件 | 制限後 |
|---|---|---|---|
| AI の新規提案（`may_propose`） | `proposeNamesFor` | 常に | 削除する（D には「新規提案：不可」と出る） |
| 人の案の採用（`adopt_human_proposal`） | `propose`／`reconfirm`／`correct`／`rename` で `handling = adopt` | `judgmentRight = ai_retained` | `keep_human_proposal` にする（案は未採用のまま残る） |
| AI の案への受諾（`agree`） | `accept`、過去の AI の案への `rename` | `judgmentRight = ai_retained` | 削除する（この手番では合意を確定しない） |
| 判断権が残る人主導 P5（`practical`、`origin: human`） | `gaps[].humanLed = practical` | `judgmentRight = ai_retained` | `repair_now`。`explicitLeave` の手番は 3.3 節と同じく `in_progress` |
| 上のいずれか | — | `judgmentRight = human_settled` | 制限しない |
| 単独の撤回（`retract`）、取り下げ（`drop_human_proposal`）、未採用のままの案（`keep_human_proposal`） | `withdraw` など | — | 対象外 |

- `human_settled` の操作は制限しない。A が既存の基準で対象共有を認めていれば（`handling = adopt` など）、その命名操作は両条件で同じように実行計画に残り、D への指示も同じになる。
- 制限するのは対象図形が特定された操作だけにする（`v42SettleNaming` の `figureOf` と同じ）。
- 制限した命名は破棄ではなく未成立である。論点が解消した後の命名は既存の経路で成立する（未採用の人の案の再確認と採用、相手の再度の受諾、AI の再提案）。受諾を制限した場合は、解消後に新しい発話が要るので一往復増えることがある。新しい保持機構は作らない。
- 修復優先条件でも、人は確定事項として伝えれば命名を進められる。制限が原因で対話が止まり続ける経路はない。

**(5) 対になる操作は一組で外す。** 単独の撤回はどの場合も外さない。

| 対 | 操作 | 現在の扱い |
|---|---|---|
| 人の新しい案への名称変更 | 旧名の `retract` ＋ 新しい案の `adopt_human_proposal` | `v42SettleNaming` が対として扱う |
| 対象の訂正 | 古い図形の合意の `retract` ＋ 訂正先での `adopt_human_proposal` | 同上 |
| 過去の AI の案への名称変更 | 同じ図形・同じ根拠引用（`evidenceQuoteId`）の `retract` ＋ `agree` | `v42SettleNaming` の対の探索（人の案の採用から始める）に含まれない。v43 の制限で加える |

- 三つ目を加えないと、`agree` だけが外れて `retract` が残る。`naming.ts` の `publishedNamingChoices` は単独の撤回も受理するので、D が残った撤回を申告すると旧名だけが消え、修復優先条件でだけ合意済みの図形が一つ減る。
- 確立済みの合意を書き換えない扱いも含め、対の規則は `v42SettleNaming` と同じものを使う。規則を二重に書かないよう、「図形の集合と対象操作を受け取って対ごと外す」中核を一つの関数にし、`v42SettleNaming`（AI の保留）と今回の制限の両方から呼ぶ。v42 の結果は変えない（[tests/v42-d-naming.test.ts](../../tests/v42-d-naming.test.ts) の F2・G1・G2・H1/H2 が守る）。

### 3.5 手番をまたぐ場合の、確認・修復対象の D への渡し方

今回の相手の発話がズレに触れていないと、A は既存論点を今回の `gaps[]` に出さない。そのままでは D に「命名は不可」だけが伝わり、何を先に扱うかが伝わらない。そこで、既存論点の修復行を実行計画に足す。

**足す条件。** 修復優先条件で、図形 F の命名操作を一つ以上外した手番に、F の未解消のズレ論点のうち次をすべて満たすものそれぞれについて、`{ subject, action: { kind: "repair_now" } }` を `execution.issues` の末尾に足す。

- F が S に入らない（同じ手番に、同じ図形で確定伝達の命名が通るなら足さない。3.4 節 (2)）。
- 今回の計画（`plan.issues`、`plan.arrival`）に行がない。
- 実行後も P2（`revisit`）の行き先のままの論点ではない。その論点は既存の再訪の指示が扱う。v43 の規則がほかに `repair_now` を入れて root が `stay` になる手番では、行き先だった論点にも足す。
- 相手の移動で F から離れる手番ではない。すなわち、`explicitLeave` の手番には足さない。相手主導の移動（移譲なし）の手番には、F が行き先の図形である場合だけ足す。

今回の計画に行がある論点は、その実行内容のままにする（置換も追加もしない）。たとえば相手が同じ手番にその点の保留を求めていれば（人主導の `hold`／`carry`）、保留に応じ、命名だけを見送る。

**D への渡り方。** 足した行は既存の「論点への指示」の一行として渡る（`directiveIssues` → `issueDirective`）。新しい入力経路は作らない。

- `subject` は既存論点の `PlanSubject` で、`ref.kind = existing` として組む（P2 の行き先と同じく `evidence.existingIssues` から作る）。対象・保存済みの要点・公開根拠が入る。
- 今回の認定がないので、`今回の認定` の代わりに `過去の認定` を付ける（`v42PastView(v42Input.past[id], publicTurns)`）。現行の `captureGeneration` が過去の認定を添えるのは行き先だけなので、足した行にも添える処理を明示的に加える。
- 指示文は 4.1 節の出し分けに従う。種別は `latestRecognition.gap`。
- `recordedState` の `record()` は実行行を走査するので、足した行にも `repair_now` の試行が残る。足した行は A の認定ではないので、`latestRecognition` は更新されない。足した行であることは `namingRestricted[].repairAdded` で区別できる。

未解消のズレ論点が同じ図形に複数あれば、すべて足す。件数の上限は設けない（複数の修復行は v42 にもあり、順序と配分は D に任せている）。

### 3.6 移動（root）との整合

置換と追加で `repair_now` が増えると、既存の不変条件「AI 主導の移動を、相手の返事を待つ作業と同じ手番に残さない」に触れる。既存の `removedAiMove` と同じ扱いに含める。

- v43 の規則が `repair_now` を一つでも入れ、計画の root が AI 主導の移動（`aiLedMove`：`advance`、`revisit`、離れる指定のない移譲後の `human`）なら、root を `stay` にする。相手の依頼は `requestDirection` に残る。
- `explicitLeave` の手番と、確定伝達の命名が通る図形には `repair_now` を入れないので、そこからは root は変わらない。
- 相手主導の移動（移譲なし）は AI 主導ではないので残る。

これで既存の整合検査（`invalid_v42_execution`）は変更せずに通る。検査は v43 の変更をすべて適用した後に一度だけ行う。

### 3.7 記録と分析指標

**記録（手番ごとの研究記録。`jevTraces`）。**

| 記録 | 置き場所と作り方 | 条件 |
|---|---|---|
| A の `judgmentRight` | A の認定の記録（`visualDecision`）と、`research.plan`／`research.execution` に写る命名操作・`practical`。`latestRecognition` には転記しない | 両条件 |
| `openGapFigures: [{ figureId, issueIds }]` | 手番記録。3.4 節 (3) の介入前の集合から作る | 両条件 |
| P5 の置換 | 既存の `intervention`（`projection.changes`）。`to` は `repair_now`／`left_open_for_partner_move`／`left_open_for_settled_naming` | 修復優先 |
| `namingRestricted` | `research.execution`（`v38DecisionTrace` の `namingSettled` と同じ場所）。1 手番・1 図形で 1 行 | 修復優先 |
| `humanSettledNaming: [{ figureId, name, quoteId, via, openGapIssueIds }]` | 確定した手番の `publication`。`turn.ts` の `settleV38Publications` が、その手番の実行後の `naming`（`judgmentRight` 付き）と `publication.agreements` を照合して付ける。`via` は `adopt_human_proposal` か `agree`。`openGapIssueIds` は、同じ手番の `openGapFigures` にあるその図形の `issueIds` | 両条件 |

**集計の規則。**

- **確定した手番だけを数える。** どの指標も、`status` が `committed` の `jevTraces` だけから数える。再試行では公開前の記録（`superseded`、`error`）も残るので、それらは数えない。
- **命名の成立は公開済みの合意で数える。** 実行計画に採用・合意があっても、D が見送れば成立は 0 件である。成立は `publication.agreements` の図形と引用で照合する。人の案は `proposalQuoteId` が採用操作の `quoteId`（元の案の引用）と一致するもの、AI の案は `evidenceQuoteId` が `agree` の `evidenceQuoteId`（受諾の引用）と一致するものとする。`recordedProposal` は提案、`adoption` は人の案の採用の申告であり、成立の根拠には使わない。
- **人間単独の命名確定回数。** `humanSettledNaming` の行数とする（照合で一致した確定伝達ごとに 1 行。試行ごと、条件ごと）。うち `openGapIssueIds` が空でない行が、未解消のズレを残したままの確定である。台帳（`NamingAgreement`）の形は変えないので、保存済み状態の互換に影響しない。
- **AI 主導 P5。** 実行数は、実行後の論点行（手番記録の `planIssues`）の `practical` かつ `origin: ai` の数。修復優先条件では 0 になる。置換数は、`intervention` の `from: "practical"` の行を `issueId` で `research.plan.issues[].action.origin.kind` と照合し、`ai` の行だけを数える。`InterventionChange` は元の主導者を持たず、置換後の `planIssues` も主導者を失うためである。`human` の行は「判断権が残る人主導 P5 の置換」として別に数える。`to` で、修復への置換と、未解消のまま残した二種を分ける。
- **命名制限の回数。** `namingRestricted` の行数とする（1 手番・1 図形で 1 件。行の中の操作数では数えない）。許可条件で同じ機会に命名が通った回数は、`openGapFigures` の図形について、`ai_retained` の採用・合意が `publication.agreements` に成立した件数で数える。AI が実際に名前を提案した件数（`recordedProposal`）は、成立とは別の数として扱う。
- **下位のズレを解消済みにしない。** プログラムは命名成立を理由に `resolve` を作らない（現行も作らない）。A の指示（2.4 節）で、命名に支障がないことだけを理由にした解消を禁じる。命名成立後に上位の問題へ含めるかは、既存の `parentCoverage`（`covered`／`keep_open`）による。
- 発話本文が口頭で名前を承諾したかどうかは、プログラムで判定しない（発話文から状態を逆算しない方針）。実モデル確認で読んで数える。

## 4. D（発話生成）の設計

### 4.1 `explicit`（修復）と `suspected`（疑いの確認）の出し分け

現行の `repair_now` の行は、種別によらず `V42_REPAIR_DIRECTIVE` と `V42_GENERATION_LINES.repair_now` を出す。種別は `今回の認定` の `状態`（`v42GapLabel`）で見えるが、指示文は同じである。

v43 では `issueDirective` が、種別で引く定数 `V43_REPAIR_DIRECTIVES: Record<'explicit' | 'suspected', string>` を使う。

- 種別は `v42Input.current[id].gap`。今回の認定がない行（3.5 節で足した行）は `v42Input.past[id].gap`。`repair_now` の行は、C の候補、置換先、足した行のどの経路でも `explicit` か `suspected` の認定を持つ。
- `V42_GENERATION_LINES.repair_now`（合意済みの P1 の文）はそのまま続ける。`gather`（`V42_GATHER_DIRECTIVE`）、P2 の行き先の指示、`v42GapLabel` は変えない。
- C が選んだ P1、P4・P5 の置換先、足した修復行のすべてに、両条件で同じように適用する。

文言案（`explicit`）：

> この点は食い違いが確認できています。認定された具体的な違い（今回の認定、なければ過去の認定の「違い」）を解消するために扱ってください。自分の見え方を示す、相手の説明を受けて訂正する、確かめる、を必要に応じて使い分け、質問だけに偏らないでください。自分の側にそれらしい図形が見当たらないことは認識差の候補として扱えますが、特徴の一部の差だけで別の図形と断定しないでください。

文言案（`suspected`）：

> この点は食い違いの疑いで、食い違いがあるとはまだ確認できていません。食い違いがある前提で訂正や説得をせず、疑いのもとになった具体的な点（今回の認定、なければ過去の認定の「違い」）について、食い違いがあるかどうかを確かめてください。自分の見え方を短く示して照らし合わせても、相手の見え方を尋ねても構いません。食い違いがないと分かれば、それで足ります。特徴の一部の差だけで別の図形と断定しないでください。

### 4.2 命名を制限した手番で、本文の口頭承諾を防ぐ指示

実行計画に `namingRestricted` がある手番だけ、最後の system メッセージ（`captureGeneration` の `namingPermission`、「今回の命名操作:」）の末尾に、制限した図形ごとに文を足す。

- `namingPermission` は制限後の `execution.naming` から作られるので、既存の行は自動的に「新規提案：不可」「相手案の採用：不可」「新たな合意の確定：不可」になる。足すのは、本文での口頭承諾を止め、先に扱う点を示す文だけである。
- D が制限した図形に私用行を付けても、既存の検証（`readTrialGeneration`）は受け付けない。台帳には入らない。
- 共通部に続ける文は、実行計画からプログラムが選ぶ。D に行の種類を読み分けさせない。

文言案（共通部。制限した図形すべてに付ける）：

> 命名の制限：図形 {図形ID} には、解けていない食い違い、またはその疑いが残っています。この手番では、この図形の名前をこちらから提案せず、相手の案を採用せず、こちらの案への相手の受け入れを合意として確定せず、名前が決まったようにも言わないでください。相手の発話は受け止めるにとどめてください。

共通部に続ける文は、上から順に当てはまるものを一つ選ぶ。

| 手番の状況 | 続ける文 |
|---|---|
| その図形に `repair_now` の行がある | 「名前より先に、「論点への指示」に挙げたこの図形の点を扱ってください。」 |
| 制限の根拠の論点が、実行後も P2（`revisit`）の行き先である | 何も続けない。既存の再訪の指示（`V42_REVISIT_APPROACH` と行き先の `過去の認定`）がその点を扱わせる。P1 は重ねない |
| 上のどちらでもない（相手の移動を保つ手番、相手がその点の保留を求めた手番） | 「この点の確認や修復はこちらから持ち出さず、相手の求めた進行に応じてください。」 |

二行目を分けるのは、再訪の指示（戻って扱う）と三行目の文（持ち出さない）が衝突して、修復優先条件で P2 が弱まるのを防ぐためである。

### 4.3 条件間の同一性

D の指示は実行計画と A の認定だけで決まる（同じ実行計画には同じ生成指示）。`namingRestricted` は修復優先条件の投影でしか生じないので、4.2 節の文は許可条件には出ない。両条件の D 要求がバイト一致するのは、実行計画と入力が一致する手番に限る。すなわち、従来の P3・P4 の置換も、v43 の P5 の置換・命名制限も働かない手番である。人の確定伝達を通すだけの手番はこれに当たる（3.4 節 (1) の整理は両条件で同じに行うため）。D の共通指示（`V42_PARTICIPANT_INSTRUCTIONS`、`V42_COMMON`）は v42 と同文のまま使う。

## 5. 版管理・既存受付の互換・最小検証計画

### 5.1 版の切り方：新プロフィール v43（研究者の承認済み）

| 観点 | 新プロフィール v43（採用） | v42 に受付設定を追加（不採用） |
|---|---|---|
| v42 の pin | 不変。v42 の定数に触れない | A の指示と出力形が両条件で変わるので、manifest が設定ごとに二種類になる。実質は設定に隠れた別プロフィール |
| 記録の区別 | profile ID だけで分けられる | 同じ profile ID に二種類の A が混ざり、設定値での突き合わせが要る |
| v42 の `p3_p4_p5` 拒否 | そのまま残る | 拒否を外す条件分岐が要る |
| 追加の手間 | v42 と同じ配線箇所に v43 を足す | 受付設定の保存形・検証・管理画面の変更が要る |

`resolveV42`（[v42-profile.ts](../runtime/jev-strategy-trial/v42-profile.ts)）の manifest は `V42_RECOGNITION_INSTRUCTIONS` などのハッシュを含む。v42 の定数をその場で書き換えると、承認済みの v42 受付の pin がすべて合わなくなる。

| 項目 | v42 | v43（案） |
|---|---|---|
| プロフィール ID | `participant_dialogue_v42_staged_strategy` | `participant_dialogue_v43_p5_intervention` |
| runtimeVersion | `dialogue_v42_staged_strategy_v1` | `dialogue_v43_p5_intervention_v1` |
| generationVersion | `terra_generation_v42_staged_strategy_v1` | `terra_generation_v43_p5_intervention_v1` |
| A の版 | `terra_v42_recognition_v1` | `terra_v43_recognition_v1` |
| B・C の版 | `V42_EVALUATION_VERSION`、`V42_SELECTION_VERSION` | 同じ値（指示と入力の形が同一のため） |
| pin | `v42_pin_v1` | `v43_pin_v1` |
| 操作範囲 | `p3_p4` 固定 | `p3_p4_p5` 固定（受付ごとの設定にしない） |

**v43 の manifest と pin に固定するもの。** v42 の構成をそのまま踏襲するだけでは足りない。v42 の manifest は、D については共通文と合意文のハッシュしか持たず、手番別の修復文（`V42_REPAIR_DIRECTIVE` など）は範囲外である。v43 では次をすべて固定し、同じ pin のまま介入の文が変わることを防ぐ。

- 出力形を埋め込んだ A の指示の全文（`V43_RECOGNITION_INSTRUCTIONS`。v42 と同じ作り）。
- 4.1 節の 2 文（`explicit`、`suspected`）。
- 4.2 節の共通部と、続ける 2 文。
- B・C の指示、D の共通文、合意文は v42 と同じ項目のまま含める。操作範囲は `p3_p4_p5`。

**v43 の配線。**

- v43 は v42 の段階構成と実行経路を共用し、差分だけを v43 の印で切り替える。経路を複製しない。
- v43 の定数は新しいファイル（`v43-instructions.ts`）に置き、[v42-instructions.ts](../runtime/jev-strategy-trial/v42-instructions.ts) は編集しない。
- v43 用の profile・pin・snapshot の分岐を、v42 と同じ箇所に足す。`dialogue-model/runtime/v2/reception.ts`、`v2/base-assignment*.ts`、`v2/naming-task-v2.mjs`、`web/participant-jev-wiring.ts`、`jev-strategy-trial/participant-runtime.ts`（`validateV42Record`、`createV42TurnRuntime` の周辺）、`jev-strategy-trial/v42-wiring-contract.ts`、`workers/tangram-experiment/src/participant-runtime.ts`（`resolveWorkerV42`、`matchesWorkerDialogueProfile`）、`workers/tangram-experiment/src/index.ts`。
- A の版を判定している `turn.ts` の三か所を、一緒に切り替える。`recordedState`（認定の保存）、`v42Projection`（介入の適用）、`restoreTurn`（復元時の `participantV42` と `v42Input`）である。三か所とも `V42_RECOGNITION_VERSION` との一致で分岐しているので、v43 の A の版も同じ段階型として通す。一か所でも漏れると、認定の保存、介入、D の過去の認定の表示のどれかが黙って外れる。
- 受付設定は [reception-settings.ts](../../workers/tangram-experiment/src/admin/reception-settings.ts) の `SELECTABLE_DIALOGUE_PROFILES` と `STORED_DIALOGUE_PROFILES` に v43 を足す。既定のプロフィールは変えない。
- 版の一覧（[docs/dialogue-profile-versions.md](../../docs/dialogue-profile-versions.md)）に v43 を加える。

### 5.2 既存の受付・pin・保存記録を壊さないこと

- v42 の定数（`V42_RECOGNITION_INSTRUCTIONS`、`V42_RECOGNITION_SHAPE`、`V42_PARTICIPANT_INSTRUCTIONS`、`V42_REPAIR_DIRECTIVE` ほか）は一字も変えない。v42 の manifest と pin は不変で、承認済みの受付はそのまま開始・再開できる。
- 共有の型への追加は任意項目だけにする（`NamingChoice` と `practical` の `judgmentRight`、`ExecutionPlan.namingRestricted`、`V42Projection.openGaps`）。v42 の経路では付かないので、v42 の要求と記録のバイトは変わらない。
- `V42P5Alternative` と `"p5_alternative"` を削除しても、保存記録には影響しない。Worker の `resolveWorkerV42` は `resolveV42` を `manipulationScope` なしで呼び、`createV42TurnRuntime` は `p3_p4` 以外を `v42_p5_alternative_unapproved` で拒否してきたので、本番の記録にこの値は現れない。[tests/v42-c-candidates.test.ts](../../tests/v42-c-candidates.test.ts) の P5 の操作範囲の検査は v43 の規則の検査に置き換える。v42 が `p3_p4_p5` を拒否する挙動は残す。
- 旧版の Worker は新しいプロフィールの保存値を読めない（設定が 503 になる）。切り替えは「反映してから選ぶ」、巻き戻しは「選択を戻してから旧版へ」の順にする（[v42 の反映記録](../../docs/validation/v42-release.md)と同じ注意）。
- v42 と v43 の記録は合算しない。profile ID で分ける。

初版で「実装時に確かめる」とした三つの前提は、監査が実配線と照合した。結果と本書での扱いは次のとおり。

| 前提 | 監査の判定 | 本書での扱い |
|---|---|---|
| 包含は手番開始時の台帳だけで判定される | 成り立たない。`decodeDecision` は今回の受諾を反映した台帳を `buildParentCoverageBasis` に渡し、人の案の採用を前提にした包含を `coverIfAdopted` として仮に持つ | 制限の根拠を、今回の `gaps` の ID と `issueStatus(issue, prior.naming)` で定義し直した（3.4 節 (3)） |
| 任意項目を足しても保存・復元が通る | 研究記録の中では成り立つ。`validateTurnRecord` と `recordTrace` は `jevTraces` の計画・命名操作のキーを限定しない。一方、`validateV42History` は `latestRecognition` の完全一致を求める | `judgmentRight` を `latestRecognition` に転記しない（2.1 節）。v43 用の profile・pin・snapshot の分岐を足す（5.1 節） |
| pin が新設の指示をすべて覆う | v42 の構成を踏襲するだけでは不足。手番別の修復文は manifest の範囲外 | v43 の manifest に 4.1 節・4.2 節の文を固定する（5.1 節） |

### 5.3 最小検証計画

**合成場面（ローカル、秘密情報なし、A・B・C の応答を固定）。** 各場面を両条件で実行し、実行計画、`intervention`、D の要求、記録行を比べる。

| # | 場面 | 許可条件 | 修復優先条件 |
|---|---|---|---|
| 1 | AI 主導 P5、移動なし | `practical` を実行 | `repair_now`。同じ図形の `may_propose` は削除。置換の行が計画の `origin: ai` と照合できる |
| 2 | AI 主導 P5 と `explicitLeave` | `practical` を実行して移動 | `in_progress`、移動を保つ、修復行なし、命名は制限 |
| 3 | AI 主導 P5 と主導権の移譲だけ | `practical` を実行して任された移動 | `repair_now`、root は `stay`、`invalid_v42_execution` にならない |
| 4 | 既存の未解消 `explicit`（今回は触れていない）と、人の案 `ai_retained` | 採用を許可（v42 と同じ） | `keep_human_proposal`、修復行（`過去の認定` 付き、`explicit` の指示）、4.2 節の文 |
| 5 | 場面 4 で `human_settled`。A が同じ図形を `proposeNamesFor` にも挙げる | 重複する `may_propose` を除く。採用を許可 | 許可条件と D 要求がバイト一致。`namingRestricted` も修復行もない。論点は open のまま。公開で成立すれば `humanSettledNaming`（`openGapIssueIds` あり） |
| 6 | 未解消 `suspected` と、AI の案への受諾 `ai_retained` | 合意を記録できる | `agree` を削除、修復行（`suspected` の指示） |
| 7 | 対照：`undetermined` だけの図形、解消済みの論点だけの図形、保存済みの包含がある論点だけの図形 | 制限なし | 制限なし（許可条件と D 要求がバイト一致） |
| 8 | 人主導 P5 の `ai_retained` と `human_settled` | どちらも `practical`（`origin: human`） | `ai_retained` は `repair_now`（置換の行が計画の `origin: human` と照合でき、AI 主導の置換に数えない）、`human_settled` は `practical` のまま |
| 9 | 制限図形での名称変更 `ai_retained`。(a) 人の新しい案（`retract` ＋ `adopt_human_proposal`）、(b) 過去の AI の案（`retract` ＋ `agree`） | 撤回と採用・合意を許可 | (a)(b) とも対ごと外す。どちらも旧名の合意が残る。単独の撤回は外れない |
| 10 | 確定伝達（`human_settled`）の採用と、同じ図形の AI 主導 P5 | `practical` を実行、採用を許可 | P5 は `in_progress`（`to: left_open_for_settled_naming`）、修復行なし、4.2 節の文なし、採用は通る |
| 11 | 今回は触れていない未解消論点に、A が今回の命名を前提にした `covered` を返す。(a) 受諾 `ai_retained`、(b) 人の案の採用 `human_settled` | — | (a) 制限対象から落ちず、`agree` が外れる。(b) `openGapFigures` に残り、成立時の `openGapIssueIds` に入る |
| 12 | 制限の根拠の論点が P2（`revisit`）の行き先 | — | root は `revisit` のまま、修復行なし、4.2 節は共通部だけ |
| 13 | 集計：D が許可された採用・合意を見送った手番、再試行で `superseded` の記録が残る手番 | `humanSettledNaming` は 0 行。`committed` の記録だけが数に入る | 同じ |

全場面で、A・B・C の要求が両条件でバイト一致することも確かめる。

**回帰。** v42 の pin と要求バイトを守る既存のテスト（`tests/v42-instructions.test.ts`、`tests/v42-wiring.test.ts`、`tests/v42-d-naming.test.ts`、`tests/v42-c-candidates.test.ts` など）が、P5 の操作範囲の検査の置き換えを除いて変更なしで通ること。共通の型と記録に触れるので、統合時に全件回帰を一度実行する。

**実モデル確認（小規模、結果はリポジトリ外）。** 実 API の疎通と実験操作の妥当性は別の検証として記録する。件数と合否の基準は研究者の承認事項で、本書では固定しない。

1. A の判断権：確定仕様の例（「〜にしない？」「〜でいい？」「〜って呼ぼう」「〜で決まり」）と、どちらとも読める発話を含む合成発話で、意図した値との一致と、片側への偏りを見る。
2. A の解消基準：「命名に支障がないだけ」の場面で `resolved` にしないこと、共有が成立した場面で `resolved` にすることを見る。後者が弱いと、古い論点が残って修復優先条件の命名が止まり続ける。
3. D の命名制限：制限した手番の本文に口頭の承諾がないこと、先に扱う点へ向かっていること、`explicit` と `suspected` の違いが発話から読み取れることを見る。
4. 操作確認（参加者を入れる前に必ず行う）：同じ台本を両条件で流し、AI 主導 P5 の実行回数と置換回数、命名制限の回数、人間単独の命名確定回数を、確定した手番の記録行だけから集計できることを確かめる。AI 主導 P5 の実行は修復優先条件で 0 件になる。許可条件でも 0 件なら操作が空なので、台本か前段を見直す。
5. 進行の確認：制限、解消、命名成立までが止まらずに進むこと。同じ図形で制限が続いた手番数を報告する。
6. 確定伝達の取りこぼし：採用可能な確定伝達のうち、公開済みの合意として成立した件数を両条件で数える。同じ手番に P1 があるかどうかで分ける。D の「見送っても構いません」は当面そのままにし、この件数と条件差を見て再判断する。

## 6. 確定した判断と、監査の反映

### 6.1 研究者の確定判断

| 論点 | 確定した扱い | 本書の該当箇所 |
|---|---|---|
| 版の切り方 | 新プロフィール v43。v42 の定数・pin・保存記録は一切変更しない。操作範囲は `p3_p4_p5` 固定 | 5.1 節、5.2 節 |
| 主導権の移譲だけ（「次お願い」）と AI 主導 P5 が重なる手番 | 既存の規則（#31541、P4 拒否時と同じ）どおり、`stay` と `repair_now`。離れる指定がないため | 3.3 節、3.6 節 |
| 人の確定伝達で命名が通る同じ手番の、同じ図形の AI 主導 P5 | 素直に終わらせる。修復優先条件でも `repair_now` にせず、未解消のまま残す。修復行も足さない。下位のズレは解消済みにせず、`humanSettledNaming` に `openGapIssueIds` 付きで記録する | 3.3 節、3.4 節 (2)、3.5 節、3.7 節 |
| D が採用を見送れる余地（「見送っても構いません」） | 当面は現行のまま両条件で維持する。実モデル確認で取りこぼしの件数を見る | 1.2 節、5.3 節の実モデル確認 6 |

### 6.2 Astra 6.3 の設計監査の反映

| 指摘 | 内容 | 反映 |
|---|---|---|
| M1 | 今回の命名を前提にした仮の包含で、制限対象が先に消える | 過去分から除くのは今回の `gaps` の ID だけにし、残りは `issueStatus(issue, prior.naming)` で判定する。同じ介入前の集合を両条件の記録にも使う（3.4 節 (3)、場面 11） |
| M2 | 人の確定案と同じ図形の `may_propose` が並び、採用可と採用不可が併存する | 投影の最初に、両条件共通で重複を除く。制限・修復として数えない（3.4 節 (1)、場面 5） |
| M3 | 過去の AI の案への名称変更で、`agree` だけが外れて旧名の撤回が残る | 同じ図形・同じ根拠の `retract` ＋ `agree` を一組で外す。単独の撤回は維持（3.4 節 (5)、場面 9） |
| S1 | 制限の根拠の論点が P2 の行き先のとき、「持ち出さない」と再訪の指示が衝突する | その手番は共通部だけを足し、修復行も P1 も重ねない（3.5 節、4.2 節、場面 12） |
| S2 | 置換の記録に主導者がなく、人主導の置換を AI 主導と数え誤る。制限の単位が未定 | 置換は `issueId` で `research.plan.issues[].action.origin.kind` と照合する。命名制限は 1 手番・1 図形で 1 件（3.2 節、3.7 節、場面 1・8） |
| S3 | 実行計画ではなく公開済みの成立から数える必要がある | 指標は `committed` の `jevTraces` に限り、成立は `publication.agreements` と照合する（3.7 節、場面 13） |
| 前提の検証 | 5.2 節の三つの前提のうち二つが実配線と合わない | 5.2 節の表、2.1 節、5.1 節 |

### 6.3 本書の既定の扱い（研究者の個別判断は求めていない）

| 論点 | 扱い | 確かめ方 |
|---|---|---|
| 制限した受諾は、解消後に新しい発話で成立する | 新しい保持機構を作らない（確定仕様）。命名成立まで一往復増えることがある | 実モデル確認 5 |
| 未解消のズレ論点が複数ある図形 | すべて修復行として渡す。上限の根拠になる数値がない | 実モデル確認 3 |
| 相手がその点の保留を求めつつ、判断権を残して名前を尋ねた手番 | 保留に応じ、命名だけ見送る。A が折り合いの求め（`humanLed = practical`）と認定すれば 3.4 節の規則で修復になる | 実モデル確認 3 |
| `undetermined` の論点の解消基準 | 現行のまま（確定仕様に記載がない） | — |
| P2（`revisit`）の行き先への `explicit`／`suspected` の出し分け | 今回は `repair_now` の行だけ。行き先には既に `過去の認定` の状態表示が付く | — |
| 項目名（`judgmentRight`）、値、指示の文言 | 本書の案。文言は v43 の pin に固定されるので、実装で確定した文を pin の対象にする | 実モデル確認 1〜3 |
