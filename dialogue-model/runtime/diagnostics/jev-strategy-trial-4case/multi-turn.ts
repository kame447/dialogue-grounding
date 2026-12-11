import { participantChoices } from "../../../../workers/research-ai-proxy/src/participant-transport.ts";
import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import type { NamingAuthority } from "../../jev-strategy-trial/naming.ts";
import type { Strategy } from "../../v26/contract.ts";
import { loadBoard } from "./board.ts";
import type { LoadedBoard } from "./board.ts";
import { firstTurnSameJev, playDialogue, structureChecks } from "./multi-turn-engine.ts";
import type { Check, Clients, DialogueRecord, DialogueScene } from "./multi-turn-engine.ts";
import { MULTI_TURN_SCENES } from "./multi-turn-scenes.ts";

/**
 * Offline check of the multi-turn dialogues: no network (fetch is replaced), Jev answers come from each scene's scripted
 * choices through the participant transport validation, and Terra's text is the scene's scripted line. It proves the flow
 * (state carried between turns, the partner responder, naming records, wire limits). What the real models choose is
 * only known from `--execute-live --out <dir>`, which the parent alone runs.
 */
const JEV_MODEL = "typesafe/jev-1.14-20261014";
const ENV = {
  PARTICIPANT_MODEL_PIN_JSON: JSON.stringify({ schemaVersion: "participant_model_pin_v1", lunaModelId: "gpt-6-luna-2026-10-01", terraModelId: "gpt-6.1-terra-2026-11-01", jevModelId: JEV_MODEL }),
  UPSTREAM_PROVIDER: "openai", UPSTREAM_API_KEY: "local-placeholder", DIALOGUE_MODEL: "gpt-6-luna", VISION_MODEL: "gpt-6.1-terra",
  RESEARCH_PROXY_TOKEN: "synthetic-proxy-token-for-mock-use", RESEARCH_DECISIONS_ENABLED: "true", OPENROUTER_DECISIONS_API_KEY: "sk-or-local-staged-fixture",
};
export const LEAK = /bypass-enabled|repair-first|ifRefused|hold_alternative|requestedHold|gold|F7|F8|F9|F10|正解/u;
export const leaks = (text: string) => LEAK.test(text.replace(/base64,[A-Za-z0-9+\/=]+/gu, "base64,"));

function offlineClients(scene: DialogueScene): Clients {
  return {
    leaks,
    async jev(request: JevChoiceInput, stage, context) {
      const chosen = scene.offline.choose(context.turn, stage, request);
      const response = await participantChoices(ENV, { model: "typesafe/jev-1.14", ...request }, JEV_MODEL, async (_url, options) => {
        const { questions } = JSON.parse(String(options?.body)) as JevChoiceInput;
        const answers = Object.fromEntries(Object.entries(questions).map(([field, question]) => {
          const labels = Object.keys(question.criteria);
          const choice = chosen[field] ?? labels[0];
          if (!labels.includes(choice)) throw new Error(`scripted_choice_not_offered:${scene.id}:${context.turn}:${stage}:${field}=${choice}`);
          return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(name => [name, Number(name === choice)])) }];
        }));
        return Response.json({ model: JEV_MODEL, usage: { cost: 0 }, answers });
      });
      if (response.status !== 200 || !("answers" in response.data)) throw new Error(`jev_transport_rejected:${response.status}`);
      return response.data.answers;
    },
    async terra(_messages, context) {
      if (context.offlineText === undefined) throw new Error(`offline_text_missing:${scene.id}:${context.turn}`);
      return context.offlineText;
    },
  };
}

export type SceneReport = Readonly<{ id: string; title: string; records: readonly DialogueRecord[]; checks: readonly Check[] }>;

