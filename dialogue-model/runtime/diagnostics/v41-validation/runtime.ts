import { resolveWorkerV40, resolveWorkerV41 } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import { createTrialTurns, type TrialTurnPorts } from '../../jev-strategy-trial/turn.ts';
import type { TrialTurnState } from '../../jev-strategy-trial/turn.ts';
import { V34_STATE_VERSION } from '../../jev-strategy-trial/contract.ts';
import { V38_DEFAULT_VARIANT, v38Context } from '../../jev-strategy-trial/v38-variant.ts';
import { buildRotationMemoryComparisonIndex } from '../../jev-strategy-trial/rotation-memory-comparison.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from '../../web/terra-service-tier.ts';
import { researchHash } from '../../v2/research-profile.ts';
import type { ObservationInput, ObservationMemo } from '../../observation/contract.ts';

export type Version = 'v40' | 'v41';
export const task = '二者でタングラム図形の呼び名を決める。相手の画面と正しい対応は見えない。相手の画面では、図形の向きが自分の画面と異なる。ある一枚で分かった向きの違いを、別の図形に当てはめない。';

export function harness(version: Version, model: string, { own, observationMemo: memo }: {
  own: ObservationInput; observationMemo: ObservationMemo;
}) {
  const rotationMode = 'relative_90_180_270';
  const params = { rotationMode, terraServiceTierPolicy: TERRA_TIER_PRE_PUBLICATION_FAST_V1,
    modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: model, jevModelId: 'typesafe/jev-1.14-20261014' } } as const;
  const resolved = version === 'v41' ? resolveWorkerV41(params) : resolveWorkerV40(params);
  const mode = { namingAuthority: 'jev_permit', planStateMode: 'compact_with_evidence', progressMode: 'facts_and_judgment',
    strictPrestage: true, disableAutoMerge: true, agreedFixes: true } as const;
  const trial = { own, observationMemo: memo, comparisonIndex: buildRotationMemoryComparisonIndex(memo),
    approval: { ...mode, sha256: researchHash({ profileSha256: resolved.pin.profileSha256, memo }), timeouts: { localMs: 45_000, decisionMs: 15_000, observationMs: 85_000, generationMs: 40_000 } } };
  const reject = async (): Promise<never> => { throw Error('unexpected_port'); };
  return (ports: Pick<TrialTurnPorts, 'decideVisual' | 'generate'>) => createTrialTurns(trial, {
    jev: reject, extractSemanticUnits: reject, ...(version === 'v41' && { participantV41: true }), ...ports,
  }, { ...mode, v38: { ...v38Context(V38_DEFAULT_VARIANT, rotationMode), participantV39: true, combo: resolved.binding.text },
    historyLimits: { maxMessages: 120, maxChars: 24_000, maxMessageChars: 16_000, recentTurns: 12 } });
}

/** Recreate a synthetic v41 checkpoint with the harness's approval and the scene's recorded work, including an empty history. */
export function v41SceneState(model: string, memo: ObservationMemo,
  saved: Required<Pick<TrialTurnState, 'memory' | 'attention' | 'turn' | 'workHistory'>>): TrialTurnState {
  const { pin } = resolveWorkerV41({ rotationMode: 'relative_90_180_270', terraServiceTierPolicy: TERRA_TIER_PRE_PUBLICATION_FAST_V1,
    modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: model, jevModelId: 'typesafe/jev-1.14-20261014' } });
  return { version: V34_STATE_VERSION, approvalSha256: researchHash({ profileSha256: pin.profileSha256, memo }),
    observationMemo: memo, referents: { status: 'unavailable' }, publicTopics: [], ...saved };
}
