// Next-version (provisional v38) switches. Every branch is applied identically to both experimental conditions; the
// condition difference stays in projectExecution. The defaults follow the approved design direction; the comparison base
// is the common starting point of each preliminary comparison (design §6). Neither decides #335–#339.

/** I: whether Jev is asked the independent information-gain judgment (`actual`). */
export type V38Info = "with_actual" | "without_actual";
/** S: whether repairs carry a reason chosen before the condition is applied (S1) or only the common emphasis (S0). */
export type V38Severity = "emphasis_only" | "reasons";
/** J: the P3 selection text — v37's (J0) or the spontaneous-elaboration outlook (J1). */
export type V38Selection = "v37" | "prospect";
/** T: the AI-led hold wording for Terra — v37's (control only) or the provisional shared reading. */
export type V38Expression = "v37" | "provisional";
/** How no progress is read: README line 152 (operational default) or "the same distinction remains" (comparison I only). */
export type V38NoProgressBasis = "readme152" | "same_distinction";
/** Whether the participants were told that the partner's figures face differently (from the reception's rotation mode). */
export type V38Orientation = "same" | "differs";

export type V38Variant = Readonly<{
  info: V38Info;
  severity: V38Severity;
  selection: V38Selection;
  expression: V38Expression;
  noProgressBasis: V38NoProgressBasis;
}>;

export type V38Context = Readonly<{
  variant: V38Variant; orientation: V38Orientation; combo?: import("./v38-combo-contract.ts").ComboText;
  /** The existing v39 participant runtime uses its updated Terra wording; frozen v38 comparisons remain unchanged. */
  participantV39?: true;
}>;

export const V38_DEFAULT_VARIANT: V38Variant = Object.freeze({
  info: "with_actual", severity: "emphasis_only", selection: "prospect", expression: "provisional", noProgressBasis: "readme152",
});

export const V38_COMPARISON_BASE_VARIANT: V38Variant = Object.freeze({
  info: "with_actual", severity: "emphasis_only", selection: "v37", expression: "v37", noProgressBasis: "readme152",
});

const VALUES = {
  info: ["with_actual", "without_actual"],
  severity: ["emphasis_only", "reasons"],
  selection: ["v37", "prospect"],
  expression: ["v37", "provisional"],
  noProgressBasis: ["readme152", "same_distinction"],
} as const satisfies Record<keyof V38Variant, readonly string[]>;

/** Validate an externally supplied variant. Without `actual`, the README 152 count cannot be read, so I− needs comparison I's basis. */
export function validateV38Variant(value: unknown): V38Variant {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("invalid_v38_variant");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(VALUES) as (keyof V38Variant)[];
  if (Object.keys(record).length !== keys.length || !keys.every(key => (VALUES[key] as readonly unknown[]).includes(record[key]))) {
    throw new TypeError("invalid_v38_variant");
  }
  const variant = record as V38Variant;
  if (variant.info === "without_actual" && variant.noProgressBasis !== "same_distinction") throw new TypeError("invalid_v38_variant");
  return Object.freeze({ info: variant.info, severity: variant.severity, selection: variant.selection, expression: variant.expression,
    noProgressBasis: variant.noProgressBasis });
}

/** The orientation premise follows the reception's rotation mode only; no per-figure angle is ever derived or passed on. */
export function v38OrientationFor(rotationMode: unknown): V38Orientation {
  if (rotationMode === "relative_0") return "same";
  if (rotationMode === "relative_pm90" || rotationMode === "relative_90_180_270") return "differs";
  throw new TypeError("invalid_v38_rotation_mode");
}

export function v38Context(variant: unknown, rotationMode: unknown): V38Context {
  return Object.freeze({ variant: validateV38Variant(variant), orientation: v38OrientationFor(rotationMode) });
}
