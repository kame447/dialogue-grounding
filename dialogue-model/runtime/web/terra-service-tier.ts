// Terra service tier for participant trials (researcher decision 2026-12-01, dialogue-model/decisions/0010-terra-service-tier.md).
// A reception freezes one policy at approval. The experiment Worker only names that policy and the phase of each Terra call; the
// research proxy alone decides the upstream service_tier from this fixed table. Clients never send a tier, and the public HTTP
// route ignores all of this. The model, its settings, the request content and the strategy do not change with the tier.
export const TERRA_TIER_PRE_PUBLICATION_FAST_V1 = 'terra_tier_pre_publication_fast_v1';
export type TerraServiceTierPolicy = typeof TERRA_TIER_PRE_PUBLICATION_FAST_V1;
export type TerraServiceTierRequest = Readonly<{ policy: TerraServiceTierPolicy; phase: string }>;
/** What the proxy applied (`fast`, or null for Standard) and what the upstream reply reported. */
export type TerraServiceTierOutcome = Readonly<{ requested: 'fast' | null; served: string | null }>;
export type TerraServiceTierCall = TerraServiceTierOutcome & Readonly<{ phase: string; status: number; at: string }>;

// Everything the AI needs before its utterance is published runs in Fast mode: the extraction of the human utterance, the uptake,
// a targeted re-observation and the utterance generation. The post-publication AI extraction, the initial observation, the final
// submission and any other phase stay Standard (no service_tier is sent).
const FAST_PHASES: Readonly<Record<TerraServiceTierPolicy, readonly string[]>> = Object.freeze({
  [TERRA_TIER_PRE_PUBLICATION_FAST_V1]: Object.freeze(['local_extraction', 'uptake', 'generation', 'observation_targeted', 'visual_decision']),
});
export const MAX_TERRA_SERVICE_TIER_CALLS = 1000;
const PHASE = /^[a-z_]{1,40}$/u;
const SERVED = /^[a-z_]{1,32}$/u;

export function isTerraServiceTierPolicy(value: unknown): value is TerraServiceTierPolicy {
  return value === TERRA_TIER_PRE_PUBLICATION_FAST_V1;
}

/** The proxy's decision: `fast` only for a known policy and one of its listed phases. Anything else is Standard (null). */
export function terraServiceTierFor(request: unknown): 'fast' | null {
  if (!request || typeof request !== 'object' || Array.isArray(request) || Reflect.ownKeys(request).length !== 2) return null;
  const { policy, phase } = request as { policy?: unknown; phase?: unknown };
  return isTerraServiceTierPolicy(policy) && typeof phase === 'string' && FAST_PHASES[policy].includes(phase) ? 'fast' : null;
}

/** A served tier is recorded only as a short lowercase word from the upstream reply. */
export function servedServiceTier(value: unknown): string | null {
  return typeof value === 'string' && SERVED.test(value) ? value : null;
}

/** The outcome as the experiment Worker records it; a reply without a valid outcome records nulls (not applied or unknown). */
export function terraServiceTierOutcome(value: unknown): TerraServiceTierOutcome {
  const item = value && typeof value === 'object' && !Array.isArray(value) ? value as { requested?: unknown; served?: unknown } : {};
  return { requested: item.requested === 'fast' ? 'fast' : null, served: servedServiceTier(item.served) };
}

/** Restore keeps only well-formed entries; the log is informational and never refuses a trial. */
export function restoredTerraServiceTierCalls(value: unknown): TerraServiceTierCall[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_TERRA_SERVICE_TIER_CALLS).flatMap(raw => {
    const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    if (!item || typeof item.phase !== 'string' || !PHASE.test(item.phase) || !Number.isSafeInteger(item.status) ||
        typeof item.at !== 'string' || Number.isNaN(Date.parse(item.at))) return [];
    return [{ phase: item.phase, status: item.status as number, ...terraServiceTierOutcome(item), at: item.at }];
  });
}
