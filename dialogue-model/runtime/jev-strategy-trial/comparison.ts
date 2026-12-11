import { createHash } from 'node:crypto';
import { validateRotationMemoryPin } from '../stimuli/rotation-memory-shape.ts';
import type { AbsoluteRotation, RotationMemoryPin } from '../stimuli/rotation-memory-shape.ts';
import type { FigureId } from '../v26/contract.ts';
import { V34_COMPARISON_PROJECTION } from './contract.ts';

// The bundle format, normalizer and structural evidence checks come from
// cb127be645776bd638f0a9650387ea9fd267fad6:dialogue-model/runtime/v26/comparison-memory.ts.
// v34 reads the same sealed artifacts and builds a separate, all-figure projection.
export const COMPARISON_MEMORY_VERSION = 'tangram_comparison_memory_v1';
export const COMPARISON_VALIDATION_VERSION = 'tangram_comparison_validation_v1';

type Layer = 'outline' | 'partition';
type Presence = 'present' | 'absent' | 'unrecorded';
type Source = 'observed' | 'derived' | 'hypothesis';
type RelationKind = 'shared' | 'difference' | 'identifies' | 'exclusive' | 'salient';
type FeatureRef = Readonly<{ kind: 'silhouette' | 'regions' | 'rotation_memory' }> | Readonly<{ kind: 'feature'; id: string }>;

export type FigureViewKey = Readonly<{
  bankKey: string;
  absoluteRotation: AbsoluteRotation;
  renderRevision: string;
}>;

export type ComparisonOwnView = FigureViewKey & Readonly<{ imageSha256: string }>;

export type ComparisonPin = Readonly<{
  version: typeof COMPARISON_MEMORY_VERSION;
  digest: string;
  fileSha256: string;
}>;

export type ComparisonFigure = Readonly<{
  view: FigureViewKey;
  slot: FigureId;
  imageSha256: string;
  regionsSha256: string;
  rotationObservationSha256: string;
  regionIds: readonly string[];
}>;

export type ComparisonFeature = Readonly<{
  id: string;
  view: string;
  region: string;
  aspect: string;
  layer: Layer;
  orientationDependent: boolean;
  presence: Presence;
  source: Source;
  refs: readonly FeatureRef[];
  text: string;
  basis: string;
}>;

export type ComparisonRelation = Readonly<{
  kind: RelationKind;
  focus: readonly string[];
  source: Source;
  featureIds: readonly string[];
  text: string;
  basis: string;
}>;

export type ComparisonItem = Readonly<{
  views: readonly string[];
  features: readonly ComparisonFeature[];
  relations: readonly ComparisonRelation[];
  omittedEvidence: boolean;
}>;

type ComparisonProvenance = Readonly<{
  board: string;
  sourceCommit: string;
  bankVersion: string;
  rotationMemoryPin: RotationMemoryPin;
  render: Readonly<{ revision: string; renderer: string; width: number; height: number; padding: number }>;
  observer: Readonly<{ model: string; route: string; effort: string; instructionsSha256: string }>;
  validationVersion: typeof COMPARISON_VALIDATION_VERSION;
  inputDigest: string;
  outputSha256: string;
}>;

export type ComparisonBundleContent = Readonly<{
  version: typeof COMPARISON_MEMORY_VERSION;
  provenance: ComparisonProvenance;
  figures: readonly ComparisonFigure[];
  pairs: readonly ComparisonItem[];
  sets: readonly ComparisonItem[];
}>;

export type ComparisonBundleV1 = ComparisonBundleContent & Readonly<{ digest: string }>;

const figureViewId = (view: FigureViewKey): string => JSON.stringify([view.bankKey, view.absoluteRotation, view.renderRevision]);
const groupKey = (views: readonly string[]): string => JSON.stringify([...views].sort());

const fail = (field: string): never => { throw new TypeError(`invalid_comparison_bundle:${field}`); };

function fields(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      !keys.every(key => Object.hasOwn(value, key))) return fail(field);
  return value as Record<string, unknown>;
}

const string = (value: unknown, field: string): string => typeof value === 'string' && value.trim() ? value : fail(field);
const sha = (value: unknown, field: string): string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) ? value : fail(field);
const integer = (value: unknown, field: string): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fail(field);
const readBool = (value: unknown, field: string): boolean => typeof value === 'boolean' ? value : fail(field);
const list = <T>(value: unknown, parse: (value: unknown, field: string) => T, field: string): T[] =>
  Array.isArray(value) ? value.map((entry, index) => parse(entry, `${field}[${index}]`)) : fail(field);
