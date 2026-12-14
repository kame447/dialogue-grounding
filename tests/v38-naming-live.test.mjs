import assert from 'node:assert/strict'
import test from 'node:test'
import { board, profileFor, classifyTurn, dialogue } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs'
import { V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts'

test('v36 through v38 use the Worker profile rather than a hand-picked research deadline', () => {
  const { own } = board(3801)
  for (const profile of [V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE]) {
    assert.deepEqual(profileFor(own, profile).timeouts, {
      localMs: 45_000, decisionMs: 15_000, generationMs: 40_000,
      observationMs: 85_000, lunaAttemptMs: 85_000, trialMs: 900_000,
    })
  }
})

const trace = { research: { units: [{ source: 'terra' }], prestage: { observation: { status: 'updated' } } } }
const assessed = { extractionStatus: 'assessed' }
const clean = { phase: 'ai_extraction', limitMs: 45000, elapsedMs: 17000, error: null }
test('short-deadline regressions, silent fallbacks and recovered calls never qualify a run', () => {
  for (const elapsedMs of [16600, 17000]) {
    assert.equal(classifyTurn([{ ...clean, elapsedMs }], trace, assessed).eligible, true)
    assert.equal(classifyTurn([{ ...clean, elapsedMs, limitMs: 3000 }], trace, assessed).eligible, false)
  }
  for (const calls of [
    [{ ...clean, error: 'timeout' }],
    [{ ...clean, attempts: [{ error: 'http_503' }, { error: null }] }],
    [{ phase: 'local_extraction' }, { phase: 'local_extraction' }],
  ]) assert.equal(classifyTurn(calls, trace, assessed).eligible, false)
  assert.equal(classifyTurn([clean], trace, { extractionStatus: 'unassessed', extractionFailure: 'units' }).eligible, false)
  assert.equal(classifyTurn([clean], { research: { units: [{ source: 'fallback_sentence_split' }] } }, assessed).eligible, false)
  assert.equal(classifyTurn([{ phase: 'observation_targeted' }], { research: { units: trace.research.units } }, assessed).eligible, false)
})

async function exercise(strategy, fault) {
  const log = []
  let sent = 0
  const ok = await dialogue(3801, strategy, {
    emit(row) { log.push(row) }, jev: { lastEvidence: { model: 'mock', costUsd: 0 }, spentUsd: 0 },
    async choice(request) {
      return Object.fromEntries(Object.entries(request.questions).map(([key, question]) => {
        const labels = Object.keys(question.criteria)
        const choice = ({ new_gap_local_1: 'doubtful', new_target_local_1: 'figures_1', row_stay_0: 'hold' })[key]
        const selected = !sent && labels.includes(choice) ? choice : labels[0]
        const probabilities = Object.fromEntries(labels.map(label => [label, Number(label === selected)]))
        return [key, { type: 'choice', choice: selected, probabilities }]
      }))
    },
    async complete(messages, options) {
      if (options.phase === 'generation') {
        sent++
        return { text: '形を見ているよ。', model: 'mock' }
      }
      if (fault && !sent) throw Object.assign(new Error('synthetic'), { code: 'timeout' })
      const text = String(messages.at(-1).content)
      return { text: JSON.stringify({ units: [{ start: 0, end: text.length, text }] }), model: 'mock' }
    },
  })
  assert.equal(ok, !fault)
  assert.equal(log.at(-1).complete, true)
  const first = log.find(row => row.kind === 'turn')
  const calls = log.filter(row => row.kind === 'call')
  assert.ok(calls.every(row => row.elapsedMs >= 0 && 'error' in row && typeof row.retry === 'boolean'))
  assert.equal(calls.find(row => row.phase === 'rotation_memory').limitMs, 85000)
  assert.equal(calls.find(row => row.phase === 'local_extraction').limitMs, 3000)
  assert.equal(calls.find(row => row.phase === 'ai_extraction').limitMs, 45000)
  assert.equal(calls.find(row => row.phase === 'generation').limitMs, 40000)
  assert.equal(calls.find(row => row.phase === 'jev_prestage').limitMs, 15000)
  assert.ok(calls.filter(row => row.phase.startsWith('jev_')).every(row => row.limitMs === 15000))
  if (fault) {
    assert.equal(calls.filter(row => row.retry).length, 1)
    assert.deepEqual(first.recovery, ['unit_fallback', 'unit_retry'])
    assert.equal(first.eligible, false)
  }
  return { first, config: log[0] }
}

test('the same simulated hold and timeouts reach both conditions, with only the existing intervention', async () => {
  const bypass = await exercise('bypass-enabled', false)
  const repair = await exercise('repair-first', false)
  assert.deepEqual(bypass.config.timeouts, repair.config.timeouts)
  assert.equal(bypass.config.profileSha256, repair.config.profileSha256)
  assert.equal(bypass.first.actions[0].action, 'hold')
  assert.equal(repair.first.actions[0].action, 'repair_now')
  assert.equal(bypass.first.changes.length, 0)
  assert.equal(repair.first.changes.length, 1)
})

test('a participant-runtime timeout followed by sentence splitting stays visible after the final turn', async () => {
  await exercise('repair-first', true)
})
