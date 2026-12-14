import type { ComboBits, ComboVersions } from '../../../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';

// Synthetic three-figure board. The profile tests independently recompute
// the manifest, seed and candidate hash. These are integration regression pins.
const reference = [
  ['000', 'c_v1', 'next_532a5550', 'intro_532a5550', '3b1d16f008a0554023e1201d297ec33ac0517510452ebe32a45ed49933272ce5'],
  ['001', 'c_v1', 'next_532a5550', 'intro_f71e611b', 'bc5ae14682203e6d7ff9c724dec98647007eba97b6895cd9f327fca9d0c17901'],
  ['010', 'c_v1', 'next_6302ca9b', 'intro_532a5550', '9ab1b2d0861b23f11642cba6ea756ad2cc6d7463af213ee54618ef9d3f191478'],
  ['011', 'c_v1', 'next_6302ca9b', 'intro_f71e611b', '95ef98d0a4994381e1dae542b25ab59ba5681d143085209140697075a1268f68'],
  ['100', 'c3_29812452', 'next_532a5550', 'intro_532a5550', '48ebe8b790d6ce74f6fed8c54388191d99986b6093a690f3d8440d8f2fd22116'],
  ['101', 'c3_29812452', 'next_532a5550', 'intro_f71e611b', '21918d4312341277e0749d63731e911672c1d5eb32318e812f25dee5ce2b1654'],
  ['110', 'c3_29812452', 'next_6302ca9b', 'intro_532a5550', 'c503cae05b2969a6bcf175d3a6a36c76055eb46af3e25c1cbbf8f36344c500ec'],
  ['111', 'c3_29812452', 'next_6302ca9b', 'intro_f71e611b', 'ed6ec51319315322bd8f1e1c9fcadfbb0e4adbb3f5d4c5fc687723cd6c482c9e'],
] as const satisfies readonly (readonly [ComboBits, ComboVersions['e'], ComboVersions['n'], ComboVersions['g'], string])[];
export const expected = reference.flatMap(([bits, e, n, g, profileSha256]) =>
  ['bypass-enabled', 'repair-first'].map(strategy => ({ bits, e, n, g, profileSha256, strategy })));

// Captured from 532a5550eea2c4be6889d6b52e37322400f52a72 with Node 24.22.1.
// Reproduce by importing participant-runtime.ts from a 532a5550 checkout as current in the wire test and rerunning it.
// Each digest covers the ordered wire bytes, saves (including restore) and ledgers.
export const legacyPins: Record<string, string> = {
  'A/relative_0/repair-first/R2': '93e2a45614246669805f8df66f04257444a35c0bc94965e825ded855145538f6',
  'C/relative_0/repair-first/R2': 'f371b7201bb06df495c674c6b4275c60690d355d20348e29ab05f15bae1bd478',
  'A/relative_0/repair-first/R4': 'ab40b458525c58451d102edf9b87a15a4cd2d9fb1e3ec2887f8a0855ff5ee709',
  'C/relative_0/repair-first/R4': 'dfd4812fab206d60891864eff8ecd0e366d0c059bcc3e9572e63de4f184716c4',
  'A/relative_0/bypass-enabled/R2': '73cb56c97c46264c43e7a12145cc51845e006b54953736d7fbc9abaa32258951',
  'C/relative_0/bypass-enabled/R2': 'cd5485157cc31b3cd152844e74325fffc4c8f9be3277ac5e25d4be844cb1452b',
  'A/relative_0/bypass-enabled/R4': '02539488f00a428c0d82ac50ebc3ec4822acaead96e0789be1c10b27bffd1c23',
  'C/relative_0/bypass-enabled/R4': 'd73474389cb85bcb7d9cf3e04eb751352576d444aacf54d4a3765e83dcc116a0',
  'A/relative_90_180_270/repair-first/R2': '19187c8d081779b82a3bdfb854977d1168f3989c40a4ed2a08527b46111e66bf',
  'C/relative_90_180_270/repair-first/R2': '0b40ff1064c1482e7ba91c65e1aa71445bea1cba2c6632dd91da583f12510b14',
  'A/relative_90_180_270/repair-first/R4': '61f1cb8aed52bc0aea36dc72abba30e20e1c43e8649225d5ed5bd3571610cce7',
  'C/relative_90_180_270/repair-first/R4': '519075f76da9ba8268c5e9f765bd3e9f06280d06cfb3c426b7b376317c860bf2',
  'A/relative_90_180_270/bypass-enabled/R2': '0e483a0e71a2609a5c3629e8bc1030aba404615457c42c201d6faba46deff646',
  'C/relative_90_180_270/bypass-enabled/R2': 'fa10f1eec593b8802f92bc30c76b3cdcef1e484c0f85c1922be141a77f122ec1',
  'A/relative_90_180_270/bypass-enabled/R4': '5ce26634a65bb854f024cca1d39d78feb9a32bb17b843a6551b0550af5d5d0fe',
  'C/relative_90_180_270/bypass-enabled/R4': '3254977587258b52ef142acb291dbde1357447ff325aa7c62765e5e384186b33',
};

