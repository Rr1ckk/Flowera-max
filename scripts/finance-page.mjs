import {cabinetBrand,cabinetNav,cabinetCss} from "./cloud-cabinet-ui.mjs";
// Private server-rendered finance page candidate; not installed on the live gateway.
// The parent cabinet must supply the session hash derived from its HttpOnly cookie.
// The YDB adapter rechecks authorization in every read/write transaction.
import {amountFields,validDay,cityDay,rublesToKopecks,normalizeDaily,dayMetrics,defaultDailyTarget,validDailyTarget} from "./finance-core.mjs";
const path="/cabinet/finance";
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const money=n=>n===null||n===undefined?"Нет данных":new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",maximumFractionDigits:2,minimumFractionDigits:0}).format(n/100);
const fieldValue=n=>n===null||n===undefined?"":(n/100).toFixed(2).replace(/\.00$/,"").replace(".",",");
const groups=[
 {title:"Продажи",flag:"salesComplete",confirm:"Все продажи и возвраты за день учтены",hint:"Продажи по полной стоимости. Выплата Flowwow не новая продажа.",fields:[["cashSales","Наличными"],["cardSales","Картой"],["transferSales","Переводом"],["marketplaceSales","Flowwow"],["salesRefunds","Возвраты"]]},
 {title:"Движение денег",flag:"cashComplete",confirm:"Все поступления и оплаты учтены",hint:"Фактически полученные и потраченные деньги. Не включайте переводы между своими счетами.",fields:[["cashReceived","Получено денег"],["moneyPaid","Оплачено"]]},
 {title:"Себестоимость и расходы",flag:"costsComplete",confirm:"Себестоимость, списания и операционные расходы учтены",hint:"Закупка не вычитается повторно из результата. Списания — по закупочной стоимости.",fields:[["flowerPurchases","Закупка цветов (справочно)"],["inventoryCostSold","Себестоимость проданного"],["writeOffCost","Списания"],["operatingCosts","Операционные расходы"]]}
];
const flags=groups.map(g=>g.flag);
const security={"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"same-origin","X-Robots-Tag":"noindex, nofollow","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
const css=cabinetCss+"*{box-sizing:border-box}html{color-scheme:light}body{margin:0;background:var(--fl-bg);color:var(--fl-ink);font:16px/1.5 system-ui,sans-serif}main{max-width:640px;margin:auto;padding:16px 14px 32px}a{color:#345b3d}h1{font-size:28px;line-height:1.2;margin:8px 0}h2{font-size:21px;margin:0 0 8px}h3{font-size:17px;margin:0 0 8px}p{margin:8px 0}.hero{background:#253326;color:#efe8d8;border:1px solid #5e8c6a;border-radius:18px;padding:18px;margin:14px 0}.hero p{color:#d9e8d6}.panel{background:var(--fl-paper);color:var(--fl-ink);border:1px solid var(--fl-line);border-radius:16px;padding:14px;margin:12px 0}.muted{font-size:14px;color:#52634f}.metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.metric{border:1px solid #c9cfbd;border-radius:12px;padding:10px;overflow-wrap:anywhere}.metric strong{display:block;font-size:22px;line-height:1.25;margin-top:5px;font-variant-numeric:tabular-nums}.metric span{font-size:13px;color:#52634f}.positive{color:#345b3d}.negative{color:#8a3428}label{display:block;margin:12px 0;font-weight:600}input:not([type=checkbox]),textarea{width:100%;min-height:46px;border:1px solid #8c9a85;border-radius:10px;padding:10px;background:#fffcf6;color:#253326;font:inherit;display:block;margin-top:4px}textarea{resize:vertical;min-height:78px}button{min-height:46px;border:1px solid #5e8c6a;border-radius:12px;padding:10px 14px;background:#e1eadd;color:#253326;font:inherit;font-weight:700;width:100%;cursor:pointer}.save{background:#c88a58;color:#253326;border-color:#c88a58}details{border:1px solid #c9cfbd;border-radius:12px;padding:12px;margin:12px 0}summary{font-weight:800;cursor:pointer;padding:5px 0}input[type=checkbox]{width:20px;height:20px;accent-color:#5e8c6a;flex:none}.check{display:flex;align-items:center;gap:9px;font-size:14px}.notice{border-left:4px solid #c88a58;padding-left:12px}button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #5e8c6a;outline-offset:2px}@media(max-width:340px){.metrics{grid-template-columns:1fr}}@media(prefers-color-scheme:dark){html{color-scheme:dark}body{background:var(--fl-bg);color:var(--fl-ink)}a{color:#bdd4bf}.panel,.metric,details{background:var(--fl-paper);color:var(--fl-ink);border-color:var(--fl-line)}.muted,.metric span{color:#c0cbbd}input:not([type=checkbox]),textarea{background:var(--fl-bg);color:var(--fl-ink);border-color:var(--fl-line)}.positive{color:#bdd4bf}.negative{color:#f0ac97}button{background:#344238;color:#efe8d8}.save{background:#c88a58;color:#253326}}";
const document=(body,status=200)=>new Response("<!doctype html><html lang=\"ru\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex,nofollow\"><title>Flowera · Финансы</title><style>"+css+"</style><main>"+body+"</main></html>",{status,headers:security});
const fail=(code)=>Object.assign(Error(code),{code});
const urlFor=date=>path+"?date="+encodeURIComponent(date);
const back='<a href="/cabinet">← Рабочий кабинет</a>';
function metric(label,value,{signed=false}={}){
 const cls=signed&&typeof value==="number"?value<0?"negative":value>0?"positive":"":"";
 return '<div class="metric"><span>'+esc(label)+'</span><strong class="'+cls+'">'+esc(money(value))+'</strong></div>';
}
function monthPeriod(day,today){
 const [y,m]=day.split("-").map(Number);
 const last=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
 return {from:day.slice(0,7)+"-01",to:last>today?today:last};
}
function render({date,today,entry,summary,plan={target:defaultDailyTarget,version:0},saved=false,planSaved=false,role}){
 const row=entry?.record??{date},daily=dayMetrics(row,plan.target);
 const dateForm='<form method="get" action="'+path+'"><label>Дата учёта<input type="date" name="date" value="'+esc(date)+'" min="2026-01-01" max="'+esc(today)+'" required></label><button>Открыть день</button></form>';
 const details=groups.map((g,i)=>'<details'+(i===0?" open":"")+'><summary>'+g.title+'</summary><p class="muted">'+g.hint+'</p>'+g.fields.map(([name,label])=>'<label>'+label+' (₽)<input type="text" inputmode="decimal" autocomplete="off" maxlength="12" name="'+name+'" value="'+esc(fieldValue(row[name]))+'" placeholder="Не заполнено"></label>').join("")+'<label class="check"><input type="checkbox" name="'+g.flag+'" value="1"'+(row[g.flag]?" checked":"")+'>'+g.confirm+'</label></details>').join("");
 const monthTitle=new Intl.DateTimeFormat("ru-RU",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(date+"T00:00:00Z"));
 const coverage=summary.completeRevenueDays+" из "+summary.days+" дней с полными продажами";
 const progress=summary.planPercent!==null?'<p><strong>Выполнение плана: '+summary.planPercent+'%</strong></p><p>'+ (summary.revenue>=summary.plan?'Опережение плана: ':'Отставание от плана: ')+esc(money(Math.abs(summary.revenue-summary.plan)))+'</p>':summary.enteredDays?'<p>По внесённым продажам: '+Math.round(summary.recordedRevenue/summary.plan*100)+'% плана. Предварительно: не все дни заполнены.</p>':'<p class="muted">Выполнение пока неизвестно — внесите продажи.</p>';
 const planControls=role==="owner"?'<details><summary>Изменить дневной план на этот месяц</summary><form method="post" action="'+path+'?action=plan" autocomplete="off"><input type="hidden" name="date" value="'+esc(date)+'"><input type="hidden" name="version" value="'+plan.version+'"><label>Дневной план (₽)<input name="target" inputmode="decimal" value="'+esc(fieldValue(plan.target))+'" required maxlength="12"></label><p class="muted">Изменится план за весь выбранный месяц. Другие месяцы и фактические продажи не изменятся. Для месяца без настройки действует ориентир 7 000 ₽/день.</p><button type="submit">Сохранить план</button></form></details>':'';
 const report='<section class="panel"><h2>Месяц · '+esc(monthTitle)+'</h2><p class="muted">'+esc(coverage)+'</p><div class="metrics">'+metric("Учтённая выручка (включая неполные дни)",summary.enteredDays?summary.recordedRevenue:null)+metric("План за период",summary.plan)+metric("Денежный поток за весь период",summary.cashNet,{signed:true})+metric("Операционный результат",summary.operatingResult,{signed:true})+'</div><p class="muted">Пропущенные дни не считаются нулём. Дневной план: '+esc(money(plan.target))+' · '+(plan.version?'установлен владельцем':'ориентир по умолчанию')+'. Это цель выручки, не подтверждённая безубыточность.</p>'+progress+planControls+'</section>';
 return document(cabinetBrand()+(cabinetNav(role,path)||back)+'<header class="hero"><p>Flowera · рабочий кабинет</p><h1>Финансы</h1><p>Продажи, расходы, списания — в одном месте.</p></header>'+(saved?'<p class="notice" role="status">Данные сохранены.</p>':planSaved?'<p class="notice" role="status">План сохранён.</p>':"")+'<section class="panel"><h2>Выбранный день</h2>'+dateForm+'<div class="metrics">'+metric("Выручка",daily.revenue)+metric("Денежный поток",daily.cashNet,{signed:true})+metric("Списания",daily.writeOffCost)+metric("Операционный результат",daily.operatingResult,{signed:true})+'</div></section><section class="panel"><h2>Заполнить день</h2><p class="muted">Можно сохранить часть сведений и вернуться позже. Пусто — неизвестно; если ничего не было, укажите 0.</p><form method="post" action="'+path+'" autocomplete="off"><input type="hidden" name="date" value="'+esc(date)+'"><input type="hidden" name="version" value="'+esc(entry?.version??0)+'">'+details+'<label>Комментарий<textarea name="note" maxlength="500">'+esc(row.note??"")+'</textarea></label><button class="save" type="submit">Сохранить день</button></form></section>'+report);
}
async function readRawForm(request){
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/x-www-form-urlencoded")throw fail("BAD_REQUEST");
 const reader=request.body?.getReader();if(!reader)throw fail("BAD_REQUEST");
 let bytes=0,raw="";const decoder=new TextDecoder("utf-8",{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>16384){await reader.cancel();throw fail("BAD_REQUEST")}raw+=decoder.decode(value,{stream:true})}raw+=decoder.decode()}catch{throw fail("BAD_REQUEST")}
 return new URLSearchParams(raw);
}
function validateFields(form,keys){
 const allowed=new Set(keys),seen=new Set();
 for(const [k,v] of form){if(!allowed.has(k)||seen.has(k)||v.includes("\ufffd"))throw fail("BAD_REQUEST");seen.add(k)}
}
function readVersion(form){
 const version=form.get("version");
 if(typeof version!=="string"||!/^\d{1,16}$/.test(version)||!Number.isSafeInteger(Number(version)))throw fail("BAD_REQUEST");
 return Number(version);
}
async function readForm(request){
 const form=await readRawForm(request);validateFields(form,["date","version","note",...amountFields,...flags]);
 const version=readVersion(form),date=form.get("date");
 const record={date,note:form.get("note")??""};
 for(const k of amountFields){const value=form.get(k)?.trim()??"";record[k]=value?rublesToKopecks(value):null}
 for(const k of flags){const value=form.get(k);if(value!==null&&value!=="1")throw fail("BAD_REQUEST");record[k]=value==="1"}
 return {record,expectedVersion:Number(version)};
}
export function createFinancePage({store,origin,clock=()=>new Date(),role}){
 if(!store||typeof store.list!=="function"||typeof store.save!=="function"||typeof origin!=="string"||!origin.startsWith("https://")||new URL(origin).origin!==origin)throw TypeError("Invalid private finance configuration");
 return async function handle(request,sessionHash){
  const url=new URL(request.url),today=cityDay(clock());let date=today;
  if(url.origin!==origin||url.pathname!==path)return document("<h1>Страница не найдена</h1>",404);
  if(!["GET","POST"].includes(request.method))return document("<h1>Действие недоступно</h1>",405);
  if(typeof sessionHash!=="string"||!/^[a-f0-9]{64}$/.test(sessionHash))return document(back+"<h1>Войдите в кабинет</h1>",401);
  if(request.method==="POST"&&request.headers.get("origin")!==origin)return document(back+"<h1>Доступ запрещён</h1>",403);
  try{
   if(request.method==="GET"){
    date=url.searchParams.get("date")??today;
    if(!validDay(date)||date>today||url.searchParams.getAll("date").length>1)throw fail("BAD_REQUEST");
    const result=await store.list(sessionHash,monthPeriod(date,today));
    return render({date,today,entry:result.entries.find(e=>e.record.date===date),summary:result.summary,plan:result.plan,saved:url.searchParams.get("saved")==="1",planSaved:url.searchParams.get("planSaved")==="1",role});
   }
   if(url.searchParams.get("action")==="plan"){
    if(role!=="owner"||typeof store.savePlan!=="function")throw fail("FORBIDDEN");
    const form=await readRawForm(request);validateFields(form,["date","version","target"]);
    date=form.get("date");
    const target=rublesToKopecks(form.get("target")),expectedVersion=readVersion(form);
    if(!validDay(date)||date>today||!validDailyTarget(target))throw fail("BAD_REQUEST");
    await store.savePlan(sessionHash,{month:date.slice(0,7),target,expectedVersion});
    return new Response(null,{status:303,headers:{...security,Location:urlFor(date)+"&planSaved=1"}});
   }
   const {record,expectedVersion}=await readForm(request);
   date=record.date;
   const normalized=normalizeDaily(record,today);
   await store.save(sessionHash,normalized,{expectedVersion});
   return new Response(null,{status:303,headers:{...security,Location:urlFor(date)+"&saved=1"}});
  }catch(e){
   if(e?.code==="FORBIDDEN"||e?.code==="UNAUTHORIZED")return document(back+"<h1>Доступ к финансам закрыт</h1>",403);
   const retry=validDay(date)&&date<=today?'<p><a href="'+esc(urlFor(date))+'">Вернуться к выбранному дню</a></p>':"";
   if(e?.code==="CONFLICT")return document(back+"<h1>Запись уже изменена</h1><p>Откройте день заново, чтобы не перезаписать чужие данные.</p>"+retry,409);
   if(e?.code==="BAD_REQUEST")return document(back+"<h1>Проверьте поля</h1><p>Суммы указываются в рублях и копейках. Если отметили раздел как заполненный, укажите все необходимые суммы, включая нули.</p>"+retry,400);
   return document(back+"<h1>Финансы временно недоступны</h1><p>Сохранение не подтверждено. Перед повторным вводом откройте запись и проверьте её.</p>"+retry,503);
  }
 };
}