const oneOf = <T extends string | number>(value: unknown, allowed: readonly T[], field: string): T =>
  allowed.find(entry => entry === value) ?? fail(field);
const unique = <T>(values: readonly T[]) => values.length === new Set(values).size;

const SOURCES = ['observed', 'derived', 'hypothesis'] as const;
const RELATIONS = ['shared', 'difference', 'identifies', 'exclusive', 'salient'] as const;

function readProvenance(value: unknown): ComparisonProvenance {
  const row = fields(value, ['board', 'sourceCommit', 'bankVersion', 'rotationMemoryPin', 'render', 'observer', 'validationVersion', 'inputDigest', 'outputSha256'], 'provenance');
  const render = fields(row.render, ['revision', 'renderer', 'width', 'height', 'padding'], 'provenance.render');
  const observer = fields(row.observer, ['model', 'route', 'effort', 'instructionsSha256'], 'provenance.observer');
  const width = integer(render.width, 'width'), height = integer(render.height, 'height'), padding = integer(render.padding, 'padding');
  if (Math.min(width, height) <= padding * 2 || Math.max(width, height) > 4096) return fail('render.dimensions');
  return {
    board: string(row.board, 'board'), sourceCommit: string(row.sourceCommit, 'sourceCommit'), bankVersion: string(row.bankVersion, 'bankVersion'),
    rotationMemoryPin: validateRotationMemoryPin(row.rotationMemoryPin),
    render: { revision: string(render.revision, 'revision'), renderer: string(render.renderer, 'renderer'), width, height, padding },
    observer: {
      model: string(observer.model, 'observer.model'), route: string(observer.route, 'observer.route'), effort: string(observer.effort, 'observer.effort'),
      instructionsSha256: sha(observer.instructionsSha256, 'observer.instructionsSha256'),
    },
    validationVersion: oneOf(row.validationVersion, [COMPARISON_VALIDATION_VERSION], 'validationVersion'),
    inputDigest: sha(row.inputDigest, 'inputDigest'), outputSha256: sha(row.outputSha256, 'outputSha256'),
  };
}

function readFigure(value: unknown, field: string): ComparisonFigure {
  const row = fields(value, ['view', 'slot', 'imageSha256', 'regionsSha256', 'rotationObservationSha256', 'regionIds'], field);
  const view = fields(row.view, ['bankKey', 'absoluteRotation', 'renderRevision'], `${field}.view`);
  const regionIds = list(row.regionIds, string, `${field}.regionIds`);
  if (!unique(regionIds)) return fail(`${field}.regionIds`);
  return {
    view: {
      bankKey: string(view.bankKey, `${field}.bankKey`), absoluteRotation: oneOf(view.absoluteRotation, [0, 90, 180, 270] as const, `${field}.absoluteRotation`),
      renderRevision: string(view.renderRevision, `${field}.renderRevision`),
    },
    slot: string(row.slot, `${field}.slot`), imageSha256: sha(row.imageSha256, `${field}.imageSha256`),
    regionsSha256: sha(row.regionsSha256, `${field}.regionsSha256`), rotationObservationSha256: sha(row.rotationObservationSha256, `${field}.rotationObservationSha256`),
    regionIds,
  };
}

function readRef(value: unknown, field: string): FeatureRef {
  if (value && typeof value === 'object' && 'kind' in value && value.kind === 'feature') {
    return { kind: 'feature', id: string(fields(value, ['kind', 'id'], field).id, `${field}.id`) };
  }
  return { kind: oneOf(fields(value, ['kind'], field).kind, ['silhouette', 'regions', 'rotation_memory'], `${field}.kind`) };
}

function readFeature(value: unknown, field: string): ComparisonFeature {
  const row = fields(value, ['id', 'view', 'region', 'aspect', 'layer', 'orientationDependent', 'presence', 'source', 'refs', 'text', 'basis'], field);
  return {
    id: string(row.id, `${field}.id`), view: string(row.view, `${field}.view`), region: string(row.region, `${field}.region`),
    aspect: string(row.aspect, `${field}.aspect`), layer: oneOf(row.layer, ['outline', 'partition'], `${field}.layer`),
    orientationDependent: readBool(row.orientationDependent, `${field}.orientationDependent`),
    presence: oneOf(row.presence, ['present', 'absent', 'unrecorded'], `${field}.presence`),
    source: oneOf(row.source, SOURCES, `${field}.source`), refs: list(row.refs, readRef, `${field}.refs`),
    text: string(row.text, `${field}.text`), basis: string(row.basis, `${field}.basis`),
  };
}

