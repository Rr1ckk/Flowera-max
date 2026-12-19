/** Isolated mobile Chromium smoke tests; never use the live catalog or order endpoint. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdir} from "node:fs/promises";
import {resolve,dirname,extname,join,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {createRequire} from "node:module";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const out=resolve(process.env.BROWSER_ARTIFACTS || "browser-check-output");
await mkdir(out,{recursive:true});
const fixture={products:[{productId:123456789,name:"Тестовый букет",description:"Только для проверки интерфейса",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraPrice:2500,floweraCategory:"Авторские букеты",images:["https://fixture.flowera.invalid/bouquet.png"]}]};
const MIME={".html":"text/html; charset=utf-8",".json":"application/json",".mjs":"text/javascript",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".png":"image/png",".ttf":"font/ttf",".jpg":"image/jpeg"};
const server=createServer(async(req,res)=>{
 try{
  if(req.method!=="GET")return res.writeHead(405).end();
  const path=new URL(req.url,"http://127.0.0.1").pathname;
  if(path==="/data/flowera-catalog-draft.json")return res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(fixture));
  if(path!=="/"&&path!=="/index.html"&&!path.startsWith("/assets/"))return res.writeHead(404).end();
  const file=resolve(root,"."+ (path==="/"?"/index.html":path));
  if(!file.startsWith(root+sep))return res.writeHead(403).end();
  const bytes=await readFile(file);
  return res.writeHead(200,{"Content-Type":MIME[extname(file)]||"application/octet-stream","Cache-Control":"no-store"}).end(bytes);
 }catch{return res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,headless:true});
const report=[];
const fixturePNG=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=","base64");
const screenshot=(page,name)=>page.screenshot({path:join(out,name+".png"),animations:"disabled"});
async function within(page,selector,width){
 const box=await page.locator(selector).boundingBox();
 assert.ok(box&&box.width>0&&box.height>0,selector+" not rendered");
 assert.ok(box.x>=-1&&box.x+box.width<=width+1,selector+" clipped horizontally: "+JSON.stringify(box));
 return box;
}
async function inspect(page){
 return page.evaluate(()=>({
  method:document.getElementById("method").value,
  delivery:document.getElementById("methoddelivery").checked,
  pickup:document.getElementById("methodpickup").checked,
  note:getComputedStyle(document.getElementById("deliverynote")).display!=="none",
  address:document.getElementById("address").required,
  recipientPhone:document.getElementById("recipientphone").required,
  requiredFallback:document.getElementById("method").required,
  fallbackHidden:getComputedStyle(document.getElementById("methodfallback")).display==="none"
 }));
}
async function scenario(width,theme,season,samsung=false,forcedBackdrop=false){
 const context=await browser.newContext({viewport:{width,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,colorScheme:theme,reducedMotion:"reduce",locale:"ru-RU",timezoneId:"Europe/Ulyanovsk",...(samsung?{userAgent:"Mozilla/5.0 (Linux; Android 16; SM-G990E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36"}:{})});
 let page;
 try{
  // Fail closed: no third-party fetches (MAX, analytics, photos, order API).
  await context.route("**/*",route=>{
   const url=route.request().url();
   if(url.startsWith(origin+"/")&&route.request().method()==="GET")return route.continue();
   if(url==="https://fixture.flowera.invalid/bouquet.png")return route.fulfill({status:200,contentType:"image/png",body:fixturePNG});
   return route.abort("blockedbyclient");
  });
  page=await context.newPage();
  const errors=[];page.on("pageerror",e=>errors.push(String(e)));
  const label=width+"-"+theme+"-"+season+(samsung?"-samsung":"")+(forcedBackdrop?"-forced-backdrop":"");
  const url=origin+"/?season="+season;
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.locator("#newarrivals .shelf-card, #flowerapicks .shelf-card").first().waitFor({state:"visible"});
  if(forcedBackdrop){
   // Deterministic reproduction of the reported mismatch: dark painted
   // background while prefers-color-scheme still reports light. Not a real
   // Samsung engine; the phone remains the final device-level check.
   await page.addStyleTag({content:"html,body,#homeheader,main,.home-shortcuts{background:#241e0f!important;color:#efe8d8!important} #checkout #deliverynote{background:#241e0f!important;color:#efe8d8!important} #checkout #deliverynote p{color:#efe8d8!important}"});
  }
  const logo=page.locator(samsung?"#homeheader .brand-adaptive":"#homeheader .brand-picture .brand-logo");
  assert.ok(await logo.evaluate(async(el,compat)=>{await el.decode();return el.currentSrc.endsWith("/assets/flowera-brand-"+(compat?"contrast":matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")+".png")&&el.naturalWidth===720;},samsung));
  if(samsung){
   assert.equal(await page.locator("#homeheader .brand-picture").isVisible(),false);
   assert.equal(await logo.evaluate(el=>getComputedStyle(el).mixBlendMode),"difference");
  }
  assert.equal(await page.evaluate(()=>matchMedia("(prefers-color-scheme: dark)").matches),theme==="dark");
  const mark=await within(page,samsung?"#homeheader .brand-adaptive":"#homeheader .brand-picture .brand-logo",width);
  const favorite=await within(page,"#homeheader .home-favorite",width);
  assert.ok(mark.width>=145&&mark.x+mark.width<=favorite.x+1,"logo and favorite overlap");
  if(season==="newyear")await page.locator('#homeheader[data-season="newyear"]').waitFor({state:"visible"});
  if(width===390)await screenshot(page,"home-"+label);
  if(theme==="dark"){
   const palette=await page.evaluate(()=>Object.fromEntries([["body","body"],["help","#home-shortcuts .help-choice"],["urgent","#home-shortcuts .special-order:first-child"],["photo","#home-shortcuts .special-order:last-child"],["wedding","#home-shortcuts .wedding-home"],["remember","#home-shortcuts .remember-home"],["nav",".bottom-nav"]].map(([key,selector])=>[key,getComputedStyle(document.querySelector(selector)).backgroundColor])));
   assert.deepEqual(palette,{body:"rgb(34, 38, 34)",help:"rgb(60, 64, 59)",urgent:"rgb(61, 55, 48)",photo:"rgb(53, 57, 52)",wedding:"rgb(59, 52, 51)",remember:"rgb(37, 51, 38)",nav:"rgb(53, 57, 52)"});
  }
  if(width===390){
   await page.locator("#home-shortcuts .help-choice").evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
   await screenshot(page,"home-options-"+label);
  }

  await page.locator('.bottom-nav button[data-screen="catalog"]').tap();
  await page.locator("#products .add").first().tap();
  await page.locator('.bottom-nav button[data-screen="cart"]').tap();
  await page.locator("#checkoutbutton").tap();
  await page.locator("#methodchoices").waitFor({state:"visible"});
  const initial=await inspect(page);
  assert.deepEqual(initial,{method:"",delivery:false,pickup:false,note:false,address:false,recipientPhone:false,requiredFallback:false,fallbackHidden:true});
  assert.equal(await page.locator("#methoddelivery").evaluate(el=>el.validity.valueMissing),true,"a receipt method is required");
  for(const node of await page.locator("#methodchoices .method-choice").all()){
   const box=await node.boundingBox();
   assert.ok(box&&box.height>=44&&box.x>=-1&&box.x+box.width<=width+1,"method card is clipped or too small");
  }
  assert.ok(await page.locator("#methodchoices .method-choice").first().evaluate(el=>getComputedStyle(el).webkitTapHighlightColor==="rgba(0, 0, 0, 0)"),"card touch highlight must not replace the brand selection color");
  await page.locator("#methodchoices .method-choice").first().tap();
  const delivery=await inspect(page);
  assert.deepEqual(delivery,{method:"Доставка",delivery:true,pickup:false,note:true,address:true,recipientPhone:true,requiredFallback:false,fallbackHidden:true});
  const deliverySelector=samsung?"#deliverynote .delivery-adaptive-mark":"#deliverynote .delivery-picture img";
  const deliveryImg=page.locator(deliverySelector);
  await deliveryImg.scrollIntoViewIfNeeded();
  assert.ok(await deliveryImg.evaluate(async(el,compat)=>{await el.decode();return el.currentSrc.endsWith("/assets/flowera-delivery-"+(compat?"contrast":matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")+".png")&&el.naturalWidth===327;},samsung));
  if(samsung){
   assert.equal(await page.locator("#deliverynote .delivery-picture").isVisible(),false);
   assert.equal(await deliveryImg.evaluate(el=>getComputedStyle(el).mixBlendMode),"difference");
   assert.ok(await page.locator("#deliverynote .delivery-adaptive-arrow").evaluate(async el=>{await el.decode();return el.naturalWidth===327&&getComputedStyle(el).mixBlendMode==="normal";}));
  }
  // Scroll to the whole receipt section, not just into the image; the fixed
  // checkout dock must not cover the brand mark in the captured viewport.
  await page.locator("#methodchoices").evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
  const note=await within(page,"#deliverynote",width);
  await within(page,deliverySelector,width);
  const dock=await page.locator(".checkout-dock").boundingBox();
  assert.ok(dock&&note.y>=0&&note.y+note.height<=dock.y+1,"delivery note under the checkout dock");
  if(width===390)await screenshot(page,"delivery-"+label);
  assert.ok(await page.locator("#recipientself").evaluate(el=>getComputedStyle(el).opacity==="0"),"recipient radio must not conceal its text");
  assert.ok(await page.locator("#recipientother").evaluate(el=>getComputedStyle(el).opacity==="0"));
  for(const name of ["Себя","Другого человека"]){
   const segment=page.locator("#recipientchoice .recipient-segments span").filter({hasText:name});
   assert.equal(await segment.innerText(),name);
   assert.ok(await segment.evaluate(el=>getComputedStyle(el).color!==getComputedStyle(el).backgroundColor),"recipient text matches background");
  }
  await page.locator("#recipientchoice .recipient-segments label").first().tap();
  assert.equal((await inspect(page)).recipientPhone,false,"self delivery uses buyer contacts");
  await page.locator("#recipientchoice .recipient-segments label").last().tap();
  assert.equal((await inspect(page)).recipientPhone,true);
  // Read the browser's computed track and thumb colors in both states. The
  // preserved native checkbox controls continue driving the existing fields.
  const switches=["coordinateaddress","coordinatetime"];
  async function switchStyle(id,checked){
   const node=page.locator("#"+id);
   assert.equal(await node.isChecked(),checked);
   const visual=await node.evaluate(el=>({track:getComputedStyle(el).backgroundColor,thumb:getComputedStyle(el,"::before").backgroundColor,move:getComputedStyle(el,"::before").transform}));
   assert.equal(visual.track,checked?"rgb(200, 138, 88)":"rgb(129, 119, 107)",id+" track");
   assert.equal(visual.thumb,checked?"rgb(37, 51, 38)":"rgb(255, 250, 242)",id+" thumb");
   assert.equal(visual.move,checked?"matrix(1, 0, 0, 1, 19, 0)":"none",id+" thumb position");
  }
  for(const id of switches){await within(page,"#"+id,width);await switchStyle(id,false);}
  if(width===390){await page.locator("#recipientcoordination").evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));await screenshot(page,"switches-off-"+label);}
  for(const id of switches){await page.locator("#"+id).check();await switchStyle(id,true);}
  assert.equal((await inspect(page)).address,false,"coordination hides mandatory address");
  assert.equal(await page.locator("#date").evaluate(el=>el.disabled),true,"coordination disables date field");
  if(width===390){await page.locator("#recipientcoordination").evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));await screenshot(page,"switches-on-"+label);}
  for(const id of switches){await page.locator("#"+id).uncheck();await switchStyle(id,false);}
  assert.equal((await inspect(page)).address,true);
  assert.equal(await page.locator("#date").evaluate(el=>el.disabled),false);

  await page.locator("#methodchoices .method-choice").last().tap();
  assert.deepEqual(await inspect(page),{method:"Самовывоз",delivery:false,pickup:true,note:false,address:false,recipientPhone:false,requiredFallback:false,fallbackHidden:true});
  await page.locator("#methodchoices").evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
  if(width===390)await screenshot(page,"pickup-"+label);
  await page.reload({waitUntil:"domcontentloaded"});
  await page.locator('.bottom-nav button[data-screen="cart"]').tap();
  await page.locator("#checkoutbutton").tap();
  await page.locator("#methodchoices").waitFor({state:"visible"});
  assert.equal((await inspect(page)).pickup,true,"draft restores receipt option");
  assert.equal((await inspect(page)).note,false);
  page.once("dialog",dialog=>dialog.accept());
  await page.locator("#cleardraft").tap();
  assert.equal((await inspect(page)).method,"");
  assert.equal((await inspect(page)).note,false);
  assert.equal(await page.locator("#methoddelivery").evaluate(el=>el.validity.valueMissing),true);
  assert.deepEqual(errors,[],"uncaught page errors");
  report.push(label+" OK: correct images, reference palette, switch off/on, no clipped cards, delivery/pickup + draft and reset");
  console.log(report.at(-1));
 }catch(error){
  if(page)await screenshot(page,"FAIL-"+width+"-"+theme+"-"+season+(samsung?"-samsung":"")+(forcedBackdrop?"-forced-backdrop":"")).catch(()=>{});
  throw error;
 }finally{await context.close();}
}
try{
 for(const theme of ["light","dark"]){
  for(const width of [320,390,430])await scenario(width,theme,"off");
  await scenario(390,theme,"newyear");
 }
 await scenario(390,"light","newyear",true,false);
 await scenario(390,"light","newyear",true,true);
 await scenario(390,"dark","newyear",true,false);
 console.log("Mobile storefront browser: "+report.length+"/11 scenarios passed. No order submitted.");
}finally{await browser.close();await new Promise(r=>server.close(r));}
