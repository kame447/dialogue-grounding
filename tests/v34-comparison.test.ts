import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildComparisonIndex, COMPARISON_MEMORY_VERSION, COMPARISON_VALIDATION_VERSION, comparisonProjectionDigest,
  projectComparisonForGeneration, projectComparisonForPlan, projectComparisonForRecognition, readPinnedComparison,
} from '../dialogue-model/runtime/jev-strategy-trial/comparison.ts';
import type {
  ComparisonBundleContent, ComparisonFeature, ComparisonFigure, ComparisonItem, ComparisonOwnView, ComparisonPin,
} from '../dialogue-model/runtime/jev-strategy-trial/comparison.ts';

// Synthetic fixture shape based on cb127be645776bd638f0a9650387ea9fd267fad6:tests/v33-comparison-memory.test.ts.
const sha256 = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
const hash = sha256('synthetic comparison fixture');
const renderRevision = 'private-render';
const figures: readonly ComparisonFigure[] = ['a', 'b', 'c', 'd'].map(slot => ({
  view: { bankKey: `private-bank-${slot}`, absoluteRotation: 0, renderRevision },
  slot, imageSha256: hash, regionsSha256: hash, rotationObservationSha256: hash, regionIds: ['P1'],
}));
const ownViews = Object.fromEntries(figures.map(({ slot, view, imageSha256 }) => [slot, { ...view, imageSha256 }]));
const viewId = (slot: string) => {
  const view = ownViews[slot];
  return JSON.stringify([view.bankKey, view.absoluteRotation, view.renderRevision]);
};

function feature(slot: string, id: string, text: string, overrides: Partial<ComparisonFeature> = {}): ComparisonFeature {
  return {
    id: `${id}-${slot}`, view: viewId(slot), region: 'whole', aspect: id, layer: 'outline', orientationDependent: false,
    presence: 'present', source: 'observed', refs: [{ kind: 'silhouette' }], text, basis: '非送信の出所の本文', ...overrides,
  };
}

function item(slots: readonly string[]): ComparisonItem {
  const states: Record<string, Partial<ComparisonFeature>> = {
    a: {}, b: { presence: 'absent' }, c: { presence: 'unrecorded', refs: [] },
    d: { source: 'hypothesis', refs: [{ kind: 'rotation_memory' }] },
  };
  const pair = slots.length === 2;
  const relation = (kind: ComparisonItem['relations'][number]['kind'], aspect: string, text: string) => ({
    kind, focus: (kind === 'exclusive' ? slots.slice(0, 1) : slots).map(viewId),
    source: kind === 'difference' ? 'hypothesis' as const : 'observed' as const,
    featureIds: slots.map(slot => `${aspect}-${slot}`), text, basis: '非送信の関係の根拠',
  });
  return {
    views: slots.map(viewId),
    features: slots.flatMap(slot => [
      feature(slot, '輪郭', '角がある。'),
      feature(slot, '切れ込み', `切れ込みの記載 ${slot}`, states[slot]),
      feature(slot, '向き', '右に尖る。', { orientationDependent: true }),
      feature(slot, '内部', '内部だけの線。', { layer: 'partition', region: 'P1', refs: [{ kind: 'regions' }] }),
      feature(slot, '輪郭の推測', '内部を前提とした推測。', { source: 'hypothesis', refs: [{ kind: 'feature', id: `内部-${slot}` }] }),
    ]),
    relations: [
      relation('shared', '輪郭', 'どれも角を持つ。'),
      relation('shared', '内部', 'どれにも分割線がある。'),
      ...(slots.join('') === 'ab' ? [relation('exclusive', '切れ込み', 'a だけに切れ込みがある。')] : []),
      ...(pair && slots.includes('c') ? [relation('difference', '切れ込み', '切れ込みが異なるかもしれない。')] : []),
    ],
    omittedEvidence: false,
  };
}