function readRelation(value: unknown, field: string): ComparisonRelation {
  const row = fields(value, ['kind', 'focus', 'source', 'featureIds', 'text', 'basis'], field);
  return {
    kind: oneOf(row.kind, RELATIONS, `${field}.kind`), focus: list(row.focus, string, `${field}.focus`), source: oneOf(row.source, SOURCES, `${field}.source`),
    featureIds: list(row.featureIds, string, `${field}.featureIds`), text: string(row.text, `${field}.text`), basis: string(row.basis, `${field}.basis`),
  };
}

function readItem(value: unknown, field: string): ComparisonItem {
  const row = fields(value, ['views', 'features', 'relations', 'omittedEvidence'], field);
  return {
    views: list(row.views, string, `${field}.views`), features: list(row.features, readFeature, `${field}.features`),
    relations: list(row.relations, readRelation, `${field}.relations`), omittedEvidence: readBool(row.omittedEvidence, `${field}.omittedEvidence`),
  };
}

function readContent(value: unknown): ComparisonBundleContent {
  const row = fields(value, ['version', 'provenance', 'figures', 'pairs', 'sets'], 'content');
  const version = oneOf(row.version, [COMPARISON_MEMORY_VERSION], 'version');
  const provenance = readProvenance(row.provenance);
  const figures = list(row.figures, readFigure, 'figures');
  const views = new Set(figures.map(figure => figureViewId(figure.view)));
  if (views.size !== figures.length || !unique(figures.map(figure => figure.slot)) ||
      figures.some(figure => figure.view.renderRevision !== provenance.render.revision)) return fail('figure_index');
  const pairs = list(row.pairs, readItem, 'pairs'), sets = list(row.sets, readItem, 'sets');
  for (const [kind, items] of [['pairs', pairs], ['sets', sets]] as const) {
    if (!unique(items.map(item => groupKey(item.views))) || items.some(item => !unique(item.views) ||
        !item.views.every(view => views.has(view)) || (kind === 'pairs' ? item.views.length !== 2 : item.views.length < 3))) return fail(`${kind}_index`);
  }
  return { version, provenance, figures, pairs, sets };
}

const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');

/** Check the approved file bytes and then the canonical, independently pinned bundle. */
export function readPinnedComparison(bytes: Uint8Array, pin: ComparisonPin): ComparisonBundleV1 {
  if (sha256(bytes) !== pin.fileSha256) return fail('file_sha256');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return fail('json');
  }
  const row = fields(value, ['version', 'provenance', 'figures', 'pairs', 'sets', 'digest'], 'bundle');
  const { digest, ...raw } = row;
  const content = readContent(raw);
  const actual = sha256(JSON.stringify(content));
  if (actual !== digest || pin.version !== content.version || pin.digest !== actual) return fail('digest');

  const figures = new Map(content.figures.map(figure => [figureViewId(figure.view), figure]));
  for (const group of ['pairs', 'sets'] as const) {
    content[group].forEach((item, index) => checkEvidence(item, figures, `${group}[${index}]`));
  }
  return { ...content, digest: actual };
}

function featureProblem(feature: ComparisonFeature, figure: ComparisonFigure | undefined, earlier: ReadonlyMap<string, ComparisonFeature>): string | undefined {
  if (!figure || (feature.region !== 'whole' && !figure.regionIds.includes(feature.region))) return 'unknown_own_region';
  if (!unique(feature.refs.map(ref => ref.kind === 'feature' ? `feature:${ref.id}` : ref.kind))) return 'duplicate_feature_ref';
  const premises = feature.refs.flatMap(ref => ref.kind === 'feature' ? [earlier.get(ref.id)] : []);
  if (premises.some(prior => prior?.view !== feature.view)) return 'unknown_feature_ref';
  if (feature.presence === 'absent' && feature.source !== 'observed') return 'absence_requires_direct_inspection';
  if (feature.source === 'derived') {
    if (feature.presence !== 'present' || !premises.length || premises.length !== feature.refs.length || premises.some(prior =>
      prior?.source !== 'observed' || prior.presence !== 'present' || prior.aspect !== feature.aspect || prior.layer !== feature.layer ||
      prior.region !== feature.region || prior.orientationDependent !== feature.orientationDependent)) return 'incompatible_derived_premises';
  }
  if (feature.source === 'observed' && feature.presence !== 'unrecorded') {
    const image = feature.layer === 'outline' ? 'silhouette' : 'regions';
    if (!feature.refs.some(ref => ref.kind === image) || feature.refs.some(ref => ref.kind === 'rotation_memory' || ref.kind === 'feature')) {
      return 'direct_inspection_requires_image';
    }
  }
}

