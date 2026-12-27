import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {holidayEnabled,holidayItems,holidayPriority} from "../assets/seasonal/holiday-policy.mjs";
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

test("holiday policy ranks new products automatically and filters unapproved and hidden products",()=>{
 const base={name:"Праздничный",isActive:true,isArchived:false,images:["https://example.invalid/photo.jpg"],floweraCategory:"Композиции",floweraPrice:2200,reviewStatus:"price_approved"};
 const rows=[{...base,productId:99901,name:"Новая ёлочка"},{...base,productId:99902,name:"Нобилис"},
  {...base,productId:99903,name:"Амариллис"},{...base,productId:99904,name:"Новогодняя композиция"},
  {...base,productId:99905,name:"Зимнее утро"},{...base,productId:99906,name:"Венок",sourceCategoryId:41,sourceSubCategoryId:512},
  {...base,productId:99907,name:"Роза",description:"Уход зимой, корзинка для мелочей"}, {...base,productId:99908,name:"Ёлочка",reviewStatus:"needs_review"},
  {...base,productId:99909,name:"Ёлочка",isActive:false}, {...base,productId:99910,name:"Ёлочка",isArchived:true},
  {...base,productId:99911,name:"Ёлочка",floweraPrice:null}, {...base,productId:99912,name:"Ёлочка",images:[]},
  {...base,productId:99913,name:"Ёлочка"}, {...base,productId:99914,name:"Ёлочка"}];
 const hidden=new Set(["99913"]);const settings={mode:"newyear",excludedProductIds:[99914]};
 const expected=[99901,99902,99903,99904,99906,99905];
 assert.deepEqual(holidayItems(rows,hidden,settings).map(p=>p.productId),expected);
 assert.deepEqual(holidayPriority(rows,hidden,settings),expected.map(String));
 assert.deepEqual(holidayPriority(rows,hidden,{mode:"off"}),[]);
 assert.deepEqual(holidayPriority(rows,hidden,settings,new Date(),"off"),[]);
 const season=readFileSync(new URL("../assets/seasonal/season.js",import.meta.url),"utf8");
 new vm.Script(season);
 assert.match(season,/holidayItems\(data.products,hidden,config\)/);
 assert.match(season,/home\.prepend\(section\)/);
 assert.match(script,/holidayPriority\(data.products,hidden,config,new Date\(\),preview\)/);
 for(const generator of ["generate-vk-yml.mjs","generate-yandex-yml.mjs"]){
  const src=readFileSync(new URL(generator,import.meta.url),"utf8");
  assert.match(src,/holidayPriority\(catalog.products,hidden,settings\)/);
 }
});
test("holiday policy respects dates and time in Ulyanovsk",()=>{
 const config={mode:"auto",from:"2026-12-05",through:"2027-01-14"};
 assert.equal(holidayEnabled(config,new Date("2026-12-04T20:00:00Z")),true);
 assert.equal(holidayEnabled(config,new Date("2026-12-04T19:59:59Z")),false);
 assert.equal(holidayEnabled(config,new Date("2027-01-14T20:00:00Z")),false);
 assert.equal(holidayEnabled({mode:"off"},new Date(),"newyear"),true);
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

test("gift hint is compact, offers tones, shares directly and closes accessibly",()=>{
 const product=script.slice(script.indexOf("function openProduct("),script.indexOf("function setCategoryAndGo("));
 const hint=product.indexOf('class="secondary hint-action"');
 assert.ok(hint>product.indexOf('class="detail-price-row"')&&hint<product.indexOf("renderDetailFacts(p)")&&hint<product.indexOf("renderDetailCare(p)"));
 assert.match(product,/onclick="closeSharePanel\(true\)"/);
 assert.match(product,/aria-controls="sharepanel" aria-expanded="false"/);
 assert.match(product,/onclick="shareProductLink\(\)"/);
 assert.match(product,/id="sharetext" class="hidden"/);
 assert.match(product,/onclick="quickCheckout\(detailProductId\)">Заказать/);
 const states=[],fields={};
 const buttons=[{classList:{contains:k=>k==="hint-action"},setAttribute:(k,v)=>states[0]=v},{classList:{contains:k=>k==="bouquet-share-action"},setAttribute:(k,v)=>states[1]=v}];
 const el=id=>fields[id]??(fields[id]={classList:{add(){},remove(){},toggle(){}},value:"",textContent:""});
 const state={products:[{id:"1"}],detailProductId:"1",catalogState:"ready",shareData:null,shareMode:null,bouquetMessage:(p,m,t)=>({text:t||m,full:"test"}),document:{getElementById:el,querySelectorAll:()=>buttons}};
 vm.runInNewContext(slice("function openSharePanel(","async function copyBouquet(")+"\nthis.open=openSharePanel;this.close=closeSharePanel;this.tone=changeHintTone",state);
 state.open("hint");assert.deepEqual(states,["true","false"]);state.tone("gentle");assert.equal(fields.sharepreview.textContent,"gentle");state.open("share");assert.deepEqual(states,["false","true"]);state.close();assert.deepEqual(states,["false","false"]);assert.equal(state.shareData,null);
});
test("all gift hint tones retain only the public product link",()=>{
 const f=vm.runInNewContext(slice("const PUBLIC_STOREFRONT=","let shareData=")+"\n({bouquetMessage})",{URL});
 const p={id:"123",name:"Белое солнце",phone:"private"};
 const messages=["playful","gentle","direct"].map(t=>f.bouquetMessage(p,"hint",t));
 assert.equal(new Set(messages.map(m=>m.text)).size,3);
 for(const m of messages){assert.match(m.full,/Белое солнце/);assert.equal(m.url,"https://rr1ckk.github.io/Flowera-max/?bouquet=123");assert.ok(!m.full.includes("private"));assert.ok(m.full.endsWith(m.url));}
});

test("warm palette reduces dark green surfaces and preserves navigation and logo",()=>{
 assert.match(html,/--linen:#222622!important;--white:#353934!important/);
 assert.equal((html.match(/--linen:#222622!important/g)||[]).length,1);
 assert.match(html,/#home-shortcuts \.help-choice\{background:#f0ded1/);
 assert.match(html,/#home-shortcuts \.remember-home\{background:#e2e9dc/);
 assert.match(html,/\.bottom-nav button\.nav-active>span\{background:var\(--warm-surface\)!important/);
 assert.equal((html.match(/data-screen="(?:home-shortcuts|catalog|favorites|cart|profile)"/g)||[]).length,5);
 assert.match(html,/assets\/flowera-logo-horizontal\.svg/);
 assert.match(html,/font-family:"Nunito"/);
});

test("product category and availability use paired colors in dark and light themes",()=>{
 const css=html.slice(html.indexOf('<style id="flowera-category-contrast">'),html.indexOf('<style id="flowera-brand-balance-v2">'));
 assert.match(css,/#productdetail \.detail-category\{background:#f0ded1!important;color:#533c2d!important;-webkit-text-fill-color:#533c2d!important/);
 assert.match(css,/@layer flowera-adaptive\s*\{\s*@media\(prefers-color-scheme:dark\)/);
 assert.match(css,/#productdetail \.detail-category\{background:var\(--dark-soft\)!important;color:var\(--ink\)!important;-webkit-text-fill-color:var\(--ink\)!important/);
 const lum=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
 for(const [bg,fg] of [["f0ded1","533c2d"],["3C403B","EFE8D8"]]){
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


test("browser handoff recovers from copy and navigation failure and never claims receipt",async()=>{
 const nodes=new Map();
 const field=id=>{
  if(!nodes.has(id))nodes.set(id,{value:"synthetic order",open:false,disabled:false,
   classList:{toggle(){},contains(){return false}},
   querySelector(){return this},addEventListener(k,v){this[k]=v},closest(){return field("orderalternatives")},focus(){},select(){},setSelectionRange(a,z){this.selectionEnd=z}});
  return nodes.get(id);
 };
 let copied="",opened=0,failCopy=false,failNav=false;
 const navigator={clipboard:{async writeText(t){if(failCopy)throw Error();copied=t}}};
 const document={hidden:false,execCommand(){return false},addEventListener(k,v){this[k]=v}};
 const window={location:{assign(url){assert.equal(url,"https://max.ru/id732811954585_bot");if(failNav)throw Error();opened++}},addEventListener(k,v){this[k]=v}};
 vm.runInNewContext(slice("async function copyOrderText()","field(\"shareordermax\").addEventListener"),{field,navigator,document,window,toast(){}});
 const click=()=>field("copyopenmax").click(),status=()=>field("maxorderstatus").textContent;
 await click();assert.equal(copied,"synthetic order");assert.equal(opened,1);assert.match(status(),/ещё не отправлена/);
 document.hidden=true;document.visibilitychange();assert.match(status(),/ещё не отправлена/);
 document.hidden=false;document.visibilitychange();assert.match(status(),/Проверьте чат Flowera/);
 failNav=true;await click();assert.match(status(),/Не удалось открыть MAX/);assert.equal(field("orderalternatives").open,true);
 failCopy=true;field("orderalternatives").open=false;await click();assert.equal(opened,1);assert.equal(field("orderalternatives").open,true);assert.match(status(),/вручную/);
 assert.equal(field("copyopenmax").disabled,false);
});


test("MAX history return rebuilds only a valid manual draft, once, with no contact data in history",()=>{
 const state={DIRECT_ORDER_ENABLED:false,ORDER_DRAFT_STORAGE_KEY:"draft",orderDraftFields:["phone","address","method"],
  fields:{phone:{type:"tel",value:"+70000000000"},address:{type:"text",value:"Synthetic address"},method:{type:"select-one",value:"Самовывоз"}},
  entries:[{p:{id:"123",price:1190,name:"Мини ёлочка"},q:1}],calls:[],valid:true,storageAvailable:true};
 state.field=id=>state.fields[id];
 state.sessionStorage={getItem:()=>state.storageAvailable?JSON.stringify(Object.fromEntries(Object.entries(state.fields).map(([id,el])=>[id,el.value]))):null};
 state.window={history:{state:{unrelated:"keep"},replaceState(value){this.state=value}}};
 state.cartEntries=()=>state.entries;
 state.showSection=id=>state.calls.push("screen:"+id);
 state.toast=message=>state.calls.push("toast:"+message);
 state.syncDelivery=()=>{};state.validateOrder=()=>{};
 state.orderForm={checkValidity:()=>state.valid};
 state.prepareManualOrder=entries=>{state.calls.push("prepare:"+entries[0].p.id);return true};
 state.setMaxOrderStatus=message=>state.calls.push("status:"+message);
 vm.runInNewContext(slice("function maxReturnQuote(","function showMaxFallback()")+"\nthis.remember=rememberMaxReturn;this.restore=restoreMaxReturnAfterCatalog;this.take=takeMaxReturn;",state);
 const history=state.window.history;
 state.remember();
 assert.ok(history.state.floweraMaxReturn);
 assert.doesNotMatch(JSON.stringify(history.state),/70000000000|Synthetic address|Самовывоз/);
 state.restore();state.restore();
 assert.deepEqual(state.calls.slice(0,2),["screen:checkout","prepare:123"]);
 assert.match(state.calls[2],/^status:Проверьте чат Flowera/);
 assert.equal(state.calls.length,3);
 assert.equal(history.state.unrelated,"keep");assert.equal(history.state.floweraMaxReturn,undefined);
 for(const change of [
  ()=>{state.entries[0].p.price=1390},
  ()=>{state.entries[0].q=2},
  ()=>{state.entries=[]},
  ()=>{state.valid=false},
  ()=>{state.DIRECT_ORDER_ENABLED=true}
 ]){
  state.entries=[{p:{id:"123",price:1190,name:"Мини ёлочка"},q:1}];state.valid=true;state.DIRECT_ORDER_ENABLED=false;
  state.calls=[];state.remember();change();state.restore();
  assert.ok(!state.calls.some(x=>x.startsWith("prepare:")||x.startsWith("status:")));
  assert.equal(history.state.floweraMaxReturn,undefined);
 }
 state.DIRECT_ORDER_ENABLED=false;state.entries=[{p:{id:"123",price:1190,name:"Мини ёлочка"},q:1}];
 state.calls=[];state.remember();history.state.floweraMaxReturn.at-=31*60*1000;state.restore();assert.deepEqual(state.calls,[]);
 state.storageAvailable=false;state.remember();assert.equal(history.state.floweraMaxReturn,undefined);
});

test("flower fate obeys budget and avoids repeating the last bouquet when alternatives exist",()=>{
 const choose=vm.runInNewContext(slice("function chooseFlowerFate(","let pickerSelection=")+"\nchooseFlowerFate");
 const items=[{id:"1",name:"Маме",description:"Нежные розы",price:2000,image:"https://example.invalid/a.jpg"},{id:"2",name:"Нежный",price:3000,image:"https://example.invalid/b.jpg"},{id:"3",name:"Маме",price:6000,image:"https://example.invalid/c.jpg"},{id:"4",name:"Яркий",price:2000,image:"https://example.invalid/d.jpg"}];
 const ranked=ranking(items,3500,"mother","any");
 let first=choose(ranked,[],()=>0),second=choose(ranked,first.seen,()=>0),third=choose(ranked,second.seen,()=>0);
 assert.equal(first.choice.id,"1");assert.equal(second.choice.id,"2");assert.equal(third.choice.id,"1");
 assert.ok([first,second,third].every(x=>x.choice.price<=3500));
 assert.equal(choose([],[],()=>0).choice,null);
 assert.equal(choose(ranking([items[3]],3500,"mother","any"),[],()=>0).choice.id,"4");
});
test("randomizer remains inside picker and does not invent availability",()=>{
 assert.match(html,/id="fate-trigger" type="button"/);
 assert.match(script,/Из каталога, в пределах вашего бюджета\. Наличие уточним/);
 assert.match(script,/fateSeen=\[\];fateId=null;renderPicker\(\)/);
});

test("postcard options use local phrases and keep sensitive occasions respectful",()=>{
 const options=vm.runInNewContext(slice("const CARD_LINES=","let cardLast=")+"\npostcardOptions");
 const combinations=new Set();
 for(const who of ["any","love","mother","friend","colleague"])for(const event of ["any","birthday","love","thanks","sorry"])for(const tone of ["soft","fun"]){
  const pool=options(who,event,tone);assert.ok(pool.length>0);for(const text of pool){assert.ok(text.length<=300);combinations.add(text);}
 }
 assert.ok(combinations.size>=300);
 assert.deepEqual(Array.from(options("love","sorry","fun")),Array.from(options("love","sorry","soft")));
 assert.deepEqual(Array.from(options("colleague","birthday","fun")),Array.from(options("colleague","birthday","soft")));
 assert.equal(options("unknown","any","soft").length,0);
});
test("postcard is optional, editable and distinct from delivery note",()=>{
 assert.match(html,/id="postcard-tools" class="hidden"/);
 assert.match(html,/id="postcardtext" maxlength="300"/);
 assert.match(script,/if\(field\("postcard"\).checked&&value\("postcardtext"\)\)lines.push\("Текст открытки: "/);
 assert.match(script,/lines.join\("\\n"\).length>4000/);
});

import "./postcard-words.test.mjs";

test("order finish prioritizes one primary action and collapses fallback controls",()=>{
 const result=html.slice(html.indexOf('<section id="resultscreen"'),html.indexOf('<section class="panel" id="about"'));
 const details=result.slice(result.indexOf('<details class="result-preview"'),result.indexOf("</details>"));
 assert.match(result,/Заявка готова, но ещё не отправлена/);
 assert.match(result,/id="copyopenmax" type="button">Скопировать и открыть MAX/);
 assert.match(result,/id="shareordermax" class="primary hidden" type="button">Выбрать чат в MAX/);
 assert.match(details,/id="copybtn"/);assert.match(details,/Открыть чат Flowera/);assert.match(details,/id="ordertext"/);
 assert.doesNotMatch(details,/<details[^>]*\sopen(?:\s|>)/);
 assert.match(result,/class="finish-call" href="tel:/);
 assert.match(result,/class="finish-links"/);
 assert.match(script,/field\("orderalternatives"\).open=true/);
 assert.match(script,/field\("orderalternatives"\).open=false/);
});

test("checkout makes direct order primary, and leaves nonessential details optional",()=>{
 const screen=html.slice(html.indexOf('<section id="checkout"'),html.indexOf('<section id="resultscreen"'));
 assert.match(script,/onclick="quickCheckout\(detailProductId\)">Заказать/);
 assert.match(screen,/id="customer"[^>]*autocomplete="name" maxlength="100" placeholder=/);
 assert.match(screen,/id="date" type="date"><\/div>/);
 assert.match(screen,/id="time" type="time"><\/div>/);
 assert.match(screen,/<details id="checkout-extras" class="checkout-extras">/);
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
 assert.match(script,/field\("recipientwrap"\)\.classList\.toggle\("hidden",!delivery\|\|self\)/);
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

test("direct checkout includes card text only when postcard selected",()=>{
 const build=vm.runInNewContext(slice("function buildDirectOrder(","async function requestDirectOrder(")+"\nbuildDirectOrder");
 const read=id=>({postcardtext:"С любовью!",method:"Самовывоз"}[id]||"");
 assert.equal(build([],read,id=>id==="postcard").postcardText,"С любовью!");assert.equal(build([],read,()=>false).postcardText,undefined);
});

test("ambiguous direct checkout retry reuses request key and blocks modified payload",async()=>{
 const {webcrypto}=await import("node:crypto");
 const {TextEncoder}=await import("node:util");
 const data=new Map(),requests=[],messages=[];
 let payload={items:[{id:"1",quantity:1,price:200000}],phone:"+79000000000"};
 const button={disabled:false,textContent:"Отправить заявку"};
 const state={crypto:webcrypto,TextEncoder,sessionStorage:{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},DIRECT_PENDING_KEY:"pending",directOrderBusy:false,orderForm:{querySelector:()=>button,querySelectorAll:()=>[button]},buildDirectOrder:()=>payload,directOrderMessage:s=>messages.push(s),saveOrderDraft:()=>{},requestDirectOrder:async p=>{requests.push(p);return {kind:"unknown"}}};
 vm.runInNewContext(slice("async function submitDirectCheckout(","const ORDER_DRAFT_STORAGE_KEY=")+"\nthis.submit=submitDirectCheckout",state);
 await state.submit([]);await state.submit([]);
 assert.equal(requests.length,2);assert.equal(requests[0].key,requests[1].key);
 assert.equal(button.disabled,false);assert.ok(data.has("pending"));
 payload={...payload,phone:"+79000000001"};await state.submit([]);
 assert.equal(requests.length,2);assert.match(messages.at(-1),/Предыдущая заявка/);
});

test("self delivery uses buyer contacts without leaking a previous recipient",()=>{
 const build=vm.runInNewContext(slice("function buildDirectOrder(","async function requestDirectOrder(")+"\nbuildDirectOrder");
 const fields={method:"Доставка",phone:"+79000000000",customer:"Тест",recipient:"other",recipientphone:"+79000000001",address:"Адрес",date:"2026-12-15",time:"10:00"};
 const data=build([],id=>fields[id]||"",id=>["recipientself","coordinateaddress","coordinatetime"].includes(id),true);
 assert.equal(data.recipientphone,fields.phone);assert.equal(data.recipient,fields.customer);
 assert.equal(data.address,fields.address);assert.equal(data.coordinateAddress,undefined);assert.equal(data.coordinateTime,undefined);
});
test("recipient coordination omits stale address and time only in compatible manual mode",()=>{
 const build=vm.runInNewContext(slice("function buildDirectOrder(","async function requestDirectOrder(")+"\nbuildDirectOrder");
 const fields={method:"Доставка",phone:"+79000000000",recipientphone:"+79000000001",address:"old",date:"2026-12-15",time:"10:00",postcardtext:"Тест открытки"};
 const checked=id=>["coordinateaddress","coordinatetime","postcard"].includes(id);
 const manual=build([],id=>fields[id]||"",checked,true),direct=build([],id=>fields[id]||"",checked);
 assert.equal(manual.address,"");assert.equal(manual.date,"");assert.equal(manual.time,"");assert.equal(manual.coordinateAddress,true);assert.equal(manual.coordinateTime,true);assert.equal(manual.postcardText,"Тест открытки");
 assert.equal(direct.address,"old");assert.equal(direct.date,fields.date);assert.equal(direct.coordinateAddress,undefined);
 assert.match(script,/const canCoordinate=delivery&&!self&&!DIRECT_ORDER_ENABLED/);
 assert.match(script,/Адрес: согласовать с получателем/);
 assert.match(script,/Дата и время: согласовать с получателем/);
 assert.match(html,/class="checkout-dock"/);
});


test("checkout draft contains contact data only in tab session storage; legacy copy is removed",()=>{
 const legacy=new Map([["draft","old-private-data"]]),session=new Map();
 const state={ORDER_DRAFT_STORAGE_KEY:"draft",orderDraftFields:["phone","address"],field:id=>fields[id],
  localStorage:{removeItem:key=>legacy.delete(key),setItem:()=>{throw Error("no persistent contact storage")}},
  sessionStorage:{setItem:(k,v)=>session.set(k,v),getItem:k=>session.get(k)||null,removeItem:k=>session.delete(k)}};
 const fields={phone:{type:"tel",value:"+79000000000"},address:{type:"text",value:"test address"}};
 vm.runInNewContext(slice("function saveOrderDraft()","const CARD_LINES=")+"\nthis.save=saveOrderDraft;this.restore=restoreOrderDraft;",state);
 state.save();assert.equal(JSON.parse(session.get("draft")).phone,"+79000000000");
 assert.equal(legacy.get("draft"),"old-private-data");
 fields.phone.value="";fields.address.value="";state.restore();assert.equal(fields.phone.value,"+79000000000");
 assert.match(script,/try\{localStorage\.removeItem\(ORDER_DRAFT_STORAGE_KEY\)\}catch\{\}/);
 assert.doesNotMatch(script,/localStorage\.(?:setItem|getItem)\(ORDER_DRAFT_STORAGE_KEY/);
 assert.equal((script.match(/sessionStorage\.removeItem\(ORDER_DRAFT_STORAGE_KEY\)/g)||[]).length,2);
 assert.match(script,/const DIRECT_ORDER_ENABLED=false;/);
});

test("approved brand uses explicit light and dark image assets with the original vector fallback",()=>{
 assert.match(html,/<picture class="brand-picture"><source media="\(prefers-color-scheme: dark\)" srcset="assets\/flowera-brand-dark.png"><source srcset="assets\/flowera-brand-light.png"><img class="brand-logo" src="assets\/flowera-logo-horizontal.svg"/);
 assert.match(html,/#homeheader \.brand-lockup \.brand-logo\{filter:none!important\}/);
 for(const name of ["flowera-brand-light.png","flowera-brand-dark.png","flowera-delivery-light.png","flowera-delivery-dark.png"]){
  const png=readFileSync(new URL("../assets/"+name,import.meta.url));
  assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  assert.ok(png.length<100000);
 }
});

test("receipt method choices require explicit selection and keep the existing select as the source of truth",()=>{
 const screen=html.slice(html.indexOf('<section id="checkout"'),html.indexOf('<section id="resultscreen"'));
 assert.match(screen,/<fieldset id="methodchoices" class="method-choices hidden" disabled>/);
 assert.match(screen,/<select id="method" required><option value="">/);
 assert.match(screen,/<input id="methoddelivery" type="radio" name="receipt-method" value="Доставка"[^>]+ required>/);
 assert.match(screen,/<input id="methodpickup" type="radio" name="receipt-method" value="Самовывоз" required>/);
 assert.doesNotMatch(screen,/<input id="method(?:delivery|pickup)"[^>]+ checked/);
 assert.match(screen,/id="deliverynote" class="delivery-note hidden"/);
 const fields={};const listeners={};
 const el=(id,extra={})=>{
  const classes=new Set(["hidden"]);
  return fields[id]={...extra,classList:{add:c=>classes.add(c),remove:c=>classes.delete(c),toggle:(c,yes)=>yes?classes.add(c):classes.delete(c),contains:c=>classes.has(c)},addEventListener:(type,fn)=>listeners[type]=fn};
 };
 el("method",{value:"",required:true});el("methodfallback").classList.remove("hidden");
 el("methodchoices",{disabled:true});
 const delivery=el("methoddelivery",{id:"methoddelivery",value:"Доставка",checked:false});
 const pickup=el("methodpickup",{id:"methodpickup",value:"Самовывоз",checked:false});
 el("deliverynote");
 const state={field:id=>fields[id],directOrderBusy:false};
 vm.runInNewContext(slice("function syncMethodChoices()","function syncDelivery()")+"\nthis.init=initMethodChoices;this.sync=syncMethodChoices;",state);
 state.init();state.sync();
 assert.equal(fields.method.required,false);
 assert.equal(fields.methodchoices.disabled,false);
 assert.equal(fields.methodchoices.classList.contains("hidden"),false);
 assert.equal(fields.methodfallback.classList.contains("hidden"),true);
 assert.equal(delivery.checked,false);assert.equal(pickup.checked,false);
 assert.equal(fields.deliverynote.classList.contains("hidden"),true);
 // Target/fieldset input event occurs before the existing order form sync.
 delivery.checked=true;listeners.input({target:delivery});state.sync();
 assert.equal(fields.method.value,"Доставка");
 assert.equal(fields.deliverynote.classList.contains("hidden"),false);
 pickup.checked=true;listeners.change({target:pickup});state.sync();
 assert.equal(fields.method.value,"Самовывоз");
 assert.equal(delivery.checked,false);
 assert.equal(fields.deliverynote.classList.contains("hidden"),true);
 // Draft restore uses the select, not an independent radio state.
 fields.method.value="Доставка";state.sync();
 assert.equal(delivery.checked,true);assert.equal(pickup.checked,false);
 assert.equal(fields.deliverynote.classList.contains("hidden"),false);
 state.directOrderBusy=true;pickup.checked=true;listeners.change({target:pickup});state.sync();
 assert.equal(fields.method.value,"Доставка");
 // Reset must clear both choices and conceal the delivery note.
 state.directOrderBusy=false;fields.method.value="";state.sync();
 assert.equal(delivery.checked,false);assert.equal(pickup.checked,false);
 assert.equal(fields.deliverynote.classList.contains("hidden"),true);
});

test("Samsung contrast fallback is separate from the approved light and dark logos",()=>{
 assert.match(html,/SamsungBrowser\\\//);
 assert.match(html,/flowera-samsung-contrast/);
 assert.match(html,/\.brand-adaptive\{display:block!important;mix-blend-mode:difference!important/);
 assert.match(html,/\.delivery-adaptive-mark\{mix-blend-mode:difference!important/);
 assert.match(html,/class="delivery-adaptive-arrow" src="assets\/flowera-delivery-arrow.png"/);
 for(const name of ["flowera-brand-contrast.png","flowera-delivery-contrast.png","flowera-delivery-arrow.png"]){
  const png=readFileSync(new URL("../assets/"+name,import.meta.url));
  assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  assert.ok(png.length<100000);
 }
});


test("shared switch tokens retain contrast against both reference themes",()=>{
 const vars=Object.fromEntries([...html.matchAll(/--(switch-off|switch-on|switch-thumb-off|switch-thumb-on|switch-on-edge):#([0-9a-f]{6})/gi)].map(m=>[m[1],m[2]]));
 assert.deepEqual(vars,{"switch-off":"81776B","switch-on":"C88A58","switch-thumb-off":"FFFAF2","switch-thumb-on":"253326","switch-on-edge":"805334"});
 const l=h=>[0,2,4].map(i=>parseInt(h.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
 const contrast=(a,b)=>(Math.max(l(a),l(b))+.05)/(Math.min(l(a),l(b))+.05);
 for(const [a,b] of [[vars["switch-off"],"EFE8D8"],[vars["switch-off"],"222622"],[vars["switch-thumb-off"],vars["switch-off"]],[vars["switch-thumb-on"],vars["switch-on"]],[vars["switch-on-edge"],"EFE8D8"],[vars["switch-on"],"222622"]])assert.ok(contrast(a,b)>=3,`switch contrast ${a}/${b}`);
 assert.match(html,/\.toggle-line input\[type=checkbox\]:checked::before\{background:var\(--switch-thumb-on\)!important\}/);
 assert.match(html,/prefers-reduced-motion: reduce/);
});

test("link previews use opaque standalone Flowera brand artwork, not delivery artwork",()=>{
 const head=html.split("</head>")[0];
 const imageUrl="https://rr1ckk.github.io/Flowera-max/assets/flowera-social-card-v1.png";
 for(const property of ["og:image","twitter:image"]){
  const name=property.startsWith("og:")?"property":"name";
  assert.ok(head.includes(`<meta ${name}="${property}" content="${imageUrl}">`));
 }
 assert.ok(head.includes('<meta property="og:title" content="Flowera — цветы рядом">'));
 assert.ok(head.includes('<meta property="og:image:width" content="1200">'));
 assert.ok(head.includes('<meta property="og:image:height" content="630">'));
 assert.ok(head.includes('<link rel="icon" type="image/png" sizes="192x192" href="assets/flowera-catalog-icon-v1.png">'));
 assert.doesNotMatch(head.match(/<meta (?:property|name)="(?:og:|twitter:)[^"]+"[^>]*>/g).join(" "),/flowera-delivery|цветы в пути/);
 for(const [file,w,h] of [["flowera-social-card-v1.png",1200,630],["flowera-catalog-icon-v1.png",192,192]]){
  const png=readFileSync(new URL("../assets/"+file,import.meta.url));
  assert.equal(png.subarray(1,4).toString(),"PNG");
  assert.equal(png.readUInt32BE(16),w);assert.equal(png.readUInt32BE(20),h);
  assert.equal(png[25],2,"truecolor RGB without alpha channel");
  assert.equal(png.includes(Buffer.from("tRNS")),false);
 }
});


// Regression: bounded image recovery and catalog freshness.
test("photo recovery retries once, then uses only another same-offer photo",()=>{
 const timers=[],assigned=[];
 const state={setTimeout:fn=>timers.push(fn),products:[{id:"1",images:["https://example.test/a.jpg","https://example.test/b.jpg"]},{id:"2",images:["https://example.test/other.jpg"]}]};
 const f=vm.runInNewContext(slice("const photoRetries=","function productCard(")+"\n({retryStorefrontPhoto,productCoverError,formatCatalogSync})",state);
 const img={isConnected:true,getAttribute:()=>"https://example.test/a.jpg",set src(v){assigned.push(v)},parentElement:{classList:{add:v=>assigned.push(v)}},remove:()=>assigned.push("removed")};
 f.productCoverError(img,"1","shelf");f.productCoverError(img,"1","shelf");assert.equal(timers.length,1);
 timers.shift()();assert.deepEqual(assigned,["https://example.test/a.jpg"]);
 f.productCoverError(img,"1","shelf");timers.shift()();assert.deepEqual(assigned,["https://example.test/a.jpg","https://example.test/b.jpg"]);
 f.productCoverError(img,"1","shelf");f.productCoverError(img,"1","shelf");assert.deepEqual(assigned,["https://example.test/a.jpg","https://example.test/b.jpg","image-missing","removed"]);assert.equal(timers.length,0);
 const detached={...img,isConnected:false};f.retryStorefrontPhoto(detached,[],()=>assert.fail("detached image should not render fallback"));timers.shift()();assert.equal(assigned.length,4);
 assert.match(f.formatCatalogSync("2026-12-26T12:56:18.210Z"),/16:56/);
 assert.equal(f.formatCatalogSync("bad"),"Дата обновления неизвестна");
});
test("budget cards hide counts, catalog uses actual sync timestamp and cache-busting URL",()=>{
 assert.match(slice("function renderBudgetCollections(","function openBudgetCollection("),/note\.textContent=collection\.label;/);
 assert.doesNotMatch(slice("function renderBudgetCollections(","function openBudgetCollection("),/list\.length\+.*поз/);
 assert.match(script,/catalogsynctime.*formatCatalogSync\(data\.syncedAt\)/);
 assert.match(script,/flowera-catalog-draft\.json\?v="\+Date\.now\(\),\{cache:"no-store"\}/);
});
