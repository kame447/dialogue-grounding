import { CANDIDATE_SNAPSHOT_VERSION } from './extraction-contract.ts';
import type { CandidateSnapshot, CandidateState } from './extraction-contract.ts';
import { V40_PARTICIPANT_PROFILE, V40_PIN_VERSION } from './visual-contract.ts';
import type { VisualDecisionPort } from './visual-contract.ts';
import type { V40Pin, V40Resolved } from './v40-profile.ts';

/** The selected participant transport. It deliberately has no JEV or extraction callback. */
export type V40Visual = Readonly<{
  participantDialogueProfile: typeof V40_PARTICIPANT_PROFILE;
  resolved: V40Resolved;
  decideVisual?: VisualDecisionPort;
}>;
export type V40Snapshot = Pick<CandidateSnapshot, 'version' | 'profileSha256'>;
export function v40SnapshotHeader({ version, profileSha256 }: CandidateSnapshot): V40Snapshot {
  return { version, profileSha256 };
}
export function savedV40Snapshot(header: unknown, state: CandidateState, pin: V40Pin): CandidateSnapshot {
  const saved = header as Partial<V40Snapshot> | null;
  if (!saved || Object.getPrototypeOf(saved) !== Object.prototype || Reflect.ownKeys(saved).length !== 2 ||
      !Object.hasOwn(saved, 'version') || !Object.hasOwn(saved, 'profileSha256') || pin.version !== V40_PIN_VERSION ||
      saved.version !== CANDIDATE_SNAPSHOT_VERSION || saved.profileSha256 !== pin.profileSha256) {
    throw new TypeError('invalid_v40_snapshot');
  }
  return { version: saved.version, profileSha256: saved.profileSha256, state };
}
