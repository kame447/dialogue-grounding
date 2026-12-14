import { V38_BASE_GENERATION_TEXT } from "../jev-strategy-trial/generation.ts";
import type { ComboG, ComboGenerationText } from "../jev-strategy-trial/v38-combo-contract.ts";

// Q3 is pending for both the introduction and the repair. No partial text can be selected.
export const COMBO_GENERATION_TEXT = Object.freeze({
  intro_532a5550: Object.freeze({ version: "intro_532a5550", ...V38_BASE_GENERATION_TEXT }),
  intro_f71e611b: Object.freeze({
    version: "intro_f71e611b",
    intro: "図形を紹介するときは、まず全体の姿や見立てを伝えてください。伝わらないときや見立てにくいとき、細部を聞かれたときや取り違えそうなときは、必要な部分の形で説明してください。部分の形は数・つながり・相対的な長さ・角や形の種類を優先してください。",
    repair: V38_BASE_GENERATION_TEXT.repair,
  }),
  intro_r1: null,
} satisfies { [V in ComboG]: (ComboGenerationText & { version: V }) | null });
