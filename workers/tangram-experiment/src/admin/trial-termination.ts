import { researchHash } from '../../../../dialogue-model/runtime/v2/research-profile.ts';
import { isIncompleteTrialStatus } from '../../../../dialogue-model/runtime/v2/admin-termination.ts';
import type { IncompleteTrialStatus } from '../../../../dialogue-model/runtime/v2/admin-termination.ts';

export type TrialTerminationExpectation = { revision: string; status: IncompleteTrialStatus };
export type TrialTerminationResult = { ok: true } | { ok: false; error: 'not_found' | 'conflict' };

// Structured cloning kept absent optional fields in early v38 traces. Omit only those
// object entries from the revision input. Array elements and invalid values still reach researchHash.
function revisionValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(revisionValue);
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .map(([key, field]) => [key, revisionValue(field)]));
}

export function trialTerminationExpectation(record: unknown): TrialTerminationExpectation | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  // These two overlays are read independently of the trial archive in the admin view.
  const { questionnaire: _questionnaire, jevLedger: _usage, ...snapshot } = record as Record<string, unknown>;
  if (!isIncompleteTrialStatus(snapshot.status)) return null;
  if (Object.getPrototypeOf(record) !== Object.prototype) throw new TypeError('invalid_json_value');
  return { revision: researchHash(revisionValue(snapshot)), status: snapshot.status };
}
