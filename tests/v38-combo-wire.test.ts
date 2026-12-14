import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import * as current from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { MAC_CANDIDATE_EXTRACTION_SPEC as spec } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { jevRequestHash } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import type { CandidateSnapshot, CandidateState } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { checkpoint, jevBytes, terraBytes } from '../dialogue-model/runtime/diagnostics/v38-combo-replay.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import type { Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { observationMemo } from './support/v26-scenarios/fixtures.ts';
import { legacyBranches, scenarios, rows, type Step } from './support/v38-combo/scenarios.ts';
import { cell, memoSha, neutral, own, session, proposed, tables, type Played } from './support/v38-combo/replay.ts';
import { legacyPins, reviewPins } from './support/v38-combo/pins.ts';
import { proposedPins } from './support/v38-combo/proposed-pins.ts';

const timeouts = { localMs: 45000, decisionMs: 15000, generationMs: 40000, observationMs: 85000 };
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function entry(m: typeof current, strategy: Strategy, rotationMode: string) {
  const baseProfileSha256 = m.v36ParticipantProfileHash(profileFor(own), V38_PARTICIPANT_PROFILE);
  return session('000', strategy, 'reference', ports => m.createCandidateTurnRuntime({ ...ports, timeouts, baseProfileSha256, spec }), rotationMode);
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
    assert.deepEqual(h.manifest, resumed.manifest);
    const identify = (trial: ReturnType<typeof session>) => cell(trial, caseId, trial.manifest!.bits);
    const read = checkpoint(identify(h), h.events, memoSha, saved);
    resumed.restore(read(identify(resumed), h.events, memoSha), h.events);
  } else resumed.restore(saved, h.events);
  const next = await resumed.play(steps[1]);
  const wire = [first, next].flatMap(out => out.exchange.sent.map(row => row.body));
  const saves = [first.saves, saved, next.before, next.saves, resumed.runtime.snapshot(next.state)] as const;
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
        const hashes = new Set([digest(b.saves)]);
        for (const table of tables) {
          const combo = await pair(() => session('000', strategy, table), legacyBranches[id], id);
          assert.equal(combo.wire.length, b.wire.length);
          assert.ok(combo.wire.every((body, i) => body.equals(b.wire[i])));
          hashes.add(digest(combo.saves));
        }
        assert.equal(hashes.size, 3);
      }
    }
  }
});

function fingerprint(out: Played) {
  return digest(out.exchange.sent.map(({ post, body }) => [post.stage, createHash('sha256').update(body).digest('hex')]));
}

type Pair = Awaited<ReturnType<typeof pair>>;

// Reconstruct the exact candidate journal from the corresponding control.
// Only the runtime profile, its memo binding and actual Jev call keys may move.
function explainSaves(control: Pair, candidate: Pair) {
  const from = control.saves[1].profileSha256, to = candidate.saves[1].profileSha256;
  const approval = (profileSha256: string) => researchHash({ profileSha256, memo: observationMemo });
  const requests = (out: Played) => out.exchange.sent
    .filter(({ post }) => ['prestage', 'plan', 'detail'].includes(post.stage))
    .map(({ body }) => jevRequestHash(JSON.parse(body.toString())));
  const keys = new Map<string, string>();
  for (const turn of ['first', 'next'] as const) {
    const a = requests(control[turn]), b = requests(candidate[turn]);
    assert.equal(a.length, b.length);
    for (const [i, hash] of a.entries()) keys.set(hash, b[i]);
  }
  const seen = new Set<string>();
  function state(row: CandidateState) {
    let { trialState, inFlightTurn } = row;
    if (trialState) {
      assert.equal(trialState.approvalSha256, approval(from));
      trialState = { ...trialState, approvalSha256: approval(to) };
    }
    if (inFlightTurn) {
      const calls = Object.fromEntries(Object.entries(inFlightTurn.calls).map(([hash, answer]) => {
        assert.ok(keys.has(hash));
        seen.add(hash);
        return [keys.get(hash)!, answer];
      }));
      inFlightTurn = { ...inFlightTurn, calls };
    }
    return { ...row, trialState, inFlightTurn };
  }
  function snapshot(row: CandidateSnapshot) {
    assert.equal(row.profileSha256, from);
    return { ...row, profileSha256: to, state: state(row.state) };
  }
  const [first, saved, before, next, final] = control.saves;
  const expected = [first.map(snapshot), snapshot(saved), state(before), next.map(snapshot), snapshot(final)];
  assert.equal(seen.size, keys.size);
  assert.ok(JSON.stringify(expected) === JSON.stringify(candidate.saves), 'unexplained save difference');
}

