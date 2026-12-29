import type { FigureId, Strategy } from "../v26/contract.ts";
import type { QuoteId } from "./evidence.ts";
import type { TrialOrigin } from "./memory.ts";
import { holdNamingOperations } from "./naming.ts";
import type { NamingChoice } from "./naming.ts";
import type { Alternative, Arrival, IssueAction, PlanRoot, PlanSubject, TrialPlan } from "./plan.ts";
import type { V42Handover } from "./visual-contract.ts";

export type ExecutedIssueAction =
  | Readonly<{ kind: "repair_now"; correctBefore?: QuoteId }>
  | Readonly<{ kind: "carry"; origin: TrialOrigin; correctBefore?: QuoteId; requestedHold?: TrialOrigin }>
  | Readonly<{ kind: "hold"; origin: TrialOrigin }>
  | Exclude<IssueAction, { kind: "carry" | "hold" }>;

export type ExecutedIssue = Readonly<{ subject: PlanSubject; action: ExecutedIssueAction }>;
export type ExecutedArrival =
  | Extract<Arrival, { kind: "work" }>
  | Readonly<{ kind: "issue"; dependency: "arrival" | "independent"; issue: ExecutedIssue }>;
export type ExecutionPlan = Omit<TrialPlan, "issues" | "arrival" | "requests"> & Readonly<{
  issues: readonly ExecutedIssue[];
  arrival: ExecutedArrival | null;
  requestDirection: TrialPlan["requests"]["direction"];
  /** v43, repair-first only: the figures whose naming was held back this turn. */
  namingRestricted?: readonly NamingRestriction[];
}>;
export type InterventionChange = Readonly<{
  issueId: string;
  /** "practical" is v43 only. Whose P5 it was is in the plan's own row (`action.origin`), matched by issueId. */
  from: "hold" | "carry" | "practical";
  /**
   * left_open_*: the P5 is neither executed nor repaired, and the issue stays open. A point A left undetermined is no gap to
   * repair: its P5 becomes "repair_now" when an open gap on its figure is repaired this turn, on that gap's own row, and is
   * otherwise left open for the partner (who moves away from the figure or asked to leave its gaps).
   */
  to: Alternative | "keep_requested_hold" | "without_arrival" | "left_open_for_partner_move" | "left_open_for_settled_naming";
  dependency: "issue" | "arrival" | "independent";
}>;
/** Which AI strategies the condition manipulates: p3_p4 in v42, p3_p4_p5 in v43. */
export type V42ManipulationScope = "p3_p4" | "p3_p4_p5";
/** v43: an issue whose latest recognition is still open and explicit or suspected, with its figures as of this turn. */
export type V43OpenGap = Readonly<{ subject: PlanSubject; gap: "explicit" | "suspected" }>;
export type V42Projection = Readonly<{
  manipulation: V42ManipulationScope;
  /** Required by p3_p4_p5: the open gaps before the intervention, built without the condition. */
  openGaps?: readonly V43OpenGap[];
}>;
/** One row per figure and turn. */
export type NamingRestriction = Readonly<{
  figureId: FigureId;
  /** The open gaps on the figure. */
  blockedBy: readonly string[];
  operations: readonly Readonly<{ from: "may_propose" | "adopt_human_proposal" | "agree" | "retract"; quoteId?: QuoteId }>[];
  /** The repair rows this restriction added to the execution. */
  repairAdded: readonly string[];
}>;
export type ProjectedExecution = Readonly<{
  strategy: Strategy;
  execution: ExecutionPlan;
  changes: readonly InterventionChange[];
  /** v43 only, in both conditions: the open gaps before the intervention, by figure. */
  openGapFigures?: readonly Readonly<{ figureId: FigureId; issueIds: readonly string[] }>[];
}>;

/** v42: work that waits for the partner's reply, which an AI move to other work must not accompany. */
export const WAITS_FOR_PARTNER: ReadonlySet<string> = new Set(["repair_now", "repair_before_revisit", "gather", "hold"]);

/** The partner handed over the next step and explicitly left part of the current work (partner-led carries or a figure pass). */
export const isExplicitLeave = (handover: V42Handover | undefined): boolean =>
  !!handover && (handover.moveRequest.leave.length > 0 || !!handover.moveRequest.figures?.length);