export async function runOffline(
  scenes: readonly DialogueScene[] = MULTI_TURN_SCENES, namingAuthority: NamingAuthority = "jev_permit",
): Promise<readonly SceneReport[]> {
  const boards = new Map<string, LoadedBoard>();
  const original = globalThis.fetch;
  let attempted = 0;
  globalThis.fetch = (async () => { attempted++; throw new Error("network_blocked_in_offline_run"); }) as typeof fetch;
  try {
    const reports: SceneReport[] = [];
    for (const scene of scenes) {
      if (!boards.has(scene.board)) boards.set(scene.board, loadBoard(scene.board));
      const strategies: readonly Strategy[] = scene.strategies ?? ["bypass-enabled", "repair-first"];
      const records: DialogueRecord[] = [];
      for (const strategy of strategies) {
        records.push(await playDialogue(boards.get(scene.board)!, scene, strategy, offlineClients(scene),
          { jevModelId: JEV_MODEL, terraModelId: "gpt-6.1-terra-2026-11-01", timeouts: { localMs: 1_000, observationMs: 2_000, decisionMs: 3_000, generationMs: 4_000 }, offline: true, namingAuthority }));
      }
      const checks: Check[] = [...structureChecks(records, leaks)];
      if (records.length === 2) checks.push({ name: `${scene.id}: 両条件の最初の手番の Jev 要求が同一`, ok: firstTurnSameJev(records[0], records[1]) });
      for (const record of records) {
        for (const observation of scene.observe(record)) checks.push({ name: `${scene.id}/${record.strategy}: ${observation.name}`, ok: observation.ok !== false, detail: observation.detail });
      }
      checks.push({ name: `${scene.id}: 外部通信を一度も試みていない`, ok: attempted === 0 });
      reports.push({ id: scene.id, title: scene.title, records, checks });
    }
    return reports;
  } finally {
    globalThis.fetch = original;
  }
}

const FLAGS = new Set(["--execute-live", "--offline", "--json"]);
const USAGE = "usage: multi-turn.ts [--offline] [--json] [--scene M1,M2,...] [--naming-authority jev_permit|jev_command] | multi-turn.ts --execute-live --out <dir> [--scene M1,M2,...] [--naming-authority jev_permit|jev_command]\n";

/** Reads the arguments; null when any is unknown, repeated or missing its value. */
function parseArgs(argv: readonly string[]): { live: boolean; json: boolean; out?: string; scene?: readonly string[]; namingAuthority: NamingAuthority } | null {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--out" || arg === "--scene" || arg === "--naming-authority") {
      const value = argv[++index];
      if (value === undefined || value.startsWith("--") || arg in values) return null;
      values[arg] = value;
    } else if (FLAGS.has(arg) && !flags.has(arg)) flags.add(arg);
    else return null;
  }
  const scene = values["--scene"]?.split(",");
  if (scene && (scene.some(id => !MULTI_TURN_SCENES.some(known => known.id === id)) || new Set(scene).size !== scene.length)) return null;
  const namingAuthority = values["--naming-authority"] ?? "jev_permit";
  if (namingAuthority !== "jev_permit" && namingAuthority !== "jev_command") return null;
  const live = flags.has("--execute-live");
  if (live !== ("--out" in values)) return null;
  return { live, json: flags.has("--json"), out: values["--out"], scene, namingAuthority };
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write(USAGE);
    return 2;
  }
  const { live, out, namingAuthority } = args;
  // A named subset runs in the order of the full list.
  const scenes = args.scene ? MULTI_TURN_SCENES.filter(scene => args.scene!.includes(scene.id)) : MULTI_TURN_SCENES;
  if (live) {
    const { runMultiTurnLive } = await import("./multi-turn-live.ts");
    return runMultiTurnLive(out!, scenes, namingAuthority);
  }
  const reports = await runOffline(scenes, namingAuthority);
  if (args.json) {
    process.stdout.write(JSON.stringify(reports.map(({ id, checks, records }) => ({
      id, checks, records: records.map(({ turns, ...record }) => ({
        ...record, turns: turns.map(({ generationBytes: _generation, ...turn }) => turn),
      })),
    })), null, 2) + "\n");
  } else {
    for (const report of reports) {
      process.stdout.write(`\n## ${report.id} ${report.title}\n`);
      for (const record of report.records) process.stdout.write(`   ${record.strategy}: ${record.turns.map(turn => `[${turn.root}/${turn.actions.join("+") || "-"}]`).join(" ")}\n`);
      for (const check of report.checks) process.stdout.write(`${check.ok ? "ok  " : "FAIL"} ${check.name}${check.detail ? ` [${check.detail}]` : ""}\n`);
    }
  }
  const failed = reports.flatMap(report => report.checks).filter(check => !check.ok);
  if (!args.json) process.stdout.write(`\n${reports.flatMap(report => report.checks).length - failed.length} ok / ${failed.length} FAIL\n`);
  return failed.length ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
