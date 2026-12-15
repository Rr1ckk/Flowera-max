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
