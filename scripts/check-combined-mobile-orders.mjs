// Run only against the extracted reviewed combined package, after the
// disposable order compatibility fixture. Never use a live API or data.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createCloudOrders} from "./cloud-orders.mjs";
import {createOrderQuery,createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {digestOrder} from "./order-service.mjs";
assert.equal(process.env.FLOWERA_ISOLATED_BROWSER_TEST,"1");
for(const name of ["YDB_ENDPOINT","YDB_CONNECTION_STRING","YDB_DATABASE","YDB_TOKEN","YC_TOKEN","YDB_IAM_TOKEN"])assert.ok(!process.env[name]);
const require=createRequire(import.meta.url);
const {chromium}=require("playwright-core");
const sdk=require("ydb-sdk");
const driver=new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
const run=createOrderQuery(driver,sdk);
const store=createYdbOrders(run,{madeToOrder:true});
const staff=createYdbStaff({run,attempt:async()=>true});
const shop="https://shop.example.invalid", cabinet="https://cabinet.example.invalid";
const ready="9000000000000000002";
const fixture={syncedAt:"2026-12-27T00:00:00Z",hiddenProductIds:[],products:[
 {productId:ready,name:"Синтетический букет",description:"Тестовый товар",floweraPrice:1500,
  floweraCategory:"Монобукеты",isActive:true,isArchived:false,reviewStatus:"price_approved",images:["https://example.invalid/image.png"]}
]};
let server=structuredClone(fixture), sent=[], token, closed=false, lose=false;
const attempts=[], errors=[];
const api=createCloudOrders({store,staff,loadCatalog:async()=>server,storefrontOrigin:shop,cabinetOrigin:cabinet,
 tokenOf:event=>event.cookies[0],rateSecret:"fixture-only",notifications:{owners:[1,2],forFlorist:async()=>false,send:async(id,text)=>sent.push({id,text})}});
const shipped=readFileSync(process.argv[2],"utf8");
const flag="const DIRECT_ORDER_ENABLED=false;";
assert.equal(shipped.split(flag).length,2,"Shipped public intake must stay closed");
const fixtureHtml=shipped.replace(flag,"const DIRECT_ORDER_ENABLED=true;")
 .replace(/const DIRECT_ORDER_ENDPOINT="[^"]+";/,'const DIRECT_ORDER_ENDPOINT="'+cabinet+'/api/orders";');
assert.ok(fixtureHtml.includes(cabinet+"/api/orders"));
const owner="x".repeat(43),founder="y".repeat(43);
let browser;
try{
 assert.ok(await driver.ready(30000));
 // Only synthetic fixtures in the temporary database.
 await run("DELETE FROM flowera_order_duty WHERE slot='current'u;");
 await run("UPSERT INTO flowera_order_stock (product_id,available) VALUES ('"+ready+"'u,3ul);");
 await run("UPSERT INTO staff_accounts (employee_id,name,active,role,password_version) VALUES ('owner'u,'Fixture owner'u,true,'owner'u,1ul),('founder'u,'Fixture founder'u,true,'owner'u,1ul);");
 for(const [id,t] of [["owner",owner],["founder",founder]]){
  await run("DECLARE $id AS Utf8; DECLARE $hash AS Utf8; UPSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version) VALUES ($hash,$id,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul);",{id,hash:digestOrder(t)});
 }
 const count=async()=>Number((await run("SELECT COUNT(*) AS n FROM flowera_orders;"))[0].n);
 const stock=async()=>Number((await run("DECLARE $id AS Utf8; SELECT available FROM flowera_order_stock WHERE product_id=$id;",{id:ready}))[0].available);
 const initial=await count();
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--disable-background-networking"]});
 const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:"block"});
 const page=await context.newPage();page.setDefaultTimeout(10000);
 page.on("pageerror",e=>errors.push(e.message));
 await context.route("**/*",async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===shop&&url.pathname==="/")return route.fulfill({contentType:"text/html",body:closed?shipped:fixtureHtml});
  if(url.origin===shop&&url.pathname==="/data/flowera-catalog-draft.json")return route.fulfill({json:fixture});
  if(url.origin!==cabinet||!["/api/orders","/cabinet/orders"].includes(url.pathname))return route.abort();
  const event={version:"2.0",rawPath:url.pathname,headers:await req.allHeaders(),queryStringParameters:Object.fromEntries(url.searchParams),
    cookies:token?[token]:[],requestContext:{http:{method:req.method(),sourceIp:"192.0.2.201"}},body:req.postData()};
  const result=await api.route(event);
  if(url.pathname==="/api/orders"&&req.method()==="POST"){
   attempts.push({key:JSON.parse(req.postData()).key,status:result.statusCode});
   if(lose){lose=false;return route.abort("connectionreset")}
  }
  if(result.statusCode===303&&result.headers.Location==="/cabinet/orders"){
    const next=await api.route({...event,rawPath:result.headers.Location,queryStringParameters:{},requestContext:{http:{method:"GET"}},body:null});
    return route.fulfill({status:next.statusCode,headers:next.headers,body:next.body});
  }
  return route.fulfill({status:result.statusCode,headers:result.headers,body:result.body});
 });
 const submit='#orderform button[type="submit"]';
 const checkout=async(method)=>{
  token=undefined;
  await page.goto(shop+"/");
  await page.waitForFunction(()=>catalogState==="ready");
  await page.evaluate(id=>quickCheckout(id),ready);
  await page.fill("#customer","Fixture buyer");
  await page.fill("#phone","+70000000000");
  await page.locator(method==="pickup"?'label:has(#methodpickup)':'label:has(#methoddelivery)').click();
 };
 const receipt=async()=>{
  await page.waitForSelector("#receiptnumber:visible");
  const text=await page.innerText("#receiptnumber");
  assert.match(text,/FL-[A-F0-9-]+/);return text.match(/FL-[A-F0-9-]+/)[0];
 };
 const orders=cabinet+"/cabinet/orders";
 const card=n=>page.locator("article").filter({hasText:n});
 const advance=async(n,to)=>{await Promise.all([page.waitForNavigation(),card(n).locator('button[value="'+to+'"]').click()])};
 await checkout("pickup");await page.click(submit);const pickup=await receipt();
 assert.equal(await count(),initial+1);assert.equal(await stock(),2);
 assert.deepEqual(sent.filter(s=>s.text.includes(pickup)).map(s=>s.id).sort(),[1,2]);
 assert.ok(!JSON.stringify(sent).includes("70000000000"));
 token=owner;await page.goto(orders);await card(pickup).waitFor();assert.match(await card(pickup).innerText(),/70000000000/);
 for(const width of [320,360,390,430]){
  await page.setViewportSize({width,height:800});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await advance(pickup,"confirmed");
 token=founder;await page.goto(orders);await card(pickup).waitFor();await advance(pickup,"ready");await advance(pickup,"delivered");
 assert.equal(await card(pickup).count(),0);
 await page.getByRole("link",{name:"История",exact:true}).click();assert.match(await card(pickup).innerText(),/Выдан/);
 assert.equal(await stock(),2);
 console.log("PASS pickup from mobile browser; both owner sessions, history, two synthetic recipients and stock.");
 await checkout("delivery");await page.locator('label:has(#recipientself)').click();
 await page.fill("#address","Fixture street 1");lose=true;await page.click(submit);
 await page.waitForFunction(()=>!directOrderBusy);assert.match(await page.innerText("#directorderstatus"),/не получили подтверждение|Не удалось/);
 assert.equal(await count(),initial+2);assert.equal(await stock(),1);
 await page.click(submit);const delivery=await receipt();
 assert.equal(attempts.at(-1).key,attempts.at(-2).key);
 assert.equal(await count(),initial+2);assert.equal(await stock(),1);
 assert.deepEqual(sent.filter(s=>s.text.includes(delivery)).map(s=>s.id).sort(),[1,2]);
 assert.ok(sent.every(s=>!s.text.includes("70000000000")&&!s.text.includes("Fixture street")));
 assert.ok(await page.evaluate(()=>!JSON.stringify(sessionStorage).includes("70000000000")&&!JSON.stringify(sessionStorage).includes("Fixture street")));
 token=founder;await page.goto(orders);await card(delivery).waitFor();await advance(delivery,"cancelled");assert.equal(await stock(),2);
 console.log("PASS delivery after lost response: same key, one order, no duplicate notifications, cancel restores reservation.");
 await checkout("pickup");server.products[0].floweraPrice=1600;await page.click(submit);
 await page.waitForFunction(()=>!directOrderBusy);assert.match(await page.innerText("#directorderstatus"),/Наличие или цена изменились/);
 assert.equal(attempts.at(-1).status,409);assert.equal(await count(),initial+2);assert.equal(await stock(),2);
 server.products[0].floweraPrice=1500;server.products[0].isActive=false;await page.click(submit);
 await page.waitForFunction(()=>!directOrderBusy);assert.match(await page.innerText("#directorderstatus"),/Наличие или цена изменились/);
 assert.equal(attempts.at(-1).status,409);assert.equal(await count(),initial+2);assert.equal(await stock(),2);
 console.log("PASS stale price and unavailable item rejected without order or reserve change.");
 const posted=attempts.length;closed=true;
 await page.addInitScript(()=>{
  window.shared=[];
  window.WebApp={initData:"synthetic",shareMaxContent:async({text})=>{window.shared.push(text);return {status:"cancelled"}}};
 });
 await checkout("pickup");await page.click(submit);await page.waitForSelector("#shareordermax:visible");
 assert.equal(await page.evaluate(()=>window.shared.length),0);
 assert.equal(await page.locator("#orderreceipt:visible").count(),0);
 await page.click("#shareordermax");assert.match(await page.innerText("#maxorderstatus"),/Отправка отменена/);
 assert.ok(await page.evaluate(()=>window.shared.length===1&&window.shared[0].includes("70000000000")));
 assert.equal(attempts.length,posted);assert.equal(await count(),initial+2);
 assert.deepEqual(errors,[]);
 console.log("PASS shipped closed mode: manual MAX cancellation; no direct request, no real send.");
}finally{await browser?.close();await driver.destroy()}
