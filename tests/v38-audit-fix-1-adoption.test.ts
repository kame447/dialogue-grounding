import assert from 'node:assert/strict';
import test from 'node:test';
import { V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { createV36TurnRuntime, type V36PrivateState } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';

const [a, b] = slots;
const offer = '細部は違うけど風車でいこう。';
const citation = `q_4_0_${offer.length}`;
const adoption = `##採用 ${citation} ${a} 風車`;
const ship = `##提案 ${b} 船`;

async function replay(strategy: Strategy, reply: string, requireBoth = false) {
  const requests: string[] = [];
  const events: V26Event[] = [];
  function append(speaker: 'ai' | 'human', text: string) {
    const seq = events.length + 1, id = 'event-' + seq;
    events.push({ seq, id, speaker, text, ...(seq === 1 && { nonReferential: true }) });
    return id;
  }
  append('ai', '形を比べよう。');
  let choices: Record<string, string>, response: string;
  let acceptShip = false, offered: string[] = [];
  const runtime = createV36TurnRuntime({
    strategy, participantDialogueProfile: V38_PARTICIPANT_PROFILE, rotationMode: 'relative_0',
    profileSha256: 'a'.repeat(64), own: { ownAnchors: anchors, ownImage },
    timeouts: { observationMs: 1000, localMs: 1000, decisionMs: 1000, generationMs: 1000 },
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    async jev(request) {
      requests.push(JSON.stringify(request));
      return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria);
        let choice = choices[field] ?? labels[0];
        if (acceptShip && field === 'naming_1') {
          offered = labels;
          choice = labels.find(label => label.startsWith('agree_full_')) ?? 'none';
        }
        assert.ok(labels.includes(choice), `${field} lacks ${choice}`);
        const probabilities = Object.fromEntries(labels.map(label => [label, Number(label === choice)]));
        return [field, { type: 'choice', choice, probabilities }];
      }));
    },
    client: { async complete(messages, { phase }) {
      if (phase === 'generation') return { text: response };
      const input = String(messages.at(-1)!.content);
      const units = input.split(/(?<=。)/u).map(text => {
        const start = input.indexOf(text);
        return { text, start, end: start + text.length };
      });
      return { text: JSON.stringify({ units }) };
    } },
  });
  let state: V36PrivateState = await runtime.initializePrivateState();
  async function publish(human: string, ai: string, answers: Record<string, string>) {
    choices = answers;
    response = ai;
    const lastEventId = append('human', human);
    const result = await runtime.runAiTurn({ events, lastEventId, requestSeq: state.judgments.length + 1, privateState: state });
    assert.equal(result.text, ai.split('\n')[0]);
    append('ai', result.text);
    state = await runtime.completeDeferredAiExtraction(result.privateState, events, undefined, undefined);
    return state.trialState!.memory.naming;
  }
  await publish('羽は三枚に見える。' + (requireBoth ? 'もう一つは底が丸い。' : ''), '羽は二枚に見えるよ。', {
    new_gap_local_1: 'explicit', new_target_local_1: 'figures_1',
    new_gap_local_2: 'explicit', new_target_local_2: 'figures_2', new_gap_local_3: 'same_as_units',
  });
  const start = offer.indexOf('風車');
  const ledger = await publish(offer, reply, {
    new_gap_local_1: 'continues_0', practical_binding_0: 'practical_0', row_stay_0: 'practical',
    ...(requireBoth && { practical_binding_1: 'practical_0', row_stay_1: 'practical' }),
    [`referent_m_4_0_${offer.length}`]: 'figures_1', partner_name_proposal: 'adopt_full_' + citation,
    partner_name_start: 'n_' + start, partner_name_end: 'n_' + (start + 2), naming_1: 'may_propose',
  });
  const trace = runtime.getAttempts().at(-1) as {
    jevCommandedNames: string[]; jevPermittedNames: string[]; proposalStatus: string;
    recordedProposal: unknown; adoption: { established: unknown };
  };
  assert.deepEqual(trace.jevCommandedNames, requireBoth ? [a, b] : [a]);
  assert.deepEqual(trace.jevPermittedNames, [a, b]);
  return { ledger, trace, requests, async accept() {
    acceptShip = true;
    const next = await publish('船でいいよ', 'それで決まりだね。', {});
    assert.ok(offered.some(label => label.startsWith('agree_full_')));
    return next.agreements.map(({ proposal }) => [proposal.figureId, proposal.name, proposal.proposedBy]);
  } };
}

for (const requireBoth of [false, true]) test(`#332 adoption on a and ${requireBoth ? 'required' : 'optional'} proposal on b`, async () => {
  const wires = [];
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    const run = await replay(strategy, `風車にしよう。もう一つは「船」はどう？\n${adoption}\n${ship}`, requireBoth);
    assert.ok(run.trace.adoption.established);
    assert.equal(run.trace.proposalStatus, 'named');
    assert.deepEqual(run.trace.recordedProposal, { figure: b, name: '船' });
    assert.ok(run.ledger.proposals.some(p => p.proposedBy === 'ai' && p.figureId === b && p.name === '船'));
    assert.deepEqual(await run.accept(), [[a, '風車', 'human'], [b, '船', 'ai']]);
    wires.push(JSON.stringify(run.requests));
  }
  assert.ok(wires[0] === wires[1], 'Jev requests must match between strategies');
});

for (const [reason, reply] of [
  ['wrong adoption citation and optional b', `もう一つは「船」はどう？\n##採用 q_2_0_1 ${a} 風車\n${ship}`],
  ['wrong adoption name and unquoted a', `船はどう？\n##採用 ${citation} ${a} 風見鶏\n##提案 ${a} 船`],
]) test(`#332 failed adoption keeps a required: ${reason}`, async () => {
  const { ledger, trace } = await replay('repair-first', reply);
  assert.equal(trace.adoption.established, null);
  assert.equal(trace.proposalStatus, 'malformed');
  assert.equal(trace.recordedProposal, null);
  assert.deepEqual(ledger.proposals, []);
  assert.deepEqual(ledger.agreements, []);
});

for (const [reason, report] of [
  ['adopted figure', adoption],
  ['unadopted human name', `##採用 q_2_0_1 ${a} 風車`],
]) test(`#332 duplicate of ${reason} never becomes an AI proposal`, async () => {
  const { ledger, trace } = await replay('repair-first', `「風車」だね。\n${report}\n##提案 ${a} 風車`);
  assert.equal(!!trace.adoption.established, report === adoption);
  assert.equal(trace.recordedProposal, null);
  assert.ok(!ledger.proposals.some(p => p.proposedBy === 'ai'));
});

test('#332 a different quoted name on a can still satisfy the requirement after a failed adoption', async () => {
  const { ledger, trace } = await replay('repair-first', `「鳥」はどう？\n##採用 q_2_0_1 ${a} 風車\n##提案 ${a} 鳥`);
  assert.equal(trace.adoption.established, null);
  assert.equal(trace.proposalStatus, 'named');
  assert.deepEqual(trace.recordedProposal, { figure: a, name: '鳥' });
  assert.ok(ledger.proposals.some(p => p.figureId === a && p.name === '鳥' && p.proposedBy === 'ai'));
});
