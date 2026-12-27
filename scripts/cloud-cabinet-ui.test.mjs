import test from "node:test";
import assert from "node:assert/strict";
import {homeResponse, useLegacyOverview, cabinetCss, cabinetStyleHash, cabinetBrand} from "./cloud-cabinet-ui.mjs";
import {createHash} from "node:crypto";
import {createCloudOrders} from "./cloud-orders.mjs";
const owner={id:"owner",role:"owner",name:"Макс"},founder={id:"founder",role:"owner",name:"Анна"},florist={id:"florist1",role:"florist",name:"Флорист"};
test("owner login redirect and unknown query use actual home, not old dummy tiles",()=>{
 for(const q of ["","login=complete","login=complete&other=1","marketing=8","view=unknown"])assert.equal(useLegacyOverview(owner,q),false);
 for(const q of ["view=overview","marketing=7","marketing=30","marketing=90"])assert.equal(useLegacyOverview(owner,q),true);
 assert.equal(useLegacyOverview(founder,"view=overview"),false);
 assert.equal(useLegacyOverview(florist,"marketing=7"),false);
});
test("working dashboard tiles match role and CSP",()=>{
 for(const actor of [owner,founder,florist,{id:"manager",role:"manager",name:"Менеджер"}]){
 const response=homeResponse(actor),html=response.body;
 assert.match(html,/<a class="fl-tile" href="\/cabinet\/orders"/);
 assert.equal(html.includes('class="fl-tile" href="/cabinet/finance"'),actor.role!=="florist");
 assert.equal(html.includes('class="fl-tile" href="/cabinet/staff"'),actor.role==="owner");
 assert.equal(html.includes('class="fl-tile" href="/cabinet?view=overview"'),actor.id==="owner");
 assert.doesNotMatch(html,/Не подключено|Сводка сотрудников временно недоступна/);
 assert.equal(response.headers["Cache-Control"],"no-store");
 assert.ok(response.headers["Content-Security-Policy"].includes(cabinetStyleHash));
 assert.equal(cabinetStyleHash,"'sha256-"+createHash("sha256").update(cabinetCss).digest("base64")+"'");
 }
});
test("empty order page explains duty and unavailable ready shelf without fake controls",async()=>{
 const api=createCloudOrders({store:{list:async()=>[],florists:async()=>[],duty:async()=>null,stock:async()=>[]},staff:{session:async()=>owner},tokenOf:()=> "a".repeat(43),cabinetOrigin:"https://cabinet.example.invalid",storefrontOrigin:"https://shop.example.invalid"});
 const result=await api.route({version:"2.0",rawPath:"/cabinet/orders",requestContext:{http:{method:"GET"}},headers:{}});
 assert.equal(result.statusCode,200);
 assert.match(result.body,/Смена не открыта/);assert.match(result.body,/Нет активных флористов/);
 assert.match(result.body,/href="\/cabinet\/staff">Управление сотрудниками/);
 assert.match(result.body,/Заказов пока нет/);assert.match(result.body,/Обычные букеты собираются под заказ/);
 assert.doesNotMatch(result.body,/name="reconcile"|name="sale"/);
});

test("personal greetings follow authenticated owner ID, not stored name",()=>{
 assert.match(homeResponse({...owner,name:"Владелец"}).body,/<h1>Привет, Макс!<\/h1>/);
 assert.match(homeResponse(founder).body,/<h1>Привет, Аня!<\/h1>/);
 assert.match(homeResponse(florist).body,/<h1>Здравствуйте, Флорист!<\/h1>/);
 assert.doesNotMatch(homeResponse({...florist,id:"owner"}).body,/Привет, Макс!/);
});

test("orders present useful status and totals without exposing florist prices",async()=>{
 const id="8adf7c90-0f31-4e48-8e94-0a7a9d20a100";
 const row={order_id:id,status:"received",total:250000,notified:true,details:JSON.stringify({contact:{method:"Самовывоз"},items:[{name:"Букет",quantity:1,price:250000}]})};
 for(const actor of [owner,florist]){
 const api=createCloudOrders({store:{list:async()=>[row],florists:async()=>[],duty:async()=>null,stock:async()=>[]},staff:{session:async()=>actor},tokenOf:()=> "a".repeat(43),cabinetOrigin:"https://cabinet.example.invalid",storefrontOrigin:"https://shop.example.invalid"});
 const result=await api.route({version:"2.0",rawPath:"/cabinet/orders",requestContext:{http:{method:"GET"}},headers:{}});
 assert.equal(result.statusCode,200);
 assert.match(result.body,/Заказ · 8ADF7C90/);
 assert.ok(result.body.includes("FL-"+id.toUpperCase()));
 assert.match(result.body,/class="order-state state-received">Принят/);
 assert.equal(result.body.includes('class="order-total"'),actor.role==="owner");
 assert.ok(!result.body.includes('name="to" value="cancelled"')||actor.role==="owner");
 if(actor.role==="owner")assert.ok(result.body.indexOf("Готовые букеты и остатки")>result.body.indexOf("Заказ · 8ADF7C90"));
 }
});

test("HUB branding is scoped to the private cabinet and keeps the original mark",()=>{
 const brand=cabinetBrand();
 assert.match(brand,/class="hub-lockup"><svg[^>]+viewBox="0 0 1179 240"/);
 assert.match(brand,/<span class="hub-word">HUB<\/span>/);
 assert.match(brand,/<small>Рабочий кабинет<\/small>/);
 assert.match(cabinetCss,/\.hub-word\{[^}]+color:#995a34/);
 assert.match(cabinetCss,/prefers-color-scheme:dark\)\{\.hub-word\{color:#edb480/);
 const html=homeResponse(owner).body;assert.match(html,/<title>Главная · Flowera HUB<\/title>/);
 assert.ok(!html.includes("flowera-delivery"));
});


test("catalog editor is available from the home of both authenticated owners only",()=>{
 const editorUrl="https://rr1ckk.github.io/Flowera-max/manager.html";
 const link='class="fl-tile" href="'+editorUrl+'" rel="noreferrer"';
 for(const actor of [owner,founder,florist,{id:"manager",role:"manager",name:"Менеджер"},{id:"founder",role:"florist",name:"Флорист"},{id:"other",role:"owner",name:"Другой"}]){
  const response=homeResponse(actor),html=response.body;
  const allowed=actor.role==="owner"&&["owner","founder"].includes(actor.id);
  assert.equal(html.includes(link),allowed);
  assert.equal(html.includes(editorUrl),allowed);
  assert.equal(html.includes("Публикация отдельно."),allowed);
  if(allowed){
   assert.ok(html.indexOf('class="fl-tile" href="/cabinet/orders"')<html.indexOf(link));
   assert.ok(html.indexOf(link)<html.indexOf('class="fl-tile" href="/cabinet/finance"'));
   assert.match(html,/<strong>Ассортимент<\/strong>/);
  }
  assert.match(response.headers["Content-Security-Policy"],/form-action 'self'/);
  assert.equal(response.headers["Referrer-Policy"],"same-origin");
 }
});
