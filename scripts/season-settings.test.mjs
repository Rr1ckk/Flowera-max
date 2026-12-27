import assert from "node:assert/strict";
import test from "node:test";
import {prepareSeason,seasonSnapshot} from "./season-settings-core.mjs";
import {holidayPriority} from "../assets/seasonal/holiday-policy.mjs";
const theme={mode:"auto",from:"2026-12-05",through:"2027-01-14"};
const settings={...theme,excludedProductIds:["1","2"],preferredProductIds:["3"],future:{keep:true}};
const now=new Date("2026-12-27T01:00:00Z");
const product=id=>({productId:id,name:"Новогодний букет "+id,isActive:true,isArchived:false,reviewStatus:"price_approved",floweraPrice:1000,floweraCategory:"Композиции",images:["https://example.invalid/a.jpg"]});
const items=[1,2,3,4].map(product);
test("legacy theme-only save preserves approved exclusions, priority and future settings",()=>{
 const r=prepareSeason(settings,{before:theme,after:{...theme,through:"2027-01-15"}});
 assert.deepEqual(r.after,{...settings,through:"2027-01-15"});
 assert.deepEqual(holidayPriority(items,new Set(),r.after,now),["3","4"]);
 assert.deepEqual(settings.excludedProductIds,["1","2"]);
});
test("no-op legacy payload retains all fields and does not write",()=>{
 const r=prepareSeason(settings,{before:theme,after:theme});assert.equal(r.changed,false);assert.deepEqual(r.after,settings);
});
test("explicit selection payload is versioned, preserves other fields and keeps regular catalog unchanged",()=>{
 const before=seasonSnapshot(settings),after={...before,excludedProductIds:["1"],preferredProductIds:["4","3"]};
 const r=prepareSeason(settings,{before,after});
 assert.equal(r.changed,true);assert.deepEqual(r.after.future,{keep:true});
 assert.deepEqual(holidayPriority(items,new Set(),r.after,now),["4","3","2"]);
 assert.deepEqual(items,[1,2,3,4].map(product));
 assert.throws(()=>prepareSeason({...settings,excludedProductIds:["1"]},{before,after}),/уже изменились/);
});
test("invalid, duplicate, overlapping, partial or stale settings fail closed",()=>{
 const before=seasonSnapshot(settings);
 for(const after of [{...before,preferredProductIds:["1"]},{...before,excludedProductIds:["1","1"]},
  {...before,excludedProductIds:["<script>"]},{...before,preferredProductIds:undefined},
  {...theme,excludedProductIds:[]},{...before,extra:true},{...before,through:"2026-02-30"}]){
  assert.throws(()=>prepareSeason(settings,{before,after}));
 }
 assert.throws(()=>prepareSeason(settings,{before:{...theme,mode:"off"},after:theme}),/уже изменились/);
});
test("old config without selection arrays stays compatible",()=>{
 const r=prepareSeason(theme,{before:theme,after:{...theme,mode:"off"}});
 assert.deepEqual(r.after,{...theme,mode:"off"});assert.deepEqual(seasonSnapshot(theme).preferredProductIds,[]);
});
