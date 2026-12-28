import { CANDIDATE_SNAPSHOT_VERSION } from './extraction-contract.ts';
import type { CandidateSnapshot, CandidateState } from './extraction-contract.ts';
import { V42_PARTICIPANT_PROFILE, V42_PIN_VERSION, V43_PARTICIPANT_PROFILE, V43_PIN_VERSION } from './visual-contract.ts';
import type { VisualDecisionPort } from './visual-contract.ts';
import type { V42Pin, V42Resolved } from './v42-profile.ts';
import type { V43Pin, V43Resolved } from './v43-profile.ts';

/** The selected participant transport. It deliberately has no JEV or extraction callback. */
export type V42Visual = Readonly<{
  participantDialogueProfile: typeof V42_PARTICIPANT_PROFILE;
  resolved: V42Resolved;
  decideVisual?: VisualDecisionPort;
}>;
export type V43Visual = Readonly<{
  participantDialogueProfile: typeof V43_PARTICIPANT_PROFILE;
  resolved: V43Resolved;
  decideVisual?: VisualDecisionPort;
}>;
export type V42Snapshot = Pick<CandidateSnapshot, 'version' | 'profileSha256'>;
export function v42SnapshotHeader({ version, profileSha256 }: CandidateSnapshot): V42Snapshot {
  return { version, profileSha256 };
}
export function savedV42Snapshot(header: unknown, state: CandidateState, pin: V42Pin): CandidateSnapshot {
  return savedStagedSnapshot(header, state, pin, V42_PIN_VERSION);
}
export function savedV43Snapshot(header: unknown, state: CandidateState, pin: V43Pin): CandidateSnapshot {
  return savedStagedSnapshot(header, state, pin, V43_PIN_VERSION);
}
function savedStagedSnapshot(header: unknown, state: CandidateState, pin: V42Pin | V43Pin,
  expected: typeof V42_PIN_VERSION | typeof V43_PIN_VERSION): CandidateSnapshot {
  const saved = header as Partial<V42Snapshot> | null;
  if (!saved || Object.getPrototypeOf(saved) !== Object.prototype || Reflect.ownKeys(saved).length !== 2 ||
      !Object.hasOwn(saved, 'version') || !Object.hasOwn(saved, 'profileSha256') || pin.version !== expected ||
      saved.version !== CANDIDATE_SNAPSHOT_VERSION || saved.profileSha256 !== pin.profileSha256) {
    throw new TypeError(expected === V43_PIN_VERSION ? 'invalid_v43_snapshot' : 'invalid_v42_snapshot');
  }
  return { version: saved.version, profileSha256: saved.profileSha256, state };
}
