import test from "node:test";
import assert from "node:assert/strict";
import { holidayItems, holidayPriority } from "../assets/seasonal/holiday-policy.mjs";
import { readFileSync } from "node:fs";
const settings=JSON.parse(readFileSync(new URL("../assets/seasonal/settings.json",import.meta.url),"utf8"));
const item=(productId,name,more={})=>({productId,name,description:"",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Композиции",floweraPrice:1190,images:["https://example.invalid/photo.jpg"],...more});
const mini=item(78281082,"Мини ёлочка");
const other=item(78106704,"Живая ёлочка",{floweraPrice:2200});
const winterA=item(78280993,"Зимний рассвет",{floweraCategory:"Авторские букеты"});
const winterB=item(78200185,"Яркая зима",{floweraCategory:"Авторские букеты"});
const fresh=item(99999999,"Новогодняя композиция");
const regular=item(99999998,"Розовый букет");
const ids=items=>items.map(p=>String(p.productId));
const now=new Date("2026-12-26T10:00:00Z");
test("owner priority and exclusions without dropping new seasonal items",()=>assert.deepEqual(ids(holidayItems([other,winterA,winterB,regular,fresh,mini],new Set(),settings)),["78281082","78106704","99999999"]));
test("exclusion wins over preferred id",()=>assert.deepEqual(ids(holidayItems([other,mini],new Set(),{...settings,excludedProductIds:["78281082"]})),["78106704"]));
test("hidden, inactive, archived, pending, missing price or photo never reappear",()=>{
  for(const more of [{isActive:false},{isArchived:true},{reviewStatus:"pending"},{floweraPrice:0},{images:[]}]){
    assert.deepEqual(ids(holidayItems([other,{...mini,...more}],new Set(),settings)),["78106704"]);
  }
  assert.deepEqual(ids(holidayItems([other,mini],new Set(["78281082"]),settings)),["78106704"]);
});
test("priority cannot force ordinary bouquet into holiday results",()=>assert.deepEqual(ids(holidayItems([regular,other],new Set(),{...settings,preferredProductIds:[String(regular.productId)]})),["78106704"]));
test("no duplicate or mutation",()=>{const fixture=Object.freeze([Object.freeze(other),Object.freeze(mini),mini]);assert.deepEqual(ids(holidayItems(fixture,new Set(),settings)),["78281082","78106704"]);assert.equal(fixture[0].floweraPrice,2200)});
test("off and out of season have no priority",()=>{assert.deepEqual(holidayPriority([mini],new Set(),settings,now,"off"),[]);assert.deepEqual(holidayPriority([mini],new Set(),settings,new Date("2027-02-01T00:00:00Z")),[])});
test("feed and storefront priority equals shelf selection",()=>assert.deepEqual(holidayPriority([other,winterA,winterB,mini,fresh],new Set(),settings,now),ids(holidayItems([other,winterA,winterB,mini,fresh],new Set(),settings))));