function relationProblem(relation: ComparisonRelation, item: ComparisonItem, features: ReadonlyMap<string, ComparisonFeature>): string | undefined {
  const focusAll = relation.kind === 'shared' || relation.kind === 'difference';
  if (!unique(relation.focus) || !relation.focus.every(view => item.views.includes(view)) ||
      (focusAll ? relation.focus.length !== item.views.length : relation.focus.length !== 1)) return 'invalid_focus';
  if (item.views.length > 2 && (relation.kind === 'difference' || relation.kind === 'identifies')) return 'pair_relation_in_set';
  if (!unique(relation.featureIds)) return 'duplicate_relation_ref';
  const refs = relation.featureIds.map(id => features.get(id));
  if (refs.some(ref => ref === undefined)) return 'unknown_relation_ref';
  const premises = refs.filter((ref): ref is ComparisonFeature => ref !== undefined);
  if (premises.length !== item.views.length || !unique(premises.map(ref => ref.view)) || premises.some(ref =>
    ref.aspect !== premises[0].aspect || ref.layer !== premises[0].layer)) return 'incompatible_relation_premises';
  if (relation.kind === 'exclusive' && (relation.source === 'hypothesis' || premises.some(ref => ref.view === relation.focus[0]
    ? ref.presence !== 'present' || ref.source === 'hypothesis'
    : ref.presence !== 'absent' || ref.source !== 'observed'))) return 'exclusive_requires_confirmed_absence';
  if (relation.source === 'hypothesis') return;
  if (relation.source === 'derived' && relation.kind !== 'shared' && relation.kind !== 'exclusive') return 'unsupported_derived_relation';
  if (premises.some(ref => ref.source === 'hypothesis' || ref.presence === 'unrecorded')) return 'relation_requires_checked_premises';
  if (relation.kind === 'shared' && premises.some(ref => ref.presence !== 'present')) return 'shared_requires_presence';
  if ((relation.kind === 'salient' || relation.kind === 'identifies') && !premises.some(ref => ref.view === relation.focus[0] && ref.presence === 'present')) {
    return 'focus_requires_presence';
  }
}

/** Checks the references in a prepared item before it can supply any rows. */
function checkEvidence(item: ComparisonItem, figures: ReadonlyMap<string, ComparisonFigure>, field: string): void {
  const earlier = new Map<string, ComparisonFeature>();
  item.features.forEach((feature, index) => {
    const figure = item.views.includes(feature.view) ? figures.get(feature.view) : undefined;
    const reason = earlier.has(feature.id) ? 'duplicate_feature_id' : featureProblem(feature, figure, earlier);
    if (reason) fail(`${field}.features[${index}].${reason}`);
    earlier.set(feature.id, feature);
  });
  item.relations.forEach((relation, index) => {
    const reason = relationProblem(relation, item, earlier);
    if (reason) fail(`${field}.relations[${index}].${reason}`);
  });
}

type FeatureStatus = 'derived' | 'hypothesis' | 'absent' | 'unrecorded';
type FeatureNote = readonly [id: string, text: string, status?: FeatureStatus];
type PairHint = readonly [id: string, textIndex: number, source?: Exclude<Source, 'observed'>];
type RelationNote = readonly [kind: RelationKind, source: Source, text: string, evidence: readonly string[], focus?: FigureId];
type MeasuredRelation = readonly [id: string, basis: number, figures: readonly FigureId[], kind: RelationKind, source: Source, focus?: FigureId];

type MeasurementProjection = Readonly<{
  values: readonly string[];
  bases: readonly string[];
  features: Readonly<Record<string, readonly number[]>>;
  relations: readonly MeasuredRelation[];
}>;