/** v43: the figure of an adoption or agreement whose name the partner conveyed as settled. */
function settledFigure(choice: NamingChoice): FigureId | null {
  if (choice.kind !== "adopt_human_proposal" && choice.kind !== "agree" || choice.judgmentRight !== "human_settled") return null;
  return choice.kind === "agree" ? choice.figureId : choice.source?.figureId ?? null;
}

/** v43: a naming operation that the AI still has a say in. A withdrawal, a kept offer and a settled name are never held back. */
const aiSettles = (choice: NamingChoice) => choice.kind === "may_propose" ||
  (choice.kind === "adopt_human_proposal" || choice.kind === "agree") && choice.judgmentRight === "ai_retained";

/**
 * Apply only the preselected condition-specific alternatives. The root is the common anchor for all carries.
 * v42 (`v42` set): an AI-led move whose AI carries were all refused is removed. After a handover ("次お願い") the move to
 * the next work is AI-led as well; only the move is removed, and the partner's request stays in `requestDirection`.
 * The executed plan is checked so that no AI-led move survives next to work that waits for the partner.
 *
 * v43 (p3_p4_p5) also manipulates P5 and naming, all of it here. In both conditions a name the partner settled leaves no
 * room for another AI proposal on the figure. In repair-first:
 * - a P5 becomes a repair, or stays open where the partner's own move or a name the partner settled goes first;
 * - on a figure with an open gap and no settled name, the operations the AI still has a say in are held back (they are
 *   not refused: they can succeed once the gap is resolved), and each open gap without a row this turn gets a repair row;
 * - a repair added here removes an AI-led move, as a refused carry does.
 */
