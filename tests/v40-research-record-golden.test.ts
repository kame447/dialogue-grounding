import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { v40RecordScenes } from './support/v40-record-scenarios.ts';

// G6 (re-audit R2-9): the v41 D revision must not change what an earlier version records. The golden file holds the v40
// research records, public text and naming ledger of 12 sessions (2 strategies x a fresh and a kept human proposal x a
// declaration that is accepted, on another figure, or whose name is not in the public text). It was taken at 569192b9,
// before the revision. The kept-proposal session whose declaration the ledger refuses is the case that used to differ.
test('v40 research records are byte-identical to the ones recorded at 569192b9', async () => {
  const golden = readFileSync(new URL('./fixtures/v40-research-record-golden.json', import.meta.url), 'utf8');
  assert.equal(await v40RecordScenes(), golden);
});