export type ComparisonRecognition = Readonly<{
  guide: string;
  figures: Readonly<Record<FigureId, Readonly<Record<string, readonly FeatureNote[]>>>>;
  differenceTexts: readonly string[];
  pairDifferences: readonly (readonly [first: FigureId, second: FigureId, hints: readonly PairHint[]])[];
  measurements?: MeasurementProjection;
  rotationMismatch?: readonly FigureId[];
}>;

type RelationGroup = Readonly<{
  figures: readonly FigureId[];
  claims: Readonly<Record<string, RelationNote>>;
  partial?: true;
}>;

export type ComparisonIndex = Readonly<{
  recognition: ComparisonRecognition;
  groups: readonly RelationGroup[];
  relations: Readonly<Record<string, Readonly<{ figures: readonly FigureId[]; claim: RelationNote; sourcePath: string }>>>;
  /** JSON Pointers into the approved bundle, including repetitions that share a projected note. */
  featureSources: Readonly<Record<string, readonly string[]>>;
}>;

export type ComparisonProjection = ComparisonRecognition & Readonly<{ relations: readonly RelationGroup[] }>;

const GUIDE = '自側の輪郭のみ。図形→観点→[根拠ID,本文,状態]。各対の差は[関係ID,differenceTextsの0始まり位置,出所]。状態・出所の省略は観察。derived＝推論、hypothesis＝仮説、absent＝確認した不在、unrecorded・空欄＝資料なし。';
const RELATION_GUIDE = ' 関係は[種類,出所,本文,根拠IDの列,焦点図形（あれば）]。partialは元資料に欠けがある。';
const MEASUREMENT_GUIDE = ' measurementsのfeaturesは根拠ID→basesの位置、relationsは[関係ID,basesの位置,図形,種類,出所,焦点（あれば）]。bases内の〈番号〉はvaluesの位置。位置は0始まり。';
const ROTATION_GUIDE = ' rotationMismatchの図形は束と向きが異なるため、向きに依存する観察、仮説、その図形を含む比較関係は利用できない。';

// Keep the original measurement sentence, replacing only explicit quantities with shared references.
const QUANTITY = /(?:(?:約|およそ|ほぼ)\s*)?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*(?:倍|[%％°]|度|ミリ(?:メートル)?|センチ(?:メートル)?|ピクセル|mm|cm|px)/gu;

function textIndex(indices: Map<string, number>, text: string): number {
  const existing = indices.get(text);
  if (existing !== undefined) return existing;
  const index = indices.size;
  indices.set(text, index);
  return index;
}

function measurementBasis(basis: string, quantityIndices: Map<string, number>, basisIndices: Map<string, number>): number | undefined {
  const excerpts: string[] = [];
  for (const sentence of basis.split(/[。！？\n]+/u)) {
    const text = sentence.trim();
    const excerpt = text.replace(QUANTITY, quantity => `〈${textIndex(quantityIndices, quantity)}〉`);
    if (excerpt !== text) excerpts.push(excerpt);
  }
  return excerpts.length ? textIndex(basisIndices, excerpts.join('。')) : undefined;
}

type BoundView = Readonly<{ slot: FigureId; sameRotation: boolean }>;

function bindOwnViews(bundle: ComparisonBundleV1, ownViews: Readonly<Record<FigureId, ComparisonOwnView>>): Map<string, BoundView> {
  const byBank = new Map(bundle.figures.map(figure => [figure.view.bankKey, figure]));
  const slots = Object.keys(ownViews).sort();
  if (byBank.size !== bundle.figures.length || slots.length !== byBank.size || !unique(slots.map(slot => ownViews[slot].bankKey))) {
    return fail('own_board');
  }
  return new Map(slots.map(slot => {
    const current = ownViews[slot];
    const stored = byBank.get(current.bankKey);
    if (!stored || current.renderRevision !== stored.view.renderRevision) return fail('own_view');
    const rotation = oneOf(current.absoluteRotation, [0, 90, 180, 270] as const, 'own_rotation');
    const sameRotation = rotation === stored.view.absoluteRotation;
    const imageSha256 = sha(current.imageSha256, 'own_image');
    if (sameRotation && imageSha256 !== stored.imageSha256) return fail('own_image');
    return [figureViewId(stored.view), { slot, sameRotation }];
  }));
}

function featureNote(id: string, feature: ComparisonFeature): FeatureNote {
  if (feature.presence !== 'present') return [id, feature.text, feature.presence];
  return feature.source === 'observed' ? [id, feature.text] : [id, feature.text, feature.source];
}

