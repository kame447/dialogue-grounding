import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeV43 } from '../dialogue-model/runtime/jev-strategy-trial/v43-metrics.ts';
import { V42_PARTICIPANT_PROFILE, V42_RUNTIME_VERSION, V43_PARTICIPANT_PROFILE,
  V43_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';

const options = { participantDialogueProfile: V43_PARTICIPANT_PROFILE };
const base = { status: 'committed', visualRuntimeVersion: V43_RUNTIME_VERSION };
const p5 = (id: string, kind: 'human' | 'ai') => ({ id, action: { kind: 'practical', origin: { kind } } });
const replaced = (issueId: string, to: string) => ({ issueId, from: 'practical', to });

test('§3.7 置換元は論点 ID で照合し、実行数は実行後だけ、制限は手番・図形ごとに数える', () => {
  const turn = { ...base,
    research: { plan: { issues: [p5('i', 'human'), p5('j', 'ai'), p5('kept', 'human')] },
      execution: { namingRestricted: [
        { figureId: 'a', operations: [{ from: 'retract' }, { from: 'agree' }] },
        { figureId: 'b', operations: [{ from: 'may_propose' }] },
      ] } },
    planIssues: [{ id: 'i', action: 'repair_now' }, { id: 'j', action: 'in_progress' },
      { id: 'kept', action: 'practical', origin: 'human' }],
    // Deliberately out of plan order. Joining by position reverses the two leaders.
    intervention: [replaced('j', 'left_open_for_settled_naming'), replaced('i', 'repair_now'),
      { issueId: 'other', from: 'carry', to: 'repair_now' }],
    publication: { agreements: [{ figureId: 'c', proposedBy: 'human', proposalQuoteId: 'q', evidenceQuoteId: 'q' }],
      humanSettledNaming: [{ figureId: 'c', openGapIssueIds: ['j', 'another'] }] },
  };
  const move = { ...base, research: { plan: { issues: [p5('left', 'ai'), p5('partner', 'human')] },
    execution: { namingRestricted: [{ figureId: 'a' }] } },
    planIssues: [{ id: 'left', action: 'in_progress' }, { id: 'partner', action: 'in_progress' }],
    intervention: [replaced('partner', 'left_open_for_partner_move'), replaced('left', 'left_open_for_partner_move')] };
  const repair = { ...base, research: { plan: { issues: [p5('k', 'ai')] } },
    planIssues: [{ id: 'k', action: 'repair_now' }], intervention: [replaced('k', 'repair_now')] };
  const jevTraces = [turn, move, repair, { ...turn, status: 'superseded' }, { ...turn, status: 'error' },
    { ...turn, visualRuntimeVersion: V42_RUNTIME_VERSION }];
  const record = { options, strategy: 'repair-first', jevTraces } as const;
  const before = structuredClone(record);
  assert.deepEqual(summarizeV43(record), {
    strategy: 'repair-first', committedTurns: 3,
    p5: {
      ai: { executed: 0, replaced: 3, repair_now: 1, left_open_for_partner_move: 1, left_open_for_settled_naming: 1 },
      human: { executed: 1, replaced: 2, repair_now: 1, left_open_for_partner_move: 1, left_open_for_settled_naming: 0 },
    },
    namingRestrictions: 3, humanSettled: { total: 1, withOpenGap: 1, withoutOpenGap: 0 },
    retainedAgreementsOnOpenGap: 0, recordedProposals: 0, recordedProposalsOnOpenGap: 0,
  });
  assert.deepEqual(record, before);
  assert.equal(summarizeV43({ ...record, options: { participantDialogueProfile: V42_PARTICIPANT_PROFILE } }), null);
});

test('§3.7 許可時の成立は図形と提案・受諾の引用で照合し、提案や採用の申告だけでは数えない', () => {
  const turn = { ...base, openGapFigures: [{ figureId: 'a', issueIds: ['i'] }, { figureId: 'b', issueIds: ['j'] }],
    planIssues: [{ id: 'i', action: 'practical', origin: 'ai' }],
    naming: [
      { kind: 'adopt_human_proposal', source: { figureId: 'a' }, quoteId: 'offer', judgmentRight: 'ai_retained' },
      { kind: 'agree', figureId: 'b', evidenceQuoteId: 'yes', judgmentRight: 'ai_retained' },
    ],
    adoption: { report: { figure: 'a', quoteId: 'offer' } },
  };
  const human = { figureId: 'a', proposedBy: 'human', proposalQuoteId: 'offer', evidenceQuoteId: 'offer' };
  const ai = { figureId: 'b', proposedBy: 'ai', proposalQuoteId: 'earlier', evidenceQuoteId: 'yes' };
  const published = { ...turn, publication: { agreements: [human, ai] } };
  const proposed = { ...base, recordedProposal: { figure: 'a', name: '帆船' }, openGapFigures: turn.openGapFigures };
  const record = { options, strategy: 'bypass-enabled', jevTraces: [published, proposed,
    { ...proposed, status: 'staged' }, { ...published, status: 'superseded' }, { ...proposed, status: 'error' }] } as const;
  const result = summarizeV43(record)!;
  assert.equal(result.committedTurns, 2);
  assert.equal(result.p5.ai.executed, 1);
  assert.equal(result.retainedAgreementsOnOpenGap, 2);
  assert.equal(result.humanSettled.total, 0);
  assert.equal(result.recordedProposals, 1);
  assert.equal(result.recordedProposalsOnOpenGap, 1);

  for (const agreements of [[], [{ ...human, proposalQuoteId: 'other' }, { ...ai, evidenceQuoteId: 'other' }],
    [{ ...human, figureId: 'b' }, { ...ai, figureId: 'a' }]]) {
    const unmatched = { ...turn, publication: { agreements } };
    assert.equal(summarizeV43({ ...record, jevTraces: [unmatched] })!.retainedAgreementsOnOpenGap, 0);
  }
  assert.equal(summarizeV43({ ...record, jevTraces: [{ ...published, openGapFigures: [] }] })!.retainedAgreementsOnOpenGap, 0);
});
