import { createComboTurnRuntime } from '../jev-strategy-trial/participant-runtime.ts';
import type { CandidateTurnRuntimeOptions } from '../jev-strategy-trial/extraction-contract.ts';
import type { ComboId, ComboObserveDecode } from '../jev-strategy-trial/v38-combo-contract.ts';
import { resolveComboProfile } from './v38-combo-profile.ts';

export type ComboReplayOptions = Omit<CandidateTurnRuntimeOptions, 'spec' | 'baseProfileSha256' | 'timeouts'> &
  { rotationMode: string };

// Synthetic trials only. No default clients, endpoint selection or caller-supplied prompt tables.
export function createComboReplayRuntime(id: ComboId, options: ComboReplayOptions, observeDecode: ComboObserveDecode) {
  const { own, rotationMode, strategy, client, observer, jev, now, sendOnce, onPersistInFlight,
    onHumanExtractionDiagnostic, onAiExtractionDiagnostic, onJevTurnTrace } = options;
  const { manifest, seed, spec, binding, profileSha256 } = resolveComboProfile(id, own, observeDecode);
  if (rotationMode !== manifest.rotationMode || (strategy !== 'repair-first' && strategy !== 'bypass-enabled')) {
    throw new TypeError('invalid_combo_trial');
  }
  const { localMs, decisionMs, generationMs, observationMs } = manifest.transport;
  const runtime = createComboTurnRuntime({
    own, strategy, rotationMode, timeouts: { localMs, decisionMs, generationMs, observationMs },
    client, observer, jev, now, sendOnce, onPersistInFlight, onHumanExtractionDiagnostic,
    onAiExtractionDiagnostic, onJevTurnTrace, baseProfileSha256: seed, spec,
  }, binding);
  if (runtime.profileSha256 !== profileSha256) throw new TypeError('combo_profile_mismatch');
  return { runtime, manifest };
}
