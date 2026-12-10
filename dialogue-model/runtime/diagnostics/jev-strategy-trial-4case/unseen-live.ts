import { runLive } from "./live-core.ts";
import type { LiveRow } from "./live-core.ts";
import { UNSEEN_SCENES } from "./unseen-scenes.ts";

/**
 * Limited live run of the seven unseen scenes. Parent only. The caps are lower than the four-scene run: two repetitions
 * per scene, and a run stops at the first cap.
 */
const REPS = 2;
const MAX_JEV_POSTS = 45;
const MAX_JEV_USD = 0.40;
const MAX_TERRA_POSTS = 30;
const MAX_TERRA_USD = 0.50;

function criteria({ rows, reps, leakDetected }: Readonly<{ rows: readonly LiveRow[]; reps: number; leakDetected: boolean }>) {
  const mean = (values: (number | null)[]) => { const kept = values.filter((value): value is number => value !== null); return kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : null; };
  const scenes = [...new Set(rows.map(row => row.scene))];
  // No pass/fail is pre-registered for these scenes. What is recorded is what ② and ③ chose and how likely, per scene.
  const perScene = Object.fromEntries(scenes.map(id => {
    const list = rows.filter(row => row.scene === id);
    return [id, {
      n: list.length, of: reps,
      stayChosen: list.filter(row => row.choseStay).length,
      meanStayProb: mean(list.map(row => row.stayProb)),
      meanHoldProb: mean(list.map(row => row.holdProb)),
      roots: list.map(row => row.conditions[0].rootKind),
      bypassActions: list.map(row => row.conditions[0].actions),
      repairFirstActions: list.map(row => row.conditions[1].actions),
      ordinary: list.filter(row => row.conditions.every(c => c.branch === "ordinary")).length,
    }];
  }));
  return { perScene, noThirdStageExclusionsViolated: !rows.some(row => row.exclusionViolated), noLeaksDetected: !leakDetected };
}

export function runUnseenLive(outDir: string): Promise<number> {
  return runLive(outDir, {
    scenes: UNSEEN_SCENES,
    limits: { REPS, MAX_JEV_POSTS, MAX_JEV_USD, MAX_TERRA_POSTS, MAX_TERRA_USD },
    criteria,
  });
}
