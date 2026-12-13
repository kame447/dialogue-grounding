// Local synthetic pilot only. No reception, participant store, private prompt or production endpoint for trials.
// Run with Node 24 and --live only after authorizing the configured research transport.
import { pathToFileURL } from 'node:url'
import { createV36TurnRuntime, v36ParticipantProfileHash } from '../jev-strategy-trial/participant-runtime.ts'
import { createLunaObserver } from '../observation/observe.ts'
import { RESEARCH_MAX_DEADLINE_MS } from '../v2/research-timeouts.ts'
import { createJevChoiceTransport } from '../local-grounding/jev-local-test.ts'
import { createChatClient } from '../client.mjs'
import { loadConfig } from '../config.mjs'
import { createWorkerParticipantRuntime } from '../../../workers/tangram-experiment/src/participant-runtime.ts'
import { V38_PARTICIPANT_PROFILE } from '../jev-strategy-trial/contract.ts'
import { createTrialV2, modelView } from '../stimuli/scatter-v2.mjs'
import { resolveFigureSelection } from '../stimuli/figure-bank.ts'
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../observation/initial-observation-generation.ts'
import { createRotationMemoryObserver } from '../observation/rotation-memo.ts'
import { projectOwnFigures, rotationMemorySource } from '../../../workers/tangram-experiment/src/rotation-memory-source.ts'

// The pilot uses two deterministic, synthetic boards. Only the own-side projection leaves this process.
const rotationMode = 'relative_90_180_270'
const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' }

export function board(seed) {
  const figureSelection = resolveFigureSelection({ mode: 'seeded_random', selectionSeed: seed, figureCount: 4 })
  const trial = createTrialV2({ seed, rotationMode, figureSelection })
  const view = modelView(trial)
  const own = { ownAnchors: view.anchors, ownImage: { mimeType: view.mimeType, base64: view.png.toString('base64') } }
  return { own, trial }
}

// Build only the profile. These inert ports never open a session or dispatch participant requests.
export function profileFor(own, participantDialogueProfile = V38_PARTICIPANT_PROFILE) {
  const config = createWorkerParticipantRuntime({
    own, pin, participantDialogueProfile, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
    usage: {}, proxy: {},
  })
  return config.jevResearch.profile
}

const researchLimits = { maxDeadlineMs: RESEARCH_MAX_DEADLINE_MS }
const safeCode = e => /^[a-z_]{2,60}$/u.test(e?.code) ? e.code : 'request_failed'
const ms = start => Math.round(performance.now() - start)

export function classifyTurn(calls, trace, judgment) {
  const recovery = []
  const units = trace?.research?.units ?? []
  if (!units.length || units.some(u => u.source !== 'terra')) recovery.push('unit_fallback')
  if (calls.filter(c => c.phase === 'local_extraction').length > 1) recovery.push('unit_retry')
  if (judgment?.extractionStatus !== 'assessed') recovery.push('unassessed_' + (judgment?.extractionFailure ?? 'missing'))
  if (calls.some(c => c.attempts?.length > 1)) recovery.push('transport_retry')
  if (calls.some(c => c.phase === 'observation_targeted') &&
      trace?.research?.prestage?.observation?.status !== 'updated') recovery.push('without_reobservation')
  const errors = calls.filter(c => c.error || c.elapsedMs > c.limitMs || c.attempts?.some(a => a.error)).map(c => c.phase)
  return { errors, recovery, eligible: !errors.length && !recovery.length }
}

function transports(profile) {
  const config = loadConfig(process.env)
  if (config.provider !== 'cloudflare' || config.baseUrl !== 'https://dialogue-grounding-ai-proxy.kame-website.workers.dev/v1') {
    throw Error('unexpected_endpoint')
  }
  const { decisionMs, lunaAttemptMs } = profile.timeouts
  const jev = createJevChoiceTransport({ timeoutMs: decisionMs, costCapUsd: 0.5, researchLimits })
  let jevCalls = 0, terraCalls = 0
  return {
    jev,
    async choice(request, options) {
      if (++jevCalls > 200) throw Error('budget')
      const result = await jev.request(request, options)
      if (jev.lastEvidence?.model !== pin.jevModelId) throw Error('model_mismatch')
      return result
    },
    async complete(messages, options, attempts) {
      // Same model as the Terra pilot. Reject the general dialogue route, which can select Luna.
      const client = createChatClient({ ...config, purpose: 'visual_observation', maxCompletionTokens: undefined,
        timeoutMs: lunaAttemptMs }, async (url, init) => {
        const start = performance.now()
        const attempt = { phase: options.phase, limitMs: Math.min(lunaAttemptMs, options.timeoutMs),
          retry: attempts.length > 0, error: null }
        attempts.push(attempt)
        try {
          if (++terraCalls > 100) throw Error('budget')
          const response = await fetch(url, { ...init, redirect: 'error' })
          attempt.status = response.status
          if (!response.ok) attempt.error = 'http_' + response.status
          return response
        } catch (e) {
          attempt.error = init.signal.aborted ? 'timeout' : safeCode(e)
          throw e
        } finally { attempt.toHeadersMs = ms(start) }
      })
      const result = await client.complete(messages, { timeoutMs: options.timeoutMs })
      if (result.model !== pin.terraModelId) throw Error('model_mismatch')
      return result
    },
    emit(row) {
      const text = JSON.stringify(row)
      if (jev.leaks(text) || text.includes(config.apiKey) || /data:image|base64|image_url/iu.test(text)) throw Error('unsafe_log')
      console.log(text)
    },
  }
}

