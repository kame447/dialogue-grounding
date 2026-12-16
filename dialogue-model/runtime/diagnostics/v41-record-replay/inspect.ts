import { messageTexts, type Capture } from '../v41-validation/audit.ts';
import type { ReplayInput, AuditOnly } from './record.ts';
import type { TrialTurnState } from '../../jev-strategy-trial/turn.ts';

export type Stage = Capture['stage'] | 'recovery';
export type Check = (stage: Stage, messages: Capture['messages'], turn: number, prior?: TrialTurnState) => void;
const blocked = /\b(?:jevTraces|jevLedger|routeChoices|detailChoices|jevPermittedNames|v39Snapshot|v39Research|queueState|privateState|trialState|ownLedger|reobservations?|initialObservation|rotationMemory|questionnaire|scoring|humanSubmission|aiSubmission|participantRole|probabilities|turn_plan|planIssues|prestage|strategyPolicy|repair-first|bypass-enabled)\b/u;

// Called before every dispatch. Only recovery can use the historical reply, never a later one.
export function monitor(input: ReplayInput, audit: AuditOnly): Check {
  const { ownImage } = input.own;
  if (!ownImage) throw Error('image');
  const url = 'data:' + ownImage.mimeType + ';base64,' + ownImage.base64;
  return (stage, messages, turn, prior) => {
    if (stage === 'recovery') {
      const last = messages.at(-1);
      if (last?.role !== 'user' || typeof last.content !== 'string' ||
          !last.content.endsWith('\n' + input.events[turn - 1].text)) throw Error('historical_publication');
    }
    const images = messages.flatMap(m => typeof m.content === 'string' ? [] :
      m.content.flatMap(p => p.type === 'image_url' ? [p.image_url.url] : []));
    const expected = stage === 'selection' || stage === 'evaluation' ? 0 : 1;
    if (images.length !== expected || images.some(image => image !== url)) throw Error('image');
    const texts = messageTexts(messages).map(f => f.value);
    const wire = texts.join('\n');
    if (blocked.test(wire) || /data:image\//u.test(wire)) throw Error('private_field');
    const local = new Set(prior?.memory.issues.flatMap(i => [i.id, ...i.attempts.map(a => a.id)]));
    // Both versions allocate IDs from public turn numbers. Only independently rebuilt IDs may coincide.
    for (const id of audit.internal) {
      if (local.has(id) || !wire.includes(id)) continue;
      if (wire.includes('"' + id + '"') || texts.includes(id) || /^(issue|attempt)_/u.test(id)) throw Error('historical_id');
    }
    const through = stage === 'recovery' ? turn : turn - 1;
    for (const match of wire.matchAll(/\bq_(\d+)_\d+_\d+\b/gu)) {
      if (Number(match[1]) > through) throw Error('future_quote');
    }
    const known = input.events.slice(0, through);
    for (const event of input.events.slice(through)) {
      if (!wire.includes(event.text) || known.some(e => e.text.includes(event.text))) continue;
      if (texts.includes(event.text) || wire.includes(JSON.stringify(event.text)) || event.text.length >= 12)
        throw Error('future_text');
    }
  };
}
