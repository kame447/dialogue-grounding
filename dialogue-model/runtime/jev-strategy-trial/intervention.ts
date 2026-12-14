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
  from: "hold" | "carry";
  to: Alternative | "keep_requested_hold" | "without_arrival";
  dependency: "issue" | "arrival" | "independent";
}>;
export type ProjectedExecution = Readonly<{
  strategy: Strategy;
  execution: ExecutionPlan;
  changes: readonly InterventionChange[];
}>;

/** Apply only the preselected condition-specific alternatives. The root is the common anchor for all carries. */
export function projectExecution(plan: TrialPlan, strategy: Strategy): ProjectedExecution {
  const changes: InterventionChange[] = [];
  function project(subject: PlanSubject, action: IssueAction, dependency: InterventionChange["dependency"]): ExecutedIssue {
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
  const root: PlanRoot = (plan.root.kind === "advance" || removedRevisitCarry) && !carrySurvived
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
  return {
    strategy, changes, execution: {
      root, ...(reached && plan.destinationSubject && { destinationSubject: plan.destinationSubject }),
      issues, arrival, requestDirection: plan.requests.direction, confirmDirection: plan.confirmDirection,
      ...(plan.severity && { severity: plan.severity }),
      waitingIssueCount: plan.waitingIssueCount, revisitOpportunity: plan.revisitOpportunity,
      replies: plan.replies, naming: plan.naming, parentCoverage: plan.parentCoverage, close: plan.close,
    },
  };
}