function content(): ComparisonBundleContent {
  return {
    version: COMPARISON_MEMORY_VERSION,
    provenance: {
      board: 'private-board', sourceCommit: 'a'.repeat(40), bankVersion: 'private-bank-version',
      rotationMemoryPin: { version: 'tangram_rotation_memory_v1', dataSha256: hash, catalogRevision: `review-final-${hash.slice(0, 16)}` },
      render: { revision: renderRevision, renderer: 'synthetic', width: 400, height: 400, padding: 36 },
      observer: { model: 'private-observer', route: 'synthetic', effort: 'ultra', instructionsSha256: hash },
      validationVersion: COMPARISON_VALIDATION_VERSION, inputDigest: hash, outputSha256: hash,
    },
    figures,
    pairs: ['ab', 'ac', 'ad', 'bc', 'bd', 'cd'].map(pair => item([...pair])),
    sets: ['abc', 'abd', 'acd', 'bcd', 'abcd'].map(set => item([...set])),
  };
}

function serialize(bundle: ComparisonBundleContent) {
  const digest = sha256(JSON.stringify(bundle));
  const json = { ...bundle, digest };
  const bytes = Buffer.from(JSON.stringify(json));
  const pin = { version: bundle.version, digest, fileSha256: sha256(bytes) };
  return { json, bytes, pin };
}

function prepared() {
  const { bytes, pin } = serialize(content());
  return readPinnedComparison(bytes, pin);
}

test('checks the file hash before separately validating the normalized and externally pinned digest', () => {
  const { json, bytes, pin } = serialize(content());
  assert.equal(readPinnedComparison(bytes, pin).digest, pin.digest);
  const reformatted = Buffer.from(JSON.stringify({ digest: json.digest, ...content() }, null, 2));
  assert.throws(() => readPinnedComparison(reformatted, pin), /invalid_comparison_bundle:file_sha256/u);
  assert.equal(readPinnedComparison(reformatted, { ...pin, fileSha256: sha256(reformatted) }).digest, pin.digest);
  assert.throws(() => readPinnedComparison(bytes, { ...pin, digest: hash }), /invalid_comparison_bundle:digest/u);
  const edited = Buffer.from(JSON.stringify({ ...json, provenance: { ...json.provenance, board: 'changed' } }));
  assert.throws(() => readPinnedComparison(edited, { ...pin, fileSha256: sha256(edited) }), /invalid_comparison_bundle:digest/u);
});

test('a sealed file with a missing evidence reference is rejected before projection', () => {
  const data = content();
  const [pair, ...rest] = data.pairs;
  const [relation, ...relations] = pair.relations;
  const { bytes, pin } = serialize({
    ...data, pairs: [{ ...pair, relations: [{ ...relation, featureIds: ['unknown', '輪郭-b'] }, ...relations] }, ...rest],
  });
  assert.throws(() => readPinnedComparison(bytes, pin), /invalid_comparison_bundle:pairs\[0\].relations\[0\].unknown_relation_ref/u);
});

test('recognition keeps all figures, referenceable differences and distinct evidence states without internal lines', () => {
  const index = buildComparisonIndex(prepared(), ownViews);
  const recognized = projectComparisonForRecognition(index);
  assert.deepEqual(Object.keys(recognized.figures), ['a', 'b', 'c', 'd']);
  assert.deepEqual(Object.values(recognized.figures).map(row => row['切れ込み'][0][2]), [undefined, 'absent', 'unrecorded', 'hypothesis']);
  assert.equal(recognized.figures.a['未登場の観点'], undefined);
  assert.equal(recognized.figures.a['輪郭'].length, 1);
  assert.equal(index.featureSources[recognized.figures.a['輪郭'][0][0]].length, 7);
  const [, , hints] = recognized.pairDifferences.find(([first, second]) => first === 'a' && second === 'c')!;
  const [id, textIndex, source] = hints[0];
  assert.equal(source, 'hypothesis');
  assert.equal(recognized.differenceTexts[textIndex], index.relations[id].claim[2]);
  const full = projectComparisonForGeneration(index, { comparisonFigures: ['a', 'b', 'c', 'd'] });
  assert.doesNotMatch(JSON.stringify(full), /内部|分割線|private-|非送信|sourcePath|Sha256/u);
});

