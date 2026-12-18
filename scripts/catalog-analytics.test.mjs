import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../assets/catalog-analytics.js", import.meta.url), "utf8");
const root = "https://rr1ckk.github.io/Flowera-max/";
function setup({url=root, mode=null, max=false, failStorage=false, opened=null}={}) {
  const handlers = {}, scripts = [], stored = new Map(), reloads = [];
  if(mode) stored.set("flowera_catalog_analytics_consent_v1",mode);
  const el = key => ({hidden:true, textContent:"", addEventListener:(type,fn)=>handlers[key+":"+type]=fn});
  const banner = el("banner"), settings = el("settings");
  banner.querySelector = s => el(s);
  const window = max ? {WebApp:{initData:"synthetic-private-launch"}} : {};
  const detail = {classList:{contains:cls=>cls==="hidden" && opened?.hidden===true}};
  const document = {getElementById:id=>id==="productdetail"?detail:id.endsWith("settings")?settings:banner,
    referrer:"https://vk.com/private?token=synthetic", createElement:()=>({}),
    head:{append:script=>scripts.push(script)}, addEventListener:(type,fn)=>handlers[type]=fn};
  const localStorage = {getItem:k=>{if(failStorage)throw Error();return stored.get(k)},setItem:(k,v)=>{if(failStorage)throw Error();stored.set(k,v)}};
  const storefront = opened ? {detailProductId:opened.id,products:opened.products} : {};
  vm.runInNewContext(source,{...storefront,URL,window,document,localStorage,location:{href:url,reload:()=>reloads.push(true)}});
  return {banner,settings,scripts,stored,reloads,window,
    clicks:()=>Array.from(window.ym?.a||[],a=>Array.from(a)),
    accept:()=>handlers["[data-analytics-accept]:click"]?.(),
    decline:()=>handlers["[data-analytics-decline]:click"]?.(),
    toggle:()=>handlers["settings:click"]?.(),
    contact:(href,privateSection=false)=>handlers.click?.({target:{closest:()=>({getAttribute:()=>href,closest:()=>privateSection?{}:null})}})};
}
test("no vendor call or tracking before consent",()=>{
  const a=setup(); assert.equal(a.banner.hidden,false);assert.equal(a.scripts.length,0);
  a.window.FloweraCatalogAnalytics.product("123","Букет");
  a.contact("tel:+79050351489");
  assert.deepEqual(a.clicks(),[]);
});
test("accept sends one init; records public product only; preserves campaign source",()=>{
  const a=setup({url:root+"?utm_source=vk&bouquet=123"});
  a.accept();a.accept();
  assert.equal(a.scripts.length,1);assert.equal(a.scripts[0].src,"https://mc.yandex.ru/metrika/tag.js?id=115131815");
  const c=a.clicks(); assert.equal(c[0][0],115131815);assert.equal(c[0][1],"init");
  for(const k of ["webvisor","clickmap","ecommerce","trackLinks","accurateTrackBounce"])assert.equal(c[0][2][k],false);
  assert.equal(c[0][2].url,root+"?utm_source=vk&bouquet=123");assert.equal(c[0][2].referrer,"https://vk.com/");
  a.window.FloweraCatalogAnalytics.product("123","Букет");a.window.FloweraCatalogAnalytics.product("invalid","ignored");
  assert.equal(a.clicks().length,2);assert.equal(a.clicks()[1][2].bouquet_view,"Букет");
});
test("decline blocks vendor across sessions; user can change mind",()=>{
  const a=setup();a.decline();assert.equal(a.scripts.length,0);assert.equal(a.banner.hidden,true);
  const b=setup({mode:"no"});assert.equal(b.banner.hidden,true);assert.equal(b.scripts.length,0);
  b.toggle();assert.equal(b.scripts.length,1);
});
test("consenting return visits initialize automatically",()=>assert.equal(setup({mode:"yes"}).scripts.length,1));
test("revoke stops tracking before reload",()=>{
  const a=setup({mode:"yes"});a.toggle();assert.equal(a.reloads.length,1);
  a.contact("tel:+79050351489");assert.deepEqual(a.clicks().map(c=>c[1]),["init","destruct"]);
});
test("MAX, unknown query, fragments and non-catalog pages are not measured",()=>{
  for(const options of [{max:true},{url:root+"?initData=private"},{url:root+"#private"},{url:"https://rr1ckk.github.io/Flowera-max/manager.html"},{url:"https://example.com/Flowera-max/"}]){
    const a=setup({...options,mode:"yes"});assert.equal(a.scripts.length,0);assert.equal(a.banner.hidden,true);
  }
});
test("only explicit public contact clicks are goals, not private results or unrelated links",()=>{
  const a=setup({mode:"yes"});
  a.contact("tel:+79050351489");a.contact("https://max.ru/id732811954585_bot");
  a.contact("tel:+79050351489",true);a.contact("https://somewhere.invalid");
  assert.deepEqual(a.clicks().slice(1).map(c=>c[2]),["flowera_call","flowera_max"]);
});
test("unavailable localStorage still defaults to no tracking and permits explicit consent",()=>{
  const a=setup({failStorage:true});assert.equal(a.scripts.length,0);a.accept();assert.equal(a.scripts.length,1);
});

const feedLink=root+"?bouquet=123&utm_source=yandex_business&utm_medium=product_feed&utm_campaign=flowera_local";
const opened={id:"123",products:[{id:"123",name:"Живая ёлочка",privateField:"ignore-me"}]};
const views=a=>a.clicks().filter(c=>c[1]==="params").map(c=>c[2].bouquet_view);
test("fast and late catalog analytics each count a real deep link exactly once",()=>{
  for(const url of [feedLink,root+"?bouquet=123"]){
    const late=setup({url,mode:"yes",opened});
    const early=setup({url,mode:"yes"});
    early.window.FloweraCatalogAnalytics.product("123","Живая ёлочка");
    for(const a of [early,late]){
      assert.deepEqual(views(a),["Живая ёлочка"]);
      assert.equal(a.clicks()[0][2].url,url);
      assert.doesNotMatch(JSON.stringify(a.clicks()),/ignore-me/);
    }
  }
});
test("late analytics waits for consent and ignores hidden, absent, unrelated and MAX products",()=>{
  const pending=setup({url:feedLink,opened});
  assert.deepEqual(pending.clicks(),[]);
  pending.accept();pending.accept();
  assert.deepEqual(views(pending),["Живая ёлочка"]);
  for(const input of [{mode:"no"},{max:true},{opened:{...opened,hidden:true}},
    {opened:{...opened,products:[]}},{opened:{...opened,id:"321"}},
    {url:root},{url:feedLink+"&initData=private"}]){
    const a=setup({url:feedLink,opened,mode:"yes",...input});
    assert.deepEqual(views(a),[]);
  }
});
