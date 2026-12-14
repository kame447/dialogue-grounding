import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import * as current from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { MAC_CANDIDATE_EXTRACTION_SPEC as spec } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { checkpoint, jevBytes, terraBytes } from '../dialogue-model/runtime/diagnostics/v38-combo-replay.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import type { Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { observationMemo } from './support/v26-scenarios/fixtures.ts';
import { legacyBranches, scenarios, rows, type Step } from './support/v38-combo/scenarios.ts';
import { cell, memoSha, neutral, own, session, type Played } from './support/v38-combo/replay.ts';
import { legacyPins, reviewPins } from './support/v38-combo/pins.ts';

const timeouts = { localMs: 45000, decisionMs: 15000, generationMs: 40000, observationMs: 85000 };
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function entry(m: typeof current, strategy: Strategy, rotationMode: string) {
  const baseProfileSha256 = m.v36ParticipantProfileHash(profileFor(own), V38_PARTICIPANT_PROFILE);
  return session('000', strategy, ports => m.createCandidateTurnRuntime({ ...ports, timeouts, baseProfileSha256, spec }), rotationMode);
}

// A retains its own journal and offset-based extraction responses throughout.
async function legacyA(m: typeof current, strategy: Strategy, rotationMode: string, steps: Step[]) {
  const events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', text: '一緒に呼び方を決めよう。', nonReferential: true }];
  const wire: Buffer[] = [], saves: unknown[] = [], ledger: unknown[] = [];
  const profileSha256 = m.v36ParticipantProfileHash(profileFor(own), V38_PARTICIPANT_PROFILE);
  let script: Step;
  const create = () => m.createV36TurnRuntime({
    own, rotationMode, strategy, profileSha256, participantDialogueProfile: V38_PARTICIPANT_PROFILE, timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail('reobserve'); } },
    onPersistInFlight(state) { saves.push(structuredClone(state)); },
    async jev(request) {
      wire.push(jevBytes(request));
      return Object.fromEntries(Object.entries(request.questions).map(([key, q]) => {
        const labels = Object.keys(q.criteria), choice = script.choices[key] ?? neutral(key);
        assert.ok(labels.includes(choice), key);
        return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
      }));
    },
    client: { async complete(messages, { phase }) {
      wire.push(terraBytes(messages));
      if (phase === 'generation') return { text: script.ai.join('') + (script.adoption ? '\n' + script.adoption : '') };
      assert.ok(phase === 'local_extraction' || phase === 'ai_extraction');
      const text = (phase === 'local_extraction' ? script.human : script.ai).join('');
      return { text: JSON.stringify({ units: [{ start: 0, end: text.length, text }] }) };
    } },
  });
  let runtime = create(), state: current.V36PrivateState = await runtime.initializePrivateState();
  for (const [i, input] of steps.entries()) {
    script = input;
    const seq = events.length + 1, id = 'event-' + seq;
    events.push({ seq, id, speaker: 'human', text: input.human.join('') });
    const turn = await runtime.runAiTurn({ events, lastEventId: id, requestSeq: i + 1, privateState: state });
    assert.ok(turn.text === input.ai.join(''));
    events.push({ seq: seq + 1, id: 'event-' + (seq + 1), speaker: 'ai', text: turn.text });
    state = await runtime.completeDeferredAiExtraction(turn.privateState, events, null, undefined);
    saves.push(structuredClone(state));
    ledger.push(state.ledger);
    if (!i) {
      runtime = create();
      state = runtime.restorePrivateState(structuredClone(state), events, memoSha);
      saves.push(state);
    }
  }
  return { wire, saves, ledger };
}

async function pair(create: () => ReturnType<typeof session>, steps: Step[], caseId: string) {
  const h = create();
  const first = await h.play(steps[0]);
  const saved = h.runtime.snapshot(first.state);
  const resumed = create();
  if (h.manifest) {
    const identify = (trial: ReturnType<typeof session>) => cell(trial, caseId, trial.manifest!.bits,
      (trial.runtime.initialPrivateState() as current.V36PrivateState).strategy);
    const read = checkpoint(identify(h), h.events, memoSha, saved);
    resumed.restore(read(identify(resumed), h.events, memoSha), h.events);
  } else resumed.restore(saved, h.events);
  const next = await resumed.play(steps[1]);
  const wire = [first, next].flatMap(out => out.exchange.sent.map(row => row.body));
  const saves = [first.saves, saved, next.before, next.saves, resumed.runtime.snapshot(next.state)];
  return { first, next, wire, saves, ledger: [first.state.ledger, next.state.ledger] };
}