test('all stages resolve measured facts once from both outline features and comparison relations', () => {
  function indexFor(ratio: string) {
    const data = content();
    const [pair, ...pairs] = data.pairs;
    const [set, ...sets] = data.sets;
    const pairWithBasis = { ...pair, features: pair.features.map((row, i) => i === 0
      ? { ...row, basis: `幅は高さの${ratio}倍。点検した。` }
      : row.layer === 'partition' ? { ...row, basis: '内部の長さは30px。' } : row) };
    const setWithBasis = { ...set, relations: set.relations.map((row, i) => i === 0
      ? { ...row, basis: `幅が高さの${ratio}倍で、ほかは縦長。` } : row) };
    const { bytes, pin } = serialize({ ...data, pairs: [pairWithBasis, ...pairs], sets: [setWithBasis, ...sets] });
    return buildComparisonIndex(readPinnedComparison(bytes, pin), ownViews);
  }
  const index = indexFor('約1.6');
  const changed = indexFor('約1.9');
  const project = (current: typeof index) => [
    projectComparisonForRecognition(current),
    projectComparisonForPlan(current, { referents: ['a'], destinationFigures: [] }),
    projectComparisonForGeneration(current, { comparisonFigures: ['a', 'b', 'c'] }),
  ];
  assert.notEqual(comparisonProjectionDigest(index), comparisonProjectionDigest(changed));
  const changedStages = project(changed);
  project(index).forEach((stage, i) => {
    const measurement = stage.measurements;
    assert.ok(measurement);
    assert.deepEqual(measurement.values, ['約1.6倍']);
    const feature = stage.figures.a['輪郭'][0][0];
    assert.deepEqual(measurement.features[feature].map(basis => measurement.bases[basis]), ['幅は高さの〈0〉']);
    assert.equal(measurement.relations.length, 1);
    const [relation, basis, slots] = measurement.relations[0];
    assert.deepEqual(slots, ['a', 'b', 'c']);
    assert.deepEqual(index.relations[relation].figures, slots);
    assert.equal(measurement.bases[basis], '幅が高さの〈0〉で、ほかは縦長');
    const wire = JSON.stringify(stage);
    assert.equal(wire.match(/約1\.6倍/gu)?.length, 1);
    assert.doesNotMatch(wire, /30px|点検した。/u);
    assert.notEqual(wire, JSON.stringify(changedStages[i]));
  });
});