test('continuous and resumed R2 agree and both kinds of snapshot reject a different cell or table', async t => {
  t.mock.method(Date, 'now', () => 100);
  const references: Pair[] = [];
  const candidates: string[][] = [];
  let cross = 0;
  for (const table of tables) {
    let good = 0, rejected = 0;
    const pairs: Pair[] = [];
    for (const [i, [bits, strategy]] of rows.entries()) {
      const create = () => session(bits, strategy, table);
      const run = await pair(create, scenarios.R2, 'R2');
      const { first, next, saves } = run;
      pairs.push(run);
      const continuous = create();
      const start = await continuous.play(scenarios.R2[0]);
      const history = structuredClone(continuous.events);
      const saved = continuous.runtime.snapshot(start.state);
      const second = await continuous.play(scenarios.R2[1]);
      assert.equal(fingerprint(first), fingerprint(start));
      assert.equal(fingerprint(next), fingerprint(second));
      assert.ok(JSON.stringify([next.saves, next.state]) === JSON.stringify([second.saves, second.state]));
      good++;
      if (table === 'reference') {
        const [prep, resumed, bypass, repair] = reviewPins[bits];
        assert.equal(fingerprint(first), prep);
        assert.equal(fingerprint(next), resumed);
        assert.equal(digest(saves), strategy === 'bypass-enabled' ? bypass : repair);
        references.push(run);
      } else {
        const [profile, prep, resumed, bypass, repair] = proposedPins[bits];
        assert.equal(proposed[i].profileSha256, profile);
        assert.equal(saved.profileSha256, profile);
        assert.equal(saves[1].profileSha256, profile);
        explainSaves(references[i], run);
        explainSaves(pairs[i % 2], run);
        const observed = [fingerprint(first), fingerprint(next), digest(saves)];
        assert.deepEqual(observed, [prep, resumed, strategy === 'bypass-enabled' ? bypass : repair]);
        candidates.push([bits, saved.profileSha256, ...observed]);
      }
      function reject(other: ReturnType<typeof session>) {
        assert.throws(() => other.restore(saved, history), { code: 'invalid_state' });
        assert.throws(() => other.restore(first.saves[0], history.slice(0, 2)), { code: 'invalid_state' });
        assert.deepEqual([other.exchange.sent.length, other.saves.length], [0, 0]);
      }
      for (const flip of [8, 4, 2, 1]) {
        const [otherBits, otherStrategy] = rows[i ^ flip];
        reject(session(otherBits, otherStrategy, table));
        rejected++;
      }
      reject(session(bits, strategy, table === 'reference' ? 'proposed' : 'reference'));
      cross++;
    }
    assert.deepEqual([good, rejected], [16, 64]);
    for (const i of pairs.keys()) {
      assert.equal(fingerprint(pairs[i].first), fingerprint(pairs[i ^ 4].first));
      assert.equal(fingerprint(pairs[i].next), fingerprint(pairs[i ^ 1].next));
    }
    assert.equal(new Set(pairs.map(p => fingerprint(p.first))).size, 4);
    assert.equal(new Set(pairs.map(p => fingerprint(p.next))).size, 8);
  }
  assert.equal(cross, 32);
  for (let i = 0; i < candidates.length; i += 2) {
    assert.deepEqual(candidates[i].slice(0, 4), candidates[i + 1].slice(0, 4));
    t.diagnostic(['proposed', ...candidates[i], candidates[i + 1][4]].join(' '));
  }
});

test('the outer checkpoint rejects a changed prefix, run, case, repetition, board or memo', async () => {
  const h = session('111', 'repair-first');
  const start = await h.play(scenarios.R2[0]);
  const actual = cell(h, 'R2', '111/repair-first');
  const events = h.events.slice(0, 2);
  const read = checkpoint(actual, events, memoSha, start.saves[0]);
  const changed = [{ ...events[0], text: '異なる開始発話。' }, events[1]];
  assert.throws(() => read(actual, changed, memoSha), /invalid_combo_checkpoint/);
  assert.throws(() => read(actual, events, '0'.repeat(64)), /invalid_combo_checkpoint/);
  for (const change of [{ table: 'proposed' as const }, { runId: 'other' }, { caseId: 'R4' }, { repetition: 2 }, { boardId: 'other' }]) {
    assert.throws(() => read({ ...actual, ...change }, events, memoSha), /invalid_combo_checkpoint/);
  }
});
