import { CANDIDATE_SNAPSHOT_VERSION } from './extraction-contract.ts';
import type { CandidateSnapshot, CandidateState } from './extraction-contract.ts';
import { V42_PARTICIPANT_PROFILE, V42_PIN_VERSION } from './visual-contract.ts';
import type { VisualDecisionPort } from './visual-contract.ts';
import type { V42Pin, V42Resolved } from './v42-profile.ts';

/** The selected participant transport. It deliberately has no JEV or extraction callback. */
export type V42Visual = Readonly<{
  participantDialogueProfile: typeof V42_PARTICIPANT_PROFILE;
  resolved: V42Resolved;
  decideVisual?: VisualDecisionPort;
}>;
export type V42Snapshot = Pick<CandidateSnapshot, 'version' | 'profileSha256'>;
export function v42SnapshotHeader({ version, profileSha256 }: CandidateSnapshot): V42Snapshot {
  return { version, profileSha256 };
}
export function savedV42Snapshot(header: unknown, state: CandidateState, pin: V42Pin): CandidateSnapshot {
  const saved = header as Partial<V42Snapshot> | null;
  if (!saved || Object.getPrototypeOf(saved) !== Object.prototype || Reflect.ownKeys(saved).length !== 2 ||
      !Object.hasOwn(saved, 'version') || !Object.hasOwn(saved, 'profileSha256') || pin.version !== V42_PIN_VERSION ||
      saved.version !== CANDIDATE_SNAPSHOT_VERSION || saved.profileSha256 !== pin.profileSha256) {
    throw new TypeError('invalid_v42_snapshot');
  }
  return { version: saved.version, profileSha256: saved.profileSha256, state };
}