test('532a5550 A and C, both strategies, orientations and branches after agreement, 16 exact comparisons', async t => {
  t.mock.method(Date, 'now', () => 100);
  for (const rotation of ['relative_0', 'relative_90_180_270']) for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    for (const id of ['R2', 'R4']) for (const kind of ['A', 'C']) {
      const b = kind === 'A' ? await legacyA(current, strategy, rotation, legacyBranches[id])
        : await pair(() => entry(current, strategy, rotation), legacyBranches[id], id);
      const key = [kind, rotation, strategy, id].join('/');
      assert.equal(digest([b.wire.map(buf => buf.toString('base64')), b.saves, b.ledger]), legacyPins[key], key);
      if (rotation === 'relative_90_180_270' && kind === 'C') {
        const combo = await pair(() => session('000', strategy), legacyBranches[id], id);
        assert.equal(combo.wire.length, b.wire.length);
        assert.ok(combo.wire.every((body, i) => body.equals(b.wire[i])));
        assert.notEqual(digest(combo.saves), digest(b.saves));
      }
    }
  }
});

function fingerprint(out: Played) {
  return digest(out.exchange.sent.map(({ post, body }) => [post.stage, createHash('sha256').update(body).digest('hex')]));
}
test('restart keeps every cell isolated, with the next turn equal to continuous execution', async t => {
  t.mock.method(Date, 'now', () => 100);
  let good = 0, rejected = 0;
  for (const [i, [bits, strategy]] of rows.entries()) {
    const create = () => session(bits, strategy);
    const { first, next, saves } = await pair(create, scenarios.R2, 'R2');
    const continuous = create();
    const start = await continuous.play(scenarios.R2[0]);
    const history = structuredClone(continuous.events);
    const saved = continuous.runtime.snapshot(start.state);
    const second = await continuous.play(scenarios.R2[1]);
    assert.equal(fingerprint(first), fingerprint(start));
    assert.equal(fingerprint(next), fingerprint(second));
    assert.ok(JSON.stringify([next.saves, next.state]) === JSON.stringify([second.saves, second.state]));
    good++;
    const [prep, resumed, bypass, repair] = reviewPins[bits];
    assert.equal(fingerprint(first), prep);
    assert.equal(fingerprint(next), resumed);
    assert.equal(digest(saves), strategy === 'bypass-enabled' ? bypass : repair);
    for (const flip of [8, 4, 2, 1]) {
      const [otherBits, otherStrategy] = rows[i ^ flip];
      const other = session(otherBits, otherStrategy);
      assert.throws(() => other.restore(saved, history), { code: 'invalid_state' });
      assert.throws(() => other.restore(first.saves[0], history.slice(0, 2)), { code: 'invalid_state' });
      assert.deepEqual([other.exchange.sent.length, other.saves.length], [0, 0]);
      rejected++;
    }
  }
  assert.deepEqual([good, rejected], [16, 64]);
});

test('the outer checkpoint rejects a changed prefix, run, case, repetition, board or memo', async () => {
  const h = session('111', 'repair-first');
  const start = await h.play(scenarios.R2[0]);
  const actual = cell(h, 'R2', '111/repair-first', start.state.strategy);
  const events = h.events.slice(0, 2);
  const read = checkpoint(actual, events, memoSha, start.saves[0]);
  const changed = [{ ...events[0], text: '異なる開始発話。' }, events[1]];
  assert.throws(() => read(actual, changed, memoSha), /invalid_combo_checkpoint/);
  assert.throws(() => read(actual, events, '0'.repeat(64)), /invalid_combo_checkpoint/);
  for (const change of [{ runId: 'other' }, { caseId: 'R4' }, { repetition: 2 }, { boardId: 'other' }]) {
    assert.throws(() => read({ ...actual, ...change }, events, memoSha), /invalid_combo_checkpoint/);
  }
});
