import test from "node:test";
import assert from "node:assert/strict";
import {auditQueue} from "./audit-catalog-notice-queue.mjs";
const rows=(...counts)=>counts.map(n=>[{n}]);
test("four counts only, no recipient or body returned or selected",async()=>{
 const result=await auditQueue(async(sql)=>{
  assert.equal(sql.trim().split(";").filter(s=>s.trim()).length,4);
  assert.match(sql,/SELECT COUNT\(\*\)/);
  assert.doesNotMatch(sql,/INSERT|UPSERT|UPDATE|DELETE|SELECT recipient|SELECT body|SELECT \*/i);
  return rows(5,2,9,2);
 });
 assert.deepEqual(result,{pending:5,due:2,notDueOrUnknown:3,acknowledged:9,controlAckRows:2});
});
test("zero counts and numeric conversion",async()=>{
 assert.deepEqual(await auditQueue(async()=>rows(0n,"0",0,2)),{pending:0,due:0,notDueOrUnknown:0,acknowledged:0,controlAckRows:2});
});
test("malformed, incomplete or inconsistent aggregates fail closed",async()=>{
 for(const data of [[],rows(1,2,3,4),rows(-1,0,0,0),rows(1,null,0,0),rows(1,"private",0,0),rows(1,true,0,0),rows(Number.MAX_SAFE_INTEGER+1,0,0,0),[[{}],...rows(0,0,0)]]){
  await assert.rejects(auditQueue(async()=>data));
 }
});
