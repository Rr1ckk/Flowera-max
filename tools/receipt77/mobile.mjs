import {randomBytes} from "node:crypto";
import {createOrderService,digestOrder,orderKey} from "../../scripts/order-service.mjs";
import {cabinetCss,cabinetStyleHash} from "../../scripts/cloud-cabinet-ui.mjs";
const sku="98000000000000000001";
const catalog={products:[{productId:sku,name:"ТЕСТ",floweraPrice:1500,floweraCategory:"Монобукеты",
  isActive:true,reviewStatus:"price_approved",images:["https://example.invalid/test"]}]};
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY",
  "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex"};
const closed={statusCode:403,headers,body:"Closed"};
function page(review){
  const nonce=randomBytes(18).toString("hex");
  return {statusCode:200,headers:{...headers,"Content-Type":"text/html; charset=utf-8",
    "Content-Security-Policy":`default-src 'none'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; style-src ${cabinetStyleHash}; script-src 'nonce-${nonce}'`},
    body:`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${cabinetCss}</style>
    <main class="fl-shell"><h1>${review?"Тестовый кабинет":"Тестовый самовывоз"}</h1>
    <p>ТЕСТ · 1 букет · 1 500 ₽ · Без оплаты и сборки</p>
    <label>Одноразовый код <input type="password" autocomplete="off" maxlength="64"></label>
    <button type="button">${review?"Проверить заявку":"Отправить тест"}</button><p role="status"></p></main>
    <script nonce="${nonce}">const input=document.querySelector("input"),out=document.querySelector("[role=status]");
    document.querySelector("button").onclick=async function(){
      if(!/^[a-f0-9]{64}$/.test(input.value)){out.textContent="Проверьте код";return}
      this.disabled=true;const body=input.value;input.value="";
      try{const r=await fetch(location.pathname,{method:"POST",headers:{"Content-Type":"text/plain"},body,credentials:"omit",redirect:"error",cache:"no-store"});
      if(!r.ok)throw Error();const data=await r.json();out.textContent="Самовывоз · "+data.number}
      catch{out.textContent="Нет подтверждения. Не повторяйте отправку."}
    }</script></html>`};
}
export function validOrigin(value){
  return typeof value==="string" && /^https:\/\/[a-z0-9]{20}\.[a-z0-9]{8}\.apigw\.yandexcloud\.net$/.test(value);
}
export function mobile({enabled,origin,id,db}){
  return async e=>{
    try{
      if(enabled!==true||typeof id!=="string"||!orderKey.test(id)||
        !validOrigin(origin)||
        e.version!=="2.0"||!["/pickup","/review"].includes(e.rawPath)||e.rawQueryString)return closed;
      const review=e.rawPath==="/review",method=e.requestContext.http.method;
      if(method==="GET")return page(review);
      if(method!=="POST"||e.headers.origin!==origin||e.headers["content-type"]!=="text/plain"||
        e.isBase64Encoded||typeof e.body!=="string"||!/^[a-f0-9]{64}$/.test(e.body))return closed;
      const hash=digestOrder(e.body);
      if(review){
        if(!await db.review(hash))return closed;
      }else{
        const submit=createOrderService({catalog,store:{find:()=>null,
          create:async({key,total,fingerprint})=>key===id&&total===150000&&await db.receive(hash)
            ?{order_id:key,total,fingerprint,status:"received"}:null}});
        await submit({key:id,method:"Самовывоз",phone:"+70000000000",
          items:[{id:sku,price:150000,quantity:1}]});
      }
      return {statusCode:200,headers:{...headers,"Content-Type":"application/json"},
        body:JSON.stringify({number:"FL-"+id.toUpperCase(),total:150000,method:"Самовывоз"})};
    }catch{return closed}
  };
}