// checkAxis verifies the exact stages and counts of registered changes, and
// 000 matches the old C requests. The first two values hash ordered (stage, body SHA-256)
// pairs in R2's preparation and post-restart turn. The other two cover all writes,
// the restart boundary and final state for bypass-enabled then repair-first.
export const reviewPins: Record<ComboBits, readonly [string, string, string, string]> = {
  '000': [
    'cb826a1a89d0665dac718a2fb5a004dca9bb126bfd8aea1d6a032ed94b87c382', 'bd26d052227ed8772c449f255ba44b00fddc489e9080880c125a75bcd0229a3f',
    '00bef0cc053b054ef3c8d6121da51f4903ebddea66e218170fcf58e1b3dd90e1', 'd3039a758f2bb0071646a67faf4056c81d838a34087b96b4f925df7c98b85ffe',
  ],
  '001': [
    '6fb20135cc0a9773b8b3d54971d712ffe19fd871b35becdd7ed11f3068518421', '0d3871747c4d551ed16a33fe8ca5611c521b2b7bcff2f60abdb439a902e0211f',
    '6615fd93ecb071d2e5bd3b0294c9c4f93ebfb9174c6684540053cabc4c0b619a', '23d28d60afd1b2c77897999d986a4dbbd1b9a550b9c41e6456162ca22fae7c37',
  ],
  '010': [
    'cb826a1a89d0665dac718a2fb5a004dca9bb126bfd8aea1d6a032ed94b87c382', '0cde25ed56d1d59e9b44c61d30f0da643dc6a1ee37dc7854aa202050b90520dc',
    'a0cf545af9fe6dab1f7f8fe424ab10db5d69a0d2ece562ea5dbb7bd404b321b6', 'd5117ffd02781e2d887d4d664497f79a533c4e5852626224ff8d5a159d44efdf',
  ],
  '011': [
    '6fb20135cc0a9773b8b3d54971d712ffe19fd871b35becdd7ed11f3068518421', '6ce5b084f725f4e03dab5e257955a4f670cfc51966260c3dc7505ed73b4ad717',
    '1ac7c34fdf9cad4b69f83c099c5b8e3421f606631fd2a2eb7a2e6e35b809b304', 'f5a556deeab6a3ee1c79fd9d8b7be8a6c54c840e3c0a2bc2bab39292fac226b1',
  ],
  '100': [
    '2c37cfb8e3c99dd75771dddfec39f7a626f720cfa095552e7bfa360d277d890e', 'c5414795d0b89d2ec16664ca463ca3f9046fb2cb3f3abc8bfcb52639aaa7c6eb',
    'ae32ed1682a1d8494649ac322de4f55f6520ca41f77d4fd2c241bb78bc6cc1c2', '08e74895cb5f217f84de16fff6b8eb3a6b03b23459e65e361aefcacb22f8fdfc',
  ],
  '101': [
    'd50156cc2bb07e848671c0f143673359999a0afad44986cc7806f55250e82f53', '32525e0a7c9d79817efb0ab8fdc052aa7aab83a61d06e64a52787d854e9edd0a',
    '772d5603df70f2ca916341a0ec80471978339c88bb8d207e4649c18a3d08f6f7', 'ecc84b2ef0752579267689b5f2aec7906db410a629b0227a37702152bd7004a0',
  ],
  '110': [
    '2c37cfb8e3c99dd75771dddfec39f7a626f720cfa095552e7bfa360d277d890e', '213131c47649550dcfaf2ed3b97408ec706c66f8ed7fcaabd3021d82f3675118',
    '1138d2b98fe7f5c7fac03d328708f5d75cf43e2575f5b7a88228af6144a9fc37', '872731c4d1f2e48e5b34b388d9a903134bdb9b7993e5ce9685e6627b6fe803dd',
  ],
  '111': [
    'd50156cc2bb07e848671c0f143673359999a0afad44986cc7806f55250e82f53', '6046d860b7001818da110ced13ff5924bfabe7b1799922e55ec06a9518ff341f',
    '755e8cd73f7adcaef99c3b2f813c7f8bac38d3e01b8cd7d19ce7855a9a795969', '1195780c978923404904a5f70dd98926da6139abd036cf5c425820933f2ce846',
  ],
};
