import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {pilot, origin, catalog} from "./guest-pickup-local.mjs";

const {chromium}=createRequire(import.meta.url)("playwright-core");
const shipped=readFileSync(new URL("../index.html",import.meta.url),"utf8");
assert.equal(shipped.split("const DIRECT_ORDER_ENABLED=false;").length,2);
const html=shipped.replace("const DIRECT_ORDER_ENABLED=false;","const DIRECT_ORDER_ENABLED=true;")
  .replace(/const DIRECT_ORDER_ENDPOINT="[^"]+";/,'const DIRECT_ORDER_ENDPOINT="/api/orders";');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium"});
let now=Date.now();
const run=pilot(()=>now);
const inbox=origin+"/cabinet/orders";
let body;
try {
  async function open(owner=false){
    const context=await browser.newContext({viewport:{width:375,height:812},isMobile:true,hasTouch:true,serviceWorkers:"block"});
    await context.route("**/*",async route=>{
      const r=route.request(), url=new URL(r.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==="/" && !owner)return route.fulfill({contentType:"text/html",body:html});
      if(url.pathname==="/data/flowera-catalog-draft.json")return route.fulfill({json:catalog});
      if(r.method()==="POST")body=r.postData();
      const response=await (owner?run.owner:run.guest)(url.pathname,r.method(),r.headers(),r.postData());
      return route.fulfill({status:response.statusCode,headers:response.headers,body:response.body});
    });
    const page=await context.newPage();
    page.setDefaultTimeout(4500);
    return page;
  }
  const guest=await open(), owner=await open(true);
  assert.equal((await guest.goto(inbox)).status(),403);
  await guest.goto(origin);
  await guest.getByText("Монобукеты",{exact:true}).first().click();
  await guest.getByText("Контрольный букет",{exact:true}).filter({visible:true}).first().click();
  await guest.locator('button[onclick="quickCheckout(detailProductId)"]:visible').click();
  await guest.fill("#customer","ТЕСТ");
  await guest.fill("#phone","+70000000000");
  await guest.click("label:has(#methodpickup)");
  await guest.click('#orderform button[type="submit"]');
  const receipt=await guest.locator("#receiptnumber:visible").innerText();
  const id=receipt.match(/FL-[A-F0-9-]{36}/)[0];
  await owner.goto(inbox);
  await owner.getByText("Полный номер заказа").click();
  assert.equal(await owner.locator("article").count(),1);
  assert.ok(await owner.getByText(id,{exact:true}).isVisible());
  const post=(payload,source=origin)=>run.guest("/api/orders","POST",{origin:source,"content-type":"application/json"},JSON.stringify(payload));
  const data=JSON.parse(body);
  assert.equal((await post(data,"https://other.invalid")).statusCode,403);
  for(const change of [{phone:"+70000000001"},{comment:"x"},{items:[]},{method:"Доставка"},{extra:1},{key:randomUUID()}])
    assert.ok((await post({...data,...change})).statusCode>=400);
  assert.equal(JSON.parse((await post(data)).body).number,id);
  assert.deepEqual(run.messages.map(m=>m.to).sort(),[1,2]);
  for(const m of run.messages)assert.equal(m.text,"Новый заказ Flowera "+id+"\n"+inbox);
  now+=601000;
  assert.equal((await post(data)).statusCode,410);
  assert.equal((await owner.goto(inbox)).status(),410);
  console.log("PASS isolated guest pickup");
} finally {await browser.close()}
