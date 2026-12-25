// Real browser smoke test on an ephemeral localhost server. No cloud, secrets,
// actual catalog, deployed cabinet, database, or publication operations.
import http from "node:http";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdir} from "node:fs/promises";
import {resolve,join} from "node:path";
import {catalogPagePath,routeDraftCabinet} from "./catalog-draft-page.mjs";
import {catalogSnapshot,catalogDraftPath} from "./catalog-draft-api.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const artifacts=resolve(process.env.FLOWERA_BROWSER_ARTIFACTS||"artifacts/catalog-draft-browser");
await mkdir(artifacts,{recursive:true});
const source={products:[
 {productId:1,name:"Белое солнце",description:"Тюльпаны и танацетум. Исходный текст.",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraPrice:2150,floweraCategory:"Монобукеты"},
 {productId:2,name:"Ёлочка",description:"Композиция с украшением",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraPrice:2200,floweraCategory:"Композиции"},
 {productId:3,name:"Большая праздничная композиция с длинным названием для проверки карточки на небольшом экране",description:"Тестовое описание",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraPrice:10500,floweraCategory:"Композиции"}
]};
const original=JSON.stringify(source),owner="a".repeat(64),founder="b".repeat(64);
let snapshot=catalogSnapshot(Buffer.from(original)),current={version:0,draft:null,updatedBy:null};
const check=session=>{if(session!==owner&&session!==founder)throw Object.assign(Error("FORBIDDEN"),{code:"FORBIDDEN"})};
const store={
 async get(session){check(session);return structuredClone(current)},
 async save(session,draft,{expectedVersion}){check(session);if(expectedVersion!==current.version)throw Object.assign(Error("CONFLICT"),{code:"CONFLICT"});current={version:current.version+1,draft,updatedBy:session===owner?"owner":"founder"};return structuredClone(current)}
};
let origin;
const server=http.createServer(async(req,res)=>{
 try{
  let body="";for await(const chunk of req){body+=chunk;if(body.length>70000){res.writeHead(413);res.end();return}}
  const session=req.headers.cookie?.split(";").map(v=>v.trim()).find(v=>v.startsWith("test_session="))?.slice("test_session=".length);
  const event={version:"2.0",rawPath:req.url,headers:req.headers,requestContext:{http:{method:req.method}},body};
  const response=await routeDraftCabinet({event,origin,session,createStore:()=>store,legacy:async()=>({statusCode:404,headers:{},body:"Not found"}),loadSnapshot:async()=>snapshot});
  res.writeHead(response.statusCode,response.headers);res.end(response.body);
 }catch{res.writeHead(500);res.end("Test server error")}
});
await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok)});
origin="http://127.0.0.1:"+server.address().port;
let browser;const errors=[],pages=[];
async function mobile(width,height,theme,session){
 const context=await browser.newContext({viewport:{width,height},colorScheme:theme,isMobile:true,hasTouch:true,deviceScaleFactor:1});
 // Restrict all browser requests to the synthetic local server.
 await context.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
 if(session)await context.addCookies([{name:"test_session",value:session,url:origin,httpOnly:true,sameSite:"Strict"}]);
 const page=await context.newPage();pages.push(page);
 page.setDefaultTimeout(10000);
 page.on("pageerror",error=>errors.push(String(error)));
 page.on("console",message=>{if(message.type()==="error"&&/Content Security Policy|Refused to/.test(message.text()))errors.push(message.text())});
 return page;
}
const shot=(page,name)=>page.screenshot({path:join(artifacts,name+".png"),fullPage:true,animations:"disabled"});
async function fits(page){
 const layout=await page.evaluate(()=>({viewport:innerWidth,screen:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
 assert.ok(layout.scroll<=layout.viewport+1,JSON.stringify(layout));
 const wrapped=await page.evaluate(()=>[...document.querySelectorAll(".fc-price,#fc-back,#fc-reload,.fl-nav a")].filter(e=>e.getClientRects().length).flatMap(e=>{
  const r=document.createRange();r.selectNodeContents(e);
  const lines=[...r.getClientRects()].filter(x=>x.width>0&&x.height>0);
  const box=e.getBoundingClientRect();
  return lines.length!==1||lines.some(x=>x.left<box.left-1||x.right>box.right+1)?[e.textContent]:[];
 }));
 assert.deepEqual(wrapped,[],"Price, action and navigation labels must stay on one line inside their controls");
}
const waitSaved=page=>page.getByText("Черновик сохранен. На витрине ничего не изменилось.",{exact:true}).waitFor();
try{
 browser=await chromium.launch({headless:true,...(process.env.FLOWERA_TEST_CHROME?{executablePath:process.env.FLOWERA_TEST_CHROME}:{})});
 const a=await mobile(360,800,"light",owner),b=await mobile(390,844,"dark",founder),narrow=await mobile(320,740,"light",owner),anon=await mobile(360,800,"light");
 const denied=await anon.goto(origin+catalogPagePath);assert.equal(denied.status(),401);
 const forbidden=await anon.context().request.get(origin+catalogDraftPath);assert.equal(forbidden.status(),401);
 for(const p of [a,b,narrow]){
  const response=await p.goto(origin+catalogPagePath);assert.equal(response.status(),200);
  assert.match(response.headers()["content-security-policy"],/script-src 'sha256-/);
  await p.getByRole("button",{name:/Белое солнце/}).waitFor();await fits(p);
 }
 await shot(a,"01-list-light-360");await shot(b,"02-list-dark-390");await shot(narrow,"03-list-light-320");
 await a.getByRole("searchbox").fill("ёлочка");assert.equal(await a.locator(".fc-item").count(),1);
 await a.getByRole("searchbox").fill("");await a.locator("#fc-filter").selectOption("Композиции");assert.equal(await a.locator(".fc-item").count(),2);await a.locator("#fc-filter").selectOption("");
 await narrow.getByRole("button",{name:/Большая праздничная/}).click();await fits(narrow);await shot(narrow,"04-long-name-320");
 await a.getByRole("button",{name:/Белое солнце/}).click();await fits(a);
 assert.equal(await a.locator("#fc-description").inputValue(),source.products[0].description);
 assert.ok(await a.locator("#fc-description").evaluate(e=>e.readOnly));
 assert.equal(await a.locator("#fc-override").isChecked(),false);
 await a.locator("#fc-price").fill("2300");await shot(a,"05-price-edit-light");
 await a.getByRole("button",{name:"Сохранить в общий черновик"}).click();await waitSaved(a);
 assert.equal(current.updatedBy,"owner");
 assert.deepEqual(current.draft.changes,[{id:"1",before:{price:2150},after:{price:2300}}]);
 await b.getByRole("button",{name:/Ёлочка/}).click();await b.locator("#fc-price").fill("2400");
 await b.getByRole("button",{name:"Сохранить в общий черновик"}).click();await b.getByText(/Данные изменились/).waitFor();
 assert.equal(current.version,1);assert.equal(await b.locator("#fc-price").inputValue(),"2400");
 assert.equal(await b.locator("#fc-save").isEnabled(),false);await fits(b);await shot(b,"06-conflict-dark");
 b.once("dialog",d=>d.accept());await b.getByRole("button",{name:"Обновить"}).click();
 await b.getByRole("button",{name:/Ёлочка/}).click();await b.locator("#fc-override").check();
 await b.locator("#fc-description").fill("Новый черновик Ани");await b.locator("#fc-hidden").check();await fits(b);await shot(b,"07-description-edit-dark");
 await b.getByRole("button",{name:"Сохранить в общий черновик"}).click();await waitSaved(b);
 assert.equal(current.updatedBy,"founder");assert.equal(current.draft.changes.length,2);
 assert.equal(current.draft.changes.find(c=>c.id==="2").after.descriptionOverride,"Новый черновик Ани");
 assert.equal(current.draft.changes.find(c=>c.id==="2").after.hidden,true);
 await a.getByRole("button",{name:"Обновить"}).click();await a.getByText(/Последнее сохранение: Аня/).waitFor();
 await a.locator("#fc-changed").check();assert.equal(await a.locator(".fc-item").count(),2);
 snapshot=catalogSnapshot(Buffer.from(JSON.stringify({...source,irrelevant:"changed"})));
 await b.getByRole("button",{name:"Обновить"}).click();
 await b.getByRole("button",{name:"Перенести черновик на актуальный каталог"}).waitFor();
 b.once("dialog",d=>d.accept());await b.getByRole("button",{name:"Перенести черновик на актуальный каталог"}).click();await waitSaved(b);
 assert.equal(current.draft.baseCatalogSha,snapshot.baseCatalogSha);
 const changed=structuredClone(source);changed.products[0].floweraPrice=2500;snapshot=catalogSnapshot(Buffer.from(JSON.stringify(changed)));
 await b.getByRole("button",{name:"Обновить"}).click();await b.getByText(/Каталог изменился в затронутых товарах/).waitFor();
 assert.equal(await b.locator("#fc-rebase").isVisible(),false);await b.getByRole("button",{name:/Белое солнце/}).click();
 assert.equal(await b.locator("#fc-save").isEnabled(),false);assert.equal(await b.locator("#fc-price").isEnabled(),false);
 assert.equal(JSON.stringify(source),original);assert.deepEqual(errors,[]);
 console.log("PASS real mobile Chromium: 320/360/390px, light/dark, no horizontal overflow, owner access, search and filter, unchanged source description, shared draft, stale conflict, safe rebase, CSP.");
}catch(error){
 console.error(error);
 for(const [i,page] of pages.entries())try{await shot(page,"failure-"+i)}catch{}
 throw error;
}finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
