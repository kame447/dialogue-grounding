import { CANDIDATE_SNAPSHOT_VERSION } from './extraction-contract.ts';
import type { CandidateSnapshot, CandidateState } from './extraction-contract.ts';
import { V41_PARTICIPANT_PROFILE, V41_PIN_VERSION } from './visual-contract.ts';
import type { VisualDecisionPort } from './visual-contract.ts';
import type { V41Pin, V41Resolved } from './v41-profile.ts';

/** The selected participant transport. It deliberately has no JEV or extraction callback. */
export type V41Visual = Readonly<{
  participantDialogueProfile: typeof V41_PARTICIPANT_PROFILE;
  resolved: V41Resolved;
  decideVisual?: VisualDecisionPort;
}>;
export type V41Snapshot = Pick<CandidateSnapshot, 'version' | 'profileSha256'>;
export function v41SnapshotHeader({ version, profileSha256 }: CandidateSnapshot): V41Snapshot {
  return { version, profileSha256 };
}
export function savedV41Snapshot(header: unknown, state: CandidateState, pin: V41Pin): CandidateSnapshot {
  const saved = header as Partial<V41Snapshot> | null;
  if (!saved || Object.getPrototypeOf(saved) !== Object.prototype || Reflect.ownKeys(saved).length !== 2 ||
      !Object.hasOwn(saved, 'version') || !Object.hasOwn(saved, 'profileSha256') || pin.version !== V41_PIN_VERSION ||
      saved.version !== CANDIDATE_SNAPSHOT_VERSION || saved.profileSha256 !== pin.profileSha256) {
    throw new TypeError('invalid_v41_snapshot');
  }
  return { version: saved.version, profileSha256: saved.profileSha256, state };
}
