# P5 介入・命名制限の設計監査（2026-12-29）

## 1. 総合判定　Needs revision

- **Must-fix 3件**。仮の包含で制限を逃す経路、人の確定案に対する矛盾した指示、改名で旧名だけを撤回する経路を塞ぐ。
- **Should-fix 3件**。遅延修復（P2）との整合、P5 の主導者と制限単位、公開後の成立数の数え方を明記する。
- 同一入力で A・B・C を共通にする構成と v42 の分離は維持できる。v43 の実装・実モデルでの出現頻度は未検証。

対象は FoggyFeynman の `2026-12-29-p5-intervention-design.md` と `origin/main@29fb7d07`。実験に関わる設計のみを静的に照合した。未承認の監査であり、[現行計画](../README.md#v42-の段階型の判断2026-12-20明示選択による試用)の変更はない。以下のファイル名は原則 [runtime/jev-strategy-trial](../runtime/jev-strategy-trial/) 内。L（発生しやすさ）× S（重大度）は各10点の見積もり。件数例は経路上の数で、実測頻度ではない。

## 2. 設計書 §5.2 の前提と実配線

| 前提 | 判定と根拠 |
|---|---|
| ① 包含は手番開始時の台帳だけで判定 | **NG**。`memory.ts:219–226` の `buildParentCoverageBasis` は渡された台帳を読む。`v42-visual-decision.ts:605–625` の `decodeDecision` は今回の `agree` 反映後の台帳を渡す。人の案の採用は `coverIfAdopted` として保留する。制限を守る修正は M1。 |
| ② 追加項目の復元 | **OK（研究記録内）**。`participant-runtime.ts:261–312,1321–1332` の `validateTurnRecord` と `recordTrace` は `jevTraces` 内の計画・命名操作のキーを限定しない。一方、`validateV42History`（172–196行）の `latestRecognition` は完全一致を要求する。判断権をそこへ転記せず、§5.1 の v43 用 profile・pin・snapshot の分岐を追加する。 |
| ③ 新設指示を pin がすべて覆う | **NG（v42 の構成を踏襲するだけでは不足）**。`v42-profile.ts:24–45` の `resolveV42` は A の全文に埋め込んだ出力形も固定するが、D は共通文と合意文のハッシュだけ。`v42-instructions.ts:163–166,230,244–252,315` と `generation.ts:418–422` の `issueDirective` から、手番別の修復文は範囲外と分かる。v43 では出力形込みの A 全文に加え、§4.1 の2文と §4.2 の共通部・分岐2文をまとめて manifest に固定する。同じ pin で介入文が変わるのを防ぐ。 |

**条件と手番の境界**　`v42-visual-decision.ts:644–654,771–777,817–836` の `textRequest`・`decode`・`candidatesFor` は条件を受け取らない。§2.1 どおり B・C 用の両配列から判断権を除けばよい。§4.3 の D 要求一致は、従来の P3・P4 介入も含め実行計画と入力が一致する場合に限る（`intervention.ts:61–76` の `projectExecution`）。

**修復行の経路**　`turn.ts:889–903,954–955` の両経路とも投影 → `v42SettleNaming` → `captureGeneration` の順。§3.5 の既存論点は `ref.kind=existing` で組み、`generation.ts:125–146,218–229,591–604,639–643` の `buildV42GenerationInput`・`directiveIssues`・`v42PastView` を使える。現状で過去の認定を添えるのは行き先だけなので、追加行にも明示して添える。`turn.ts:350–383` の `record` が試行を記録し、A の新規認定は増えない。新しい A 版を判定する箇所は同ファイルの `recordedState`（427行）、`v42Projection`（535行）、`restoreTurn`（567行）の3か所。ここを一緒に切り替えて初めて、認定保存・介入・D の過去表示がそろう。

**v42 互換**　`workers/tangram-experiment/src/participant-runtime.ts:188–200` の `resolveWorkerV42` と `participant-runtime.ts:928–946` の `createV42TurnRuntime` は既定の `p3_p4` だけを実行する。§5.2 どおり既存の定数・pin と拡張範囲の拒否を維持すれば、未使用の代替フック削除による既存受付・記録の破損は認めない。

## 3. Must-fix（3件）

### M1　今回の命名を根拠に制限対象を先に消さない　L5 × S9 = 45

- **実害**　§3.4・§5.2①。前手番の未解消論点に今回は触れず、A が命名とその成立を前提にした `covered` を返すと、`eligibleRevisit` の `!touched` を流用した場合は制限対象が1件から0件に落ちる。修復優先でも命名でき、人の確定時にもズレありの集計を失う。
- **根拠**　`v42-visual-decision.ts:669–674,751–756` の `decode` は仮の包含も `touched` に入れる。`memory.ts:230–235,259–262` の `issueStatus` 自体は保存済みの包含だけを見る。実際の保存は `turn.ts:437–442` の `recordedState` で最終台帳と照合する。
- **最小修正**　今回の `gaps` で認定した ID だけを過去分から除き、残りは `issueStatus(issue, prior.naming)` で判定する。同じ介入前の集合を両条件の記録にも使う。今回の命名に依存する包含は公開後に効かせる。

### M2　人の確定案に同じ図形の採用禁止を出さない　L5 × S9 = 45

- **実害**　§3.4–3.5・§4.2・§5.3 場面5。未解消の図形 F に人が「鳥で決まり」と伝え、A が採用可能かつ共有済みと認定すると、`human_settled` の採用と `may_propose(F)` が並び得る。後者だけを外しても、修復優先の D には「採用可」と「採用せず」が並び、確定伝達の扱いが条件で変わる。
- **根拠**　`naming-v38.ts:174` の `decodeSemanticNaming` は採用対象を `source.figureId` に置く。`v42-visual-decision.ts:445–452` の `decodeDecision` は直下の `figureId` だけで重複を判定する。`generation.ts:480–484,667–680,726–731` の `captureGeneration` は採用許可を残す。
- **最小修正**　v43 の投影冒頭で、確定伝達の採用が残る F の重複した新規提案許可を両条件共通で除く。別名提案の余地を手放し、この整理だけでは制限・修復を計上しない。C が選んだ P5 は別に扱う。

### M3　過去の AI 案への改名でも撤回を対で外す　L2 × S9 = 18

- **実害**　§3.4・§5.3 場面9。旧名のある図形で「やっぱりさっきの案にしない？」と尋ねられ、`ai_retained` の `agree` だけを外すと、D が残る撤回を申告した場合に旧名だけが消える。修復優先だけで合意済み図形が1つ減る。
- **根拠**　`naming-v38.ts:104–119` の `decodeSemanticNaming` はこの改名を `retract + agree` にする。`generation.ts:169–190` の `v42SettleNaming` は撤回自体も保留対象にするため、対の探索は人の案の採用からしか始めない。`naming.ts:234–251` の `publishedNamingChoices` は単独の撤回も受理する。
- **最小修正**　v43 の制限では同じ図形・同じ根拠の改名の `retract + agree` も一組で外す。単独撤回は維持し、場面9で人案・AI 案の2通りとも旧名が残ることを確認する。

## 4. Should-fix（3件）

| 判断 | 実害と根拠 | 最小修正 |
|---|---|---|
| S1　P2 への指示を保つ（L4 × S6 = 24） | §3.5・§4.2。別図形の命名後、以前の未命名図形に戻り命名を求められると、`decode` はその未解消論点を再訪先にできる（`v42-visual-decision.ts:751–769`）。行き先には修復行を足さないため、`captureGeneration` の「戻って扱う」（`generation.ts:571–573,659–662`）と「持ち出さない」が衝突し、修復優先で P2 が弱まる。 | 制限の根拠 ID が実行後も P2 の行き先なら、命名禁止の共通部だけを足す。P1 を重ねず、既存の再訪指示を生かす。 |
| S2　P5 置換の主導者と制限の単位を分ける（L5 × S6 = 30） | §3.2–3.4・§3.7。人主導の `ai_retained` も置換する。現行の `InterventionChange` に元の主導者はなく（`intervention.ts:21–27,52–60`）、`from=practical` のみでは人主導1件を AI 置換1件と誤計上する。置換後の `planIssues` は主導者を失う（`participant-runtime.ts:1451–1455` の `runAiTurn`）。 | AI 実行数は `planIssues` の `practical + ai`。置換は `issueId` で `research.plan.issues[].action.origin.kind` と照合する（`turn.ts:220–228,253–258` の `v38DecisionTrace`）。人主導 P5 単独は別集計とし、命名操作の制限は1手番・1図形で1件を推奨。 |
| S3　成立は公開済みの合意から数える（L6 × S7 = 42） | §3.7・§5.3。許可した `agree` を D が見送ると、実行計画は1件でも成立は0件。`recordedProposal` は提案、`adoption` は人案の採用で、AI 案への合意の成立を示さない。再試行では公開前の記録も残る（`turn.ts:860–885` の `recordPublication`、`participant-runtime.ts:1436–1463` の `runAiTurn`）。 | 3指標とも `committed` の `jevTraces` に限定。成立は `publication.agreements` の図形と、人案は元の `proposalQuoteId`、AI 案は受諾の `evidenceQuoteId` で照合する（`naming.ts:340–345` の `recordHumanProposalChoices`、`turn.ts:277–303` の `settleV38Publications`）。`humanSettledNaming` は一致した確定伝達ごとに1件、うち M1 の該当 ID がある行を内数とする。 |

## 5. §6 の研究者判断への推奨

以下の3点は研究者判断。M1–M3 は確定仕様を満たす修正で、方略の再決定は不要。S2 の集計単位は分析前に確認する。

- **確定伝達と同図形の AI 主導 P5**　命名を受け止めて下位の差だけ短く確認する。即時移行を譲って置換1件を保ち、名前の再交渉を避ける（§3.3–3.4、`generation.ts:418–426,667–680` の `issueDirective`・`captureGeneration`）。
- **素の移譲と P5**　離れる指定が0件なら `stay` を推奨。移動は1手番先送りになるが、依頼を残したまま既存の AI 主導の扱いと揃う（§3.3・§3.6、`v42-visual-decision.ts:697–704,927–932` の `decode`・`decodeSelection`）。
- **D の採用見送り**　両条件で当面維持し、採用可能な確定伝達のうち何件が成立したかを P1 併発の有無で分ける。見送りの余地と引き換えに確定の取りこぼしが残るため、条件差を見て再判断する（§4.3・§5.3、`generation.ts:491–496,929–944` の `captureGeneration`・`v42AcceptedNamingChoices`）。
