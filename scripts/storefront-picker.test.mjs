import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
test("storefront inline script parses",()=>{new vm.Script(script)});
const slice=(a,b)=>{const start=script.indexOf(a),end=script.indexOf(b,start);assert.ok(start>=0&&end>start);return script.slice(start,end)};
const ranking=vm.runInNewContext(slice("const normalizeSearch=","function filterCatalog(")+slice("const pickerHints=","let pickerSelection=")+"\nrankPicker");
const data=[{id:"1",name:"Милой маме",price:2450,description:"Нежный букет"},{id:"2",name:"15 поцелуев",price:4650,description:"Красные розы"},{id:"3",name:"Летнее утро",price:1900,description:"Яркие цветы"},{id:"4",name:"Неизвестный",price:NaN}];
const ids=a=>Array.from(a,x=>x.p.id);
test("strict budget, contextual ranking, honest empty result",()=>{
 assert.deepEqual(ids(ranking(data,3500,"mother","any")),["1","3"]);
 assert.deepEqual(ids(ranking(data,5000,"love","date")),["2","1","3"]);
 assert.deepEqual(ids(ranking(data,2000,"mother","birthday")),["3"]);
 assert.deepEqual(ids(ranking(data,10000,"any","any")),["1","2","3"]);
 assert.deepEqual(ids(ranking(data,100,"any","any")),[]);
 assert.deepEqual(ids(ranking([],3500,"any","any")),[]);
});
test("quick checkout preserves existing cart, does not duplicate selected item, respects cancellation",()=>{
 const state={catalogState:"ready",products:data,cart:{"3":2},added:[],screens:[],window:{confirm:()=>false}};
 state.cartEntries=()=>Object.keys(state.cart).map(id=>({id}));
 state.add=id=>{state.added.push(id);state.cart[id]=1};
 state.showSection=id=>state.screens.push(id);
 vm.runInNewContext(slice("function quickCheckout(","let catalogRequestRunning=")+"\nthis.quick=quickCheckout;",state);
 state.quick("1");assert.deepEqual(state.added,[]);assert.deepEqual(state.screens,[]);
 state.window.confirm=()=>true;state.quick("1");state.quick("1");
 assert.deepEqual(state.added,["1"]);assert.deepEqual(state.cart,{"3":2,"1":1});assert.deepEqual(state.screens,["checkout","checkout"]);
 state.catalogState="error";state.quick("2");assert.deepEqual(state.added,["1"]);
});
test("picker uses current approved catalog, existing favorites and accessible controls",()=>{
 for(const id of ["bouquetpicker","pickerform","pickerbudget","pickerwho","pickeroccasion","pickerstatus","pickerresults","pickerall"])assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
 assert.match(script,/choices\.map\(x=>productCard\(x\.p\)\)/);
 assert.match(script,/p\.reviewStatus!=="price_approved"/);
 assert.match(script,/renderFavorites\(\);renderPicker\(\);syncDetailFavorite\(\)/);
 assert.match(script,/catalogState="ready";[\s\S]*renderPicker\(\);renderHomeShelves/);
});
