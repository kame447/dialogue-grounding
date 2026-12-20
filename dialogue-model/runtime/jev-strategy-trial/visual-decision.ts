import type { FigureId } from '../v26/contract.ts';
import { buildEvidenceTable, resolvePublicQuote } from './evidence.ts';
import type { EvidenceTable, IssueEvidenceLink, QuoteId, LocalIssueId } from './evidence.ts';
import { splitTerraFixedMaterial, V40_PARTICIPANT_INSTRUCTIONS } from './generation.ts';
import { noRequests, issuePlanId } from './human-requests.ts';
import type { RecognizedRequests } from './human-requests.ts';
import { fitStructuredInput } from './input-budget.ts';
import { aiHoldUsed, buildParentCoverageBasis, issueStatus, lastAiAttempt } from './memory.ts';
import { WAITS_FOR_PARTNER } from './intervention.ts';
import type { IssueAspect } from './memory.ts';
import { applyNamingChoices, currentNamingAgreement, namingSourceIds } from './naming.ts';
import type { NamingChoice } from './naming.ts';
import { decodeSemanticNaming, V40_NAMING_INSTRUCTIONS } from './naming-v38.ts';
import type { SemanticNamingAct } from './naming-v38.ts';
import { V40_GAP_INSTRUCTIONS } from './options.ts';
import type { RecognizedNewIssue } from './options.ts';
import type { TrialPlan, PlanRoot, PlanSubject, IssueAction } from './plan.ts';
import type { RecognizedPrestage, ReplyDuty, ProgressJudgment } from './prestage.ts';
import { V40_DECISION_VERSION, V41_EVALUATION_VERSION, V41_RECOGNITION_VERSION, V41_SELECTION_VERSION,
  V41_TRANSPORT_LIMITS } from './visual-contract.ts';
import type { V41Candidates, V41Evaluation, V41EvaluationTrace, V41FigurePass, V41GapKind, V41Handover, V41HandlingAction, V41Initiative, V41PriorBasis, V41PriorRecognition, V41Work, V41Aspect,
  V41SelectionTrace } from './visual-contract.ts';
import type { SavedEvaluation, TrialIssue, TrialMemory } from './memory.ts';
import { V41_EVALUATION_INSTRUCTIONS, V41_RECOGNITION_INSTRUCTIONS, V41_RECOGNITION_SHAPE, V41_SELECTION_INSTRUCTIONS } from './v41-instructions.ts';
import type { PreparedVisualDecision, PreparedVisualSelection, VisualDecision, VisualDecisionInput, VisualFailure,
  VisualDecisionRequest, VisualSelectionTrace, VisualSummary } from './visual-contract.ts';

// This shape is sent as a JSON contract in the prompt. The proxy need not forward response_format.
export const VISUAL_DECISION_SHAPE = {
  target: { figures: ['own figure ID'], center: null, comparisonFigures: [] },
  references: [{ quoteId: 'public quote ID', role: 'target|comparison|other', figures: ['own figure ID'] }],
  observations: [{ figureId: 'own figure ID', shapeFacts: ['visible feature'], uncertain: [] }],
  replies: [{ quoteId: 'currentHuman quote ID', kind: 'answer|clarify|uncertain' }],
  naming: [{ kind: 'propose|reconfirm|correct|rename|withdraw|accept', quoteId: 'current human quote ID',
    name: null, figureId: null, priorQuoteId: null, handling: 'keep|adopt', mode: 'full|practical|elimination', correctReferent: false }],
  proposeNamesFor: [],
  parentCoverage: [{ issueId: 'existing issue ID', decision: 'covered|keep_open' }],
  gaps: [{ existingIssueId: null, quoteId: 'current human quote ID', figures: ['own figure ID'],
    correctReferent: false,
    aspect: 'whole|contrast|orientation|naming|other', gap: 'explicit|suspected',
    ownView: 'our view', partnerView: 'view evidenced by the partner utterance', discrepancy: 'specific difference',
    evidence: ['public quote ID'], status: 'open|resolved', humanLed: 'none|hold|carry|practical', humanLedQuoteId: null }],
  movement: { kind: 'stay|human', figureId: null, issueId: null,
    aspect: null, choose: 'none|ai|human', quoteId: null },
  close: 'continue|consult|acknowledge_human',
} as const;

export const V40_VISUAL_INSTRUCTIONS = [
  V40_PARTICIPANT_INSTRUCTIONS, V40_GAP_INSTRUCTIONS, V40_NAMING_INSTRUCTIONS,
  'あなたは同じ参加者の認定段階です。自分側の画像と公開対話から、今回必要な意味解釈・参照対象・命名・ずれの状態を認定します。ずれへの対応とAIの移行は次の段階で選びます。発話は別段階で生成します。実験条件はまだ渡されず、後でプログラムが方略の採否だけを操作します。',
  '画像の各図形は ownFigures の自側座標と内部IDで照合する。相手側の配置・向き・対象を知っていると仮定しない。自側の画像で観察できた形と、相手の発話から推測した見立てを分ける。形の不確かさを隠さない。事前メモの仮説は正解ではなく、今の画像で確かめられる。',
  'target.figures は今回の相手発話を読んで参照先を理解した時点の対象、center はその主対象。previousAttention をそのままコピーしない。相手が今回新しい図形を選んだなら、その新しい対象へ target を更新する。人が選んだ対象を movement.kind=human の移動先にも指定してよい。',
  '単に大きさ等の比較に使った図形は comparisonFigures に置く。例：相手が「船と同じ大きさの別の図形を見よう」と言えば、別の図形が target、船が比較用であり、以前の全図形の注意範囲を target に残さない。ただし複数図形を実際に比較している発話なら target は複数でよく、比較用の図形と一部重なってもよい。既命名だから対象候補から除外することもしない。短い「そうそう」も直前の具体的な発話への応答として読む。過去の誤った対象記録は公開根拠に沿って訂正できる。',
  'references は今回必要な言及だけ。全図形・全保留問題を毎回採点しない。関係のない以前の問題は配列に含めず保存したままとする。未解決というだけで再訪せず、今の対象共有や命名に必要になったものを取り出す。',
  'naming は見立ての説明と名前の提案・採否を区別する。name は原文の名前全体をそのままコピーし、形容部分を切らない。例えば「横を向いたふくろう」を「ふくろう」だけにしない。字の開始・終了位置は計算しない。quoteId は根拠の引用、priorQuoteId は既存提案の識別子。短い再確認では name=null と priorQuoteId を用い、前の案を再利用する。',
  'references で未採用の旧提案の引用を今回の対象に結び付け、その原文に今回と同じ名前全体があるなら、同じ案の継続・訂正として元の priorQuoteId を使う。旧記録の名前が短すぎたり対象が誤っていたりしても、新しい propose で重複登録して済ませない。別図形への意図的な同名提案なら、旧提案の引用はその旧対象に結び付け、新しい提案とは区別する。',
  '同じ対象の呼び名を明示的に変えるなら rename。対象の取り違えだけを直すなら correct と correctReferent=true。未採用の案の対象訂正と、訂正先の既存名の明示的な変更が重なるなら rename と correctReferent=true を併用し、元の priorQuoteId を保つ。対象の訂正を理由に既存名を自動で置き換えない。accept は過去のAI命名提案への人の同意。handling=adopt は対象を十分共有でき採用可能な時だけ。proposeNamesFor は公開対話から同じ図形を指すと互いに分かり、共同命名に十分な対象共有が成立した図形。名前を求められたことだけでは対象共有の根拠にならない。提案・採用するかやその時機は発話生成に委ね、practical でも即時命名を求めない。一発話で adopt は最大一件。他の案は keep で残す。',
  'parentCoverage は上位の合意によって下位の論点をこれ以上追及する必要がなくなったと個別に判断できる場合だけ covered。名前が決まっただけで全論点を覆わない。なお必要なら keep_open、未評価なら省略。ずれ自体が公開根拠で解消した resolve と区別する。',
  '今対応すべきずれと背景に残るずれを区別し、背景のずれを理由に介入しない。',
  'gaps には参加者間の具体的な捉え方の差か、その可能性の根拠を記す。単に質問を受けた・情報が足りない・見立てがまだ浮かばないだけなら []。ownView、partnerView、discrepancy は観察できる内容を短く記し、思考過程は書かない。既存の同じ論点は existingIssueId を用いて重複作成しない。省略された材料は、ずれがない／解消した証拠にならない。',
  'status=resolved は入力の issues にある既存論点の解消にだけ使い、existingIssueId にそのIDを指定する。この操作には quoteId と evidence を合わせて、解消を支える異なる公開引用IDが二つ以上必要。existingIssueId=null の新規論点に status=resolved は使わない。過去に既に解消したずれや、今回の訂正で解消し現在の相違が残っていない取り違えを、新しい修復の論点として作り直さない。必要な現在の対象・名前の訂正は references と naming に記録する。現在も具体的なずれが残り、対応する既存論点がなければ、新規論点として gaps に記す。',
  '以前の論点を誤った図形に結び付けていたと分かった時だけ gaps.correctReferent=true として、以前の引用と今回の訂正根拠を evidence に含める。単に今回別の図形に話が移っただけでは古い論点の対象を書き換えない。',
  '普通の問いには replies=answer。複数の問いにも必要な答えを残す。',
  'replies[].quoteId は currentHuman にある今回の発話の引用IDだけ。以前の未回答の提案にも今回の発話を通して応答する。例：以前「首下げた馬でどう？」と提案され、今回は「別の図形のほう。その呼び名でいい？」と訂正されたなら、replies.quoteId と naming.quoteId は今回の引用ID、naming.priorQuoteId は元の提案ID、name=null、correctReferent=true とし、訂正先が未命名なら naming.kind=correct、訂正先の既存名も明示的に変えるなら naming.kind=rename とする。過去の提案IDを replies に入れない。references や命名の priorQuoteId では過去の公開引用を使える。',
  '人が主導した保留・移行は humanLed とその公開引用で記す。',
  'movement の human は人が現在求めた移行。比較だけでは移行しない。人の「次どうする？」で選択を任されていれば choose=ai とし、余計な委任確認を挟まない。',
  'movement の移動先は、figureId、issueId、choose の一つの方式だけで指定する。通常の新図形は発話生成側のTerraが選ぶ。相手が対象を明示指定した場合だけ figureId を入れ、issueId=null、choose=none。その図形の特定の側面なら aspect も入れてよい。既存論点への移行なら issueId だけ、行き先の選択を任せるなら choose=ai または human だけ。使わないIDとaspectはnull。choose=ai は「AIが既に具体的な図形を選んだ」という意味ではない。stay は移動先なしでよい。',
  '下のJSON形だけを返す。例の選択肢の縦棒は使わず一つ選ぶ。該当しない配列は[]、不明なIDはnull。IDは与えられたものだけ。説明文、Markdown、公開発話を付けない。',
  JSON.stringify(VISUAL_DECISION_SHAPE),
].join('\n');

export const VISUAL_SELECTION_SHAPE = {
  handling: [{ id: 'decide にある論点 ID', action: 'repair_now|hold|carry|practical|in_progress',
    actual: 'shared|own_only|no_gain|unknown', transition: 'narrowed|unchanged|widened|unknown|not_applicable',
    continueHere: 'partner_detail|new_angle|both|low|unknown', benefitElsewhere: 'yes|no|unknown' }],
  movement: { kind: 'stay|advance|revisit', figureId: null, issueId: null, aspect: null, choose: 'none|ai|human' },
} as const;