/** Build once from the checked bundle and the approved AI-side views. Only projections go on the wire. */
export function buildComparisonIndex(bundle: ComparisonBundleV1, ownViews: Readonly<Record<FigureId, ComparisonOwnView>>): ComparisonIndex {
  const views = bindOwnViews(bundle, ownViews);
  const figures = new Map(Array.from(views.values(), ({ slot }) => [slot, new Map<string, FeatureNote[]>()]));
  const featureSources = new Map<string, string[]>();
  const sharedFeatureIds = new Map<string, string>();
  const differenceTextIndices = new Map<string, number>();
  const quantityIndices = new Map<string, number>();
  const basisIndices = new Map<string, number>();
  const measuredFeatures = new Map<string, Set<number>>();
  const measuredRelations: MeasuredRelation[] = [];
  const pairDifferences: ComparisonRecognition['pairDifferences'][number][] = [];
  const groups: RelationGroup[] = [];
  const relations = new Map<string, ComparisonIndex['relations'][string]>();
  let featureNumber = 0;
  let relationNumber = 0;

  for (const kind of ['pairs', 'sets'] as const) {
    bundle[kind].forEach((item, itemIndex) => {
      const path = `/${kind}/${itemIndex}`;
      const members = item.views.map(view => views.get(view)!);
      const slots = members.map(({ slot }) => slot);
      const localIds = new Map<string, string>();
      item.features.forEach((feature, rowIndex) => {
        // IDs follow sealed row order, including rows that are unavailable in this view.
        const rowId = `f${++featureNumber}`;
        const view = views.get(feature.view)!;
        if (feature.layer !== 'outline' || (!view.sameRotation && (feature.orientationDependent || feature.source === 'hypothesis'))) return;
        const premises = feature.refs.flatMap(ref => ref.kind === 'feature' ? [localIds.get(ref.id)] : []);
        if (feature.refs.some(ref => ref.kind === 'regions') || premises.some(id => id === undefined)) return;

        const note = featureNote(rowId, feature);
        const key = JSON.stringify([feature.view, feature.aspect, feature.region, feature.orientationDependent, note.slice(1), premises]);
        const id = sharedFeatureIds.get(key) ?? rowId;
        if (id === rowId) {
          const byAspect = figures.get(view.slot)!;
          const notes = byAspect.get(feature.aspect) ?? [];
          notes.push(note);
          byAspect.set(feature.aspect, notes);
          sharedFeatureIds.set(key, id);
          featureSources.set(id, []);
        }
        featureSources.get(id)!.push(`${path}/features/${rowIndex}`);
        localIds.set(feature.id, id);
        const basis = measurementBasis(feature.basis, quantityIndices, basisIndices);
        if (basis !== undefined) {
          const bases = measuredFeatures.get(id) ?? new Set<number>();
          bases.add(basis);
          measuredFeatures.set(id, bases);
        }
      });

      const differences: PairHint[] = [];
      const claims = new Map<string, RelationNote>();
      // The old format attests rotation invariance on feature rows only. The relation text can carry its own directions.
      const exactViews = members.every(({ sameRotation }) => sameRotation);
      item.relations.forEach((relation, rowIndex) => {
        const id = `r${++relationNumber}`;
        const evidence = relation.featureIds.map(featureId => localIds.get(featureId));
        if (!exactViews || !evidence.every((ref): ref is string => ref !== undefined)) return;
        const { kind, source, text } = relation;
        const focus = relation.focus.length === 1 ? views.get(relation.focus[0])!.slot : undefined;
        const claim: RelationNote = focus === undefined ? [kind, source, text, evidence] : [kind, source, text, evidence, focus];
        claims.set(id, claim);
        relations.set(id, { figures: slots, claim, sourcePath: `${path}/relations/${rowIndex}` });
        const basis = measurementBasis(relation.basis, quantityIndices, basisIndices);
        if (basis !== undefined) {
          measuredRelations.push(focus === undefined ? [id, basis, slots, kind, source] : [id, basis, slots, kind, source, focus]);
        }
        if (kind === 'difference') {
          const index = textIndex(differenceTextIndices, text);
          differences.push(source === 'observed' ? [id, index] : [id, index, source]);
        }
      });

      if (kind === 'pairs') pairDifferences.push([slots[0], slots[1], differences]);
      if (claims.size || item.omittedEvidence) {
        groups.push({ figures: slots, claims: Object.fromEntries(claims), ...(item.omittedEvidence ? { partial: true } : {}) });
      }
    });
  }

  const rotationMismatch = Array.from(views.values()).filter(({ sameRotation }) => !sameRotation).map(({ slot }) => slot);
  const measurements: MeasurementProjection | undefined = quantityIndices.size ? {
    values: Array.from(quantityIndices.keys()),
    bases: Array.from(basisIndices.keys()),
    features: Object.fromEntries(Array.from(measuredFeatures, ([id, bases]) => [id, [...bases]])),
    relations: measuredRelations,
  } : undefined;
  return {
    recognition: {
      guide: GUIDE + (measurements ? MEASUREMENT_GUIDE : '') + (rotationMismatch.length ? ROTATION_GUIDE : ''),
      figures: Object.fromEntries(Array.from(figures, ([slot, byAspect]) => [slot, Object.fromEntries(byAspect)])),
      differenceTexts: Array.from(differenceTextIndices.keys()),
      pairDifferences,
      ...(measurements ? { measurements } : {}),
      ...(rotationMismatch.length ? { rotationMismatch } : {}),
    },
    groups,
    relations: Object.fromEntries(relations),
    featureSources: Object.fromEntries(featureSources),
  };
}

