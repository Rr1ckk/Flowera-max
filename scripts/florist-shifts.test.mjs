import test from "node:test";
import assert from "node:assert/strict";
import {createShiftService,onDutyFloristIds} from "./florist-shifts.mjs";
const a={id:"a",role:"florist",active:true},b={id:"b",role:"florist",active:true},m={id:"m",role:"manager",active:true},o={id:"o",role:"owner",active:true};
function fixture(){
 const accounts=new Map([a,b,m,o].map(x=>[x.id,{...x}]));
 const shifts=new Map(),tasks=new Map([["t",{id:"t",title:"Тест",composition:"Розы",quantity:1,assignedFloristId:null,status:"open",version:0,customerPhone:"PRIVATE",profit:100}]]),audit=[];
 let tail=Promise.resolve(),id=0;
 // Synthetic serial queue, NOT a deployable adapter.
 const tx={floristAccounts:()=>[...accounts.values()].filter(a=>a.role==="florist"),account:id=>accounts.get(id),activeShift:id=>[...shifts.values()].find(s=>s.employeeId===id&&s.endedAt===null),insertShift:s=>shifts.set(s.id,s),closeShift:s=>shifts.set(s.id,s),unfinishedCount:id=>[...tasks.values()].filter(t=>t.assignedFloristId===id&&["assigned","assembling"].includes(t.status)).length,openTasks:()=>[...tasks.values()],task:id=>tasks.get(id),updateTask:t=>tasks.set(t.id,t),audit:e=>audit.push(e)};
 const store={transaction(fn){const result=tail.then(()=>fn(tx));tail=result.catch(()=>{});return result}};
 return {accounts,shifts,tasks,audit,svc:createShiftService({store,clock:()=>new Date("2026-12-07T05:00:00Z"),makeId:()=>String(++id)})};
}
test("login is not a shift; florist starts own shift; opening twice is idempotent",async()=>{
 const {svc,audit}=fixture();
 assert.deepEqual(await svc.listOpenTasks(a),[]);
 await assert.rejects(svc.setShift(a,b.id,{action:"open"}),{code:"FORBIDDEN"});
 const x=await svc.setShift(a,a.id,{action:"open"});
 assert.equal(x.changed,true);assert.equal((await svc.setShift(a,a.id,{action:"open"})).changed,false);
 assert.equal(audit.length,1);
 const rows=await svc.listOpenTasks(a);assert.equal(rows.length,1);assert.equal("customerPhone" in rows[0],false);assert.equal("profit" in rows[0],false);
});
test("owner and manager can open and close shifts; stale close fails",async()=>{
 const {svc}=fixture();
 const {shift}=await svc.setShift(m,a.id,{action:"open"});
 await assert.rejects(svc.setShift(o,a.id,{action:"close",shiftId:"stale"}),{code:"CONFLICT"});
 assert.equal((await svc.setShift(o,a.id,{action:"close",shiftId:shift.id})).changed,true);
 assert.deepEqual(await svc.listOpenTasks(a),[]);
});
test("only one on-duty florist wins concurrent claims; no private order details exposed",async()=>{
 const {svc,tasks}=fixture();
 await assert.rejects(svc.claim(a,"t",{version:0}),{code:"FORBIDDEN"});
 await svc.setShift(a,a.id,{action:"open"});await svc.setShift(b,b.id,{action:"open"});
 const results=await Promise.allSettled([svc.claim(a,"t",{version:0}),svc.claim(b,"t",{version:0})]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 const task=results.find(x=>x.status==="fulfilled").value;
 assert.equal(task.assignedFloristId,tasks.get("t").assignedFloristId);
 assert.equal("customerPhone" in task,false);assert.equal("profit" in task,false);assert.equal(task.status,"assigned");
});
test("closing warns about unfinished work; explicit confirmation preserves assignment",async()=>{
 const {svc,tasks}=fixture();
 const {shift}=await svc.setShift(a,a.id,{action:"open"});await svc.claim(a,"t",{version:0});
 const warn=await svc.setShift(a,a.id,{action:"close",shiftId:shift.id});
 assert.equal(warn.warning,"UNFINISHED_TASKS");assert.equal(warn.unfinished,1);assert.equal(warn.changed,false);
 assert.equal((await svc.setShift(a,a.id,{action:"close",shiftId:shift.id,confirmUnfinished:true})).changed,true);
 assert.equal(tasks.get("t").assignedFloristId,a.id);
});
test("blocked accounts cannot claim; manager can close blocked florist shift",async()=>{
 const {svc,accounts,shifts}=fixture();const {shift}=await svc.setShift(a,a.id,{action:"open"});
 accounts.get(a.id).active=false;
 await assert.rejects(svc.claim(a,"t",{version:0}),{code:"FORBIDDEN"});
 assert.deepEqual(onDutyFloristIds([...accounts.values()],[...shifts.values()]),[]);
 assert.equal((await svc.setShift(m,a.id,{action:"close",shiftId:shift.id})).changed,true);
});
test("notification candidates include only active on-duty florists, unique IDs",()=>{
 const s=id=>({id:"s"+id,employeeId:id,endedAt:null});
 assert.deepEqual(onDutyFloristIds([a,b,m,{...a}], [s("a"),s("m"),{...s("b"),endedAt:"done"}]),["a"]);
 assert.deepEqual(onDutyFloristIds([a,b],[s("a"),s("b")]),["a","b"]);
});

test("shift overview is scoped to self for florist, all florists for managers",async()=>{
 const {svc}=fixture();await svc.setShift(a,a.id,{action:"open"});
 const own=await svc.overview(a),all=await svc.overview(m);
 assert.equal(own.length,1);assert.equal(own[0].employeeId,"a");assert.equal(all.length,2);
 assert.ok(own[0].shift);assert.equal(all.find(e=>e.employeeId==="b").shift,null);
 assert.equal("passwordHash" in all[0],false);
});