export async function dialogue(seed, strategy, ports) {
  const { trial, own } = board(seed)
  const profile = profileFor(own)
  const profileSha256 = v36ParticipantProfileHash(profile, V38_PARTICIPANT_PROFILE)
  const { timeouts } = profile
  const emit = data => ports.emit({ seed, strategy, ...data })
  const events = []
  let seq = 1, trace, calls = [], raw, direction, planned
  function add(speaker, text) {
    const n = events.length + 1, id = 'event-' + n
    events.push({ seq: n, id, speaker, text, ...(n === 1 && { nonReferential: true }) })
    return id
  }
  const opening = 'よろしくね。まずどの形から話そうか？'
  add('ai', opening)
  emit({ kind: 'start', profileSha256, timeouts, pin, rotationMode, slots: own.ownAnchors.map(a => a.id), opening })
  // Always report individual calls, including ones that finish after a semantic-unit deadline.
  const inFlight = new Set()
  function measure(phase, options, task) {
    const call = { seq, phase, limitMs: options.timeoutMs, error: null, attempts: [] }
    calls.push(call)
    const start = performance.now()
    const run = Promise.resolve().then(() => task(call)).catch(e => {
      call.error = e?.code === 'timeout' ? 'timeout' : options.signal?.aborted ? 'aborted' : safeCode(e)
      throw e
    }).finally(() => {
      call.elapsedMs = ms(start)
      if (options.signal?.aborted && !call.error) call.error = 'aborted'
      inFlight.delete(run)
    })
    inFlight.add(run)
    return run
  }
  async function flush() {
    await Promise.allSettled([...inFlight])
    // A human unit retry is handled above the HTTP transport by extractSemanticUnits.
    let local = 0
    for (const call of calls) {
      const retry = call.phase === 'local_extraction' && ++local > 1
      emit({ kind: 'call', ...call, retry, internalRetry: call.attempts.length > 1 })
    }
  }
  const client = { complete(messages, options) {
    return measure(options.phase, options, async call => {
      const result = await ports.complete(messages, options, call.attempts)
      call.model = result.model
      call.tokens = result.usage
      if (options.phase === 'generation') raw = result.text
      if (options.phase === 'local_extraction' || options.phase === 'ai_extraction') {
        // Keep only the count. Do not print extraction material, including malformed bodies.
        try {
          const { units } = JSON.parse(result.text)
          call.unitCount = Array.isArray(units) ? units.length : null
        } catch { call.unitCount = null }
      }
      return result
    })
  } }
  const rotation = createRotationMemoryObserver({
    own, project: () => projectOwnFigures(trial, own.ownAnchors, rotationMemorySource()),
    base: createLunaObserver(client, { timeoutMs: timeouts.observationMs, researchLimits }),
  })
  const runtime = createV36TurnRuntime({
    own, strategy, rotationMode, profileSha256, participantDialogueProfile: V38_PARTICIPANT_PROFILE, timeouts, client,
    observer: { ...rotation, observeAll(input, options) {
      return measure('rotation_memory', options, () => rotation.observeAll(input, options))
    } },
    onJevTurnTrace(t) { trace = t },
    jev(request, stage, options) {
      return measure('jev_' + stage, options, async call => {
        const answers = await ports.choice(request, options)
        call.model = ports.jev.lastEvidence.model
        call.costUsd = ports.jev.lastEvidence.costUsd
        call.fields = Object.keys(answers).length
        if (answers.request_direction) direction = request.questions.request_direction.criteria[answers.request_direction.choice]
        if (answers.human_destination) planned = request.questions.human_destination.criteria[answers.human_destination.choice]
        return answers
      })
    },
  })
  const [cue, name] = seed === 3801 ? ['手鏡', 'ミラー'] : ['ペンギン', 'ペンちゃん']
  const human = ['まず' + cue + 'みたいなのはそっちにもある？', 'じゃあそれは「' + name + '」で。',
    name + 'で決まりでいい？', '次は？', '次のはそっちから一つ選んで教えて。']
  let eligible = true
  try {
    let state = await runtime.initializePrivateState()
    await flush()
    for (const [i, text] of human.entries()) {
      calls = []
      trace = raw = direction = planned = null
      const lastEventId = add('human', text)
      seq = events.length + 1
      const res = await runtime.runAiTurn({ events, lastEventId, requestSeq: i + 1, privateState: state })
      add('ai', res.text)
      state = await runtime.completeDeferredAiExtraction(res.privateState, events, undefined, undefined)
      await flush()
      const judgment = state.judgments.at(-1)
      const quality = classifyTurn(calls, trace, judgment)
      eligible &&= quality.eligible
      const { agreements, humanSources } = state.trialState.memory.naming
      const prestage = trace?.research?.prestage
      emit({ kind: 'turn', seq, human: text, public: res.text, raw, direction, planned,
        destination: trace?.destination, actions: trace?.planIssues, changes: trace?.intervention,
        choices: Object.fromEntries(Object.entries(prestage?.choices ?? {}).filter(([k]) =>
          /^(attention|partner_|new_gap_|new_target_|reobserve|request_direction|naming_)/u.test(k))),
        unitSources: trace?.research?.units?.map(u => u.source), aiExtraction: judgment.extractionStatus,
        observation: prestage?.observation?.status, agreements, humanSources, proposal: trace?.nameProposal,
        chars: Array.from(res.text).length, ...quality })
    }
    emit({ kind: 'end', complete: true, eligible, costUsdCumulative: ports.jev.spentUsd })
  } catch (e) {
    await flush()
    emit({ kind: 'end', seq, complete: false, eligible: false, error: safeCode(e) })
    return false
  }
  return eligible
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--live') throw Error('explicit_live_mode_required')
  const ports = transports(profileFor(board(3801).own))
  for (const seed of [3801, 3802]) {
    for (const strategy of ['bypass-enabled', 'repair-first']) {
      if (!await dialogue(seed, strategy, ports)) process.exitCode = 1
    }
  }
}
