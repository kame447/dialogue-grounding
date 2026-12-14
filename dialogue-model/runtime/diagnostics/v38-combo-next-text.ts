import { ORIGINAL_NEXT_TEXT } from "../jev-strategy-trial/human-requests.ts";
import type { ComboN, ComboNextText } from "../jev-strategy-trial/v38-combo-contract.ts";

const before = ORIGINAL_NEXT_TEXT.before;

export const COMBO_NEXT_TEXT = Object.freeze({
  next_532a5550: ORIGINAL_NEXT_TEXT,
  next_6302ca9b: Object.freeze({
    version: "next_6302ca9b",
    before,
    after: Object.freeze({
      delegate: "次の別図形をこちらに選んでほしい。どの形を選ぶかをこちらに任せている。既に相手が決めた対象をこちらに当ててほしい場合は除く",
      humanSelects: before.humanSelects + "。これから本人が選ぶ場合に限る",
      unspecified: "移行だけを求めた。相手が既に選んだ図形がどれか分からず、本人に手がかりを聞く必要がある場合はここ。移行は明確で選び手だけが不明な場合もここ",
      criteria: before.criteria +
        "まず相手が既に対象を決めているか、今回の発話全体で判断します。名前の合意後、相手が次の候補をこちらに問いかけたら、選び手を名指ししなくてもこちらへの委任です。こちらが先に選択を尋ねたことは、相手が自分で選ぶ意思の根拠にはなりません。相手自身の指定・再訪や、まだ答えていない本題への問いと区別してください。" +
        "相手が既に選んだものがこちらに分かるか尋ねるのは、選択の委任ではありません。移行先が不明なら『移行だけ』を選び、対象の手がかりを確認します。",
    }),
    plan: Object.freeze({
      noDestination: "対象の取り違えや未解決の本題など、相手に確かめないと進めない具体的な点がある。選び手が未指定なだけなら該当しない。",
      withCandidates: "直近の対話で次へ進む意図が明確なら、選び手が未指定でもこちらから示す図形を一つ選べます。候補を示して相手に照合を尋ねる場合も図形を選びます。相手の情報が必要なときは、その点を確認します。",
      withoutCandidates: "別の候補がないので、次に扱うことを相手と相談します。",
    }),
  }),
  next_r1: null,
} satisfies { [V in ComboN]: (ComboNextText & { version: V }) | null });