test('planning includes destinations outside the current referents and generation includes the requested pairs and sets', () => {
  const index = buildComparisonIndex(prepared(), ownViews);
  const known = projectComparisonForRecognition(index);
  const plan = projectComparisonForPlan(index, { referents: ['a'], destinationFigures: ['c'] });
  assert.deepEqual(plan.figures, known.figures);
  assert.ok(plan.relations.some(group => group.figures.join('') === 'cd'));
  const exclusive = Object.entries(plan.relations.find(group => group.figures.join('') === 'ab')!.claims)
    .find(([, claim]) => claim[0] === 'exclusive')!;
  assert.deepEqual(exclusive[1][3], ['a', 'b'].map(slot => known.figures[slot]['切れ込み'][0][0]));
  assert.deepEqual(index.relations[exclusive[0]].claim, exclusive[1]);
  assert.match(index.relations[exclusive[0]].sourcePath, /^\/pairs\/0\/relations\//u);

  const ordinary = projectComparisonForGeneration(index, {});
  assert.equal(ordinary.pairDifferences.length, 6);
  assert.deepEqual(ordinary.relations, []);
  const response = projectComparisonForGeneration(index, { questionFigures: ['a'], referents: ['c'], workFigures: ['d'] });
  assert.deepEqual(response.figures, known.figures);
  assert.deepEqual(response.relations.map(group => group.figures.join('')), ['ab', 'ac', 'ad', 'bc', 'bd', 'cd', 'acd']);
  const all = projectComparisonForGeneration(index, { comparisonFigures: ['d', 'c', 'b', 'a'] });
  assert.equal(all.relations.length, 11);
  assert.ok(all.relations.some(group => group.figures.join('') === 'abcd'));
});

test('adding a separate work figure preserves the original question comparisons and adds its own', () => {
  const index = buildComparisonIndex(prepared(), ownViews);
  const question = { questionFigures: ['a'] };
  const solo = projectComparisonForGeneration(index, question);
  const combined = projectComparisonForGeneration(index, { ...question, workFigures: ['b'] });
  const fields = (groups: typeof solo.relations) => groups.map(group => group.figures.join(''));
  assert.deepEqual(fields(solo.relations), ['ab', 'ac', 'ad']);
  assert.deepEqual(fields(combined.relations), ['ab', 'ac', 'ad', 'bc', 'bd']);
  assert.deepEqual(combined.relations.filter(group => group.figures.includes('a')), solo.relations);
  assert.ok(Object.values(combined.relations[1].claims).some(claim => claim[1] === 'hypothesis'));
});

test('rebinds own slots and reuses only checked invariant observations at a different rotation', () => {
  const bundle = prepared();
  const exact = buildComparisonIndex(bundle, ownViews);
  const rotated = buildComparisonIndex(bundle, { ...ownViews, d: { ...ownViews.d, absoluteRotation: 90, imageSha256: sha256('rotated') } });
  assert.deepEqual(Object.keys(rotated.recognition.figures), ['a', 'b', 'c', 'd']);
  assert.equal(rotated.recognition.figures.d['向き'], undefined);
  assert.equal(rotated.recognition.figures.d['切れ込み'], undefined);
  assert.deepEqual(rotated.recognition.figures.d['輪郭'], exact.recognition.figures.d['輪郭']);
  assert.equal(rotated.recognition.figures.a['向き'][0][1], '右に尖る。');
  assert.ok(rotated.groups.every(group => !group.figures.includes('d')));
  assert.equal(exact.recognition.rotationMismatch, undefined);
  for (const projection of [rotated.recognition, projectComparisonForPlan(rotated, { referents: ['d'], destinationFigures: [] }),
    projectComparisonForGeneration(rotated, { questionFigures: ['d'] })]) {
    assert.deepEqual(projection.rotationMismatch, ['d']);
    assert.match(projection.guide, /束と向きが異なる/u);
  }
  assert.notEqual(comparisonProjectionDigest(rotated), comparisonProjectionDigest(exact));
  const rebound = buildComparisonIndex(bundle, { ...ownViews, a: ownViews.b, b: ownViews.a });
  assert.equal(rebound.recognition.figures.a['切れ込み'][0][2], 'absent');
  const exclusive = Object.values(rebound.relations).find(row => row.claim[0] === 'exclusive');
  assert.equal(exclusive?.claim[4], 'b');
  assert.equal(comparisonProjectionDigest(exact), comparisonProjectionDigest(buildComparisonIndex(bundle, {
    d: ownViews.d, c: ownViews.c, b: ownViews.b, a: ownViews.a,
  })));
  assert.throws(() => buildComparisonIndex(bundle, { ...ownViews, a: { ...ownViews.a, imageSha256: sha256('other') } }), /invalid_comparison_bundle:own_image/u);
  assert.throws(() => buildComparisonIndex(bundle, { ...ownViews, a: { ...ownViews.a, renderRevision: 'other' } }), /invalid_comparison_bundle:own_view/u);
});

const fixtureRoot = process.env.V34_COMPARISON_FIXTURE_ROOT;
const approvedFileHashes = {
  b0: '5ab89bc3d9a9c8776bce00714e79b8c290b6960746b1e848956065f8902a511a',
  b1: '5da0c7ec0e565fcea6e29986e88be91fcef62f1928de86bcd64a52736dd93833',
};
type Board = keyof typeof approvedFileHashes;
type BundleEntry = { file: string; pin: Omit<ComparisonPin, 'fileSha256'>; renderRevision: string };
type OwnBoardEntry = Pick<ComparisonOwnView, 'bankKey' | 'imageSha256'> & { modelSlot: string; rotation: ComparisonOwnView['absoluteRotation'] };

test('projects the b0 and b1 r1 artifacts from the private run', { skip: fixtureRoot ? false : 'requires V34_COMPARISON_FIXTURE_ROOT' }, async () => {
  const root = fixtureRoot!;
  const artifacts = join(root, 'comparison-observation', 'bundles');
  const bundleIndex: { boards: Record<Board, BundleEntry> } = JSON.parse(await readFile(join(artifacts, 'index-r1.json'), 'utf8'));
  const boardIndex: { boards: Record<Board, OwnBoardEntry[]> } = JSON.parse(await readFile(join(root, 'astra', 'boards.json'), 'utf8'));
  for (const board of ['b0', 'b1'] as const) {
    const { file, pin, renderRevision: revision } = bundleIndex.boards[board];
    const bundle = readPinnedComparison(await readFile(join(artifacts, file)), { ...pin, fileSha256: approvedFileHashes[board] });
    const live: Record<string, ComparisonOwnView> = Object.fromEntries(boardIndex.boards[board].map(row => [row.modelSlot, {
      bankKey: row.bankKey, imageSha256: row.imageSha256, absoluteRotation: row.rotation, renderRevision: revision,
    }]));
    const index = buildComparisonIndex(bundle, live);
    const first = projectComparisonForRecognition(index);
    const slots = boardIndex.boards[board].map(row => row.modelSlot);
    assert.deepEqual(Object.keys(first.figures), slots);
    assert.equal(first.pairDifferences.length, 6);
    assert.ok(first.pairDifferences.every(([, , hints]) => hints.length));
    assert.ok(Object.values(first.figures).every(row => Object.keys(row).length > 0));
    for (const notes of Object.values(first.figures)) {
      assert.equal(Object.hasOwn(notes, '縦横比'), board === 'b1');
    }
    const plan = projectComparisonForPlan(index, { referents: [], destinationFigures: slots });
    const full = projectComparisonForGeneration(index, { comparisonFigures: slots });
    assert.deepEqual(plan.figures, first.figures);
    assert.deepEqual(plan.relations, full.relations);
    assert.equal(full.relations.length, 11);
    assert.equal(Object.keys(index.relations).length, board === 'b0' ? 66 : 31);
    assert.ok(full.relations.some(group => group.figures.length === 4));
    const evidenceIds = new Set(Object.values(first.figures).flatMap(aspects => Object.values(aspects).flatMap(notes => notes.map(note => note[0]))));
    assert.ok(Object.values(index.relations).every(({ claim }) => claim[3].every(id => evidenceIds.has(id))));
    assert.doesNotMatch(JSON.stringify(full), /bankKey|imageSha256|rotationMemoryPin|大きな三角領域/u);
    if (board === 'b1') {
      assert.deepEqual(first.measurements?.values, ['約2倍']);
      const measuredWidth = first.figures[slots[1]]['縦横比'][0][0];
      assert.equal(first.measurements?.features[measuredWidth].length, 1);
      assert.equal(first.measurements?.relations.length, 4);
      assert.deepEqual(plan.measurements, first.measurements);
      assert.deepEqual(full.measurements, first.measurements);
    }
  }
});
