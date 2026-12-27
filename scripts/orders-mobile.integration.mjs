// Run after ydb-orders.integration.mjs on its disposable localhost database only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createCloudOrders} from "./cloud-orders.mjs";
import {createOrderQuery, createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
const require = createRequire(import.meta.url);
const {chromium} = require("playwright");
const sdk = require("ydb-sdk");
const driver = new sdk.Driver({endpoint:"grpc://localhost:2136", database:"/local", authService:new sdk.AnonymousAuthService()});
const read = file => readFileSync(new URL("../"+file,import.meta.url),"utf8");
const catalog = JSON.parse(read("data/flowera-catalog-draft.json"));
const shop = "https://shop.example.invalid", cabinet = "https://cabinet.example.invalid";
const html = read("index.html").replace("const DIRECT_ORDER_ENABLED=false;", "const DIRECT_ORDER_ENABLED=true;")
  .replace(/const DIRECT_ORDER_ENDPOINT="[^"]+";/, 'const DIRECT_ORDER_ENDPOINT="'+cabinet+'/api/orders";');
const run = createOrderQuery(driver, sdk);
const store = createYdbOrders(run, {madeToOrder:true});
const staff = createYdbStaff({run, attempt:async () => true});
const sent = [];
const api = createCloudOrders({store, staff, catalog, storefrontOrigin:shop, cabinetOrigin:cabinet,
  tokenOf:event => event.cookies[0], rateSecret:"local-test-only",
  notifications:{owners:[1,2], forFlorist:id=>staff.floristRecipient(id),
    send:async (id,text)=>sent.push({id,text})}});
let browser;
try {
  assert.ok(await driver.ready(15000));
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const page = await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:"block"});
  page.setDefaultTimeout(7000);
  let token, manual = false, replay = false;
  const keys = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === shop && url.pathname === "/") return route.fulfill({contentType:"text/html", body:manual ? read("index.html") : html});
    if (url.origin === shop && url.pathname === "/data/flowera-catalog-draft.json") return route.fulfill({json:catalog});
    if (url.origin !== cabinet || !["/api/orders","/cabinet/orders"].includes(url.pathname)) return route.abort();
    const result = await api.route({version:"2.0",rawPath:url.pathname,headers:req.headers(),
      queryStringParameters:Object.fromEntries(url.searchParams),cookies:token ? [token] : [],
      requestContext:{http:{method:req.method(),sourceIp:"192.0.2.230"}},body:req.postData()});
    if (replay && url.pathname === "/api/orders" && req.method() === "POST") {
      keys.push(JSON.parse(req.postData()).key);
      if (keys.length === 1) return route.abort("connectionreset");
    }
    // Playwright intercepts only the first URL in a redirect chain. Follow the cabinet redirect locally.
    if (result.statusCode === 303) {
      assert.equal(result.headers.Location,"/cabinet/orders");
      const next = await api.route({rawPath:result.headers.Location, cookies:[token], requestContext:{http:{method:"GET"}}});
      return route.fulfill({status:next.statusCode, headers:next.headers, body:next.body});
    }
    await route.fulfill({status:result.statusCode,headers:result.headers,body:result.body});
  });
  await page.goto(shop);
  await page.waitForFunction(()=>catalogState==="ready");
  await page.evaluate(()=>quickCheckout(products[0].id));
  await page.fill("#phone","+70000000000");
  await page.selectOption("#method",{label:"Самовывоз"});
  await page.click('#orderform button[type="submit"]');
  await page.waitForSelector("#receiptnumber:visible");
  const number = (await page.innerText("#receiptnumber")).match(/FL-[A-F0-9-]+/)[0];
  assert.deepEqual(sent.filter(x=>x.text.includes(number)).map(x=>x.id).sort(),[1,2,3]);
  const orders = cabinet+"/cabinet/orders";
  const card = page.locator("article").filter({hasText:number});
  const fits = async () => assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  token = "a".repeat(43);
  await page.goto(orders);
  await card.waitFor();
  assert.doesNotMatch(await card.innerText(),/70000000000|₽/);
  for (const width of [320,360,390,430]) {
    await page.setViewportSize({width,height:800});
    await fits();
  }
  async function advance(to) {
    await Promise.all([page.waitForNavigation(),card.locator('button[value="'+to+'"]').click()]);
  }
  await advance("confirmed");
  await advance("ready");
  assert.equal(await card.locator("button").count(),0);
  token = "b".repeat(43);
  await page.goto(orders);
  assert.match(await card.innerText(),/70000000000/);
  await advance("delivered");
  assert.equal(await card.count(),0);
  await page.getByRole("link",{name:"История",exact:true}).click();
  assert.match(await card.innerText(),/Выдан/);
  await fits();

  // Lose the response after the local transaction and outbox have completed.
  token = undefined;
  replay = true;
  sent.length = 0;
  await page.goto(shop);
  await page.waitForFunction(()=>catalogState==="ready");
  await page.evaluate(()=>quickCheckout(products[0].id));
  await page.fill("#phone","+70000000000");
  await page.selectOption("#method",{label:"Доставка"});
  await page.check("#recipientself",{force:true});
  await page.fill("#address","Тестовая улица, 1");
  const submit = '#orderform button[type="submit"]';
  await page.click(submit);
  await page.waitForFunction(()=>!directOrderBusy);
  assert.equal(keys.length,1);
  await page.click(submit);
  await page.waitForSelector("#receiptnumber:visible");
  assert.ok(keys.length===2 && keys[0]===keys[1]);
  assert.deepEqual(sent.map(x=>x.id).sort(),[1,2,3]);
  assert.ok(sent.every(x=>!x.text.includes("70000000000")&&!x.text.includes("Тестовая")));
  assert.ok(await page.evaluate(()=>!JSON.stringify(sessionStorage).includes("70000000000")));

  // Render the shipped closed storefront with a local MAX bridge only.
  manual = true;
  await page.addInitScript(()=>{
    window.shared = [];
    window.WebApp = {initData:"synthetic",shareMaxContent:async ({text})=>{
      window.shared.push(text);
      return {status:"cancelled"};
    }};
  });
  await page.goto(shop);
  await page.waitForFunction(()=>catalogState==="ready");
  await page.evaluate(()=>quickCheckout(products[0].id));
  await page.fill("#customer","Тест");
  await page.fill("#phone","+70000000000");
  await page.selectOption("#method",{label:"Самовывоз"});
  await page.click(submit);
  await page.waitForSelector("#shareordermax:visible");
  assert.equal(await page.evaluate(()=>window.shared.length),0);
  await page.click("#shareordermax");
  assert.ok(await page.evaluate(()=>window.shared.length===1 &&
    window.shared[0].includes("70000000000") && !window.shared[0].includes("Тестовая")));
  assert.equal(keys.length,2);
  assert.deepEqual(errors,[]);
  console.log("Mobile checkout, three notification destinations, florist work, manager pickup and history passed.");
} finally {
  await browser?.close();
  await driver.destroy();
}
