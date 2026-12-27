import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {mkdirSync} from "node:fs";
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_CORE);
const source=resolve(process.argv[2]||"hub-candidate");
const {route}=require(resolve(source,"index.js"));
const {homeResponse}=await import(pathToFileURL(resolve(source,"cloud-cabinet-ui.mjs")));
const guest=await route({version:"2.0",rawPath:"/cabinet",requestContext:{http:{method:"GET"}}},{session:async()=>false},"https://example.invalid");
assert.equal(guest.statusCode,200);
const pages={login:guest.body,home:homeResponse({id:"owner",role:"owner",name:"Макс"}).body};
const out=resolve("hub-browser-output");mkdirSync(out,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--no-sandbox"]});
let count=0;
try{
 for(const width of [320,390])for(const colorScheme of ["light","dark"])for(const [name,html] of Object.entries(pages)){
  const context=await browser.newContext({viewport:{width,height:740},colorScheme,deviceScaleFactor:1});
  await context.route("**/*",route=>route.abort());
  const page=await context.newPage();await page.setContent(html);
  const brand=page.locator(".hub-lockup"),mark=brand.locator("svg"),hub=brand.locator(".hub-word");
  assert.ok(await mark.isVisible());assert.ok(await hub.isVisible());
  const m=await mark.boundingBox(),h=await hub.boundingBox();
  assert.ok(m.width>70&&m.height>10);
  assert.ok(h.x>=m.x+m.width&&h.x+h.width<=width&&h.height>14);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const color=await hub.evaluate(e=>getComputedStyle(e).color);
  assert.equal(color,colorScheme==="dark"?"rgb(237, 180, 128)":"rgb(153, 90, 52)");
  if(name==="login"){assert.ok(await page.locator('input[name="login"]').isVisible());assert.ok(await page.locator('input[name="password"]').isVisible());}
  else assert.ok(await page.locator('a[href="/cabinet/orders"].fl-tile').isVisible());
  await page.screenshot({path:resolve(out,`${name}-${width}-${colorScheme}.png`),fullPage:true});
  await context.close();count++;
 }
}finally{await browser.close();}
console.log(`PASS: ${count} private cabinet mobile branding scenarios (no network requests).`);
