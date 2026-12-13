// Isolated diagnostic candidate. No production registration or default transport.
import { researchHash } from "../v2/research-profile.ts";
import { createCandidateTurnRuntime } from "../jev-strategy-trial/participant-runtime.ts";
import {
  EXTRACTION_REPAIR_SENTENCES, EXTRACTION_SYSTEM_PROMPT, buildExtractionMessages,
} from "../jev-strategy-trial/extraction-prompt.ts";
import type {
  CreateCandidateTurnRuntime, ExtractionPorts, ExtractionSendOnce,
} from "../jev-strategy-trial/extraction-contract.ts";

const prior = "別々に判断したり応答したりできる点ごとに、対象を発話順に分けてください。同じ点の続いた説明・理由・言い換えは一つにし、";
const criterion = "発話者の内面を断定せず、次の意味単位で分けてください。意味単位は、発話者がその場で一つのことを伝え、尋ね、または働きかけていると、対象発話と先行する公開対話から読める連続した原文範囲とする。一つの説明を支える特徴、理由、言い換えは続く限りまとめる。別の問題を取り上げたり、先の主張を撤回・訂正したり、新たに返答や合意を求めたりするところに境界を置く。";
if (EXTRACTION_SYSTEM_PROMPT.split(prior).length !== 2) throw Error("unexpected_c_prompt");
export const C3_SYSTEM_PROMPT = EXTRACTION_SYSTEM_PROMPT.replace(prior, criterion);

function speakerMessages(messages: Parameters<ExtractionSendOnce>[0]) {
  const [system, user] = messages;
  const tail = system?.content.slice(EXTRACTION_SYSTEM_PROMPT.length);
  if (messages.length !== 2 || system.role !== "system" || user.role !== "user" ||
      !system.content.startsWith(EXTRACTION_SYSTEM_PROMPT) ||
      (tail !== "" && !Object.values(EXTRACTION_REPAIR_SENTENCES).some(value => tail === "\n" + value))) {
    throw Error("unexpected_c_messages");
  }
  return [{ ...system, content: C3_SYSTEM_PROMPT + tail }, user];
}

// Preserve the exact C visibility window, UTF-16 validation, copy contract and repair suffix.
export const buildC3Messages: ExtractionPorts["build"] = (input, spec, repair) => {
  const base = buildExtractionMessages(input, spec, repair);
  return base.ok ? { ...base, messages: speakerMessages(base.messages) } : base;
};

// The existing turn runtime builds C internally. Substitute only at its extraction port.
// Tag the base profile so neither C nor C3 can silently restore the other's snapshot.
export const createC3TurnRuntime: CreateCandidateTurnRuntime = options => {
  if (!/^[a-f0-9]{64}$/u.test(options.baseProfileSha256) || typeof options.sendOnce !== "function") {
    throw new TypeError("invalid_c3_options");
  }
  const { sendOnce, baseProfileSha256 } = options;
  return createCandidateTurnRuntime({
    ...options,
    baseProfileSha256: researchHash({ baseProfileSha256, system: C3_SYSTEM_PROMPT }),
    sendOnce: (messages, request) => sendOnce(speakerMessages(messages), request),
  });
};