export function projectExecution(plan: TrialPlan, strategy: Strategy, v42?: V42Projection): ProjectedExecution {
  const openGaps = v42?.manipulation === "p3_p4_p5" ? v42.openGaps : undefined;
  if (v42?.manipulation === "p3_p4_p5" && !openGaps) throw new TypeError("v42_p5_alternative_unapproved");
  const settled = new Set(openGaps ? plan.naming.flatMap(choice => settledFigure(choice) ?? []) : []);
  const planNaming = settled.size ? plan.naming.filter(choice => choice.kind !== "may_propose" || !settled.has(choice.figureId)) : plan.naming;
  /** v43's repair-first condition: the open gaps its P5 and naming rules work from. */
  const refusing = strategy === "repair-first" ? openGaps : undefined;
  const blocked = new Set(refusing?.flatMap(({ subject }) => subject.figures).filter(figure => !settled.has(figure)));
  const partnerLeaves = isExplicitLeave(plan.handover);
  const changes: InterventionChange[] = [];

  /** What a P5 becomes in v43's repair-first condition, or null when it is executed as planned. */
  function refusedPractical({ figures }: PlanSubject, action: Extract<IssueAction, { kind: "practical" }>): InterventionChange["to"] | null {
    if (!refusing) return null;
    const onSettledName = figures.some(figure => settled.has(figure));
    if (action.origin.kind === "human") {
      if (action.judgmentRight !== "ai_retained" || onSettledName || !figures.some(figure => blocked.has(figure))) return null;
    } else if (onSettledName) return "left_open_for_settled_naming";
    return partnerLeaves ? "left_open_for_partner_move" : "repair_now";
  }
  /** The points A left undetermined whose P5 is refused: the open gaps on their figures are repaired instead. */
  const undetermined = plan.issues.flatMap(({ subject, action }) => action.kind === "practical" && subject.gap?.gapLabel === "undetermined" &&
    refusedPractical(subject, action) === "repair_now" ? [subject] : []);

  function project(subject: PlanSubject, action: IssueAction, dependency: InterventionChange["dependency"]): ExecutedIssue {
    if (action.kind === "practical") {
      const to = refusedPractical(subject, action);
      if (!to) return { subject, action };
      changes.push({ issueId: subject.id, from: "practical", to, dependency });
      return { subject, action: { kind: to === "repair_now" && !undetermined.includes(subject) ? to : "in_progress" } };
    }
    if (action.kind !== "hold" && action.kind !== "carry") return { subject, action };
    const { kind, origin } = action;
    if (strategy === "repair-first" && "ifRefused" in action) {
      const { ifRefused } = action;
      changes.push({ issueId: subject.id, from: kind, to: ifRefused, dependency });
      if (ifRefused === "keep_requested_hold") return { subject, action: { kind: "hold", origin: action.requestedHold } };
      return {
        subject,
        action: kind === "carry" && action.correctBefore ? { kind: ifRefused, correctBefore: action.correctBefore } : { kind: ifRefused },
      };
    }
    if (kind === "hold") return { subject, action: { kind, origin } };
    return { subject, action: {
      kind, origin, ...(action.correctBefore && { correctBefore: action.correctBefore }),
      ...("requestedHold" in action && { requestedHold: action.requestedHold }),
    } };
  }

  const issues = plan.issues.map(({ subject, action }) => project(subject, action, "issue"));
  const carrySurvived = issues.some(({ action }) => action.kind === "carry");
  // A return with AI carries must not move after those carries have all been projected away.
  // A standalone return and a partner's requested move do not depend on an AI carry.
  const removedRevisitCarry = plan.root.kind === "revisit" && changes.some(change => change.from === "carry");
  // v42: a move that depended on refused AI carries is removed; the partner's explicit request is never a refused carry.
  const { direction } = plan.requests;
  const handedOver = direction.kind === "advance" && direction.requestedWork.kind === "delegate_to_ai";
  // A handed-over move is AI-led unless the partner explicitly left part of the work (a partner-led carry keeps it).
  const partnerLeave = plan.issues.some(({ action }) => action.kind === "carry" && action.origin.kind === "human");
  const aiLedMove = (root: PlanRoot) => root.kind === "advance" || root.kind === "revisit" ||
    root.kind === "human" && handedOver && !partnerLeave;
  const removedAiMove = !!v42 && aiLedMove(plan.root) && changes.some(change => change.from === "carry") &&
    !issues.some(({ action }) => action.kind === "carry" && action.origin.kind === "ai");
  const kept: PlanRoot = (plan.root.kind === "advance" || removedRevisitCarry) && !carrySurvived || removedAiMove
    ? { kind: "stay" } : plan.root;

  const restricted = holdNamingOperations(planNaming, blocked, aiSettles, true);
  const restrictedFigures = [...new Set(restricted.held.values())];
  const insteadOfPractical = undetermined.flatMap(({ figures }) => figures).filter(figure => blocked.has(figure));
  // A partner who leaves the figure is not called back to it: no repair row after an explicit leave, and after a move
  // the partner leads only on the figure it goes to.
  const target = plan.root.kind === "stay" ? null : plan.root.destination;
  const targetFigures: readonly FigureId[] = target?.kind === "figure" || target?.kind === "aspect" ? [target.figureId]
    : target?.kind === "issue" ? plan.destinationSubject?.figures ?? [] : [];
  const repairFigures = [...restrictedFigures, ...insteadOfPractical].filter(figure => !partnerLeaves &&
    (direction.kind !== "advance" || handedOver || targetFigures.includes(figure)));
  /** The open gaps that take the repair of a P5 refused on an undetermined point. */
  const repairedInstead = new Set(refusing?.filter(({ subject }) => subject.figures.some(figure =>
    insteadOfPractical.includes(figure) && repairFigures.includes(figure))).map(({ subject }) => subject.id));
  // When B or C fails, such a gap already has a row that nobody assessed. That row becomes the repair, not a second one.
  const planRows = issues.map((issue, index): ExecutedIssue => plan.issues[index].action.kind === "in_progress" &&
    repairedInstead.has(issue.subject.id) ? { subject: issue.subject, action: { kind: "repair_now" } } : issue);
  const planned = new Set([...plan.issues, ...plan.arrival?.kind === "hold" ? [plan.arrival] : []].map(({ subject }) => subject.id));
  const unplanned = (refusing ?? []).filter(({ subject }) => !planned.has(subject.id) && subject.figures.some(figure => repairFigures.includes(figure)));
  // A return (P2) that is still carried out deals with its own issue. It gives way to any other repair of these rules, and
  // to the repair that a refused P5 becomes; the issue it would have returned to then gets its row as well.
  const returnsTo = kept.kind === "revisit" && kept.destination.kind === "issue" ? kept.destination.issueId : null;
  const repairs = plan.issues.some(({ action }, index) => (action.kind === "practical" || action.kind === "in_progress") &&
    planRows[index].action.kind === "repair_now") || unplanned.some(({ subject }) => subject.id !== returnsTo || repairedInstead.has(subject.id));
  const root: PlanRoot = repairs && aiLedMove(plan.root) ? { kind: "stay" } : kept;
  const added = repairs ? unplanned : [];
  const executed: readonly ExecutedIssue[] = [...planRows, ...added.map(({ subject }) => ({ subject, action: { kind: "repair_now" as const } }))];
  const namingRestricted = restrictedFigures.map((figureId): NamingRestriction => {
    const onFigure = (rows: readonly V43OpenGap[]) => rows.filter(({ subject }) => subject.figures.includes(figureId)).map(({ subject }) => subject.id);
    return { figureId, blockedBy: onFigure(refusing ?? []),
      operations: planNaming.flatMap((choice, index): NamingRestriction["operations"][number][] => restricted.held.get(index) !== figureId ? []
        : choice.kind === "may_propose" ? [{ from: choice.kind }]
        : choice.kind === "adopt_human_proposal" ? [{ from: choice.kind, quoteId: choice.quoteId }]
        : choice.kind === "agree" || choice.kind === "retract" ? [{ from: choice.kind, quoteId: choice.evidenceQuoteId }] : []),
      repairAdded: repairFigures.includes(figureId) ? onFigure(added) : [] };
  });

  const reached = root.kind !== "stay" && root.destination !== null;
  const arrivalChoice = plan.arrival;
  let arrival: ExecutedArrival | null = null;
  if (arrivalChoice?.kind === "work" && reached) arrival = arrivalChoice;
  if (arrivalChoice?.kind === "hold") {
    const { subject, action, dependency } = arrivalChoice;
    if (dependency === "independent" || reached) {
      arrival = { kind: "issue", dependency, issue: project(subject, action, dependency) };
    } else {
      changes.push({ issueId: subject.id, from: "hold", to: "without_arrival", dependency });
    }
  }
  const aiWaits = (action: ExecutedIssueAction) => WAITS_FOR_PARTNER.has(action.kind) &&
    !(action.kind === "hold" && action.origin.kind === "human");
  // Under a handover a partner-led hold is the partner's own request, as in the selection check.
  const waits = (action: ExecutedIssueAction) => handedOver ? aiWaits(action) : WAITS_FOR_PARTNER.has(action.kind);
  if (v42 && ((root.kind === "advance" || root.kind === "revisit") && (root.kind === "advance" && !carrySurvived ||
      [...executed, ...arrival?.kind === "issue" ? [arrival.issue] : []].some(({ action }) => waits(action))) ||
      root.kind === "human" && handedOver && executed.some(({ action }) => aiWaits(action)))) {
    throw new TypeError("invalid_v42_execution");
  }
  const unrepaired = new Set(undetermined.filter(({ figures }) => !executed.some(({ subject, action }) =>
    action.kind === "repair_now" && subject.figures.some(figure => figures.includes(figure)))).map(({ id }) => id));
  return {
    strategy, changes: changes.map((change): InterventionChange =>
      unrepaired.has(change.issueId) ? { ...change, to: "left_open_for_partner_move" } : change), execution: {
      root, ...(reached && plan.destinationSubject && { destinationSubject: plan.destinationSubject }),
      ...(plan.handover && { handover: plan.handover }),
      issues: executed, arrival, requestDirection: plan.requests.direction, confirmDirection: plan.confirmDirection,
      ...(plan.severity && { severity: plan.severity }),
      waitingIssueCount: plan.waitingIssueCount, revisitOpportunity: plan.revisitOpportunity,
      replies: plan.replies, naming: restricted.naming, parentCoverage: plan.parentCoverage, close: plan.close,
      ...(namingRestricted.length && { namingRestricted }),
    },
    ...(openGaps && { openGapFigures: [...new Set(openGaps.flatMap(({ subject }) => subject.figures))].map(figureId =>
      ({ figureId, issueIds: openGaps.filter(({ subject }) => subject.figures.includes(figureId)).map(({ subject }) => subject.id) })) }),
  };
}
