import { V38_BASE_GENERATION_TEXT } from "../jev-strategy-trial/generation.ts";
import type { ComboG, ComboGenerationText } from "../jev-strategy-trial/v38-combo-contract.ts";

export const COMBO_GENERATION_TEXT = Object.freeze({
  intro_532a5550: Object.freeze({ version: "intro_532a5550", ...V38_BASE_GENERATION_TEXT }),
  intro_f71e611b: Object.freeze({
    version: "intro_f71e611b",
    intro: "図形を紹介するときは、まず全体の姿や見立てを伝えてください。伝わらないときや見立てにくいとき、細部を聞かれたときや取り違えそうなときは、必要な部分の形で説明してください。部分の形は数・つながり・相対的な長さ・角や形の種類を優先してください。",
    repair: V38_BASE_GENERATION_TEXT.repair,
  }),
  intro_r1: Object.freeze({
    version: "intro_r1",
    intro: "図形を紹介するときは、まず全体の姿や見立てを伝えてください。何があるか広く聞かれたら、いくつかの図形を短く挙げても構いません。次の図形を選ぶよう任され、指示に行き先の図形があるときは、その一つだけを具体的に紹介してください。紹介で細部を添えるのは、詳しく聞かれたときや、見立てにくいとき、取り違えそうなときです。数・つながり・相対的な長さ・角や形の種類など、見分けるのに必要な特徴を伝えてください。",
    repair: "修復する点では、相手が挙げた食い違いや疑問を軸に、必要な回答・説明・訂正・確認を使い分けてください。相手が特徴を挙げたら、こちらではどこがどう見えるかを対応づけ、照合に必要な違いを伝えてください。対応を判断できないときはその範囲を示してください。行き先の確認を指示され、相手が選んだ図形が分からないときは、見分ける手がかりを尋ねてください。伝わらなかった聞き方は変え、説明を終えるたびに確認を足さないでください。保留する点には新しい特徴や質問を足さないでください。",
  }),
} satisfies { [V in ComboG]: ComboGenerationText & { version: V } });