export const V40_SELECTION_INSTRUCTIONS = [
  V40_PARTICIPANT_INSTRUCTIONS, V40_GAP_INSTRUCTIONS,
  'あなたは同じ参加者の方略選択の段階です。認定済みの内容（recognized）と公開対話から、decide に挙げた論点への対応と、AI がこの後進む先だけを選びます。画像は渡されません。認定済みの参照対象・命名・ずれの内容・人が主導した対応は変えません。発話は別段階で生成します。実験条件は渡されず、後でプログラムが方略の採否だけを操作します。',
  'AI自身がこの後 carry 等で別の作業へ移るなら、target は今の発話で扱う対象、movement はAIがこれから移る先に分ける。',
  '未解決というだけで再訪せず、今の対象共有や命名に必要になったものを取り出す。',
  '再訪は未解決で、一度離れ、今の対象共有や命名に必要になった論点に限り、issueId を指定する。',
  'ずれへの repair_now は自分の見え方の説明・必要な訂正・一つの確認等で調整することを表し、質問や謝罪を必須にしない。',
  'actual は今回の応答で図形についての共有が実際に進んだか、transition は同じずれが前より狭まったか・変わらないか・広がったか、continueHere はここを続けて判断がつく見込み、benefitElsewhere は別の作業を先に進める利益を表す。対応はこれらを照らして選び、試した回数だけでは決めない。',
  'hold は同じ論点にとどまり、相手が自然に説明を続ければ判断がつきそうな時だけ。直接質問への返答を保留で置き換えない。同じ論点でAI主導の hold は一回まで。carry は今の論点で実際に進展がなく、ここを続ける見込みが薄く、別の作業を進める利益がある時。未回答の新しい話題からすぐ離れない。practical は対象の共有が十分で残る見え方の差が命名を妨げない時。',
  'practical の「対象の共有が十分」は、recognized の命名の根拠（合意済みの名前、今回の採用、proposeNamesFor）に従い、ここで判定し直さない。practical でも即時命名を求めない。',
  'movement の advance は未決の持ち越しを伴う移行、revisit はいったん離れた問題への再訪。比較だけでは移行しない。普通の命名後に次を紹介することは生成段階でもでき、未決の持ち越しと同一視しない。',
  'movement の移動先は、figureId、issueId、choose の一つの方式だけで指定する。通常の新図形は発話生成側のTerraが選ぶ。持ち越して新図形へ進む場合は choose=ai、figureId=null。相手が対象を明示指定した場合だけ figureId を入れ、issueId=null、choose=none。その図形の特定の側面なら aspect も入れてよい。既存論点への移行なら issueId だけ、行き先の選択を任せるなら choose=ai または human だけ。使わないIDとaspectはnull。choose=ai は「AIが既に具体的な図形を選んだ」という意味ではない。movement.issueId は移動先の論点であり、持ち越す元論点のIDは handling[].id に残す。stay は移動先なしでよい。',
  '下のJSON形だけを返す。例の選択肢の縦棒は使わず一つ選ぶ。該当しない配列は[]、不明なIDはnull。IDは与えられたものだけ。説明文、Markdown、公開発話を付けない。',
  JSON.stringify(VISUAL_SELECTION_SHAPE),
].join('\n');

type Row = Record<string, unknown>;
function fail(): never { throw new TypeError('invalid_v40_visual_decision'); }
const staleReplyQuote = 'invalid_v40_visual_decision:replies_quote_not_current_human';
const duplicatePendingProposal = 'invalid_v40_visual_decision:referenced_pending_proposal_requires_reuse';
const conflictingMovementDestination = 'invalid_v40_visual_decision:movement_destination_not_exclusive';
const conflictingHumanTarget = 'invalid_v40_visual_decision:human_destination_target_conflict';
const evaluationOutsideAllowed = 'invalid_v41_evaluation:value_not_allowed';
const initiativeEvidenceRequired = 'invalid_v41_recognition:initiative_evidence_required';
const selectionOutsideCandidates = 'invalid_v41_selection:outside_candidates';
const selectionMoveWithoutCarry = 'invalid_v41_selection:carry_and_move_mismatch';
const selectionConflict = 'invalid_v41_selection:move_while_waiting';
const selectionNoRemainingFigure = 'invalid_v41_selection:no_remaining_figure';
const newIssuePointRequired = 'invalid_v41_recognition:new_issue_point_required';
const existingPointOverwrite = 'invalid_v41_recognition:existing_issue_point_must_be_null';
const namingContractHints = new Map([
  ['rename_required', '指定した案の対象には別の合意名があります。公開対話でその名前を変える根拠があるなら rename を使ってください。未採用の案の対象訂正も必要なら correctReferent=true を併用し、humanSources の元の quoteId を priorQuoteId に保ちます。対象訂正済みの再確認でも同じ元の ID を使います。'],
  ['referent_correction_required', '指定した対象は元の案の記録と異なります。後の公開発話に対象訂正の根拠があるか確かめ、訂正する場合だけ correctReferent=true にしてください。訂正先の既存名も明示的に変える場合は rename を使います。'],
  ['unknown_pending_proposal', 'priorQuoteId から再確認・訂正する人の保留案を確認できません。humanSources と unadoptedHumanProposalQuoteIds を照合し、現在の応答引用ではなく元の提案の quoteId を使ってください。'],
  ['ambiguous_ai_proposal', 'priorQuoteId から受諾するAI提案を一意に確認できません。人の保留案なら humanSources の元の quoteId を使い、AI提案なら proposals の提案者と引用を照合してください。後の訂正・再確認の引用IDで元の提案IDを置き換えないでください。'],
]);
const namingRepairCaution = '名称変更や対象訂正の公開根拠を補って確定しないでください。採用できなければ有効な元案を handling=keep にするか、その命名操作を外し、既存合意を維持してください。';
const repairHints = new Map([
  ...[...namingContractHints].map(([reason, hint]) => [`invalid_v40_visual_decision:naming_${reason}`, hint + namingRepairCaution] as const),
  [staleReplyQuote, 'replies[].quoteId に過去の発話が指定されています。currentHuman にある今回の訂正・質問の引用IDを指定してください。元の命名提案のIDは naming[].priorQuoteId に入れます。対象や名称の正しい判断は保ってください。'],
  [duplicatePendingProposal, 'references で未採用の旧提案を今回の対象へ結び付け、その公開原文に今回の名前全体があります。新しい propose で重複登録せず、元の提案IDを priorQuoteId に指定してください。旧記録の名前や対象が誤っていれば correct と全文 name、対象も訂正するなら correctReferent=true、記録が正しい同じ案なら reconfirm を使います。ただし訂正先の既存名も明示的に変える場合は rename を使い、元の priorQuoteId を保ちます。意図的な同名の別図形なら、旧引用の対象と今回の対象の参照を区別してください。'],
  [conflictingMovementDestination, 'movement の移動先指定が重複しています。通常の新図形なら choose=ai のみ、相手が明示した図形なら figureId のみ（その側面なら aspect も可）、既存論点なら issueId のみ、行き先の選択を任せるなら choose=ai または human のみを使ってください。他のIDはnull、具体的な行き先がある時のchooseはnoneです。持ち越す元論点はgaps、今回の相手発話を理解した時点の対象はtarget、AIがこの後移る先はmovementに分けてください。人が今回新しい対象を選んだ場合はtargetも更新します。'],
  [initiativeEvidenceRequired, 'initiative の lead が ai・human・joint の場合は、その根拠となる公開引用IDを quoteIds に一つ以上挙げてください。根拠が足りなければ lead=unknown、quoteIds=[] にしてください。他の認定は変えないでください。'],
  [selectionOutsideCandidates, 'handling の action は candidates.handling の同じ論点の actions から、movement.kind は candidates.movement.kinds から、revisit の issueId は candidates.movement.revisit から選んでください。advance の行き先は carry する論点の行にあるものだけです。candidates.movement.newFigure にある論点を carry して別の未命名図形へ移るなら figureId・issueId・aspect を null、choose を ai に（複数の論点を carry するなら、それらの行の figureIds に共通する図形が必要です）、candidates.movement.aspects にあるその論点の行の側面へ移るなら figureId と aspect をその行から選び、issueId を null、choose を none にします。revisit は figureId・aspect を null、choose を none にします。候補にない対応や移動先は選べません。認定や評価は変えず、候補の中から選び直してください。'],
  [selectionNoRemainingFigure, 'carry するすべての論点の図形を除くと、別の未命名図形が残りません（candidates.movement.newFigure の carry する論点の行の figureIds に共通する図形がありません）。choose=ai で移るなら（handover の後に stay で任された次の図形へ進む場合も同じ）carry を共通の図形が残る論点に絞り、他の論点の対応を選び直してください。ほかに candidates.movement.aspects にある carry する論点の側面か candidates.movement.revisit の論点へ移るか、carry をやめて stay にすることもできます。'],
  [selectionMoveWithoutCarry, 'carry を選んだ論点があるなら movement を、その論点の行き先にしてください。candidates.movement.newFigure にあれば advance（choose=ai、figureId・aspect=null）、candidates.movement.aspects にその論点の行があれば advance（その行の figureId と側面の一つを aspect、choose=none）、または candidates.movement.revisit の論点への revisit です。行き先がなければ carry をやめて stay にしてください。carry がなければ advance は選べず、carry を伴わない revisit は今回の論点がない区切りか、相手が次の作業を求めた場合だけです。'],
  [selectionConflict, 'advance や revisit で AI が別の作業へ移る手番、または handover の後に論点を carry して次の作業へ移る手番では、相手の返答を待つ repair_now・gather・hold（相手が求めた保留を含む）を同じ手番に置けません。移るなら停滞した論点を carry にし、とどまるなら carry をやめて movement を stay にしてください。'],
  [evaluationOutsideAllowed, 'progress と transition は、priorRecognitions の同じ論点 ID の行にある allowed の値だけから選んでください。allowed に値が一つしかなければ、その値を使ってください。'],
  [newIssuePointRequired, 'existingIssueId=null の新規論点には、gaps[].point に判定対象を表す短い中立的な問いを文字列で書いてください（例：双方は同じ図形を指しているか）。状態や結論は point ではなく gap と discrepancy に記します。認定の内容は変えないでください。'],
  [existingPointOverwrite, 'existingIssueId を指定した既存論点では gaps[].point=null にしてください。既存論点の point は保存済みのものを使い、書き換えません。判定対象が異なるなら、既存論点を使わず existingIssueId=null の新規論点として point を書いてください。認定の内容は変えないでください。'],
  [conflictingHumanTarget, '今回の人の発話のtarget参照と、人間主導の移動先が同じ一図形なのに、target.centerが一致していません。targetは今回の発話を理解した時点の対象です。人が今回選んだ新しい対象へ更新し、previousAttentionをそのままコピーしないでください。本当に複数対象を比較しているなら、その根拠に沿って今回のreferencesも複数対象として整合させてください。'],
]);
/** Only known contract failures are exposed; provider errors and arbitrary exception text stay private. */
export function visualDecisionRepairHint(error: unknown): string | null {
  return error instanceof TypeError ? repairHints.get(error.message) ?? null : null;
}
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : fail();
const array = (value: unknown): unknown[] => Array.isArray(value) && value.length <= 256 ? value : fail();
const text = (value: unknown): string => typeof value === 'string' && value.length <= 8000 ? value : fail();
function one<const T extends string>(value: unknown, allowed: readonly T[]): T {
  return typeof value === 'string' && allowed.includes(value as T) ? value as T : fail();
}
const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];
const notCalled: VisualSelectionTrace = { status: 'not_called', reasons: [], decide: [], revisitCandidates: 0,
  handling: [], movement: null, inputBudget: null };
