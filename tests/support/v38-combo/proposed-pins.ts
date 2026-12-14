import type { ComboBits } from '../../../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';

// 基点 382d1362919677bc6c8d3303ed93670df46da90c、macOS、Node 24.22.1。
// 統括 LucidTuring が別の作業ツリーで全40値を再現した（#31218）。
// 研究者本人による照合は未実施。実測、研究上の採否、独立監査も未確認。
//
// 再取得には同じ合成盤面、メモ、時計、固定応答で次の試験を使う。
// node --test --test-concurrency=1 tests/v38-combo-wire.test.ts
// proposed 行は bits の後に以下の5値を並べる。JSON はキー順を保ち、UTF-8 で SHA-256 を取る。
// 1. profileSha256 は合成盤面の reference/000 を凍結値で照合し、設計 §1.4 と §2 の
//    表、版、文面ハッシュを反映した manifest から種と候補ハッシュを独立に再計算する。
// 2–3. R2 の準備手番と再開後の対象手番は、それぞれ送出順の [段, SHA-256(本文バイト)]
//    の配列を JSON.stringify して測る。000 の両手番は旧 C と本文が一致する。
// 4–5. 迂回可、修復優先の順に [first.saves, saved, next.before, next.saves, 最終 snapshot]
//    を JSON.stringify して測る。これらは回帰用の値。要求差は checkAxis で検査し、
//    保存列の reference との差は explainSaves でプロファイル、メモの承認値、Jev の要求キーに照合する。
type ProposedPin = readonly [profileSha256: string, preparation: string, resumed: string, bypass: string, repair: string];

export const proposedPins = {
  '000': [
    'ff3724342ee926cc39996c08a374fbf4120b4af82a405eb29c87173cf4853b0f',
    'cb826a1a89d0665dac718a2fb5a004dca9bb126bfd8aea1d6a032ed94b87c382',
    'bd26d052227ed8772c449f255ba44b00fddc489e9080880c125a75bcd0229a3f',
    '4f9831676879cdf6bb1d93b1273881b6179914b092f1e18692cd8432b7def304',
    'aa5b2469074cb20f97dabc1802fcb5dc5c4f414e408eb73e201627fe094d326f',
  ],
  '001': [
    'ad494ded5c1760617661d4c6f251e3fb300b5cfce410ab9bd6cba0bfa2105be0',
    '4274e0548fad829b22c0c3fc740d1dc2113f54b5f1b74a7cf50ddc47fc28dba4',
    'f7cecfdc704d4be62cac915b591a84f3a90c8a4b785db671fb8252c2faf94422',
    '57218e7f3379e6d206e109f06815f0d4741e942a144676b353ad7b789a31791c',
    '2b6d18d6d400500e00be8d418d3d45152649a5508b26829ea089a359cc157ddb',
  ],
  '010': [
    '0d5cb83ec1524e475c69a38865b65d40596e7f1fb7d6311a95271e733e8bddd5',
    'cb826a1a89d0665dac718a2fb5a004dca9bb126bfd8aea1d6a032ed94b87c382',
    '11b443f2187d8c8e732176c2948dc58b139a6416af881697ff51a18a2bc74794',
    'de381f7820cde7bc6df5c2182dc99c4044fa3d5584d8482849dcc8ed49482dbc',
    'abd1381fdbc1a3b9d313f41f3120058c069954337e81e33a8b587e5ad0c418d4',
  ],
  '011': [
    'c47deaa843ea931e1889f6302e9dd4aadf6aa9cdf424a8dec1a5d9e1a9445c8b',
    '4274e0548fad829b22c0c3fc740d1dc2113f54b5f1b74a7cf50ddc47fc28dba4',
    '2d7271b2d0e32b1147d34d3ddfe995ced92d5848e36a6e634493181b60f80877',
    'c5f43e03b3bbafdeef7658aa7d22c642525cefac4e92d442488712e120c9fa13',
    '716917e5794c510f480415a67fd7f6b742460176afc950c7c28e90294e38f7cc',
  ],
  '100': [
    '59c6cc82e5518195547c25ce3f507227663725834048b980f827bd5deb18f950',
    'fb85f325e1fb1c8fb2748fcd26d690ba08d627837f777066d0dcc338ab8719d8',
    'd2da7738ebca7a6d46c70776242465b989186dff73d8cc49daf1f238d8eb238e',
    'a0b2ca49cebd169400ed7b747261758e59d8611767f7dbea8b2825a909e6cb3b',
    '1dd88ee87449f8d222a0893835e06cfe0e5f9ddac5c8fa87b01fbeb8e9d8f5aa',
  ],
  '101': [
    '5e8da61227cdeb5e970f407095345a0bbf52823109986f092d43613e4392dc16',
    'd3ef1fa76a807222dbc77356450e6ad1a8248098463ec7552f4249ec4e9327f4',
    '1e614f8f23eca1a011765dd65e18812a2f8b770a9a184f5b73227fbd035126b6',
    '78537c2dde680904fb014b7957b99cfafd13839cd17bc55b8922150985a6c1df',
    'd60d8a06534d8373be2f899b6964d8ea772c8c491b27f952c4f5ccac7c8f1494',
  ],
  '110': [
    'db5868ac21b6358db24b2825fd500b47a7a6ade86cd65ff48176c435ed1831ae',
    'fb85f325e1fb1c8fb2748fcd26d690ba08d627837f777066d0dcc338ab8719d8',
    '4b9a5779bbd55ef6116b07bf8db87a14499f78966883be4c69a85a46011b5fcc',
    '32f0e84354f1151082aee15054e4117fa5375fceea0cff25d60068a050abf380',
    '374c864669aeca15dc4cfc383dd7945283d089262985b4cd719e6a7a3cc73ff2',
  ],
  '111': [
    '8ac6cb787f39654b82e38e35efd98a1f3fcc6f1b175dabf2f6d189fbecfd7d64',
    'd3ef1fa76a807222dbc77356450e6ad1a8248098463ec7552f4249ec4e9327f4',
    '1f6451a5b271a210906f9ed306c3f2c18499f1442c06193adbf17170f6f165ad',
    '3f64fbc395e89b9c7ed3026cd57cdbbd31521006809f0aebad397646ba09043a',
    'c7a032c69f80b4a598fe7e73661f3497af01d28d3aff71350a8894c8c93e01ce',
  ],
} as const satisfies Record<ComboBits, ProposedPin>;
