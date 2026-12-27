// Private mobile editor. Every write goes exclusively through the shared-draft API.
import {createHash} from "node:crypto";
import {cabinetDocument,cabinetStyleHash} from "./cloud-cabinet-ui.mjs";
import {catalogDraftApi,catalogDraftPath} from "./catalog-draft-api.mjs";
import {categories} from "./catalog-edit-core.mjs";
export const catalogPagePath="/cabinet/catalog";
const tile='<a class="fl-tile" href="/cabinet/catalog"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18m-12 0v11m6-11v11"/></svg><span class="fl-arrow" aria-hidden="true">↗</span><strong>Каталог</strong><span>Цены, описания и черновики</span></a>';
const escapeHash=s=>"'sha256-"+createHash("sha256").update(s).digest("base64")+"'";
const css=`
.fc-tools{display:flex;align-items:end;gap:8px;flex-wrap:wrap}.fc-tools label{flex:1;min-width:130px;margin:6px 0}
.fc-list{display:grid;gap:7px;max-height:58vh;overflow:auto;overscroll-behavior:contain}
.fl-shell .fc-item{display:flex;justify-content:space-between;align-items:center;text-align:left;gap:10px;width:100%;margin:0;padding:12px;background:var(--fl-paper);border-color:var(--fl-line)}
.fc-item span:first-child{flex:1;min-width:0;overflow-wrap:anywhere}.fc-item small{display:block;color:var(--fl-muted);font-weight:500;line-height:1.55}.fc-price{flex:none;white-space:nowrap;overflow-wrap:normal;font-variant-numeric:tabular-nums}
.fc-dirty{color:var(--fl-muted);font-size:13px;font-weight:600}.fc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:8px}.fc-head h1{margin:0}.fc-head>div,.fc-head>h2{min-width:0;overflow-wrap:anywhere}.fc-head button{flex:none;white-space:nowrap;overflow-wrap:normal}
.fl-shell .fc-copy{font-size:14px;color:var(--fl-muted)}.fl-shell .fc-row{display:flex;gap:10px;align-items:center}.fc-row input{width:21px;min-height:21px;flex:none;accent-color:var(--fl-green)}
.fl-shell textarea{min-height:150px;resize:vertical;line-height:1.5}.fl-shell textarea:read-only{color:var(--fl-muted)}.fc-actions{display:grid;gap:7px}.fc-actions button{width:100%;margin:0}
.fl-shell .fc-primary{background:#253326;color:#f4f0e7;border-color:#5e8c6a}.fl-shell .fc-secondary{background:var(--fl-paper);border-color:var(--fl-line)}
.fc-status{padding:10px 12px;border-radius:12px;background:var(--fl-soft);font-size:14px;min-height:42px}
.fc-status[data-error="true"]{border:1px solid var(--fl-clay)}.fc-status:empty{display:none}.fc-label{font-size:13px;color:var(--fl-muted)}
@media(max-width:480px){.fl-shell .fl-nav{grid-template-columns:repeat(3,minmax(0,1fr))}.fc-tools label{flex-basis:100%}.fc-item{flex-wrap:wrap}.fc-item span:first-child{flex-basis:50%}#fc-editor .fc-head{flex-direction:column;align-items:flex-start}#fc-editor .fc-head button{order:-1}}
`;
const markup=`<div class="fc-head"><div><h1>Каталог</h1><p class="fc-copy">Общий черновик Макса и Ани. Изменения не публикуются.</p></div><button id="fc-reload" class="fc-secondary" type="button">Обновить</button></div>
<p id="fc-info" class="fc-label" aria-live="polite">Загрузка каталога…</p><p id="fc-status" class="fc-status" role="status" aria-live="polite"></p>
<button id="fc-rebase" type="button" class="fc-secondary" hidden>Перенести черновик на актуальный каталог</button>
<section id="fc-editor" hidden aria-labelledby="fc-name"><div class="fc-head"><h2 id="fc-name"></h2><button id="fc-back" type="button" class="fc-secondary">К списку</button></div>
<form id="fc-form"><label>Цена, ₽<input id="fc-price" inputmode="numeric" pattern="[0-9]+" type="text" maxlength="16" required></label>
<label>Категория<select id="fc-category"></select></label>
<label class="fc-row"><input id="fc-hidden" type="checkbox">Скрыть из витрины</label>
<label class="fc-row"><input id="fc-override" type="checkbox">Свое описание</label>
<label>Описание<textarea id="fc-description" rows="6" maxlength="3000"></textarea></label>
<p id="fc-desc-note" class="fc-copy"></p><p id="fc-edit-state" class="fc-dirty"></p>
<div class="fc-actions"><button id="fc-save" type="submit" class="fc-primary">Сохранить в общий черновик</button><button id="fc-reset" type="button" class="fc-secondary">Вернуть данные из каталога</button></div></form></section>
<section id="fc-products" hidden aria-label="Товары"><div class="fc-tools"><label>Поиск<input id="fc-search" type="search" placeholder="Название букета"></label><label>Категория<select id="fc-filter"><option value="">Все категории</option></select></label></div>
<label class="fc-row"><input id="fc-changed" type="checkbox">Только с правками</label><p class="fc-label" id="fc-count"></p><div id="fc-list" class="fc-list"></div></section>
<noscript><p>Для безопасного редактирования включите JavaScript в браузере.</p></noscript>`;
export function materializeProduct(product,shared){
 const change=shared?.changes.find(c=>c.id===product.id);
 return {...product,...change?.after};
}
export function editedDraft(snapshot,product,values){
 const before={},after={};
 for(const key of ["price","category","hidden","descriptionOverride"]){
  if(product[key]!==values[key]){before[key]=product[key];after[key]=values[key]}
 }
 const changes=(snapshot.draft?.changes??[]).filter(c=>c.id!==product.id);
 if(Object.keys(before).length)changes.push({id:product.id,before,after});
 return {baseCatalogSha:snapshot.baseCatalogSha,changes};
}
export function safeRebase(snapshot){
 if(!snapshot.stale||!snapshot.draft)return null;
 const products=new Map(snapshot.products.map(p=>[p.id,p]));
 if(snapshot.draft.changes.some(c=>!products.has(c.id)||Object.entries(c.before).some(([k,v])=>products.get(c.id)[k]!==v)))return null;
 return {baseCatalogSha:snapshot.baseCatalogSha,changes:snapshot.draft.changes};
}
function editorClient(categories,materializeProduct,editedDraft,safeRebase,api){
 "use strict";
 const $=id=>document.getElementById("fc-"+id),form=$("form");
 const status=(message,error=false)=>{$("status").textContent=message;$("status").dataset.error=String(error)};
 const fmt=n=>new Intl.NumberFormat("ru-RU").format(n)+" ₽";
 let snapshot=null,selected=null,initial=null,dirty=false,busy=false,blocked=false;
 const read=()=>({price:Number($("price").value),category:$("category").value,hidden:$("hidden").checked,descriptionOverride:$("override").checked?$("description").value:null});
 const fields=["price","category","hidden","override","description","reset"];
 function updateState(){
  dirty=!!selected&&!!initial&&JSON.stringify(read())!==JSON.stringify(initial);
  $("edit-state").textContent=dirty?"Есть несохраненные изменения":"";
  $("save").disabled=busy||blocked||!!snapshot?.stale||!dirty;
  for(const key of fields)$(key).disabled=busy||blocked||!!snapshot?.stale;
  $("reload").disabled=busy;$("back").disabled=busy;$("rebase").disabled=busy||blocked;
  $("description").readOnly=!$("override").checked;
  $("desc-note").textContent=$("override").checked?"Ваш текст останется в черновике.":"Сейчас используется исходное описание, оно не меняется.";
 }
 function setValues(p){
  $("price").value=String(p.price);$("category").value=p.category;$("hidden").checked=p.hidden;
  $("override").checked=p.descriptionOverride!==null;
  $("description").value=p.descriptionOverride??p.description??"";
 }
 function acceptLoss(){return !dirty||window.confirm("Несохраненные изменения этого товара будут потеряны. Продолжить?")}
 function showList(force=false){
  if(!force&&!acceptLoss())return;
  selected=null;initial=null;dirty=false;$("editor").hidden=true;$("products").hidden=!snapshot;renderList();updateState();
 }
 function openProduct(p){
  if(busy||!acceptLoss())return;
  selected=p;const values=materializeProduct(p,snapshot.draft);
  $("name").textContent=p.name;setValues(values);initial=read();
  $("editor").hidden=false;$("products").hidden=true;updateState();
  $("editor").scrollIntoView({block:"start"});$("back").focus();
 }
 function renderList(){
  if(!snapshot)return;
  const query=$("search").value.trim().toLocaleLowerCase("ru"),category=$("filter").value,ids=new Set(snapshot.draft?.changes.map(c=>c.id)??[]);
  const list=snapshot.products.filter(p=>{const v=materializeProduct(p,snapshot.draft);return (!query||p.name.toLocaleLowerCase("ru").includes(query)||p.id===query)&&(!category||v.category===category)&&(!$("changed").checked||ids.has(p.id))});
  $("count").textContent=list.length+" из "+snapshot.products.length+" товаров";
  const fragment=document.createDocumentFragment();
  for(const p of list){const v=materializeProduct(p,snapshot.draft),button=document.createElement("button"),label=document.createElement("span"),name=document.createElement("strong"),small=document.createElement("small"),price=document.createElement("span");
   button.type="button";button.className="fc-item";name.textContent=p.name;small.textContent=[v.category,v.hidden?"Скрыт":"Виден",ids.has(p.id)?"Есть правки":""].filter(Boolean).join(" · ");price.textContent=fmt(v.price);price.className="fc-price";label.append(name,small);button.append(label,price);button.addEventListener("click",()=>openProduct(p));fragment.append(button);
  }
  $("list").replaceChildren(fragment);if(!list.length){const empty=document.createElement("p");empty.textContent="Товары не найдены";$("list").append(empty)}
 }
 function summary(){
  const n=snapshot.draft?.changes.length??0,by={owner:"Макс",founder:"Аня"}[snapshot.updatedBy]??"";
  $("info").textContent=snapshot.products.length+" товаров · Правки: "+n+(by?" · Последнее сохранение: "+by:"");
  $("rebase").hidden=!safeRebase(snapshot);
  if(snapshot.stale)status(safeRebase(snapshot)?"Каталог обновился. Проверенные правки можно перенести без потерь.":"Каталог изменился в затронутых товарах. Черновик сохранен, редактирование остановлено до проверки.",true);
 }
 async function request(method,body){
  const res=await fetch(api,{method,credentials:"same-origin",cache:"no-store",redirect:"error",...(body?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
  if(!res.ok){const error=new Error("HTTP "+res.status);error.status=res.status;throw error}
  return await res.json();
 }
 async function load(force=false){
  if(busy||!force&&!acceptLoss())return;
  busy=true;updateState();status("Загружаем…");
  try{const data=await request("GET");if(!Array.isArray(data.products)||!Number.isSafeInteger(data.version))throw Error("Invalid response");snapshot=data;blocked=false;status("");summary();showList(true)}
  catch(e){blocked=true;status(e.status===401||e.status===403?"Нет доступа. Войдите в кабинет заново.":"Каталог временно недоступен. Попробуйте обновить.",true)}
  finally{busy=false;updateState()}
 }
 async function save(draft){
  if(busy||blocked)return;
  busy=true;updateState();status("Сохраняем черновик…");
  try{const data=await request("POST",{expectedVersion:snapshot.version,draft});if(!Number.isSafeInteger(data.version))throw Error("Invalid response");snapshot={...snapshot,...data,stale:false};if(selected){setValues(materializeProduct(selected,snapshot.draft));initial=read()}status("Черновик сохранен. На витрине ничего не изменилось.");summary();renderList()}
  catch(e){if(e.status===409){blocked=true;status("Данные изменились. Обновите каталог после проверки введенного текста. Чужие правки не перезаписаны.",true)}else if(e.status===401||e.status===403){blocked=true;status("Сессия истекла или доступ закрыт. Войдите заново.",true)}else status("Не удалось подтвердить сохранение. Проверьте черновик через «Обновить» перед повтором.",true)}
  finally{busy=false;updateState()}
 }
 for(const category of categories){for(const id of ["category","filter"]){const op=document.createElement("option");op.value=category;op.textContent=category;$(id).append(op)}}
 for(const id of ["search","filter","changed"])$(id).addEventListener("input",renderList);
 form.addEventListener("input",updateState);
 $("override").addEventListener("change",()=>{if(!$("override").checked)$("description").value=selected.description;else $("description").focus();updateState()});
 $("back").addEventListener("click",()=>showList());
 $("reload").addEventListener("click",()=>load());
 $("reset").addEventListener("click",()=>{if(selected&&acceptLoss()){setValues(selected);updateState()}});
 $("rebase").addEventListener("click",()=>{const draft=safeRebase(snapshot);if(draft&&window.confirm("Перенести все правки на проверенную новую версию каталога?"))save(draft)});
 form.addEventListener("submit",e=>{e.preventDefault();if(!selected||!snapshot||!dirty||busy||blocked||snapshot.stale)return;const v=read();if(!/^[0-9]+$/.test($("price").value)||!Number.isSafeInteger(v.price)||v.price<=0||!categories.includes(v.category)||v.descriptionOverride!==null&&(!v.descriptionOverride.trim()||v.descriptionOverride.length>3000)){status("Проверьте цену, категорию и описание.",true);return}const draft=editedDraft(snapshot,selected,v);if(draft.changes.length>100||new TextEncoder().encode(JSON.stringify(draft)).length>65536){status("Черновик слишком большой. Сократите число правок.",true);return}save(draft)});
 window.addEventListener("beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue=""}});
 load(true);
}
const script="("+editorClient.toString()+")("+JSON.stringify(categories)+","+materializeProduct.toString()+","+editedDraft.toString()+","+safeRebase.toString()+","+JSON.stringify(catalogDraftPath)+");";
const headers={"Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store","Referrer-Policy":"same-origin","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","X-Robots-Tag":"noindex, nofollow","Content-Security-Policy":"default-src 'none'; style-src "+cabinetStyleHash+" "+escapeHash(css)+"; script-src "+escapeHash(script)+"; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"};
export function catalogEditorResponse(){
 let body=cabinetDocument("Каталог",markup,{role:"owner",current:catalogPagePath});
 body=body.replace("</style></head>","</style><style>"+css+"</style></head>").replace("</nav>",'<a href="/cabinet/catalog" aria-current="page">Каталог</a></nav>').replace("</body>","<script>"+script+"</script></body>");
 return {statusCode:200,headers:{...headers},body};
}
const denied=(statusCode,message)=>({statusCode,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"},body:message});
// Called only in the explicitly enabled experimental candidate.
export async function routeDraftCabinet({event,origin,session,createStore,legacy,loadSnapshot}){
 const path=event.rawPath,method=event.requestContext?.http?.method;
 if(path===catalogDraftPath){
  // Do not construct SDK/DB access before the API checks method, Origin, body
  // and session; construction failure is handled by the API as UNAVAILABLE.
  let store;
  const getStore=()=>store??=createStore();
  return catalogDraftApi({event,origin,session,store:{
   get:async(...args)=>getStore().get(...args),
   save:async(...args)=>getStore().save(...args)
  },loadSnapshot});
 }
 if(path===catalogPagePath){
  if(method!=="GET")return {...denied(405,"Метод не поддерживается"),headers:{...denied(405,"").headers,Allow:"GET"}};
  if(event.rawQueryString||event.queryStringParameters&&Object.keys(event.queryStringParameters).length)return denied(400,"Некорректный запрос");
  if(!session)return denied(401,"Войдите в кабинет: /cabinet");
  try{await createStore().get(session);return catalogEditorResponse()}catch(e){return denied(e.code==="FORBIDDEN"?403:503,e.code==="FORBIDDEN"?"Доступ закрыт":"Редактор временно недоступен")}
 }
 const result=await legacy();
 if(path!=="/cabinet"||method!=="GET"||!session||event.rawQueryString||event.queryStringParameters&&Object.keys(event.queryStringParameters).length||result.statusCode!==200||typeof result.body!=="string")return result;
 const marker='</div><form method="post" action="/cabinet/logout">';
 if(!result.body.includes('<div class="fl-tiles">')||!result.body.includes(marker))return result;
 try{await createStore().get(session)}catch{return result}
 // Replace the earlier local-draft shortcut when the shared editor is available;
 // preserve it when access or the private store is unavailable.
 const localTile=/<a class="fl-tile" href="https:\/\/rr1ckk\.github\.io\/Flowera-max\/manager\.html" rel="noreferrer">[^]*?<\/a>/;
 const body=localTile.test(result.body)?result.body.replace(localTile,tile):result.body.replace(marker,tile+marker);
 return {...result,body};
}
