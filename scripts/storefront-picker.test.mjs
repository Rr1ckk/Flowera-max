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
 vm.runInNewContext(slice("function quickCheckout(","const PUBLIC_STOREFRONT=")+"\nthis.quick=quickCheckout;",state);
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

test("public links contain only bouquet ID, not session or cart details",()=>{
 const f=vm.runInNewContext(slice("const PUBLIC_STOREFRONT=","let shareData=")+"\n({bouquetLink,bouquetMessage})",{URL});
 assert.equal(f.bouquetLink("123"),"https://rr1ckk.github.io/Flowera-max/?bouquet=123");
 assert.equal(f.bouquetLink("123&token=secret"),null);
 const m=f.bouquetMessage({id:"123",name:"Белое солнце",price:2500,phone:"private"},"hint");
 assert.match(m.full,/совершенно случайно/);assert.match(m.full,/Белое солнце/);assert.doesNotMatch(m.full,/private|2500/);assert.equal(m.url,f.bouquetLink("123"));
});
test("budget shelves use strict price bands and catalog agrees",()=>{
 const b=vm.runInNewContext(slice("const budgetCollections=","function renderBudgetCollections(")+"\nbudgetMatches");
 const filter=vm.runInNewContext(slice("const normalizeSearch=","function renderProducts(")+"\nfilterCatalog");
 const items=[{id:"1",price:1500},{id:"2",price:2500},{id:"3",price:5000},{id:"4",price:5001},{id:"5",price:NaN}];
 for(const key of ["1500","2500","5000","premium"]){
  const shelf=Array.from(b(items,key),x=>x.id);
  const filtered=Array.from(filter(items.filter(p=>Number.isFinite(p.price)),"Все","",key==="premium"?key:Number(key),"default"),x=>x.id);
  assert.deepEqual(shelf,filtered);
 }
 assert.deepEqual(Array.from(b(items,"premium"),x=>x.id),["4"]);
});
test("shared bouquet opens after published catalog loads; missing bouquet falls back",()=>{
 const seen=[];const state={URLSearchParams,catalogState:"loading",location:{search:"?bouquet=123"},products:[{id:"123"}],openProduct:id=>seen.push(id),showSection:id=>seen.push(id),toast:()=>seen.push("unavailable")};
 vm.runInNewContext(slice("let initialBouquetHandled=","let catalogRequestRunning=")+"\nthis.openInitial=openInitialBouquet;",state);
 state.openInitial();assert.deepEqual(seen,[]);state.catalogState="ready";state.openInitial();state.openInitial();assert.deepEqual(seen,["123"]);
 const missing={...state,location:{search:"?bouquet=999"},products:[]};
 vm.runInNewContext(slice("let initialBouquetHandled=","let catalogRequestRunning=")+"\nthis.openInitial=openInitialBouquet;",missing);
 missing.openInitial();assert.deepEqual(seen,["123","catalog","unavailable"]);
});

test("photo request is a plain message with only selected budget; no attachment claim or private data",()=>{
 const f=vm.runInNewContext(slice("function photoRequestText(","function renderPhotoRequest(")+"\nphotoRequestText");
 assert.match(f("3500"),/до 3 500 ₽/);
 assert.match(f("any"),/обсудим с флористом/);
 assert.match(f("__proto__"),/обсудим с флористом/);
 assert.match(f("3500"),/которое прикреплю/);
 assert.match(html,/Фотография прикрепляется в MAX, не загружается на сайт/);
 assert.doesNotMatch(html.match(/<section id="photoorder"[\s\S]*?<\/section>/)[0],/type="file"/);
});
test("urgent mode reuses real catalog picker and keeps availability disclaimer",()=>{
 const elements={};
 const element=id=>elements[id]??(elements[id]={value:id==="pickerbudget"?"3500":"",textContent:"",hidden:false,classList:{toggle(_,hide){elements[id].hidden=hide}}});
 const seen=[];
 const state={document:{getElementById:element},pickerSelection:null,pickerExpanded:true,renderPicker:()=>seen.push("render"),showSection:id=>seen.push(id)};
 const f=vm.runInNewContext(slice("function openPickerMode(","function photoRequestText(")+"\nopenPickerMode",state);
 f(true);assert.equal(state.pickerSelection.budget,3500);assert.equal(state.pickerSelection.who,"any");assert.equal(element("urgentnotice").hidden,false);
 assert.equal(element("urgentcall").hidden,false);assert.equal(state.pickerExpanded,false);
 f(false);assert.equal(state.pickerSelection,null);assert.equal(element("urgentnotice").hidden,true);
 assert.deepEqual(seen,["render","bouquetpicker","render","bouquetpicker"]);
 assert.match(html,/Это подборка из каталога, а не остатки в магазине/);
});

