import test from "node:test";
import assert from "node:assert/strict";
import {rublesToKopecks,validDay,cityDay,normalizeDaily,dayMetrics,periodMetrics,prepareDailyWrite,readFinancialSummary} from "./finance-core.mjs";
const today="2026-12-10",owner={id:"owner",role:"owner",active:true},manager={id:"manager",role:"manager",active:true};
const example={date:today,cashSales:150000,cardSales:400000,transferSales:100000,marketplaceSales:250000,salesRefunds:50000,cashReceived:650000,moneyPaid:520000,flowerPurchases:300000,inventoryCostSold:340000,writeOffCost:65000,operatingCosts:80000,salesComplete:true,cashComplete:true,costsComplete:true};
test("parse money exactly in kopecks",()=>{
 assert.equal(rublesToKopecks("12,34"),1234);assert.equal(rublesToKopecks("7000"),700000);
 for(const x of ["","-1","1e3","1.234","1 000","NaN",1])assert.throws(()=>rublesToKopecks(x));
});
test("dates use Ulyanovsk and reject nonexistent or future dates",()=>{
 assert.equal(cityDay(new Date("2026-12-09T21:00:00Z")),today);
 assert.equal(validDay("2026-02-30"),false);
 assert.throws(()=>normalizeDaily({date:"2026-12-11"},today));
});
test("daily report distinguishes revenue, cash and operating result",()=>{
 const m=dayMetrics(normalizeDaily(example,today));
 assert.equal(m.revenue,850000);assert.equal(m.cashNet,130000);assert.equal(m.operatingResult,365000);assert.equal(m.planPercent,121);
 // Purchases are not subtracted again, marketplace payouts not counted again as revenue.
 assert.equal(dayMetrics(normalizeDaily({...example,flowerPurchases:999999,cashReceived:900000},today)).operatingResult,365000);
});
test("incomplete is unknown not zero, explicit zeros are allowed",()=>{
 const row=normalizeDaily({date:today,cashSales:200000},today);
 assert.equal(dayMetrics(row).revenue,null);assert.equal(dayMetrics(row).recordedRevenue,200000);
 assert.equal(dayMetrics(row).operatingResult,null);
 assert.throws(()=>normalizeDaily({date:today,salesComplete:true},today));
 assert.equal(dayMetrics(normalizeDaily({...example,cashSales:0,cardSales:0,transferSales:0,marketplaceSales:0,salesRefunds:0},today)).revenue,0);
});
test("period marks gaps and prevents duplicates",()=>{
 const row=normalizeDaily(example,today);
 const m=periodMetrics([row],{from:"2026-12-09",to:today,today});
 assert.equal(m.enteredDays,1);assert.equal(m.revenue,null);assert.equal(m.recordedRevenue,850000);assert.equal(m.operatingResult,null);
 assert.throws(()=>periodMetrics([row,row],{from:today,to:today,today}));
 const full=periodMetrics([row],{from:today,to:today,today});
 assert.equal(full.operatingResult,365000);assert.equal(full.plan,700000);
});
test("only active owner and manager can write or see business finances",()=>{
 for(const actor of [owner,manager]){
  assert.equal(prepareDailyWrite(actor,example,{expectedVersion:0,today}).actorId,actor.id);
  assert.equal(readFinancialSummary(actor,[example],{from:today,to:today,today}).revenue,850000);
 }
 for(const actor of [null,{id:"f",role:"florist",active:true},{...manager,active:false}]){
  assert.throws(()=>prepareDailyWrite(actor,example,{expectedVersion:0,today}),{code:"FORBIDDEN"});
  assert.throws(()=>readFinancialSummary(actor,[],{from:today,to:today,today}),{code:"FORBIDDEN"});
 }
});
test("invalid inputs and stale version metadata rejected before persistence",()=>{
 for(const patch of [{cardSales:-1},{cardSales:1.1},{cashReceived:Infinity},{role:"owner"},{note:"a".repeat(501)}])assert.throws(()=>normalizeDaily({...example,...patch},today));
 assert.throws(()=>prepareDailyWrite(owner,example,{expectedVersion:-1,today}));
});
