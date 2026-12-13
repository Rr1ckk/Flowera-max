import test from "node:test";
import assert from "node:assert/strict";
import {createYdbFinance,financeSchema} from "./ydb-finance.mjs";
const session="a".repeat(64),day="2026-12-10",period={from:day,to:day};
const input={date:day,cashSales:100000,cardSales:200000,transferSales:0,marketplaceSales:0,salesRefunds:0,salesComplete:true,note:"' synthetic ;"};
function fake(answers){const calls=[];return {calls,adapter:createYdbFinance({clock:()=>new Date("2026-12-10T08:00:00Z"),eventId:()=>"synthetic-event",run:async(q,p)=>{calls.push({q,p});if(!answers.length)throw Error("unexpected call");return answers.shift()}})}}
test("unauthenticated or invalid input never reaches database",async()=>{
 const {adapter,calls}=fake([]);
 await assert.rejects(adapter.list("bad",period),{code:"FORBIDDEN"});
 await assert.rejects(adapter.save(session,{...input,cashSales:-1},{expectedVersion:0}),{code:"BAD_REQUEST"});
 await assert.rejects(adapter.list(session,{from:day,to:"2026-12-11"}),{code:"BAD_REQUEST"});
 assert.equal(calls.length,0);
});
test("database authorizes active owner and founder in each transaction",async()=>{
 const {adapter,calls}=fake([[[{n:0}],[],[]],[[{n:0}],[{n:0}]]]);
 await assert.rejects(adapter.list(session,period),{code:"FORBIDDEN"});
 await assert.rejects(adapter.save(session,input,{expectedVersion:0}),{code:"FORBIDDEN"});
 for(const {q} of calls){assert.match(q,/a\.active=true/);assert.match(q,/a\.password_version=s\.password_version/);assert.match(q,/a\.role='owner'u/);assert.match(q,/a\.role='manager'u/);assert.match(q,/s\.expires_at>CurrentUtcTimestamp/);assert.doesNotMatch(q,/a\.role='florist'/)}
});
test("create, update and previous snapshot are one parameterized transaction",async()=>{
 const {adapter,calls}=fake([[[{n:1}],[{n:1}]],[[{n:1}],[{n:1}]]]);
 assert.equal((await adapter.save(session,input,{expectedVersion:0})).version,1);
 assert.equal((await adapter.save(session,input,{expectedVersion:1})).version,2);
 assert.equal(calls.length,2);
 for(const {q,p} of calls){assert.match(q,/d\.version=CAST\(\$expected AS Uint64\)/);assert.match(q,/INSERT INTO finance_audit/);assert.match(q,/previous_json/);assert.match(q,/UPSERT INTO finance_days/);assert.match(q,/FROM \$allowed/);assert.equal(JSON.parse(p.$record).note,input.note);assert.ok(!q.includes(input.note));assert.equal(p.$session,session)}
 assert.equal(calls[0].p.$expected,"0");assert.equal(calls[1].p.$expected,"1");
});
test("stale version is rejected rather than silently overwriting",async()=>{
 const {adapter}=fake([[[{n:1}],[{n:0}]]]);
 await assert.rejects(adapter.save(session,input,{expectedVersion:4}),{code:"CONFLICT"});
});
test("summary uses authorized snapshot and distinguishes empty from zero",async()=>{
 const {adapter}=fake([[[{n:1}],[],[]],[[{n:1}],[{day_key:day,record_json:JSON.stringify(input),version:1n}],[]]]);
 const empty=await adapter.list(session,period);assert.equal(empty.summary.revenue,null);assert.equal(empty.summary.enteredDays,0);
 const full=await adapter.list(session,period);assert.equal(full.summary.revenue,300000);assert.equal(full.summary.operatingResult,null);assert.equal(full.entries[0].version,1);
});
test("bad stored date cannot be silently included",async()=>{
 const {adapter}=fake([[[{n:1}],[{day_key:"2026-12-09",record_json:JSON.stringify(input),version:1}],[]]]);
 await assert.rejects(adapter.list(session,period),{code:"UNAVAILABLE"});
});
test("schema is additive and separate from application queries",()=>{
 assert.equal(financeSchema.length,3);assert.ok(financeSchema.every(q=>q.startsWith("CREATE TABLE IF NOT EXISTS finance_")));assert.ok(financeSchema.every(q=>!/\b(DROP|ALTER|DELETE)\b/.test(q)));
});

test("monthly target is stored separately with owner-only version checks",async()=>{
 const {adapter,calls}=fake([[[{n:1}],[],[{target:850000n,version:2n}]],[[{n:1}],[{n:1}]],[[{n:1}],[{n:0}]],[[{n:0}],[{n:0}]]]);
 const saved=await adapter.list(session,period);
 assert.equal(saved.summary.plan,850000);assert.deepEqual(saved.plan,{target:850000,version:2});
 const values={month:"2026-12",target:900000,expectedVersion:2};
 assert.equal((await adapter.savePlan(session,values)).version,3);
 assert.match(calls[1].q,/\$owner=SELECT actor_id FROM \$actor WHERE actor_id IN/);
 assert.match(calls[1].q,/UPSERT INTO finance_plan_months/);
 assert.doesNotMatch(calls[1].q,/UPSERT INTO finance_days/);
 await assert.rejects(adapter.savePlan(session,values),{code:"CONFLICT"});
 await assert.rejects(adapter.savePlan(session,values),{code:"FORBIDDEN"});
 await assert.rejects(adapter.savePlan(session,{...values,target:0}),{code:"BAD_REQUEST"});
 await assert.rejects(adapter.savePlan(session,{...values,month:"2027-01"}),{code:"BAD_REQUEST"});
 assert.equal(calls.length,4);
});
