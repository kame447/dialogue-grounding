import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { EvidenceIssue, EvidenceTable, QuoteId } from "./evidence.ts";
import { choiceSet } from "./options.ts";

export type V38SeverityReason = "recent_misidentification" | "premise_of_other_answers" | "both" | "local_exploration" | "undecidable";
export type V38IssueSeverity = Readonly<{ reason: V38SeverityReason; quoteId: QuoteId | null }>;

const reasons = {
  recent_misidentification: "今にも別の図形を同じものと判断したり、誤った名前を採用したりしそう。",
  premise_of_other_answers: "この点がほかの回答の前提になる。",
  both: "誤同定・誤命名が迫っていて、ほかの回答の前提にもなる。",
  local_exploration: "この点に限った探索で、ほかの回答や今の同定・命名には差し支えない。",
  undecidable: "公開された材料からは判断できない。",
} satisfies Record<V38SeverityReason, string>;

/** The branch is known, but the actions and their condition-specific replacements are not. */
export function buildSeverityQuestions(subjects: readonly Pick<EvidenceIssue, "id" | "evidence">[], evidence: EvidenceTable,
  addIssue: (field: string, issueId: string) => void) {
  const points = new Map(subjects.map(subject => [subject.id, subject.evidence]));
  if (points.size < 2) return;
  const questions: JevChoiceInput["questions"] = {};
  const rows = [...points].map(([id, sources], index) => {
    const reason = `severity_reason_${index}`;
    const quote = `severity_quote_${index}`;
    const candidates = new Set([...sources, ...evidence.currentHuman, ...(evidence.latestAi ? [evidence.latestAi] : [])]);
    const menu = choiceSet<QuoteId | null>(`論点 ${id} の支障の判断を裏付ける公開引用を一つ選んでください。`, [
      ...[...candidates].filter(key => evidence.quotes[key]).map(key => [key, key, key] as const),
      ["none", "根拠にできる公開引用がない。", null],
    ]);
    questions[reason] = { type: "choice", instructions: `論点 ${id} に今対応しないと何に支障がありますか。ほかの点との関係も考えてください。`, criteria: reasons };
    questions[quote] = menu.question;
    addIssue(reason, id);
    addIssue(quote, id);
    return { id, reason, quote, menu };
  });
  return {
    questions,
    decode(take: (field: string) => string): Readonly<Record<string, V38IssueSeverity>> {
      // The complete details response is checked against the offered choices by choiceLabels.
      return Object.fromEntries(rows.map(({ id, reason, quote, menu }) => [id, {
        reason: take(reason) as V38SeverityReason, quoteId: menu.byLabel[take(quote)],
      }]));
    },
  };
}