/** Pin the version and the complete set of model-visible material before choosing any per-turn details. */
export function comparisonProjectionDigest(index: ComparisonIndex): string {
  return sha256(JSON.stringify([V34_COMPARISON_PROJECTION, withRelations(index, index.groups)]));
}

export function projectComparisonForRecognition(index: ComparisonIndex): ComparisonRecognition {
  return index.recognition;
}

function withRelations(index: ComparisonIndex, relations: readonly RelationGroup[]): ComparisonProjection {
  return { ...index.recognition, guide: index.recognition.guide + RELATION_GUIDE, relations };
}

export function projectComparisonForPlan(index: ComparisonIndex, selection: Readonly<{
  referents: readonly FigureId[];
  destinationFigures: readonly FigureId[];
}>): ComparisonProjection {
  const requested = new Set([...selection.referents, ...selection.destinationFigures]);
  return withRelations(index, index.groups.filter(group => group.figures.some(slot => requested.has(slot))));
}

export function projectComparisonForGeneration(index: ComparisonIndex, selection: Readonly<{
  questionFigures?: readonly FigureId[];
  referents?: readonly FigureId[];
  workFigures?: readonly FigureId[];
  comparisonFigures?: readonly FigureId[];
}>): ComparisonProjection {
  const concerns = new Set([
    ...(selection.questionFigures ?? []),
    ...(selection.referents ?? []),
    ...(selection.workFigures ?? []),
  ]);
  const requested = new Set([...concerns, ...(selection.comparisonFigures ?? [])]);
  return withRelations(index, index.groups.filter(group =>
    group.figures.every(slot => requested.has(slot)) ||
    (group.figures.length === 2 && group.figures.some(slot => concerns.has(slot)))));
}

export type NarrowedComparison =
  | ComparisonProjection
  | Readonly<{ scope: 'target_unspecified'; reason: string; publicClues: readonly string[] }>
  | Readonly<{ scope: 'all_candidates'; guide: string; observations: Readonly<Record<FigureId, readonly string[]>> }>;

const MAX_OBSERVATION = 100;

/**
 * Short own-side outline observations for a figure. Aspects whose feature ids are the basis of a `difference` claim
 * come first, so the lines that actually separate the candidates are not dropped. Fit to the current feature is
 * judged by the model, never here.
 */
function observationLines(comparison: ComparisonRecognition, figureId: FigureId, differenceBasis: ReadonlySet<string>): readonly string[] {
  const byAspect = comparison.figures[figureId] ?? {};
  const rows = Object.values(byAspect).flatMap(notes => {
    const observed = notes.find(([, text, status]) => status === undefined && text.length <= MAX_OBSERVATION);
    return observed ? [{ id: observed[0], text: observed[1], basis: notes.some(([id]) => differenceBasis.has(id)) }] : [];
  });
  return [...rows.filter(row => row.basis), ...rows.filter(row => !row.basis)].slice(0, 2).map(row => row.text);
}

/**
 * Detail-stage comparison, limited to the candidates the issue is actually about. Unrelated pairs are not offered,
 * and when no target is known no relation is offered at all.
 */
