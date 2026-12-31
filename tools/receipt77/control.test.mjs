import assert from "node:assert/strict";
import {handler} from "./entry.mjs";
import {teardown} from "./teardown.mjs";
delete process.env.PILOT_ENABLED;
assert.equal((await handler({})).statusCode,403);
const items=["database","mobile","gateway","sender"].map(kind=>({kind,id:kind,folder:"test",run:"run"}));
const removed=[];
const plan={manifest:{items,folder:"test",run:"run"},approvedFolder:"test",approvedRun:"run",
 read:kind=>removed.includes(kind)?null:items.find(r=>r.kind===kind),
 removeAndWait:kind=>removed.push(kind),empty:()=>removed.length===4};
await assert.rejects(teardown({...plan,approvedFolder:"other"}));
await teardown(plan);
assert.deepEqual(removed,["gateway","sender","mobile","database"]);