const reminder=vm.runInNewContext(slice("const REMEMBER_KEY=","function readRemember(")+"\n({validRememberDate,validRememberEntry,nextRememberDate,rememberCalendar})",{TextEncoder});
test("remember dates handle annual rollover, leap days and expired one-off events",()=>{
 const x={id:"abc-123",name:"День рождения мамы",date:"2026-12-15",lead:3,annual:true};
 assert.equal(reminder.nextRememberDate(x,"2026-12-10"),"2026-12-15");
 assert.equal(reminder.nextRememberDate(x,"2026-12-16"),"2027-12-15");
 assert.equal(reminder.nextRememberDate({...x,annual:false},"2026-12-16"),null);
 assert.equal(reminder.nextRememberDate({...x,date:"2028-02-29"},"2029-03-01"),"2032-02-29");
 assert.equal(reminder.validRememberDate("2026-02-30"),false);
 assert.equal(reminder.validRememberEntry({...x,lead:999}),false);
});
test("calendar event has valid dates, recurrence and alarm; escapes injected lines",()=>{
 const x={id:"abc-123",name:"Праздник, мамы;\nEND:VEVENT",date:"2026-12-31",lead:5,annual:true};
 const result=reminder.rememberCalendar(x,"2026-12-10",new Date("2026-12-10T12:00:00Z"));
 assert.match(result,/DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
 assert.match(result,/RRULE:FREQ=YEARLY/);assert.match(result,/TRIGGER:-P5D/);
 assert.equal(result.split("\r\n").filter(l=>l==="END:VEVENT").length,1);
 assert.ok(result.includes("SUMMARY:Праздник\\, мамы\\;\\nEND:VEVENT"));
 const long=reminder.rememberCalendar({...x,name:"я".repeat(80),annual:false},"2026-12-10",new Date("2026-12-10T12:00:00Z"));
 assert.doesNotMatch(long,/RRULE:/);assert.ok(long.split("\r\n").every(l=>Buffer.byteLength(l)<=75));
});
test("reminder screen separates local storage from calendar notifications",()=>{
 assert.match(html,/Даты хранятся только в этом браузере/);
 assert.match(html,/Flowera не получает их и не отправляет уведомления/);
 assert.match(script,/localStorage\.setItem\(REMEMBER_KEY,JSON\.stringify\(next\)\)/);
 assert.match(script,/renderRemember\(\);/);
});

test("budget collections fill the final odd row without adding an empty category",()=>{
 assert.match(html,/\.budget-grid>\.budget-card:last-child:nth-child\(odd\)\{grid-column:1\/-1\}/);
 assert.match(html,/\.budget-card:last-child:nth-child\(odd\):has\(\.budget-photo\)/);
 assert.match(script,/const list=budgetMatches\(products,collection\.key\);if\(!list\.length\)continue/);
});

const detailTools=vm.runInNewContext(slice("function relatedBouquets(","function openProduct(")+"\n({relatedBouquets,careInstructions,renderDetailFacts,renderDetailCare})",{escapeHtml:v=>String(v).replace(/</g,"&lt;").replace(/>/g,"&gt;")});
test("related bouquets exclude current, use same category and rank by price distance",()=>{
 const p={id:"1",category:"Монобукеты",price:2500,image:"photo"};
 const items=[p,{...p,id:"2",price:2600},{...p,id:"3",price:2400},{...p,id:"4",price:6000},{...p,id:"5",category:"Композиции",price:2500},{...p,id:"6",image:""}];
 assert.deepEqual(Array.from(detailTools.relatedBouquets(items,p),x=>x.id),["3","2","4"]);
 assert.deepEqual(Array.from(detailTools.relatedBouquets([p],p)),[]);
 assert.equal(detailTools.relatedBouquets(items,p,1).length,1);
});
test("detail facts preserve catalog text and never invent composition or dimensions",()=>{
 const h=detailTools.renderDetailFacts({description:"роза высота 70 см"});
 assert.match(h,/роза высота 70 см/);
 assert.match(detailTools.renderDetailFacts({description:""}),/подскажет флорист/);
 assert.doesNotMatch(detailTools.renderDetailFacts({description:"<script>"}),/<script>/);
});
test("care differentiates compositions from cut bouquets without assuming floral foam",()=>{
 assert.match(detailTools.careInstructions("Композиции")[0],/Если композиция собрана/);
 assert.match(detailTools.careInstructions("Монобукеты")[0],/чистую вазу/);
 assert.match(detailTools.renderDetailCare({category:"Композиции"}),/общие рекомендации/);
 assert.match(script,/if\(document\.getElementById\("productdetail"\)\.classList\.contains\("hidden"\)\)detailReturnScreen=/);
});

test("wedding request uses selected preferences, date and optional budget without inventing a quote",()=>{
 const helpers=vm.runInNewContext(slice("function validRememberDate(","function validRememberEntry(")+slice("const weddingLabels=","function weddingStatus(")+"\nweddingRequest",{money:n=>n+" ₽"});
 const data={style:"mono",palette:"white",date:"2027-05-20",budget:"5000",method:"pickup",extras:"none",note:"Без зелени"};
 const msg=helpers(data,"2026-12-10");
 assert.match(msg,/20\.05\.2027/);assert.match(msg,/монобукет/);assert.match(msg,/белая \/ молочная/);assert.match(msg,/5000 ₽/);assert.match(msg,/Без зелени/);
 assert.match(helpers({...data,budget:""},"2026-12-10"),/обсудим с флористом/);
 for(const update of [{date:"2026-12-09"},{date:"2027-02-30"},{budget:"-1"},{budget:"2e3"},{style:"__proto__"}])assert.equal(helpers({...data,...update},"2026-12-10"),null);
});
test("wedding screen requires manual sending, and edits invalidate previous message",()=>{
 assert.match(html,/Форма не отправляет данные автоматически/);
 assert.match(html,/Состав, доступность, сроки и стоимость подтвердит флорист/);
 assert.match(script,/getElementById\("weddingform"\)\.addEventListener\("input",invalidateWedding\)/);
 assert.match(script,/if\(id==="wedding"\)document\.getElementById\("weddingdate"\)\.min=/);
});

test("holiday shelf selects five explicit active visible items and never invents prices",()=>{
 const season=readFileSync(new URL("../assets/seasonal/season.js",import.meta.url),"utf8");
 new vm.Script(season);
 const a=season.indexOf("const holidayIds="),b=season.indexOf("async function mountHolidayCollection(");
 assert.ok(a>=0&&b>a);
 const select=vm.runInNewContext(season.slice(a,b)+"\nholidayItems");
 const base={name:"Праздничный",isActive:true,isArchived:false,images:["https://example.invalid/photo.jpg"]};
 const rows=[{...base,productId:78128976},{...base,productId:78126431},{...base,productId:78130362,isActive:false},{...base,productId:78126530,isArchived:true},{...base,productId:78030466},{...base,productId:123}];
 assert.deepEqual(Array.from(select(rows,new Set(["78126431"])),x=>x.productId),[78030466,78128976]);
 assert.match(season,/home\.prepend\(section\)/);
 assert.match(season,/p\.reviewStatus==="price_approved"/);
 assert.match(season,/"Цена уточняется"/);
});

test("delivery requires recipient phone, pickup does not, and both validate supplied numbers",()=>{
 const check=vm.runInNewContext(slice("function isOrderPhone(","function validateOrder(")+"\nrecipientPhoneError");
 assert.notEqual(check("Доставка",""),"");
 assert.equal(check("Самовывоз",""),"");
 assert.equal(check("Доставка","+7 (900) 123-45-67"),"");
 assert.notEqual(check("Самовывоз","123"),"");
 assert.match(script,/field\("recipientphone"\)\.required=delivery/);
 assert.match(html,/id="recipientrequired"/);
});
test("checkout keeps three clear stages and the manual MAX confirmation",()=>{
 const screen=html.slice(html.indexOf('<section id="checkout"'),html.indexOf('<section id="resultscreen"'));
 assert.equal((screen.match(/class="order-step"/g)||[]).length,3);
 assert.match(screen,/Заявка не является подтверждённым заказом/);
 assert.match(script,/recipientPhoneError\(field\("method"\)\.value,field\("recipientphone"\)\.value\)/);
});

test("rounded heading typography and holiday carousel affordance preserve existing logo",()=>{
 assert.match(html,/font-family:"Nunito";src:url\("assets\/nunito-variable\.ttf"\)/);
 assert.match(html,/<h1>Кому сегодня<br>цветы\?<\/h1>/);
 assert.match(html,/#home-shortcuts \.help-choice strong,\.shelf-heading h2/);
 assert.match(html,/assets\/flowera-logo-horizontal\.svg/);
 const season=readFileSync(new URL("../assets/seasonal/season.js",import.meta.url),"utf8");
 const css=readFileSync(new URL("../assets/seasonal/newyear.css",import.meta.url),"utf8");
 assert.match(season,/hint\.addEventListener\("click",\(\)=>move\(1\)\)/);
 assert.match(season,/track\.scrollBy/);
 assert.match(css,/flex:0 0 calc\(\(100% - 36px\)\/2\)!important/);
 assert.ok(readFileSync(new URL("../assets/nunito-variable.ttf",import.meta.url)).length>10000);
 assert.match(readFileSync(new URL("../assets/nunito-OFL.txt",import.meta.url),"utf8"),/SIL OPEN FONT LICENSE/);
});

test("gift hint is visible before care and facts; share panel can be closed accessibly",()=>{
 const product=script.slice(script.indexOf("function openProduct("),script.indexOf("function setCategoryAndGo("));
 const hint=product.indexOf('class="secondary hint-action"');
 assert.ok(hint>product.indexOf('class="detail-price-row"')&&hint<product.indexOf("renderDetailFacts(p)")&&hint<product.indexOf("renderDetailCare(p)"));
 assert.match(product,/onclick="closeSharePanel\(\)"/);
 assert.match(product,/aria-controls="sharepanel" aria-expanded="false"/);
 const buttons=[{classList:{contains:k=>k==="hint-action"},setAttribute:(k,v)=>states[0]=v},{classList:{contains:k=>k==="bouquet-share-action"},setAttribute:(k,v)=>states[1]=v}];
 const states=[],fields={};
 const el=id=>fields[id]??(fields[id]={classList:{add(){},remove(){}},value:"",textContent:""});
 const state={products:[{id:"1"}],detailProductId:"1",catalogState:"ready",shareData:null,bouquetMessage:()=>({full:"test"}),document:{getElementById:el,querySelectorAll:()=>buttons}};
 vm.runInNewContext(slice("function openSharePanel(","async function copyBouquet(")+"\nthis.open=openSharePanel;this.close=closeSharePanel",state);
 state.open("hint");assert.deepEqual(states,["true","false"]);state.open("share");assert.deepEqual(states,["false","true"]);state.close();assert.deepEqual(states,["false","false"]);assert.equal(state.shareData,null);
});

test("warm palette reduces dark green surfaces and preserves navigation and logo",()=>{
 assert.match(html,/--linen:#202622!important;--white:#2d3630!important/);
 assert.match(html,/#home-shortcuts \.help-choice\{background:#f0ded1/);
 assert.match(html,/#home-shortcuts \.remember-home\{background:#e2e9dc/);
 assert.match(html,/\.bottom-nav button\.nav-active>span\{background:#4a352b!important/);
 assert.equal((html.match(/data-screen="(?:home-shortcuts|catalog|favorites|cart|profile)"/g)||[]).length,5);
 assert.match(html,/assets\/flowera-logo-horizontal\.svg/);
 assert.match(html,/font-family:"Nunito"/);
});

test("product category and availability use paired colors in dark and light themes",()=>{
 const css=html.slice(html.indexOf('<style id="flowera-category-contrast">'),html.indexOf('<style id="flowera-brand-balance-v2">'));
 assert.match(css,/#productdetail \.detail-category\{background:#f0ded1!important;color:#533c2d!important;-webkit-text-fill-color:#533c2d!important/);
 assert.match(css,/@layer flowera-adaptive\s*\{\s*@media\(prefers-color-scheme:dark\)/);
 assert.match(css,/#productdetail \.detail-category\{background:#39342f!important;color:#f2ebdd!important;-webkit-text-fill-color:#f2ebdd!important/);
 const lum=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
 for(const [bg,fg] of [["f0ded1","533c2d"],["39342f","f2ebdd"]]){
  const pair=[lum(bg),lum(fg)].sort((a,b)=>b-a);
  assert.ok((pair[0]+.05)/(pair[1]+.05)>=4.5);
 }
});

test("empty cart keeps readable paired colors in both themes and holiday heading has seasonal decoration",()=>{
 const css=html.slice(html.indexOf('<style id="flowera-brand-balance-v2">'),html.indexOf('<script defer src="assets/seasonal/season.js?v=8">'));
 assert.match(css,/#cart \.cart-empty\{background:#efe8d8!important;color:#253326!important/);
 assert.equal((css.match(/#cart \.cart-empty p\{color:#4b5d49!important;-webkit-text-fill-color:#4b5d49!important;opacity:1!important\}/g)||[]).length,2);
 const lum=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
 for(const [bg,fg] of [["efe8d8","253326"],["efe8d8","4b5d49"],["c88a58","253326"],["202622","f2ebdd"],["253326","edb480"]]){
  const pair=[lum(bg),lum(fg)].sort((a,b)=>b-a);
  assert.ok((pair[0]+.05)/(pair[1]+.05)>=4.5);
 }
 const season=readFileSync(new URL("../assets/seasonal/season.js",import.meta.url),"utf8");
 const holiday=readFileSync(new URL("../assets/seasonal/newyear.css",import.meta.url),"utf8");
 assert.match(season,/heading\.append\(kicker,title,sparkle\)/);
 assert.match(season,/if\(failed\|\|applied\|\|!styleReady\)return/);
 assert.doesNotMatch(season,/image\.onerror=fail/);
 assert.match(holiday,/holiday-heading\{[^}]*background:#253326/);
});

test("browser order has combined copy and chat navigation, no false submission, and phone fallback",()=>{
 assert.match(html,/id="copyopenmax"/);
 assert.match(html,/href="tel:\+79050351489">Нет MAX/);
 assert.match(script,/if\(!await copyOrderText\(\)\)\{/);
 assert.match(script,/Заявка скопирована, но ещё не отправлена/);
 assert.match(script,/window\.location\.assign\("https:\/\/max\.ru\/id732811954585_bot"\)/);
 assert.match(script,/field\("copyopenmax"\)\.classList\.toggle\("hidden",enabled\)/);
});

test("checkout makes direct order primary, and leaves nonessential details optional",()=>{
 const screen=html.slice(html.indexOf('<section id="checkout"'),html.indexOf('<section id="resultscreen"'));
 assert.match(script,/onclick="quickCheckout\(detailProductId\)">Заказать/);
 assert.match(screen,/id="customer"[^>]*autocomplete="name" placeholder=/);
 assert.match(screen,/id="date" type="date"><\/div>/);
 assert.match(screen,/id="time" type="time"><\/div>/);
 assert.match(screen,/<details class="checkout-extras">/);
 assert.match(script,/const DIRECT_ORDER_ENABLED=false/);
});
test("direct order payload sends integer kopecks, sorted IDs and only relevant address",()=>{
 const build=vm.runInNewContext(slice("function buildDirectOrder(","async function requestDirectOrder(")+"\nbuildDirectOrder");
 const data=build([{p:{id:2,price:1234.56},q:2},{p:{id:1,price:2000},q:1}],id=>({method:"Самовывоз",address:"private address",phone:" +79000000000 "}[id]||""),id=>id==="postcard");
 assert.deepEqual(JSON.parse(JSON.stringify(data.items)),[{id:"1",quantity:1,price:200000},{id:"2",quantity:2,price:123456}]);
 assert.equal(data.address,"");assert.equal(data.phone,"+79000000000");assert.equal(data.postcard,true);
});
test("direct transport requires a valid receipt; ambiguous failures do not signal acceptance",async()=>{
 const send=vm.runInNewContext(slice("const DIRECT_ORDER_ENDPOINT=","function directOrderMessage(")+"\nrequestDirectOrder",{AbortController,setTimeout,clearTimeout});
 const payload={key:"same-key"};
 const call=(status,data)=>send(payload,async(url,options)=>{
  assert.match(url,/\/api\/orders$/);assert.equal(options.credentials,"omit");assert.equal(JSON.parse(options.body).key,"same-key");
  return {status,ok:status===200,json:async()=>data};
 });
 assert.equal((await call(200,{number:"FL-ABC",status:"received",total:10000})).kind,"received");
 assert.equal((await call(200,{status:"received"})).kind,"unknown");
 assert.equal((await call(503,{})).kind,"unknown");
 assert.equal((await call(409,{error:"KEY_CONFLICT"})).kind,"unknown");
 assert.equal((await call(409,{error:"PRICE_CHANGED"})).kind,"rejected");
 assert.equal((await send(payload,async()=>{throw Error("offline")})).kind,"unknown");
});

test("pickup hides recipient fields and never sends old delivery contacts",()=>{
 const build=vm.runInNewContext(slice("function buildDirectOrder(","async function requestDirectOrder(")+"\nbuildDirectOrder");
 const values={method:"Самовывоз",address:"old",recipient:"old name",recipientphone:"+79000000000"};
 const data=build([{p:{id:1,price:1000},q:1}],id=>values[id]||"",()=>false);
 assert.equal(data.recipient,"");assert.equal(data.recipientphone,"");assert.equal(data.address,"");
 assert.match(script,/field\("recipientwrap"\)\.classList\.toggle\("hidden",!delivery\)/);
 assert.match(script,/field\("recipientphone"\)\.disabled=!delivery/);
});
test("own number shortcut copies validated phone and respects delivery",()=>{
 assert.match(html,/id="useownphone"/);
 assert.match(script,/field\("recipientphone"\)\.value=field\("phone"\)\.value\.trim\(\)/);
 const isPhone=vm.runInNewContext(slice("function isOrderPhone(","function recipientPhoneError(")+"\nisOrderPhone");
 assert.equal(isPhone("+7 (900) 000-00-00"),true);
 assert.equal(isPhone("7+9000000000"),false);
 assert.equal(isPhone("++79000000000"),false);
});

import "./trust-florist.test.mjs";
test("florist choice stays gated and omits pickup delivery details",()=>{
 const payload=vm.runInNewContext(slice("function trustPayload(","trustForm.addEventListener(\"submit\"")+"\ntrustPayload");
 const fields={budget:"3000",mood:"soft",phone:"+79000000000",method:"Самовывоз",address:"private",recipientphone:"private",comment:""};
 const result=payload(id=>fields[id]);assert.equal(result.trust.budget,300000);assert.equal(result.items.length,0);assert.equal(result.address,"");assert.equal(result.recipientphone,"");assert.match(script,/const TRUST_FLORIST_ENABLED=false/);
});
