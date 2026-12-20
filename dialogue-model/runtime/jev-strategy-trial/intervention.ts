import type { Strategy } from "../v26/contract.ts";
import type { QuoteId } from "./evidence.ts";
import type { TrialOrigin } from "./memory.ts";
import type { Alternative, Arrival, IssueAction, PlanRoot, PlanSubject, TrialPlan } from "./plan.ts";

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
}>;
export type InterventionChange = Readonly<{
  issueId: string;
  /** "practical" only under the v42 extended setting (p3_p4_p5), whose alternative is not approved. */
  from: "hold" | "carry" | "practical";
  to: Alternative | "keep_requested_hold" | "without_arrival" | "p5_alternative";
  dependency: "issue" | "arrival" | "independent";
}>;
/** Which AI strategies the v42 condition manipulates. The default keeps the existing P3/P4-only manipulation. */
export type V42ManipulationScope = "p3_p4" | "p3_p4_p5";
/**
 * The replacement point for a refused AI P5 under p3_p4_p5. The alternative and its naming constraints await the
 * researcher's discussion, so no implementation exists and the runtime refuses to start with this setting.
 */
export type V42P5Alternative = (issue: Readonly<{ subject: PlanSubject; action: Extract<IssueAction, { kind: "practical" }> }>) =>
  ExecutedIssueAction;
export type V42Projection = Readonly<{ manipulation: V42ManipulationScope; p5Alternative?: V42P5Alternative }>;
export type ProjectedExecution = Readonly<{
  strategy: Strategy;
  execution: ExecutionPlan;
  changes: readonly InterventionChange[];
}>;

/** v42: work that waits for the partner's reply, which an AI move to other work must not accompany. */
export const WAITS_FOR_PARTNER: ReadonlySet<string> = new Set(["repair_now", "repair_before_revisit", "gather", "hold"]);

/**
 * Apply only the preselected condition-specific alternatives. The root is the common anchor for all carries.
 * v42 (`v42` set): an AI-led move whose AI carries were all refused is removed. After a handover ("次お願い") the move to
 * the next work is AI-led as well; only the move is removed, and the partner's request stays in `requestDirection`.
 * The executed plan is checked so that no AI-led move survives next to work that waits for the partner.
 */
export function projectExecution(plan: TrialPlan, strategy: Strategy, v42?: V42Projection): ProjectedExecution {
  const changes: InterventionChange[] = [];
  function project(subject: PlanSubject, action: IssueAction, dependency: InterventionChange["dependency"]): ExecutedIssue {
    if (v42 && strategy === "repair-first" && v42.manipulation === "p3_p4_p5" && action.kind === "practical" &&
        action.origin.kind === "ai") {
      if (!v42.p5Alternative) throw new TypeError("v42_p5_alternative_unapproved");
      changes.push({ issueId: subject.id, from: "practical", to: "p5_alternative", dependency });
      return { subject, action: v42.p5Alternative({ subject, action }) };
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
  const root: PlanRoot = (plan.root.kind === "advance" || removedRevisitCarry) && !carrySurvived || removedAiMove
    ? { kind: "stay" } : plan.root;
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
      [...issues, ...arrival?.kind === "issue" ? [arrival.issue] : []].some(({ action }) => waits(action))) ||
      root.kind === "human" && handedOver && issues.some(({ action }) => aiWaits(action)))) {
    throw new TypeError("invalid_v42_execution");
  }
  return {
    strategy, changes, execution: {
      root, ...(reached && plan.destinationSubject && { destinationSubject: plan.destinationSubject }),
      ...(plan.handover && { handover: plan.handover }),
      issues, arrival, requestDirection: plan.requests.direction, confirmDirection: plan.confirmDirection,
      ...(plan.severity && { severity: plan.severity }),
      waitingIssueCount: plan.waitingIssueCount, revisitOpportunity: plan.revisitOpportunity,
      replies: plan.replies, naming: plan.naming, parentCoverage: plan.parentCoverage, close: plan.close,
    },
  };
}
