import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NamingAuthority } from "../../jev-strategy-trial/naming.ts";
import type { Strategy } from "../../v26/contract.ts";
import { loadBoard } from "./board.ts";
import type { LoadedBoard } from "./board.ts";
import { blindTerraReport, firstTurnSameJev, playDialogue, structureChecks } from "./multi-turn-engine.ts";
import type { Clients, DialogueRecord, DialogueScene } from "./multi-turn-engine.ts";
import { LiveStop, openLive } from "./live-core.ts";

/**
 * Real Jev and real Terra over the multi-turn scenes. The parent runs this; an implementation child never does
 * (`multi-turn.ts` refuses without `--execute-live --out <dir>`, and nothing is read before that). The authenticated
 * clients, leak detection and spend counters are the ones the single-turn live runs use. The two conditions are two
 * independent dialogues from the same starting context; each turn's published text feeds the next turn.
 */
export const LIVE_LIMITS = { MAX_JEV_POSTS: 180, MAX_JEV_USD: 0.50, MAX_TERRA_POSTS: 90, MAX_TERRA_USD: 1.00 } as const;
const JEV_MODEL = "typesafe/jev-1.14-20261014";
const TERRA_PIN = "gpt-6.1-terra-2026-11-01";

export async function runMultiTurnLive(
  outDir: string, scenes: readonly DialogueScene[], namingAuthority: NamingAuthority = "jev_permit",
): Promise<number> {
  const live = await openLive(outDir, { REPS: 1, ...LIVE_LIMITS });
  const { state, results, writeOut } = live;
  let halted: string | null = null;
  // Every real Jev call is kept per dialogue (stage, request hash, full answers with probabilities, cost, latency), tagged
  // with the AI turn it belongs to, and every Terra text is kept for a blind side-by-side reading.
  type CallRecords = Parameters<typeof live.realJev>[2];
  const jevCalls = new Map<string, { turn: number; record: CallRecords[number] }[]>();
  const terraTexts: string[] = [];
  const clients: Clients = {
    leaks: text => live.leaks(text),
    async jev(request, stage, context) {
      if (halted) throw new LiveStop(halted);
      try {
        const one: CallRecords = [];
        const answers = await live.realJev(request, stage, one);
        const key = `${context.scene}/${context.strategy}`;
        jevCalls.set(key, [...(jevCalls.get(key) ?? []), ...one.map(record => ({ turn: context.turn, record }))]);
        return answers;
      } catch (error) {
        if (error instanceof LiveStop) halted = error.message;
        throw error;
      }
    },
    async terra(messages, context) {
      if (halted) throw new LiveStop(halted);
      try {
        const reply = await live.realTerra(messages);
        terraTexts.push(`## ${context.scene} / ${context.strategy} / AI 手番 ${context.turn}\n\n${reply.text}\n`);
        return reply.text;
      } catch (error) {
        if (error instanceof LiveStop) halted = error.message;
        throw error;
      }
    },
  };
  const boards = new Map<string, LoadedBoard>();
  const reports: Record<string, unknown>[] = [];
  const allRecords: DialogueRecord[] = [];
  const summary = () => ({
    jevPosts: state.jevPosts, jevUsd: Number(state.jevUsd.toFixed(5)), terraPosts: state.terraPosts, terraUsd: Number(state.terraUsd.toFixed(5)),
    terraCostUnreported: state.terraCostUnreported, leakDetected: state.leakDetected,
  });
  try {
    for (const scene of scenes) {
      if (halted) break;
      if (!boards.has(scene.board)) boards.set(scene.board, loadBoard(scene.board));
      const records: DialogueRecord[] = [];
      for (const strategy of (scene.strategies ?? ["bypass-enabled", "repair-first"]) as readonly Strategy[]) {
        if (halted) break;
        const record = await playDialogue(boards.get(scene.board)!, scene, strategy, clients, {
          jevModelId: JEV_MODEL, terraModelId: TERRA_PIN, namingAuthority, timeouts: { localMs: 5_000, observationMs: 30_000, decisionMs: 60_000, generationMs: 90_000 },
        });
        records.push(record);
        allRecords.push(record);
      }
      reports.push({
        scene: scene.id, title: scene.title, namingAuthority,
        dialogues: records.map(({ strategy, turns, failure, publicTurns }) => ({
          strategy, failure, publicTurns,
          turns: turns.map(({ generationBytes, ...turn }) => ({ ...turn, generationSha256: live.sha256(generationBytes) })),
          jevCalls: (jevCalls.get(`${scene.id}/${strategy}`) ?? []).map(({ turn, record: { request: _request, ...kept } }) => ({ turn, ...kept })),
        })),
        observations: records.map(record => ({ strategy: record.strategy, observations: scene.observe(record) })),
        firstTurnSameJevRequest: records.length === 2 ? firstTurnSameJev(records[0], records[1]) : null,
      });
      results.push(reports.at(-1)!);
      writeOut({ partial: true, spent: summary() });
    }
  } catch (error) {
    halted ??= error instanceof LiveStop ? error.message : "live_run_unknown_error";
  }
  const structure = structureChecks(allRecords, text => live.leaks(text));
  writeOut({ partial: false, failure: halted, namingAuthority, spent: summary(), structure, model: { terra: TERRA_PIN, jev: JEV_MODEL }, limits: LIVE_LIMITS });
  writeFileSync(join(outDir, "terra-outputs.md"), "# Terra 出力（場面・条件・手番ごと）\n\n" + terraTexts.join("\n"), { mode: 0o600 });
  const blind = blindTerraReport(allRecords);
  writeFileSync(join(outDir, "terra-blind.md"), blind.markdown, { mode: 0o600 });
  writeFileSync(join(outDir, "terra-blind-key.json"), JSON.stringify(blind.key, null, 2) + "\n", { mode: 0o600 });
  process.stdout.write(`${halted ?? "完了"}: Jev POST ${state.jevPosts} (${state.jevUsd.toFixed(4)} USD) / Terra POST ${state.terraPosts} (${state.terraUsd.toFixed(4)} USD)\n`);
  for (const report of reports) process.stdout.write(`${JSON.stringify({ scene: report.scene, observations: report.observations })}\n`);
  return halted ? 1 : 0;
}
