import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
const root=fileURLToPath(new URL(".",import.meta.url));
const fixture=()=>({products:[{productId:101,name:"Тест & букет",description:"Тест <описание>",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Монобукеты",floweraPrice:2000,flowwowPrice:"2800",images:["https://example.invalid/a.jpg"]},{productId:102,name:"Второй букет",description:"",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Авторские букеты",floweraPrice:3000,images:["https://example.invalid/b.jpg"]}]});
const settings={mode:"auto",from:"2026-12-05",through:"2027-01-14"};
async function sandbox(run){
 const dir=await mkdtemp(join(tmpdir(),"flowera-test-"));
 try{await mkdir(join(dir,"data"));await mkdir(join(dir,"assets","seasonal"),{recursive:true});await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(fixture()));await writeFile(join(dir,"assets","seasonal","settings.json"),JSON.stringify(settings));await run(dir)}
 finally{await rm(dir,{recursive:true,force:true})}
}
function cli(dir,file,env={},ok=true){const result=spawnSync(process.execPath,[join(root,file)],{cwd:dir,env:{...process.env,...env},encoding:"utf8",timeout:10000});assert.equal(result.error,undefined);if(ok)assert.equal(result.status,0,result.stderr);else assert.notEqual(result.status,0);return result.stdout}
const readCatalog=dir=>readFile(join(dir,"data","flowera-catalog-draft.json"),"utf8");
const readSeason=dir=>readFile(join(dir,"assets","seasonal","settings.json"),"utf8");
const patch=[{id:"101",oldPrice:2000,oldCategory:"Монобукеты",oldHidden:false,price:2300,category:"Композиции",hidden:false},{id:"102",oldPrice:3000,oldCategory:"Авторские букеты",oldHidden:false,price:3000,category:"Авторские букеты",hidden:true}];
const edit=(dir,mode,changes=patch,ok=true)=>cli(dir,"edit-flowera-batch.mjs",{FLOWERA_EDIT_BATCH:JSON.stringify(changes),FLOWERA_EDIT_MODE:mode},ok);
const season=(dir,mode,p,ok=true)=>cli(dir,"edit-flowera-season.mjs",{FLOWERA_SEASON_PATCH:JSON.stringify(p),FLOWERA_EDIT_MODE:mode},ok);
test("real CLI preview leaves catalog byte-identical",()=>sandbox(async dir=>{const before=await readCatalog(dir);assert.match(edit(dir,"preview"),/Changed products: 2/);assert.equal(await readCatalog(dir),before)}));
test("real CLI saves price, category and hidden status; both feeds agree",()=>sandbox(async dir=>{edit(dir,"save");const result=JSON.parse(await readCatalog(dir));assert.equal(result.products[0].floweraPrice,2300);assert.equal(result.products[0].floweraCategory,"Композиции");assert.equal(result.products[0].flowwowPrice,"2800");assert.deepEqual(result.hiddenProductIds,["102"]);for(const f of ["yandex","vk"]){cli(dir,"generate-"+f+"-yml.mjs");const xml=await readFile(join(dir,f+".yml"),"utf8");assert.match(xml,/<offer id="101"/);assert.doesNotMatch(xml,/<offer id="102"/);assert.match(xml,/<price>2300<\/price>/);assert.match(xml,/<categoryId>4<\/categoryId>/);assert.match(xml,/Тест &amp; букет/);assert.match(xml,/Тест &lt;описание&gt;/)}}));
test("stale second item aborts entire batch and leaves original file intact",()=>sandbox(async dir=>{const before=await readCatalog(dir);edit(dir,"save",[patch[0],{...patch[1],oldPrice:1}],false);assert.equal(await readCatalog(dir),before)}));
test("same package cannot overwrite already updated catalog",()=>sandbox(async dir=>{edit(dir,"save");const before=await readCatalog(dir);edit(dir,"save",patch,false);assert.equal(await readCatalog(dir),before)}));
test("season preview and save are separate and do not touch catalog",()=>sandbox(async dir=>{const before=await readSeason(dir),catalog=await readCatalog(dir);const p={before:settings,after:{...settings,mode:"off"}};season(dir,"preview",p);assert.equal(await readSeason(dir),before);season(dir,"save",p);assert.equal(JSON.parse(await readSeason(dir)).mode,"off");assert.equal(await readCatalog(dir),catalog)}));
test("season rejects stale and invalid dates without writing",()=>sandbox(async dir=>{const before=await readSeason(dir);season(dir,"save",{before:{...settings,mode:"off"},after:settings},false);season(dir,"save",{before:settings,after:{...settings,from:"2026-02-30"}},false);assert.equal(await readSeason(dir),before)}));

test("seasonal exports prioritize approved winter products without changing categories or prices",()=>sandbox(async dir=>{
 const data=fixture();const base=data.products[0];data.products.push({...base,productId:78130362,name:"Амариллис"},{...base,productId:78126530,name:"Нобилис"},{...base,productId:78030466,name:"Зимнее утро",reviewStatus:"needs_review"});
 await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(data));
 for(const mode of ["newyear","off"]){
  await writeFile(join(dir,"assets","seasonal","settings.json"),JSON.stringify({...settings,mode}));
  for(const f of ["yandex","vk"]){cli(dir,"generate-"+f+"-yml.mjs");const xml=await readFile(join(dir,f+".yml"),"utf8");const ids=Array.from(xml.matchAll(/<offer id="(\d+)"/g),m=>m[1]);assert.deepEqual(ids,mode==="newyear"?["78126530","78130362","101","102"]:["101","102","78130362","78126530"]);assert.match(xml,/<price>2000<\/price>/);if(f==="yandex")assert.match(xml,/\?bouquet=78126530<\/url>/);}
 }
}));
