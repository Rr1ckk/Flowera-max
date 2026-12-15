import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const text=readFileSync(new URL("../.github/workflows/flowwow-sync.yml",import.meta.url),"utf8");
test("Flowwow sync source restricts push and every sync job to trusted main",()=>{
  assert.match(text,/^  push:\n    branches: \[main\]\n    paths:/m);
  assert.match(text,/^  sync:\n    if: github\.repository == 'Rr1ckk\/Flowera-max' && github\.ref == 'refs\/heads\/main'\n    runs-on:/m);
  assert.doesNotMatch(text,/^  pull_request(?:_target)?:/m);
  assert.match(text,/^  workflow_dispatch:/m);
  assert.match(text,/^  schedule:\n    - cron: "17 \*\/6 \* \* \*"/m);
});

import {fallbackFreshness} from "./flowwow-fallback-freshness.mjs";
test("fallback gate checks real-format draft and skips fresh data at every retry",()=>{
 const catalog=JSON.parse(readFileSync(new URL("../data/flowera-catalog-draft.json",import.meta.url),"utf8"));
 const synced=Date.parse(catalog.syncedAt);
 assert.equal(fallbackFreshness(catalog,synced+7*3600000-1),"skip");
 assert.equal(fallbackFreshness(catalog,synced+7*3600000),"sync");
 assert.throws(()=>fallbackFreshness(catalog,synced-1));
 assert.throws(()=>fallbackFreshness({...catalog,syncedAt:"invalid"},synced));
 assert.throws(()=>fallbackFreshness(catalog,NaN));
 assert.match(text,/fallback:\n        description:[^\n]+\n        type: boolean\n        default: false/);
 assert.match(text,/git reset --hard origin\/main\n            if \[\[ "\$FLOWWOW_FALLBACK" == "true" \]\]; then\n              decision=\$\(node scripts\/flowwow-fallback-freshness.mjs\)/);
 assert.ok(text.indexOf("decision=$(node")<text.indexOf("node scripts/flowwow-guarded-sync.mjs"));
});
