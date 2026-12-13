import test from "node:test";
import assert from "node:assert/strict";
import {homeResponse, useLegacyOverview, cabinetCss, cabinetStyleHash} from "./cloud-cabinet-ui.mjs";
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
