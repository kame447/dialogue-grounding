import type { ObservationMemo } from "../observation/contract.ts";
import type { OwnRotationView } from "../stimuli/rotation-memory-shape.ts";
import type { ComparisonIndex } from "./comparison.ts";

type Note = readonly [string, string, ("hypothesis" | "unrecorded")?];

export function buildRotationMemoryComparisonIndex(memo: ObservationMemo): ComparisonIndex {
  const featureSources: Record<string, string[]> = {};
  const figures = Object.fromEntries(memo.figures.map((figure, index) => {
    const aspects: Record<string, Note[]> = {};
    const add = (aspect: string, content: string, path: string, status?: Note[2]) => {
      if (!content.trim()) return;
      const notes = aspects[aspect] ??= [];
      const id = `${figure.id}_${Object.keys(aspects).indexOf(aspect)}_${notes.length}`;
      notes.push(status ? [id, content, status] : [id, content]);
      featureSources[id] = [`/figures/${index}/${path}`];
    };
    const view = (data: OwnRotationView, aspect: string, path: string) => {
      data.whole.forEach(({ noun, posture, direction, roles, confidence }, i) => add(aspect,
        [noun, posture, direction, confidence, ...Object.entries(roles).map(([region, role]) => `${region}=${role}`)].filter(Boolean).join('、'),
        `${path}/whole/${i}`, 'hypothesis'));
      for (const [region, candidates] of Object.entries(data.parts)) {
        candidates.forEach(({ noun, owner, confidence }, i) => add(aspect,
          `${region}：${[noun, owner, confidence].filter(Boolean).join('、')}`, `${path}/parts/${region}/${i}`, 'hypothesis'));
      }
    };
    const { rotation, analytic } = figure;
    add('輪郭', analytic.composition, 'analytic/composition');
    analytic.shapes.forEach((shape, i) => add('形', shape, `analytic/shapes/${i}`));
    analytic.relations.forEach((relation, i) => add('配置', relation, `analytic/relations/${i}`));
    figure.holistic.forEach(({ construal, basis }, i) => add('現在の見立て', [construal, ...basis].join('、'), `holistic/${i}`, 'hypothesis'));
    if (rotation) {
      rotation.regions.forEach(({ id, shapeName, areaPercent, at, tip, concave, adjacent }, i) => add('自側の領域',
        `${id}：${shapeName}、${areaPercent}%、${at}${tip ? `、先端は${tip}` : ''}${concave ? '、くぼみあり' : ''}${adjacent.length ? `、接触 ${adjacent.join('・')}` : ''}`,
        `rotation/regions/${i}`));
      view(rotation.current, '現在の見立て', 'rotation/current');
      rotation.turned.forEach((turned, i) => view(turned, `右回り${turned.rel}度での見立て`, `rotation/turned/${i}`));
    }
    figure.unknowns.forEach((note, i) => add('不明', note, `unknowns/${i}`, 'unrecorded'));
    figure.reobservations.forEach(({ supports, contradicts, unknown }, i) => {
      for (const [field, notes] of Object.entries({ supports, contradicts, unknown })) {
        const aspect = field === 'supports' ? '再観察で支持' : field === 'contradicts' ? '再観察で矛盾' : '再観察でも不明';
        notes.forEach((note, j) => add(aspect, note, `reobservations/${i}/${field}/${j}`, field === 'unknown' ? 'unrecorded' : undefined));
      }
    });
    return [figure.id, aspects];
  }));
  return {
    recognition: { guide: '自側だけの観察。図形→観点→[根拠ID,本文,状態]。状態省略は観察、hypothesis は仮説、unrecorded は不明。回転角は自側の現在からの相対値。内部の領域境界は相手に見える線ではない。',
      figures, differenceTexts: [], pairDifferences: [] },
    groups: [], relations: {}, featureSources,
  };
}