function differenceBasis(comparison: ComparisonProjection): ReadonlySet<string> {
  return new Set(comparison.relations.flatMap(group => Object.values(group.claims).flatMap(claim =>
    claim[0] === 'difference' ? [...claim[3]] : [])));
}

export function narrowComparisonForIssue(comparison: ComparisonProjection, selection: Readonly<{
  candidates: readonly FigureId[];
  allFigures: readonly FigureId[];
  publicClues: readonly string[];
}>): NarrowedComparison {
  const candidates = [...new Set(selection.candidates)];
  if (!candidates.length) {
    return {
      scope: 'target_unspecified',
      reason: '公開の手掛かりだけでは、自側のどの図形のことか特定できる根拠がまだ足りない。',
      publicClues: selection.publicClues,
    };
  }
  if (candidates.length >= 4 || (candidates.length > 1 && candidates.length === new Set(selection.allFigures).size)) {
    return {
      scope: 'all_candidates',
      guide: '全図形がなお候補。図形どうしの比較は渡さない。各候補の自側の観察について、今回の特徴との適合・矛盾・不明を判断する。',
      observations: Object.fromEntries(candidates.map(figureId => [figureId, observationLines(comparison, figureId, differenceBasis(comparison))])),
    };
  }
  const kept = new Set<string>(candidates);
  // One candidate has no pair inside itself: keep the pairs it appears in so its distinction from the others reads.
  // Only the pair relations that tell figures apart (difference, identifies) and the features they rest on stay.
  const single = candidates.length === 1;
  const touches = (figures: readonly string[]) => single ? figures.some(figure => kept.has(figure)) : figures.every(figure => kept.has(figure));
  const pairs = comparison.pairDifferences.filter(([first, second]) => touches([first, second]));
  const relations = single
    ? comparison.relations.flatMap(group => {
      if (group.figures.length !== 2 || !touches(group.figures)) return [];
      const claims = Object.fromEntries(Object.entries(group.claims).filter(([, claim]) => claim[0] === 'difference' || claim[0] === 'identifies'));
      return Object.keys(claims).length ? [{ ...group, claims }] : [];
    })
    : comparison.relations.filter(group => touches(group.figures));
  const shown = new Set<string>([...kept, ...pairs.flatMap(([first, second]) => [first, second])]);
  for (const group of relations) for (const figure of group.figures) shown.add(figure);
  const basis = new Set(relations.flatMap(group => Object.values(group.claims).flatMap(claim => [...claim[3]])));
  const figures = Object.fromEntries(Object.entries(comparison.figures).filter(([figureId]) => shown.has(figureId)).flatMap(([figureId, byAspect]): [string, typeof byAspect][] => {
    if (!single || comparison.relations.length === 0) return [[figureId, byAspect]];
    const aspects = Object.entries(byAspect).flatMap(([aspect, notes]) => {
      const used = (notes as readonly (readonly [string, ...unknown[]])[]).filter(note => basis.has(note[0]));
      return used.length ? [[aspect, used]] : [];
    });
    return aspects.length ? [[figureId, Object.fromEntries(aspects) as typeof byAspect]] : [];
  }));
  const featureIds = new Set(Object.values(figures).flatMap(byAspect => Object.values(byAspect).flatMap(notes => notes.map(([id]) => id))));
  // Keep only the difference sentences the remaining pairs refer to, and renumber the references.
  const used = [...new Set(pairs.flatMap(([, , claims]) => claims.map(([, textIndex]) => textIndex)))].sort((a, b) => a - b);
  const renumber = new Map(used.map((old, index) => [old, index]));
  const { measurements, rotationMismatch, differenceTexts, ...rest } = comparison;
  const narrowedMeasurements = measurements && {
    ...measurements,
    features: Object.fromEntries(Object.entries(measurements.features).filter(([id]) => featureIds.has(id))),
    relations: measurements.relations.filter(([, , relationFigures]) => touches(relationFigures)),
  };
  const mismatch = rotationMismatch?.filter(figureId => kept.has(figureId));
  return {
    ...rest,
    figures,
    differenceTexts: used.map(index => differenceTexts[index]),
    pairDifferences: pairs.map(([first, second, claims]) => [first, second, claims.map(([id, textIndex, ...source]) => [id, renumber.get(textIndex)!, ...source])]),
    relations,
    ...(narrowedMeasurements && { measurements: narrowedMeasurements }),
    ...(mismatch?.length && { rotationMismatch: mismatch }),
  };
}