const notEvaluated: V41EvaluationTrace = { version: V41_EVALUATION_VERSION, status: 'not_called',
  evaluate: [], evaluations: [], inputBudget: null };
const notSelected: V41SelectionTrace = { ...notCalled, version: V41_SELECTION_VERSION, handling: [] };

function parseResponse(raw: string): Row {
  return row(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/u, '').replace(/\s*```$/u, '')));
}

// Only contract fields can cross the boundary between the two model calls.
function fields(value: Row, shape: Row): Row {
  return Object.fromEntries(Object.keys(shape).map(key => [key, value[key]]));
}

/**
 * v41: the point of a new issue as saved and passed on. NFC, whitespace runs collapsed to one space, trimmed.
 * A non-string or a point that is empty after normalization is not a point.
 *
 * Old and new formats: issues saved before A stated its own point keep the point they were saved with (v41: A's
 * discrepancy text; older versions: the trigger quote's text). It is never rewritten and is offered to A, B and C as is.
 * An A response in the old format (no point on a new issue, or any non-null point on an existing issue) no longer
 * decodes in v41. v40 and earlier neither send nor read point.
 */
export function normalizeIssuePoint(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8000) return null;
  const point = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  return point ? point : null;
}

function recognitionGap(item: unknown, v41: boolean) {
  const gap = fields(row(item), v41 ? V41_RECOGNITION_SHAPE.gaps[0] : VISUAL_DECISION_SHAPE.gaps[0]);
  const status = one(gap.status, ['open', 'resolved']);
  const humanLed = one(gap.humanLed, ['none', 'hold', 'carry', 'practical']);
  return { ...gap, status, humanLed, humanLedQuoteId: gap.humanLedQuoteId };
}

function neutralGap(gap: ReturnType<typeof recognitionGap>) {
  const human = gap.status === 'open' && gap.humanLed !== 'none';
  return { ...gap, action: gap.status === 'resolved' ? 'resolve' : human ? gap.humanLed : 'in_progress',
    origin: human ? 'human' : 'ai', originQuoteId: human ? gap.humanLedQuoteId : null,
    actual: 'unknown', continueHere: 'unknown', benefitElsewhere: 'unknown' };
}

function readRows<T>(value: unknown, ids: readonly string[], decode: (h: Row, id: string) => T): T[] {
  const remaining = new Set(ids);
  const rows = array(value).map(item => {
    const h = row(item), id = text(h.id);
    if (!remaining.delete(id)) fail();
    return decode(h, id);
  });
  if (remaining.size) fail();
  return rows;
}

export function readV41Evaluations(value: unknown, evaluate: readonly string[],
  allowed?: ReadonlyMap<string, V41PriorRecognition['allowed']>): V41Evaluation[] {
  const outlook = ['high', 'medium', 'low', 'unknown'] as const;
  return readRows(value, evaluate, (h, id) => {
    const row: V41Evaluation = {
      id, progress: one(h.progress, ['advanced', 'partial', 'none', 'unknown', 'not_applicable']),
      transition: one(h.transition, ['narrowed', 'unchanged', 'widened', 'unknown', 'not_applicable']),
      partnerContinuation: one(h.partnerContinuation, outlook),
      continuation: one(h.continuation, outlook), benefitElsewhere: one(h.benefitElsewhere, outlook),
      namingImpact: one(h.namingImpact, ['can_proceed', 'partly_hindered', 'hindered', 'unknown']),
    };
    const options = allowed?.get(id);
    // The same comparison cases as the B prompt: a value outside the offered row is a contract error, never rewritten.
    if (options && (!options.progress.includes(row.progress) || !options.transition.includes(row.transition)))
      throw new TypeError(evaluationOutsideAllowed);
    return row;
  });
}

const progressWithExchange = ['advanced', 'partial', 'none', 'unknown'] as const;
const comparable = ['narrowed', 'unchanged', 'widened', 'unknown'] as const;
const sameFigures = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(f => b.includes(f));
/**
 * B/C see a saved evaluation only as its issue ID, six items, turn and paired AI action (kind and turn), whatever else
 * the row holds. The saved key order is kept, so a row with only these keys is sent unchanged.
 */
const PAST_EVALUATION_KEYS = new Set(['id', 'turn', 'progress', 'transition', 'partnerContinuation', 'continuation',
  'benefitElsewhere', 'namingImpact', 'attempt']);
const pastEvaluation = (row: SavedEvaluation) => Object.fromEntries(Object.entries(row)
  .filter(([key]) => PAST_EVALUATION_KEYS.has(key))
  .map(([key, value]) => [key, key === 'attempt' && value ? { kind: row.attempt!.kind, turn: row.attempt!.turn } : value]));

/**
 * The latest A recognition before the current partner utterance, kept apart from the current recognition.
 * `current` is A's own row for this issue now: its original gap kind (undetermined is not the internal suspected) and
 * its figures. Only a revisit candidate, which A did not recognize now, passes null.
 */
export function priorRecognitionFor(issue: TrialMemory['issues'][number] | undefined, id: string,
  current: Readonly<{ gap: V41GapKind; figures: readonly FigureId[] }> | null): V41PriorRecognition {
  const previous = issue?.latestRecognition ?? null;
  const resolution = issue?.resolution;
  const basis: V41PriorBasis = !issue ? 'new_issue'
    : previous?.status === 'resolved' || resolution && (!previous || previous.turn < resolution.turn) ? 'resolved'
    : !previous ? 'unrecorded'
    : previous.gap === 'undetermined' ? 'undetermined'
    : !current ? 'gap'
    : !previous.figures.length || !current.figures.length ? 'target_unconfirmed'
    : !sameFigures(previous.figures, current.figures) ? 'different_target'
    : current.gap === 'undetermined' ? 'now_undetermined' : 'gap';
  const now = current?.gap ?? 'not_recognized';
  const transition: readonly V41Evaluation['transition'][] = !current ? ['not_applicable']
    : basis === 'gap' ? comparable
    : basis === 'unrecorded' || basis === 'target_unconfirmed' || basis === 'now_undetermined' ? ['unknown'] : ['not_applicable'];
  return { id, basis, previous, now, allowed: { progress: current ? progressWithExchange : ['not_applicable'], transition } };
}

function readHandling(value: unknown, decide: readonly string[]): VisualSelectionTrace['handling'] {
  return readRows(value, decide, (h, id) => {
    return { id, action: one(h.action, ['repair_now', 'hold', 'carry', 'practical', 'in_progress']),
      actual: one(h.actual, ['shared', 'own_only', 'no_gain', 'unknown']),
      transition: one(h.transition, ['narrowed', 'unchanged', 'widened', 'unknown', 'not_applicable']),
      continueHere: one(h.continueHere, ['partner_detail', 'new_angle', 'both', 'low', 'unknown']),
      benefitElsewhere: one(h.benefitElsewhere, ['yes', 'no', 'unknown']) };
  });
}

/**
 * v41 fixed material, losslessly split. The existing split is kept whenever the request stays within the message limit.
 * Otherwise consecutive object entries share a message as {path, entries}; arrays and strings are split as before
 * ({path, startIndex, material}, {path, startOffset, material}). Nothing is excerpted or dropped.
 */
export function splitV41Material(material: object, otherMessages: number): VisualDecisionRequest['messages'] {
  const existing = splitTerraFixedMaterial(material);
  const { messages: maxMessages, repairMessages, messageChars } = V41_TRANSPORT_LIMITS;
  if (existing.length + otherMessages + repairMessages <= maxMessages) return existing;
  const messages: { role: 'system'; content: string }[] = [];
  const fits = (entry: object) => JSON.stringify(entry).length <= messageChars;
  const emit = (entry: object) => fits(entry) && !!messages.push({ role: 'system', content: JSON.stringify(entry) });
  const split = (path: readonly (string | number)[], value: unknown): void => {
    if (value === undefined || emit({ path, material: value })) return;
    if (Array.isArray(value)) {
      for (let start = 0; start < value.length;) {
        let end = start + 1;
        if (!fits({ path, startIndex: start, material: value.slice(start, end) })) split([...path, start], value[start]);
        else {
          while (end < value.length && fits({ path, startIndex: start, material: value.slice(start, end + 1) })) end++;
          emit({ path, startIndex: start, material: value.slice(start, end) });
        }
        start = end;
      }
    } else if (value !== null && typeof value === 'object') {
      let entries: Record<string, unknown> = {};
      const flush = () => { if (Object.keys(entries).length) emit({ path, entries }); entries = {}; };
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        if (!fits({ path, entries: { [key]: item } })) { flush(); split([...path, key], item); continue; }
        if (!fits({ path, entries: { ...entries, [key]: item } })) flush();
        entries[key] = item;
      }
      flush();
    } else if (typeof value === 'string') {
      // Same sentence and character boundaries as splitTerraFixedMaterial.
      let startOffset = 0, fragment = '';
      const flush = () => {
        if (fragment && !emit({ path, startOffset, material: fragment })) throw new TypeError('invalid_terra_material_path');
        startOffset += fragment.length;
        fragment = '';
      };
      for (const sentence of value.match(/[^。！？\n]*[。！？\n]|[^。！？\n]+$/gu) ?? []) {
        if (fits({ path, startOffset, material: fragment + sentence })) fragment += sentence;
        else {
          flush();
          if (fits({ path, startOffset, material: sentence })) fragment = sentence;
          else for (const character of sentence) {
            if (!fits({ path, startOffset, material: fragment + character })) flush();
            fragment += character;
          }
        }
      }
      flush();
    } else throw new TypeError('invalid_terra_material_path');
  };
  split([], material);
  return messages;
}

/** The full source table is private; model-visible materials contain only own-side observations and public evidence. */
export function prepareVisualDecision(input: VisualDecisionInput): PreparedVisualDecision {
  const { prior, own, publicTurns } = input;
  const v41 = input.participantV41 === true;
  const version = v41 ? V41_RECOGNITION_VERSION : V40_DECISION_VERSION;
  const figures = own.ownAnchors.map(anchor => anchor.id);
  if (!figures.length || new Set(figures).size !== figures.length) fail();
  const evidence = buildEvidenceTable({ publicTurns,
    existingIssues: prior.issues.map(({ id, point, figures, evidence, unlocatedEvidence }) =>
      ({ id, point, figures, evidence, unlocatedEvidence })),
    quotes: [...namingSourceIds(prior.naming), ...publicTurns.filter(t => t.text.trim()).map(t => `q_${t.turn}_0_${t.text.length}` as QuoteId)],
    qa: prior.qa,
  });
  const visibleTurns = publicTurns.map(({ turn, speaker, text }) => ({ turn, speaker, quoteId: `q_${turn}_0_${text.length}`, text }));
  const material = {
    version, task: input.task,
    ownFigures: own.ownAnchors.map(({ id, bbox }) => ({ id, bbox })),
    previousAttention: input.previousAttention, previousDestination: input.previousDestination ?? null,
    currentHuman: evidence.currentHuman.map(id => evidence.quotes[id]),
    latestAi: evidence.latestAi ? evidence.quotes[evidence.latestAi] : null,
    publicTurns: visibleTurns.map(({ turn, speaker, quoteId }) => ({ turn, speaker, quoteId })),
    naming: {
      agreements: figures.flatMap(figureId => { const agreement = currentNamingAgreement(prior.naming, figureId); return agreement ? [agreement] : []; }),
      humanSources: prior.naming.humanSources ?? [],
      unadoptedHumanProposalQuoteIds: prior.naming.unadoptedHumanProposalQuoteIds ?? [],
      proposals: prior.naming.proposals,
      withdrawals: prior.naming.withdrawals,
    },
    issues: prior.issues.map(issue => ({ id: issue.id, point: issue.point, figures: issue.figures,
      gap: v41 && issue.gap?.gapLabel === 'undetermined' ? { ...issue.gap, origin: 'undetermined' } : issue.gap,
      status: issueStatus(issue, prior.naming), evidence: issue.evidence,
      ...(v41 ? { lastAiAttempt: lastAiAttempt(issue), evaluations: (issue.evaluations ?? []).map(pastEvaluation) } : { aiHoldUsed: aiHoldUsed(issue) }),
      attempts: issue.attempts, resolution: issue.resolution })),
    evidence: { quotes: evidence.quotes },
  };
  const currentFocus = new Set([...(input.previousAttention?.figures ?? []), ...(input.previousDestination ? [input.previousDestination] : [])]);
  const currentText = publicTurns.slice(-2).map(t => t.text).join('\n');
  const relatedIssueIds = prior.issues.filter(issue => issueStatus(issue, prior.naming) === 'open' &&
    (issue.figures.some(id => currentFocus.has(id)) || issue.evidence.some(q => evidence.quotes[q]?.turn === publicTurns.at(-2)?.turn) ||
      issue.figures.some(id => { const name = currentNamingAgreement(prior.naming, id)?.proposal.name; return !!name && currentText.includes(name); })))
    .map(issue => issue.id);
  // v41 A recognizes the current state from its own image and the public dialogue. Each issue offers only these fields.
  // Strategy history, past B evaluations and the turn an AI strategy disclosed a gap stay in memory and go to B/C.
  const recognitionMaterial = v41 ? { ...material, issues: material.issues.map(({ id, point, figures, gap, status, evidence, resolution }) => ({
    id, point, figures, gap: gap && { origin: gap.origin, gapLabel: gap.gapLabel, targetUncertain: gap.targetUncertain, quoteId: gap.quoteId, aspect: gap.aspect },
    status, evidence, resolution })) } : material;
  // v41 (V41_INPUT_POLICY): A, B and C get the complete material with every public turn. No text budget applies.
  // A quote ID that is not in the table is added from its public turn; one that cannot be resolved fails the stage.
  // v40 keeps its 36,000-character budget unchanged.
  if (v41 && input.maxChars !== undefined) throw new TypeError('invalid_v41_text_budget');
  const unresolved: string[] = [];
  // References are read only from the structured fields that hold quote IDs (quoteId, *QuoteId(s), evidence arrays).
  // Public text, names and free descriptions are never scanned. publicTurns carry each turn's own ID, not a citation.
  // Each reference is checked by the existing public quote validation (format, range, empty or blank span).
  const turnMap = new Map(publicTurns.map(row => [row.turn, row]));
  const referenceKey = /^(?:quoteIds?|evidence|[a-z][A-Za-z]*QuoteIds?)$/u;
  function references(value: unknown, key: string | null, out: unknown[]): void {
    if (key !== null && referenceKey.test(key) && (typeof value === 'string' || Array.isArray(value))) {
      out.push(...Array.isArray(value) ? value : [value]);
    } else if (Array.isArray(value)) for (const item of value) references(item, null, out);
    else if (value !== null && typeof value === 'object') {
      for (const [name, item] of Object.entries(value)) if (name !== 'publicTurns') references(item, name, out);
    }
  }
  function resolveQuotes<T extends object>(value: T, sink: string[]): T {
    const result = JSON.parse(JSON.stringify(value)) as T & { evidence?: { quotes?: Record<string, unknown> } };
    const quotes: Record<string, unknown> = { ...result.evidence?.quotes };
    const cited: unknown[] = [];
    references(result, null, cited);
    for (const id of new Set(cited)) {
      if (typeof id === 'string' && Object.hasOwn(quotes, id)) continue;
      const span = typeof id === 'string' ? resolvePublicQuote(turnMap, id as QuoteId) : undefined;
      if (span) quotes[span.id] = { ...span };
      else sink.push(typeof id === 'string' ? id : JSON.stringify(id));
    }
    return result.evidence && Object.keys(quotes).length !== Object.keys(result.evidence.quotes ?? {}).length
      ? { ...result, evidence: { ...result.evidence, quotes } } : result;
  }
  const budget = v41 ? { state: JSON.stringify(resolveQuotes(recognitionMaterial, unresolved)), report: null }
    : fitStructuredInput(JSON.stringify(recognitionMaterial), {
      maxChars: input.maxChars ?? 36_000, focusText: currentText + '\n' + relatedIssueIds.join('\n'),
      preserveKeys: ['task', 'ownFigures', 'currentHuman', 'latestAi', 'naming', 'previousAttention', 'previousDestination'],
    });
  const projected = JSON.parse(budget.state) as Partial<typeof material>;
  const offered = budget.state;
  // B/C get the complete material, including the history A does not see. A's responses, and the B/C choices merged
  // into them, are validated against what A was offered.
  const downstream = v41 ? JSON.parse(JSON.stringify(material)) as Partial<typeof material> : projected;
  const request: VisualDecisionRequest = withInputCheck({
    version, stage: 'recognition', format: 'prompt_json_v1', inputBudget: budget.report,
    messages: [
      { role: 'system' as const, content: v41 ? V41_RECOGNITION_INSTRUCTIONS : V40_VISUAL_INSTRUCTIONS },
      { role: 'user' as const, content: [
        { type: 'text' as const, text: '自分に提示された盤面です。内部IDと各図形の位置は続く ownFigures にあります。' },
        { type: 'image_url' as const, image_url: { url: `data:${own.ownImage.mimeType};base64,${own.ownImage.base64}` } },
      ] },
      ...v41 ? splitV41Material(projected, 2) : splitTerraFixedMaterial(projected),
    ],
  }, unresolved);
  /** v41 only: record why the complete material cannot be sent. turn.ts then fails the stage with this reason. */
  function withInputCheck(request: VisualDecisionRequest, missing: readonly string[]): VisualDecisionRequest {
    if (!v41) return request;
    const limits = V41_TRANSPORT_LIMITS;
    const messages = request.messages.reduce((count, message) => count + (typeof message.content === 'string' &&
      message.content.length > limits.messageChars ? Math.ceil(message.content.length / (limits.messageChars - 1)) : 1), 0);
    const bytes = new TextEncoder().encode(JSON.stringify(request.messages)).length;
    const reason = missing.length ? 'unresolved_reference' as const
      : messages + limits.repairMessages > limits.messages || bytes > limits.bodyBytes ? 'input_capacity_exceeded' as const : null;
    return reason ? { ...request, inputFailure: { reason, messages, bytes, unresolved: [...new Set(missing)] } } : request;
  }
  function figure(value: unknown): FigureId { return typeof value === 'string' && figures.includes(value) ? value : fail(); }
  function figureList(value: unknown) { return unique(array(value).map(figure)); }
  function quote(value: unknown, human = false): QuoteId {
    if (typeof value !== 'string' || !offered.includes(JSON.stringify(value))) return fail();
    const found = evidence.quotes[value as QuoteId];
    if (!found || human && found.speaker !== 'human') return fail();
    return value as QuoteId;
  }
  function currentQuote(value: unknown, source?: 'replies'): QuoteId {
    const id = quote(value, true);
    if (evidence.currentHuman.some(q => evidence.quotes[q]?.turn === evidence.quotes[id]?.turn)) return id;
    if (source === 'replies') throw new TypeError(staleReplyQuote);
    return fail();
  }
  /** v41 A: a figure pass with its current quote. An absent or empty pass is none. */
  function readFigurePass(value: unknown): V41FigurePass | null {
    if (value == null) return null;
    const r = row(value), passed = figureList(r.figures);
    if (!passed.length) return r.quoteId == null ? null : fail();
    return { figures: passed, quoteId: currentQuote(r.quoteId) };
  }
  /** v41 A: the figure actually under work, with its current quote. An absent field or figureId=null is none. */
  function readWork(value: unknown): V41Work | null {
    if (value == null) return null;
    const r = row(value);
    if (r.figureId == null) return r.quoteId == null ? null : fail();
    return { figureId: figure(r.figureId), quoteId: currentQuote(r.quoteId) };
  }
  /** v41 A: who leads the current work, with public evidence. Only lead=unknown may come without a quote. */
  function readInitiative(value: unknown): V41Initiative {
    const r = row(value);
    const lead = one(r.lead, ['ai', 'human', 'joint', 'unknown']);
    const quoteIds = unique(array(r.quoteIds).map(q => quote(q)));
    if (lead !== 'unknown' && !quoteIds.length) throw new TypeError(initiativeEvidenceRequired);
    return { lead, quoteIds };
  }
  function empty(summary: VisualSummary, status: 'ok' | 'unavailable'): VisualDecision {
    const recognition: RecognizedPrestage = { status: 'ok', evidence, relations: { status: 'ok', assessed: [], quoteLinks: [] },
      attention: { mode: 'undetermined', figures: [], center: null }, referents: { status: 'recorded', throughTurn: evidence.throughTurn, values: {}, unknown: [] },
      newIssues: [], requests: noRequests, replies: [], judgments: [], reobserve: null, resolutions: [], naming: [],
      namingLedger: prior.naming, parentCoverage: [] };
    const plan: TrialPlan = { root: { kind: 'stay' }, requests: noRequests, issues: [], arrival: null, confirmDirection: false,
      replies: [], naming: [], parentCoverage: [], close: 'continue',
      waitingIssueCount: prior.issues.filter(issue => issueStatus(issue, prior.naming) === 'open').length, revisitOpportunity: false };
    return { targetCorrections: [], recognition: status === 'ok' ? recognition : { status: 'unavailable', evidence },
      selected: { plan, frame: 'visual', branch: status === 'ok' ? 'ordinary' : 'unassessed', inactive: [] }, summary,
      trace: { version, status, inputBudget: budget.report, gaps: [], rejectedNaming: [], references: [],
        ...(v41 ? { evaluation: notEvaluated, selection: notSelected } : { selection: notCalled }) } };
  }
  function unavailable(reason: VisualFailure): VisualDecision {
    const decision = empty({ target: { figures: [], center: null, comparisonFigures: [] }, observations: [],
      assessmentStatus: 'unavailable', omittedEvidence: !!budget.report }, 'unavailable');
    return { ...decision, trace: { ...decision.trace, fallbackReason: reason } };
  }
  function decodeDecision(value: Row, selection: VisualSelectionTrace | V41SelectionTrace, evaluation?: V41EvaluationTrace,
    initiative?: V41Initiative, requested?: RecognizedRequests, handover?: V41Handover): VisualDecision {
    const target = row(value.target);
    const targetFigures = figureList(target.figures), comparisonFigures = figureList(target.comparisonFigures);
    const center = target.center === null ? null : figure(target.center);
    if (center !== null && !targetFigures.includes(center)) fail();
    const observations = array(value.observations).map(item => {
      const o = row(item);
      return { figureId: figure(o.figureId), shapeFacts: array(o.shapeFacts).map(text), uncertain: array(o.uncertain).map(text) };
    });
    const references = array(value.references).map(item => {
      const r = row(item);
      return { quoteId: quote(r.quoteId), role: one(r.role, ['target', 'comparison', 'other']), figures: figureList(r.figures) };
    });
    const replies: ReplyDuty[] = array(value.replies).map(item => {
      const r = row(item); return { quoteId: currentQuote(r.quoteId, 'replies'), kind: one(r.kind, ['answer', 'clarify', 'uncertain']) };
    });
    const acts: SemanticNamingAct[] = array(value.naming).map(item => {
      const a = row(item);
      const name = a.name === null ? null : text(a.name);
      // A clipped-away name cannot be introduced merely by guessing a valid ID.
      if (name !== null && !offered.includes(name)) fail();
      return { kind: one(a.kind, ['propose', 'reconfirm', 'correct', 'rename', 'withdraw', 'accept', 'construal', 'lookup']),
        quoteId: currentQuote(a.quoteId), name, figureId: a.figureId === null ? null : figure(a.figureId),
        handling: one(a.handling, ['keep', 'adopt']),
        ...(a.priorQuoteId != null && { priorQuoteId: quote(a.priorQuoteId) }),
        ...(a.mode != null && { mode: one(a.mode, ['full', 'practical', 'elimination']) }),
        ...(a.correctReferent === true && { correctReferent: true as const }) };
    });
    // The model's explicit old-quote binding establishes continuity; a matching word alone never rebinds a source.
    const pending = new Set(prior.naming.unadoptedHumanProposalQuoteIds);
    for (const act of acts) {
      if (act.kind !== 'propose' || act.priorQuoteId || !act.name || !act.figureId || !targetFigures.includes(act.figureId)) continue;
      const current = evidence.quotes[act.quoteId]!;
      const duplicated = (prior.naming.humanSources ?? []).some(source => {
        const original = evidence.quotes[source.quoteId], span = source.span;
        if (!pending.has(source.quoteId) || !original || !span || original.speaker !== 'human' || original.turn >= current.turn) return false;
        const linked = unique(references.filter(ref => ref.role === 'target' && ref.quoteId === source.quoteId).flatMap(ref => ref.figures));
        if (linked.length !== 1 || linked[0] !== act.figureId) return false;
        const at = original.text.indexOf(act.name!);
        if (at < 0 || at !== original.text.lastIndexOf(act.name!) || !current.text.includes(act.name!)) return false;
        const start = original.start + at, end = start + act.name!.length;
        // Require the old literal to lie inside this occurrence, not another name elsewhere in the old utterance.
        return span.start >= start && span.end <= end && span.start < span.end &&
          original.text.slice(span.start - original.start, span.end - original.start) === span.name;
      });
      if (duplicated) throw new TypeError(duplicatePendingProposal);
    }
    const decodedNaming = decodeSemanticNaming(evidence, prior.naming, figures, acts);
    const invalidNaming = decodedNaming.rejected.find(({ reason }) => namingContractHints.has(reason));
    if (invalidNaming) throw new TypeError(`invalid_v40_visual_decision:naming_${invalidNaming.reason}`);
    const naming: NamingChoice[] = [...decodedNaming.choices];
    for (const figureId of figureList(value.proposeNamesFor)) {
      if (!currentNamingAgreement(prior.naming, figureId) && !naming.some(n => 'figureId' in n && n.figureId === figureId))
        naming.push({ kind: 'may_propose', figureId });
    }
    // v41: the next work is chosen among figures still unnamed after this turn's naming (an acceptance now counts).
    const moveLedger = v41 ? applyNamingChoices(prior.naming, naming, evidence.throughTurn + 1) : prior.naming;
    // A figure the partner passed is not the next work the AI chooses.
    const pass = v41 ? readFigurePass(value.figurePass) : null;
    const work = v41 ? readWork(value.work) : null;
    /** A stated figurePass (even an empty one) decides which figures the partner leaves; only a response without it falls
     *  back to the earlier reading, where a partner-led carry leaves its figure. */
    const passStated = v41 && value.figurePass != null;
    const open = (f: FigureId) => !currentNamingAgreement(moveLedger, f) && !pass?.figures.includes(f);
    const movement = row(value.movement);
    const movementKind = one(movement.kind, ['stay', 'advance', 'revisit', 'human']);
    const choose = one(movement.choose, ['none', 'ai', 'human']);
    if (Number(movement.figureId != null) + Number(movement.issueId != null) + Number(choose !== 'none') > 1 ||
      movement.aspect != null && movement.figureId == null) throw new TypeError(conflictingMovementDestination);
    const mQuote = movement.quoteId == null ? null : currentQuote(movement.quoteId);
    const destination = movement.issueId != null
      ? { kind: 'issue' as const, issueId: text(movement.issueId) }
      : movement.figureId != null ? movement.aspect != null
        ? { kind: 'aspect' as const, figureId: figure(movement.figureId), aspect: one(movement.aspect, ['whole', 'contrast', 'orientation', 'naming']) }
        : { kind: 'figure' as const, figureId: figure(movement.figureId) }
      : choose === 'ai' ? { kind: 'ai_choice' as const, figures: figures.filter(open) }
      : choose === 'human' ? { kind: 'partner_choice' as const } : null;
    if (destination?.kind === 'issue' && !prior.issues.some(i => i.id === destination.issueId)) fail();
    if (movementKind === 'human' && !mQuote || movementKind !== 'stay' && movementKind !== 'human' && !destination) fail();
    if (movementKind === 'human' && destination?.kind === 'figure') {
      const currentTurns = new Set(evidence.currentHuman.map(id => evidence.quotes[id]!.turn));
      const currentTargets = unique(references.filter(ref => ref.role === 'target' &&
        currentTurns.has(evidence.quotes[ref.quoteId]!.turn)).flatMap(ref => ref.figures));
      // Three model declarations must agree; keep true multi-target comparisons and never rewrite the focus here.
      if (currentTargets.length === 1 && currentTargets[0] === destination.figureId && center !== destination.figureId)
        throw new TypeError(conflictingHumanTarget);
    }
    let root: PlanRoot = movementKind === 'stay' ? { kind: 'stay' }
      : movementKind === 'human' ? { kind: 'human', destination,
        origin: { kind: 'human', requestId: `${mQuote}:move`, evidence: [mQuote!] } }
      : { kind: movementKind, destination: destination! };
    // C's choice of where to go never erases the partner's recognized request (v41 passes A's requests through).
    const requests: RecognizedRequests = requested ?? (movementKind === 'human' ? {
      direction: { kind: 'advance', quoteId: mQuote!, initiator: 'human', requestedWork: destination
        ? destination.kind === 'ai_choice' ? { kind: 'delegate_to_ai' } : destination.kind === 'partner_choice'
          ? { kind: 'human_selects_next' } : { kind: 'specified', destination }
        : { kind: 'unspecified' } }, affectedScope: [], holds: [],
    } : noRequests);
    const newIssues: RecognizedNewIssue[] = [], subjects: TrialPlan['issues'][number][] = [];
    const targetCorrections: VisualDecision['targetCorrections'][number][] = [];
    const judgments: ProgressJudgment[] = [], links: IssueEvidenceLink[] = [], resolutions: RecognizedPrestage['resolutions'][number][] = [];
    const gapTrace: VisualDecision['trace']['gaps'][number][] = [];
    const localIssues = [...evidence.localIssues];
    const seen = new Set<string>();
    for (const item of array(value.gaps)) {
      const g = row(item), trigger = currentQuote(g.quoteId);
      const existingId = g.existingIssueId === null ? null : text(g.existingIssueId);
      const existing = existingId === null ? null : prior.issues.find(i => i.id === existingId);
      if (existingId !== null && (!existing || !offered.includes(JSON.stringify(existingId)))) fail();
      const kind = v41 && g.gap === 'undetermined' ? 'undetermined' : one(g.gap, ['explicit', 'suspected']);
      const gap = kind === 'undetermined' ? 'suspected' : kind;
      const gapLabel = kind === 'suspected' ? 'mismatch' : kind;
      const aspect: IssueAspect = one(g.aspect, ['whole', 'contrast', 'orientation', 'naming', 'other']);
      const ids = figureList(g.figures);
      const sources = unique([trigger, ...array(g.evidence).map(q => quote(q))]);
      if (existing && (existing.figures.length !== ids.length || existing.figures.some(f => !ids.includes(f)))) {
        const previousSource = sources.some(q => existing.evidence.includes(q) && evidence.quotes[q]!.turn < evidence.quotes[trigger]!.turn);
        if (!ids.length || existing.figures.length && (g.correctReferent !== true || !previousSource)) fail();
        targetCorrections.push({ issueId: existing.id, figures: ids, evidence: sources });
      }
      const ownView = text(g.ownView), partnerView = text(g.partnerView), discrepancy = text(g.discrepancy);
      if (![ownView, partnerView, discrepancy].every(s => s.trim())) fail();
      // v41: an existing issue keeps its saved point (the model sends null); a new issue must state its own point.
      // This only checks the field. It cannot tell whether an existing ID is being used for a different question.
      let newPoint: string | null = null;
      if (v41 && existing && g.point !== null) throw new TypeError(existingPointOverwrite);
      if (v41 && !existing && (newPoint = normalizeIssuePoint(g.point)) === null) throw new TypeError(newIssuePointRequired);
      const point = existing?.point ?? newPoint ?? discrepancy;
      const localId: LocalIssueId = `local_${localIssues.length + 1}`;
      const ref = existing ? { kind: 'existing' as const, id: existing.id } : { kind: 'local' as const, id: localId };
      const id = issuePlanId(ref, evidence.throughTurn);
      if (seen.has(id)) fail();
      seen.add(id);
      const subject: PlanSubject = { id, ref, figures: ids, point, evidence: sources,
        gap: { origin: gap, quoteId: trigger, aspect, gapLabel },
        ...(!ids.length && { targetUncertain: true }) };
      if (!existing) {
        localIssues.push({ id: localId, quoteId: trigger, candidateKey: null });
        newIssues.push({ id: localId, gap, gapLabel, aspect,
          quoteId: trigger, evidence: sources, figures: ids.length ? ids : null, ...(v41 && { point }) });
      }
      const actionKind = one(g.action, v41 ? ['repair_now', 'gather', 'hold', 'carry', 'practical', 'in_progress', 'resolve']
        : ['repair_now', 'hold', 'carry', 'practical', 'in_progress', 'resolve']);
      const human = one(g.origin, ['ai', 'human']) === 'human';
      const originQuote = human ? currentQuote(g.originQuoteId) : null;
      const origin = human ? { kind: 'human' as const, requestId: `${originQuote}:${actionKind}`, evidence: [originQuote!] }
        : { kind: 'ai' as const };
      let action: IssueAction = { kind: 'in_progress' };
      if (actionKind === 'resolve') {
        if (!existing || sources.length < 2) fail();
        action = { kind: 'resolve', evidence: sources as [QuoteId, ...QuoteId[]] };
        resolutions.push({ issueId: id, resolution: { turn: evidence.throughTurn, evidence: sources as [QuoteId, ...QuoteId[]] } });
      } else if (actionKind === 'hold' || actionKind === 'carry') {
        if (!v41 && actionKind === 'hold' && !human && existing && aiHoldUsed(existing)) action = { kind: 'repair_now' };
        // A partner can explicitly leave an issue without saying who chooses the next work (#31541).
        else if (actionKind === 'carry' && !destination && !(v41 && human && movementKind === 'human')) fail();
        else if (actionKind === 'hold') action = origin.kind === 'human' ? { kind: 'hold', origin }
          // v41: a refused AI hold gathers information on the undetermined issue (P3 is offered only there), never P1.
          : { kind: 'hold', origin: { kind: 'ai' }, ifRefused: v41 ? 'gather' : 'repair_now' };
        else action = origin.kind === 'human' ? { kind: 'carry', origin }
          // v41: a refused AI carry repairs a current gap and gathers information on a currently undetermined issue.
          : { kind: 'carry', origin: { kind: 'ai' }, ifRefused: v41 && kind === 'undetermined' ? 'gather' : 'repair_now' };
      } else action = actionKind === 'practical' ? { kind: 'practical', origin } : { kind: actionKind };
      subjects.push({ subject, action });
      if (existing) links.push({ issue: ref, quoteId: trigger, relation: actionKind === 'resolve' ? 'possible_resolution' : 'continues' });
      if (!v41) judgments.push({ issueId: id, actual: one(g.actual, ['shared', 'own_only', 'no_gain', 'unknown']),
        continueHere: one(g.continueHere, ['partner_detail', 'new_angle', 'both', 'low', 'unknown']),
        benefitElsewhere: one(g.benefitElsewhere, ['yes', 'no', 'unknown']) });
      gapTrace.push({ issueId: id, quoteId: trigger, ...(v41 && { point }), ownView, partnerView, discrepancy, ...(v41 && { gap: kind }) });
    }
    if (root.kind === 'advance' && !subjects.some(s => s.action.kind === 'carry')) root = { kind: 'stay' };
    const carries = subjects.filter(s => s.action.kind === 'carry');
    // The carries that leave their whole figure: an AI carry (P4), and a partner-led carry unless A stated the figure pass.
    const leaving = carries.filter(s => !passStated || s.action.kind === 'carry' && s.action.origin.kind === 'ai');
    if (carries.length && destination) {
      if (root.kind === 'stay') fail();
      const next = destination;
      if (next.kind === 'ai_choice') {
        const remaining = next.figures.filter(f => leaving.every(s => !s.subject.figures.includes(f)));
        if (!remaining.length) fail();
        root = { ...root, destination: { kind: 'ai_choice', figures: remaining } };
      } else if (carries.some(({ subject }) => next.kind === 'figure' ? subject.figures.includes(next.figureId)
        : next.kind === 'issue' ? subject.id === next.issueId
        : next.kind === 'aspect' ? subject.figures.includes(next.figureId) && subject.gap?.aspect === next.aspect : false)) fail();
    }
    const priorDestination = destination?.kind === 'issue' ? prior.issues.find(i => i.id === destination.issueId) : null;
    // v41: this turn's correction of the destination issue's figures takes precedence; memory keeps the earlier recognition.
    const corrected = v41 && priorDestination ? targetCorrections.find(c => c.issueId === priorDestination.id) : undefined;
    const destinationSubject = priorDestination && corrected ? { ...priorDestination, figures: corrected.figures } : priorDestination;
    // Whether the conversation moved away and needs to return is a semantic judgment.
    // An unavailable or closed issue cannot be the target of that return.
    const invalidReturn = root.kind === 'revisit' && (!destinationSubject ||
      issueStatus(destinationSubject, prior.naming) !== 'open' || resolutions.some(r => r.issueId === destinationSubject.id) ||
      !offered.includes(JSON.stringify(destinationSubject.id)));
    if (invalidReturn && !carries.length) root = { kind: 'stay' };
    const newFigure = destination?.kind === 'figure' || destination?.kind === 'aspect' &&
      carries.every(s => !s.subject.figures.includes(destination.figureId));
    if ((root.kind === 'advance' && newFigure) || (invalidReturn && carries.length)) {
      const candidates = figures.filter(f => open(f) && leaving.every(s => !s.subject.figures.includes(f)));
      if (candidates.length) root = { kind: 'advance', destination: { kind: 'ai_choice', figures: candidates } };
    }
    const allFocus = unique([...targetFigures, ...comparisonFigures]);
    const attention: RecognizedPrestage['attention'] = allFocus.length > 1
      ? { mode: 'compare', figures: allFocus as [FigureId, FigureId, ...FigureId[]], center }
      : targetFigures.length === 1 ? { mode: 'single', figures: [targetFigures[0]], center: targetFigures[0] }
      : { mode: 'undetermined', figures: [], center: null };
    const nextEvidence: EvidenceTable = { ...evidence, localIssues, links };
    const referenceValues: Record<string, FigureId[]> = {};
    for (const reference of references.filter(r => r.role === 'target')) {
      const id = `m_${reference.quoteId.slice(2)}`;
      referenceValues[id] = unique([...(referenceValues[id] ?? []), ...reference.figures]);
    }
    const namingLedger = applyNamingChoices(prior.naming, naming, evidence.throughTurn + 1);
    const parentCoverage: RecognizedPrestage['parentCoverage'][number][] = [];
    const assessed = new Set<string>();
    for (const item of Array.isArray(value.parentCoverage) ? value.parentCoverage : []) {
      const issue = prior.issues.find(i => i.id === item?.issueId);
      if (!issue || issue.resolution || assessed.has(issue.id) || !offered.includes(JSON.stringify(issue.id)) ||
          resolutions.some(r => r.issueId === issue.id) || targetCorrections.some(c => c.issueId === issue.id) ||
          (item.decision !== 'covered' && item.decision !== 'keep_open')) continue;
      assessed.add(issue.id);
      // Bind a provisional adoption to the actual published agreement in applyRelatedNaming.
      const index = naming.findIndex(c => c.kind === 'adopt_human_proposal' && c.source?.figureId &&
        issue.figures.includes(c.source.figureId));
      const adoption = naming[index];
      if (adoption?.kind === 'adopt_human_proposal' && adoption.source?.figureId && item.decision === 'covered') {
        naming[index] = { ...adoption, coverIfAdopted: [...adoption.coverIfAdopted ?? [],
          { issueId: issue.id, figureId: adoption.source.figureId }] };
        continue;
      }
      const parents = buildParentCoverageBasis(namingLedger, issue.figures);
      if (parents) parentCoverage.push({ issueId: issue.id, coverage: {
        turn: evidence.throughTurn, parents, decision: item.decision } });
    }
    const recognition: RecognizedPrestage = { status: 'ok', evidence: nextEvidence,
      relations: { status: 'ok', assessed: links.map(({ issue, quoteId }) => ({ issue, quoteId })), quoteLinks: links },
      attention, referents: { status: 'recorded', throughTurn: evidence.throughTurn, unknown: [], values: referenceValues },
      newIssues, requests, replies, judgments, reobserve: null,
      resolutions, naming, namingLedger, parentCoverage };
    const plan: TrialPlan = { root, requests, ...(handover && { handover }), issues: subjects, arrival: root.kind !== 'stay' && destination ? { kind: 'work' } : null,
      ...(root.kind !== 'stay' && root.destination?.kind === 'issue' && destinationSubject && { destinationSubject: { ...destinationSubject, ref: { kind: 'existing', id: destinationSubject.id } } }),
      confirmDirection: false, replies, naming, parentCoverage, close: one(value.close, ['continue', 'consult', 'acknowledge_human']),
      waitingIssueCount: prior.issues.filter(issue => issueStatus(issue, prior.naming) === 'open').length,
      revisitOpportunity: root.kind === 'revisit' };
    return { targetCorrections, recognition, selected: { plan, frame: 'visual', branch: subjects.length ? 'gap' : 'ordinary', inactive: [] },
      summary: { target: { figures: targetFigures, center, comparisonFigures }, observations, assessmentStatus: 'ok', omittedEvidence: !!budget.report },
      trace: { version, status: 'ok', inputBudget: budget.report, gaps: gapTrace,
        rejectedNaming: decodedNaming.rejected, references, ...(initiative && { initiative }), ...(handover && { handover }),
        ...(pass && { figurePass: pass }), ...(work && { work }),
        ...(evaluation && { evaluation }), selection } };
  }
  function textRequest(recognized: Row, targets: Row, evaluations?: readonly V41Evaluation[]): VisualDecisionRequest {
    const { task, currentHuman, latestAi, publicTurns, issues, naming, evidence } = downstream;
    const content = { task, currentHuman, latestAi, publicTurns, issues, naming: { agreements: naming?.agreements }, evidence, recognized };
    const stage = !v41 ? { version: V40_DECISION_VERSION, stage: 'selection' } as const
      : evaluations ? { version: V41_SELECTION_VERSION, stage: 'selection' } as const
        : { version: V41_EVALUATION_VERSION, stage: 'evaluation' } as const;
    const instructions = !v41 ? V40_SELECTION_INSTRUCTIONS : evaluations ? V41_SELECTION_INSTRUCTIONS : V41_EVALUATION_INSTRUCTIONS;
    if (v41) {
      const missing: string[] = [];
      const material = resolveQuotes({ ...content, ...targets, ...(evaluations && { evaluations }) }, missing);
      return withInputCheck({ ...stage, format: 'prompt_json_v1', inputBudget: null,
        messages: [{ role: 'system', content: instructions }, ...splitV41Material(material, 1)] }, missing);
    }
    const result = fitStructuredInput({ ...content, ...targets }, {
      maxChars: input.maxChars ?? 36_000,
      focusText: JSON.stringify({ recognized, ...targets }),
      preserveKeys: ['naming', 'recognized', ...Object.keys(targets)],
    });
    return { ...stage, format: 'prompt_json_v1', inputBudget: result.report,
      messages: [{ role: 'system', content: instructions }, ...splitTerraFixedMaterial(JSON.parse(result.state))] };
  }

  function decode(raw: string): PreparedVisualSelection {
    const value = parseResponse(raw);
    const movement = fields(row(value.movement), VISUAL_DECISION_SHAPE.movement);
    one(movement.kind, ['stay', 'human']);
    const gaps = array(value.gaps).map(item => recognitionGap(item, v41));
    const neutral = gaps.map(neutralGap);
    const initiative = v41 ? readInitiative(value.initiative) : undefined;
    const first = decodeDecision({ ...value, movement, gaps: neutral }, v41 ? notSelected : notCalled, v41 ? notEvaluated : undefined,
      initiative);
    const { recognition } = first;
    if (recognition.status !== 'ok') return fail();
    const recognizedRequests = recognition.requests;
    const { issues } = first.selected.plan;
    const decide = issues.filter(i => i.action.kind === 'in_progress').map(i => i.subject.id);
    const parentCoverage = recognition.parentCoverage.map(({ issueId, coverage }) => ({ issueId, decision: coverage.decision }));
    for (const choice of recognition.naming) {
      if (choice.kind === 'adopt_human_proposal') for (const { issueId } of choice.coverIfAdopted ?? [])
        parentCoverage.push({ issueId, decision: 'covered' });
    }
    const touched = new Set([...issues.map(i => i.subject.id), ...parentCoverage.map(c => c.issueId)]);
    const revisitCandidates = (downstream.issues ?? []).filter(i => i.status === 'open' && !touched.has(i.id)).map(i => i.id);

    // Same boundary as v39. Only an unspecified or delegated human move can give way to a revisit.
    const latestAiTurn = evidence.latestAi ? evidence.quotes[evidence.latestAi]?.turn ?? 0 : 0;
    const settledNow = recognition.resolutions.length > 0 || recognition.parentCoverage.length > 0 ||
      recognition.naming.some(choice => choice.kind === 'agree');
    const settledJustBefore = latestAiTurn > 0 && (prior.naming.agreements.some(a => a.turn === latestAiTurn) ||
      prior.issues.some(i => i.resolution?.turn === latestAiTurn));
    const { direction } = recognition.requests;
    const requestedNext = direction.kind === 'advance' &&
      (direction.requestedWork.kind === 'delegate_to_ai' || direction.requestedWork.kind === 'unspecified');
    // v41: a partner who hands the next step to the AI makes the next work and reply AI-led. A's initiative, movement and
    // partner-led carries stay as recognized; the handover is recorded apart from them. Only the issues A recognized as
    // partner-led carries are left by the partner's request; handing over the lead alone does not drop the others.
    const { root } = first.selected.plan;
    const next = root.kind === 'human' ? root.destination : null;
    // The destination's figures, with this turn's correction of a destination issue (plan.destinationSubject).
    const destinationFigures = !next ? [] : next.kind === 'figure' || next.kind === 'aspect' ? [next.figureId]
      : next.kind === 'issue' ? first.selected.plan.destinationSubject?.figures ?? [] : [];
    const figurePass = first.trace.figurePass;
    // A figure pass belongs to the partner's move, never includes the destination, and leaves a next figure to choose.
    if (figurePass && (root.kind !== 'human' || figurePass.figures.some(f => destinationFigures.includes(f)) ||
        next?.kind === 'ai_choice' && !next.figures.length)) fail();
    const handover: V41Handover | undefined = v41 && direction.kind === 'advance' &&
      direction.requestedWork.kind === 'delegate_to_ai' ? { requestedBy: 'human', quoteId: direction.quoteId, leadAfter: 'ai',
        destinationChooser: 'ai', moveRequest: { by: 'human', quoteId: direction.quoteId,
          leave: issues.filter(i => i.action.kind === 'carry' && i.action.origin.kind === 'human').map(i => i.subject.id),
          ...(figurePass && { figures: figurePass.figures }) } }
      : undefined;
    /** The partner explicitly left part of the current work (A's partner-led carries or figure pass): that move is kept. */
    const explicitLeave = !!handover && (handover.moveRequest.leave.length > 0 || !!handover.moveRequest.figures?.length);
    // v41 (researcher #31613): naming a figure together is the work above its sub-issues (neck, body, ...). A partner who
    // passes the figure under work and moves to another figure leaves every undecided sub-issue of that figure for now,
    // without leaving each one. They are held: neither resolved nor an AI P4, so the condition never reaches them. The
    // passed figures are A's figure pass, minus the destination. A stated pass, even an empty one, decides alone. Only a
    // response without figurePass falls back to the earlier reading: the figure under work before this turn (the previous
    // center or destination, never a figure only compared with it) when the partner named a destination elsewhere, and
    // the figures of A's partner-led carries. A handover alone, or leaving one sub-issue of the same figure, passes no figure.
    const previousWork = [input.previousAttention?.center ?? null, input.previousDestination ?? null].filter(f => f !== null);
    const passed = !v41 || root.kind !== 'human' ? [] : unique([...figurePass?.figures ?? [],
      ...value.figurePass != null ? [] : [...destinationFigures.length ? previousWork : [],
        ...issues.filter(i => i.action.kind === 'carry' && i.action.origin.kind === 'human').flatMap(i => i.subject.figures)]])
      .filter(f => !destinationFigures.includes(f));
    const onPassed = (figureIds: readonly FigureId[]) => figureIds.some(f => passed.includes(f)) &&
      !figureIds.some(f => destinationFigures.includes(f));
    const passHeld = decide.filter(id => onPassed(issues.find(i => i.subject.id === id)!.subject.figures));
    const STAY = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
    // Under a handover, a failed or skipped B/C does not move the AI off AI-led issues it has not decided; the handover
    // and the partner's request stay recorded. An explicit leave keeps the partner's move.
    const fallback = handover ? decodeDecision({ ...value, movement: !explicitLeave && decide.length ? STAY : movement,
      gaps: neutral }, notSelected, notEvaluated, initiative, recognizedRequests, handover) : first;
    // v41: the program builds the strategy candidates from A's states, the definitions and what can be carried out.
    // The condition never reaches this point; both conditions get the same candidates.
    // Figures still without an agreed name after this turn's naming (an acceptance now counts).
    const unnamed = figures.filter(f => !currentNamingAgreement(recognition.namingLedger, f));
    const currentTarget = first.summary.target.figures;
    // A's work recognition (#31653), not the referred target: a move proposal, its refusal or a comparison is no work.
    const nowWorked = first.trace.work?.figureId ?? null;
    /**
     * Another piece of work came between the issue's last handling and now (researcher decisions #31649, #31653): judged
     * only from the history of the figure actually under joint naming work, from A's work recognition. Ordinary
     * questions and answers on another figure count, turns without a target in between do not erase it, and comparison
     * mentions or move proposals alone are not work. Sub-issue strategies and naming records are not used. Only a saved
     * state without the history (even an empty one) falls back to the previous turn's center.
     */
    function leftForOtherWork(issue: TrialIssue): boolean {
      const last = Math.max(issue.latestRecognition?.turn ?? 0, ...issue.attempts.map(a => a.turn));
      const previous = input.previousAttention?.center ?? null;
      const worked = input.workHistory ?? (previous === null ? [] : [{ turn: latestAiTurn, figureId: previous }]);
      return worked.some(({ turn, figureId }) => turn > last && !issue.figures.includes(figureId)) ||
        nowWorked !== null && !issue.figures.includes(nowWorked);
    }
    /**
     * An AI-led P2 target: on an unnamed figure, latest A recognition a gap (explicit/suspected) still open, left while
     * other work came between, and not an issue of this turn. Named-only, resolved, covered, undetermined-only, unrecorded
     * and target-unknown issues are excluded.
     */
    const eligibleRevisit = !v41 ? revisitCandidates : prior.issues.filter(issue => {
      const seen = issue.latestRecognition;
      return !touched.has(issue.id) && issueStatus(issue, recognition.namingLedger) === 'open' && issue.resolution === null &&
        !!seen && seen.status === 'open' && (seen.gap === 'explicit' || seen.gap === 'suspected') &&
        issue.figures.length > 0 && issue.figures.some(f => unnamed.includes(f)) && leftForOtherWork(issue) &&
        !onPassed(issue.figures);
    }).map(issue => issue.id);
    // v41: at a settled boundary, a partner already working on an unnamed figure is not cut off. A standalone P2 there
    // may only return to an issue on that figure.
    // The partner's current work is A's work recognition (#31665/#31666), not the referred target with its comparisons.
    const partnerOn = v41 && nowWorked !== null && unnamed.includes(nowWorked) ? [nowWorked] : [];
    const boundaryRevisit = eligibleRevisit.filter(id => !partnerOn.length ||
      prior.issues.some(i => i.id === id && i.figures.some(f => partnerOn.includes(f))));
    // After a handover the partner-led rows are already settled by the partner; the AI still chooses where to go.
    const settled = issues.every(i => i.action.kind === 'resolve' ||
      !!handover && 'origin' in i.action && i.action.origin.kind === 'human');
    const canRevisit = settled && (requestedNext ? eligibleRevisit.length > 0
      : movement.kind === 'stay' && (settledNow || settledJustBefore) && boundaryRevisit.length > 0);
    const revisitTargets = canRevisit && !requestedNext ? boundaryRevisit : eligibleRevisit;
    const reasons: VisualSelectionTrace['reasons'] = decide.length ? ['gap'] : canRevisit ? ['revisit'] : [];
    const recognized = {
      target: first.summary.target, observations: first.summary.observations, replies: recognition.replies,
      naming: array(value.naming).flatMap((item, index) => first.trace.rejectedNaming.some(r => r.index === index)
        ? [] : [fields(row(item), VISUAL_DECISION_SHAPE.naming[0])]),
      proposeNamesFor: value.proposeNamesFor, parentCoverage, movement, close: value.close,
      // v41: B/C see the same normalized point that is saved (an existing issue's saved point replaces A's null).
      gaps: gaps.map((gap, index) => ({ ...gap, id: issues[index].subject.id, ...(v41 && { point: issues[index].subject.point }) })),
    };
    const scope = { reasons, decide, revisitCandidates: revisitTargets.length };
    const gapOf = (id: string): V41GapKind => first.trace.gaps.find(g => g.issueId === id)?.gap ?? fail();
    const subjectOf = (id: string) => issues.find(i => i.subject.id === id)?.subject ?? fail();
    // The AI can choose where to go: no partner move, or the partner handed the choice of the next work to the AI.
    const aiChooses = movement.kind === 'stay' ||
      direction.kind === 'advance' && direction.requestedWork.kind === 'delegate_to_ai';
    /** The unnamed figures a P4 of this issue can go to with choose=ai (the decoder's remaining figures for that carry). */
    const newFigureOf = (id: string) => unnamed.filter(f => !subjectOf(id).figures.includes(f) && !figurePass?.figures.includes(f));
    const advanceFrom = (id: string) => newFigureOf(id).length > 0;
    /**
     * P4 to an independent sub-problem of the same figure (researcher #31653: the figure and its sub-problems are the same
     * unit for P4): the existing aspect destination, on the carried issue's own unnamed figure and another aspect than its
     * own. A handover alone also leaves this choice to the AI (#31541).
     */
    const ASPECTS: readonly V41Aspect[] = ['whole', 'contrast', 'orientation', 'naming'];
    const aspectsFrom = (id: string): V41Candidates['movement']['aspects'] & {} => {
      const { figures: [figureId, ...others], gap } = subjectOf(id);
      return !aiChooses || explicitLeave || !figureId || others.length || !unnamed.includes(figureId) || figurePass?.figures.includes(figureId) ? []
        : [{ issueId: id, figureId, aspects: ASPECTS.filter(a => a !== gap?.aspect) }];
    };
    /**
     * P4 is possible for an issue raised before this turn (no unfounded leave right after its first appearance) with
     * somewhere to go: another unnamed figure, an eligible P2 target or another aspect of its figure. A past P1 is one sign
     * among others for C, not a condition (researcher #31653); C judges it with the public dialogue and B's evaluation.
     */
    const carryPossible = (id: string) => {
      const existing = prior.issues.find(i => i.id === id);
      return v41 && aiChooses && !!existing && (advanceFrom(id) || eligibleRevisit.length > 0 || aspectsFrom(id).length > 0);
    };
    const carryIds = decide.filter(carryPossible);
    // P4 with an AI-chosen destination, or a partner handing over the next step: B evaluates the P2 targets in the same
    // call (no exchange → not_applicable). C is offered a revisit only to targets B evaluated.
    const revisitEvaluated = canRevisit || v41 && eligibleRevisit.length > 0 && (carryIds.length > 0 || requestedNext);
    const evaluate = canRevisit ? revisitTargets : [...decide, ...revisitEvaluated ? eligibleRevisit : []];
    /** P5's sharing condition follows A's naming grounds (agreed name, adoption this turn, proposeNamesFor). */
    const shared = (id: string) => subjectOf(id).figures.length > 0 && subjectOf(id).figures.every(f => currentNamingAgreement(recognition.namingLedger, f) ||
      recognition.naming.some(c => c.kind === 'may_propose' && c.figureId === f ||
        c.kind === 'adopt_human_proposal' && c.source?.figureId === f));
    function candidatesFor(evaluations: readonly V41Evaluation[]): V41Candidates {
      const handling = decide.map(id => {
        const gap = gapOf(id);
        const carry = carryIds.includes(id);
        const practical = evaluations.find(e => e.id === id)?.namingImpact === 'can_proceed' && shared(id);
        const previous = prior.issues.find(i => i.id === id), attempt = previous && lastAiAttempt(previous);
        // The last effective AI handling of this issue; neutral turns (a failed B or C) do not reset it.
        const previousAiHold = attempt?.kind === 'hold';
        // A repeated P3 needs actual progress since the last hold and a partner not judged low or unknown to continue
        // (spec 06). These are necessary conditions only; C still judges the strong sign in the public dialogue.
        const row = evaluations.find(e => e.id === id);
        const hold = !previousAiHold || (row?.progress === 'advanced' || row?.progress === 'partial') &&
          (row?.partnerContinuation === 'high' || row?.partnerContinuation === 'medium');
        const normal: V41HandlingAction[] = gap === 'undetermined'
          ? [...hold ? ['hold' as const] : [], 'gather', ...carry ? ['carry' as const] : []]
          : ['repair_now', ...carry ? ['carry' as const] : [], ...practical ? ['practical' as const] : []];
        // The partner's explicit leave keeps the move. An issue outside it stays AI-led with its normal candidates, minus
        // those that contradict the kept move in either condition (waiting now, or an AI carry that waits once refused).
        const actions = passHeld.includes(id) ? [] : explicitLeave ? normal.filter(a => a === 'practical') : normal;
        return { id, gap, actions, previousAiHold };
      });
      const offerRevisit = revisitEvaluated;
      // The advance destinations, per issue that may be carried: another unnamed figure, or another aspect of its figure.
      // After a handover only the new figure uses stay. An independent aspect still uses advance.
      // Only rows C can still carry (held and practical-only rows are not sources).
      const carriable = handling.filter(h => h.actions.includes('carry')).map(h => h.id);
      const newFigure = carriable.filter(advanceFrom).map(issueId => ({ issueId, figureIds: newFigureOf(issueId) }));
      const aspects = carriable.flatMap(aspectsFrom);
      const kinds: V41Candidates['movement']['kinds'] = ['stay',
        ...aspects.length || movement.kind === 'stay' && newFigure.length ? ['advance' as const] : [],
        ...(movement.kind === 'stay' || requestedNext) && offerRevisit ? ['revisit' as const] : []];
      return { handling, movement: { kinds, revisit: kinds.includes('revisit') ? revisitTargets : [],
        ...(newFigure.length && { newFigure }), ...(aspects.length && { aspects }) } };
    }
    /** C's answer must stay inside the candidates and must not start contradictory work; nothing is rewritten here. */
    function checkSelection(candidates: V41Candidates, handling: readonly { id: string; action: string }[], move: Row) {
      const kind = move.kind as 'stay' | 'advance' | 'revisit';
      const offered = new Map(candidates.handling.map(c => [c.id, c.actions as readonly string[]]));
      // An advance goes where a row C actually carries can go, whatever the order of the rows: another unnamed figure
      // (choose=ai) offered for that row, or an aspect offered for that row that no carried row on the figure is about.
      const carried = handling.filter(h => h.action === 'carry').map(h => h.id);
      const noTarget = move.issueId == null && move.figureId == null && move.aspect == null;
      const newFigureShape = !handover && noTarget && move.choose === 'ai';
      const aspectShape = move.figureId != null && move.aspect != null && move.issueId == null && move.choose === 'none';
      // A delegated stay may name the AI as the chooser only when proceeding to the delegated work.
      const handoverWaits = !!handover && handling.some(h => WAITS_FOR_PARTNER.has(h.action));
      const shape = kind === 'stay' ? noTarget && (move.choose === 'none' ||
        !!handover && !handoverWaits && move.choose === 'ai' && next?.kind === 'ai_choice' && next.figures.length > 0)
        : kind === 'advance' ? newFigureShape || aspectShape
        : move.figureId == null && move.aspect == null && move.choose === 'none';
      if (handling.some(h => !offered.get(h.id)?.includes(h.action)) || !candidates.movement.kinds.includes(kind) || !shape ||
          kind === 'revisit' && !candidates.movement.revisit.includes(move.issueId as string)) throw new TypeError(selectionOutsideCandidates);
      const carries = carried.length > 0;
      if (kind === 'advance' && !carries || kind === 'revisit' && !carries && !canRevisit && !requestedNext ||
          carries && kind === 'stay' && movement.kind === 'stay') throw new TypeError(selectionMoveWithoutCarry);
      // choose=ai: every carried issue leaves its figures, so a figure common to all the carried rows must remain.
      const rowsOf = carried.map(id => candidates.movement.newFigure?.find(r => r.issueId === id)?.figureIds ?? []);
      const remains = rowsOf.length > 0 && rowsOf[0].some(f => rowsOf.every(r => r.includes(f)));
      if (kind === 'advance' && newFigureShape && rowsOf.some(r => r.length) && !remains) throw new TypeError(selectionNoRemainingFigure);
      // After a handover, stay with a carry goes on to the delegated new figure: the same figures must remain.
      if (kind === 'stay' && carried.length && movement.kind !== 'stay' && !remains) throw new TypeError(selectionNoRemainingFigure);
      const reachable = newFigureShape ? remains
        : !!candidates.movement.aspects?.some(e => carried.includes(e.issueId) && e.figureId === move.figureId &&
          e.aspects.includes(move.aspect as V41Aspect)) &&
          !carried.some(id => subjectOf(id).figures.includes(move.figureId as FigureId) && subjectOf(id).gap?.aspect === move.aspect);
      if (kind === 'advance' && !reachable) throw new TypeError(selectionOutsideCandidates);
      const chosen = new Map(handling.map(h => [h.id, h.action]));
      const actions = issues.map(i => chosen.get(i.subject.id) ?? i.action.kind);
      // After a handover the move to the next work is AI-led too: carrying an issue there while the AI waits on another is
      // contradictory work in one turn. A partner-led hold is the partner's own request and does not count here.
      const waits = handover ? handoverWaits : actions.some(a => WAITS_FOR_PARTNER.has(a));
      if ((kind === 'advance' || kind === 'revisit' || handover && carries) && waits) throw new TypeError(selectionConflict);
    }

    function prepareSelection(evaluation?: V41EvaluationTrace): PreparedVisualSelection {
      const built = v41 && evaluation?.status === 'ok' ? candidatesFor(evaluation.evaluations) : null;
      // A sub-issue of a figure the partner passed, and an issue with no candidate consistent with a kept partner move, is
      // held: it stays neutral, is recorded as held (not a model failure), and C is not asked about it.
      const held = built ? built.handling.filter(h => !h.actions.length).map(h => h.id) : [];
      const candidates = built && { ...built, handling: built.handling.filter(h => h.actions.length) };
      const chosen = decide.filter(id => !held.includes(id));
      const needed = !candidates || chosen.length > 0 || candidates.movement.kinds.length > 1;
      const request = reasons.length && needed && (!v41 || evaluation?.status === 'ok')
        ? textRequest(recognized, candidates
          ? { evaluate, decide: chosen, revisitCandidates: revisitTargets, candidates, initiative, ...(handover && { handover }) }
          : { decide, revisitCandidates }, evaluation?.evaluations) : null;
      // decide records the issues C actually answers; held issues are recorded apart in held.
      const trace = { ...(v41 ? notSelected : notCalled), ...scope, decide: chosen, ...(candidates && { candidates }),
        ...(held.length && { held }), inputBudget: request?.inputBudget ?? null };
      const decision = { ...fallback, trace: { ...fallback.trace, ...(evaluation && { evaluation }), selection: trace } };

      function decodeSelection(raw: string): VisualDecision {
        if (v41 && evaluation?.status !== 'ok') fail();
        const response = parseResponse(raw);
        const selected = fields(row(response.movement), VISUAL_SELECTION_SHAPE.movement);
        const kind = one(selected.kind, ['stay', 'advance', 'revisit']);
        one(selected.choose, ['none', 'ai', 'human']);
        const useSelected = movement.kind === 'stay' || requestedNext && kind === 'revisit' || !!handover && kind === 'advance';
        const result = { ...scope, decide: chosen, status: 'ok' as const, inputBudget: trace.inputBudget, movement: kind };
        const selection: V41SelectionTrace | VisualSelectionTrace = v41
          ? { ...notSelected, ...result, ...(candidates && { candidates }), ...(held.length && { held }),
            handling: readRows(response.handling, chosen, (h, id) => {
            const offered = candidates?.handling.find(c => c.id === id);
            return { id, action: one(h.action, ['repair_now', 'gather', 'hold', 'carry', 'practical']),
              previousAiHold: offered?.previousAiHold ?? false };
          }) }
          : { ...notCalled, ...result, handling: readHandling(response.handling, decide) };
        if (candidates) checkSelection(candidates, selection.handling, selected);
        const byId = new Map(selection.handling.map(h => [h.id, h] as const));
        const merged = neutral.map((gap, index) => {
          const h = byId.get(issues[index].subject.id);
          if (!h) return gap;
          return { ...gap, action: h.action, ...('actual' in h && { actual: h.actual, continueHere: h.continueHere,
            benefitElsewhere: h.benefitElsewhere }) };
        });
        // After a handover the AI leads: choosing to wait on a current issue keeps the AI on the current work this turn.
        // The handover and the partner's request stay recorded.
        const continueHere = !!handover && kind === 'stay' && selection.handling.some(h => WAITS_FOR_PARTNER.has(h.action));
        const next = continueHere ? STAY : useSelected ? selected : movement;
        return decodeDecision({ ...value, movement: next, gaps: merged }, selection, evaluation, initiative,
          v41 ? recognizedRequests : undefined, handover);
      }
      return { decision, request, decode: decodeSelection,
        unavailable: fallbackReason => ({ ...decision, trace: { ...decision.trace,
          selection: { ...trace, status: 'unavailable', fallbackReason } } }) };
    }

    const neutralDecision = prepareSelection();
    if (!v41 || !reasons.length) return neutralDecision;
    // Only B receives the previous recognitions. C keeps its existing material.
    // A decided issue always has A's own row now; a missing row is a broken structure, not an issue without exchange.
    const priorRecognitions = evaluate.map(id => {
      const previous = prior.issues.find(i => i.id === id);
      // A P2 target evaluated with a possible P4 (or at a boundary) has no exchange now.
      if (canRevisit || !decide.includes(id)) return priorRecognitionFor(previous, id, null);
      const subject = issues.find(i => i.subject.id === id)?.subject, gap = first.trace.gaps.find(g => g.issueId === id)?.gap;
      return subject && gap ? priorRecognitionFor(previous, id, { gap, figures: subject.figures }) : fail();
    });
    const allowed = new Map(priorRecognitions.map(row => [row.id, row.allowed] as const));
    const request = textRequest(recognized, { evaluate, priorRecognitions });
    const trace = { ...notEvaluated, evaluate, inputBudget: request.inputBudget };
    return { ...neutralDecision, evaluation: {
      request,
      decode(raw) {
        const evaluations = readV41Evaluations(parseResponse(raw).evaluations, evaluate, allowed);
        return prepareSelection({ ...trace, status: 'ok', evaluations });
      },
      unavailable: fallbackReason => ({ ...fallback, trace: { ...fallback.trace,
        evaluation: { ...trace, status: 'unavailable', fallbackReason } } }),
    } };
  }
  return { request, evidence, decode, unavailable };
}
