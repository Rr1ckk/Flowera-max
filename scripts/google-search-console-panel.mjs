// A server-side owner-only enhancement of the existing marketing page.
// This module must be included only in a separately reviewed cabinet package.
import {catalogMarketingResponse,canReadCatalogMarketing} from "./catalog-marketing-page.mjs";
import {createGoogleSearchConsoleReader,searchConsolePeriod} from "./google-search-console-reader.mjs";

const markers=['<footer class="fl-footer">Flowera HUB</footer>','<footer class="fl-footer">Flowera · цветы рядом</footer>'];
const number=(value,options={})=>typeof value==="number"&&Number.isFinite(value)&&value>=0?
  new Intl.NumberFormat("ru-RU",options).format(value):"—";
const date=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)?
  value.split("-").reverse().join("."):"—";
const messages={
  not_configured:"Google Search Console ещё не подключён к кабинету.",
  no_data:"Google пока не вернул данные за этот период.",
  unavailable:"Данные Google временно недоступны."
};
function statusMessage(report){
  if(report?.state==="unavailable"&&["authorization_required","access_denied","scope_mismatch"].includes(report.reason))
    return "Нужно проверить или обновить разрешение Google.";
  if(report?.reason==="rate_limited")return "Достигнут лимит Google. Попробуйте позднее.";
  return messages[report?.state]??messages.unavailable;
}
function block(report,days,now){
  const {startDate,endDate}=report?.period??searchConsolePeriod(days,now);
  const m=report?.state==="ok"?report.metrics:null;
  const details=m?'<dl><dt>Показы</dt><dd>'+number(m.impressions)+'</dd><dt>Клики</dt><dd>'+
    number(m.clicks)+'</dd><dt>CTR</dt><dd>'+number(m.ctr*100,{maximumFractionDigits:2})+
    (typeof m.ctr==="number"&&Number.isFinite(m.ctr)?"%":"")+'</dd><dt>Средняя позиция</dt><dd>'+
    number(m.position,{maximumFractionDigits:1})+'</dd></dl>':'<p>'+statusMessage(report)+'</p>';
  return '<section><h2>Google Поиск</h2><p class="fl-subtitle">'+days+' дней · '+date(startDate)+' — '+date(endDate)+
    ' · данные Google с задержкой</p>'+details+
    '<p class="fl-subtitle">Показы и клики в поиске не равны визитам в Метрике и заказам.</p>'+
    '<p><a href="https://search.google.com/search-console/" target="_blank" rel="noopener noreferrer">Google Search Console</a></p></section>';
}

export function createCachedGoogleSummary(reader,clock=()=>new Date()){
  const cache=new Map(), pending=new Map();
  return async days=>{
    if(![7,30].includes(days))throw new RangeError("Unsupported Google report period.");
    const now=clock(),period=searchConsolePeriod(days,now),key=days+":"+period.endDate;
    const original=cache.get(days);
    if(original?.key===key&&original.expires>now.getTime())return original.value;
    if(pending.has(key))return pending.get(key);
    const get=(async()=>{
      let value;
      try{value=await reader.summary(days)}catch{value={state:"unavailable",metrics:null,period}}
      cache.set(days,{key,value,expires:clock().getTime()+(["ok","no_data"].includes(value?.state)?600000:60000)});
      return value;
    })().finally(()=>pending.delete(key));
    pending.set(key,get);
    return get;
  };
}

let liveRead;
function existingGoogle(){
  if(!liveRead){
    // Set these only through the existing protected secret store in a separately
    // authorized deployment. Never put credentials in environment manifests/Pages.
    const client=createGoogleSearchConsoleReader({
      clientId:process.env.FLOWERA_GOOGLE_SEARCH_CLIENT_ID,
      clientSecret:process.env.FLOWERA_GOOGLE_SEARCH_CLIENT_SECRET,
      refreshToken:process.env.FLOWERA_GOOGLE_SEARCH_REFRESH_TOKEN
    });
    liveRead=createCachedGoogleSummary(client);
  }
  return liveRead;
}
export async function googleMarketingResponse({actor,query,loadCatalog,read,readGoogle,clock=()=>new Date()}){
  // In particular, a manager, guest or unknown owner must not trigger network reads.
  if(!canReadCatalogMarketing(actor))return catalogMarketingResponse({actor,query,loadCatalog,read});
  const base=await catalogMarketingResponse({actor,query,loadCatalog,read});
  if(base.statusCode!==200||typeof base.body!=="string")return base;
  const matching=markers.filter(marker=>base.body.includes(marker));
  if(matching.length!==1||base.body.split(matching[0]).length!==2)return base;
  const marker=matching[0];
  const requested=new URLSearchParams(query??"").get("days");
  const days=requested==="30"||requested==="90"?30:7;
  let report;
  try{report=await (readGoogle??existingGoogle())(days)}catch{report={state:"unavailable"}}
  return {...base,body:base.body.replace(marker,block(report,days,clock())+marker)};
}
