// Fixed, read-only public-catalog aggregate reports; credentials stay server-side.
import {marketingPeriods} from "./marketing-reader.mjs";
const counter = 115131815;
const base = "https://api-metrika.yandex.net";
const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const goalCodes = {call:"flowera_call",max:"flowera_max"};
export function catalogMarketingPeriod(days, now = new Date()) {
  if (days === 1) {
    const yesterday = marketingPeriods(7, now).current.to;
    const today = new Date(Date.parse(yesterday) + 86400000).toISOString().slice(0,10);
    return {from:today,to:today};
  }
  return marketingPeriods(days,now).current;
}
const normalize = value => String(value ?? "").trim().toLowerCase();
export function trafficLabel(row) {
  const [traffic, engine, utmSource, utmMedium] = row?.dimensions ?? [];
  const category = normalize(traffic?.id), name = normalize(traffic?.name);
  const source = normalize(utmSource?.name || utmSource?.id), medium = normalize(utmMedium?.name || utmMedium?.id);
  const provider = normalize(engine?.name), engineId = normalize(engine?.id);
  const directAd = /^(yandex[ ._-]direct|яндекс[ ._-]директ)$/;
  const vkAd = /^(vk_ads|vkads)$/;
  const paid = category === "ad" || name === "переходы по рекламе" ||
    /^(cpc|ppc|cpm|cpa|paid|paid[_-](social|search|display))$/.test(medium) ||
    [provider,engineId].some(value=>directAd.test(value) || vkAd.test(value));
  const maps = /^(yandex_maps|yandex maps|яндекс карты)$/;
  if (maps.test(source)) return paid ? "Яндекс Карты — реклама" :
    medium === "organic" ? "Яндекс Карты — органика по метке" : "Яндекс Карты — не определено";
  if (source === "yandex_business") return paid ? "Яндекс Бизнес — реклама" :
    medium === "product_feed" ? "Яндекс Бизнес — товары" : "Яндекс Бизнес — не определено";

  // The medium is never evidence of a provider. Prefer explicit tags over a referrer.
  const search = category === "organic" || name === "переходы из поисковых систем";
  for (const value of [source, provider, engineId]) {
    if (directAd.test(value)) return "Яндекс — реклама";
    if (vkAd.test(value)) return "ВКонтакте — реклама";
    if (maps.test(value)) return paid ? "Яндекс Карты — реклама" : "Яндекс Карты — не определено";
    if (/^(yandex|yandex\.ru|яндекс|organic\.yandex)$/.test(value))
      return paid ? "Яндекс — реклама" : search ? "Яндекс Поиск" : "Яндекс";
    if (/^(vk|vk\.com|vk\.ru|vkontakte|вконтакте|вк|social\.vk)$/.test(value))
      return paid ? "ВКонтакте — реклама" : medium === "organic" ? "ВКонтакте — бесплатно" : "ВКонтакте";
    if (/^(max|max\.ru|макс)$/.test(value)) return "MAX";
  }
  if (paid) return "Реклама (прочая)";
  if (category==="direct" || name==="прямые заходы") return "Прямые заходы";
  if (search) return "Поиск";
  if (category==="social" || name==="переходы из социальных сетей") return "Другие соцсети";
  if (category==="referral" || name==="переходы по ссылкам на сайтах") return "Другие сайты";
  return "Другие / не определено";
}
const rowCount = row=>finite(row?.metrics?.[0]) ? row.metrics[0] : null;
function reportRows(data) {
  if (!Array.isArray(data?.data) || data.data.some(r=>!Array.isArray(r.dimensions)||rowCount(r)===null)) throw Error("UNAVAILABLE");
  return data.data;
}
function goalsFor(data) {
  const goals=Array.isArray(data?.goals)?data.goals:[];
  return Object.fromEntries(Object.entries(goalCodes).map(([key,code])=>{
    const candidates=goals.filter(g=>g.type==="action"&&g.conditions?.some(c=>c?.url===code));
    const id=candidates.length===1?Number(candidates[0].id):null;
    return [key,Number.isSafeInteger(id)&&id>0?id:null];
  }));
}
export function createCatalogMarketingReader({token,loadCatalog,fetcher=fetch,clock=()=>new Date()}={}) {
  if(typeof token!=="string"||!token.trim()||/\s/.test(token)||typeof loadCatalog!=="function") throw Error("UNAVAILABLE");
  const cache=new Map(),pending=new Map();
  async function get(path,params={}) {
    const url=new URL(path,base);
    url.search=new URLSearchParams(params).toString();
    const res=await fetcher(url,{headers:{Authorization:"OAuth "+token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000)});
    if(!res.ok) throw Error("UNAVAILABLE");
    return res.json();
  }
  async function read(period) {
    const report = params => get("/stat/v1/data",{ids:counter,date1:period.from,date2:period.to,accuracy:"full",...params});
    const summary = report({metrics:"ym:s:users,ym:s:visits,ym:s:pageviews"}).then(d=>{
      if(!Array.isArray(d?.totals)||d.totals.length!==3||!d.totals.every(finite)) throw Error("UNAVAILABLE");
      return {users:d.totals[0],visits:d.totals[1],views:d.totals[2],sampled:d.sampled===true};
    });
    const sources = report({metrics:"ym:s:visits",dimensions:"ym:s:lastTrafficSource,ym:s:lastSourceEngine,ym:s:lastUTMSource,ym:s:lastUTMMedium",include_undefined:true,sort:"-ym:s:visits",limit:100}).then(d=>{
      const sums=new Map(),rows=reportRows(d);
      for(const row of rows) {const label=trafficLabel(row);sums.set(label,(sums.get(label)||0)+rowCount(row));}
      return {rows:[...sums].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count),partial:Number(d.total_rows)>rows.length,sampled:d.sampled===true};
    });
    const products = Promise.all([report({metrics:"ym:s:paramsNumber",dimensions:"ym:s:paramsLevel1,ym:s:paramsLevel2",filters:"ym:s:paramsLevel1=='bouquet_view'",sort:"-ym:s:paramsNumber",limit:50}),loadCatalog()]).then(([d,catalog])=>{
      if(!Array.isArray(catalog?.products)) throw Error("UNAVAILABLE");
      const known=new Set(catalog.products.filter(p=>/^\d+$/.test(String(p?.productId))&&typeof p.name==="string"&&p.reviewStatus==="price_approved").map(p=>p.name.trim().slice(0,120)));
      const counts=new Map();
      for(const row of reportRows(d)) {
        const label=row.dimensions?.[1]?.name;
        if(row.dimensions?.[0]?.name!=="bouquet_view"||typeof label!=="string"||!known.has(label))continue;
        counts.set(label,(counts.get(label)||0)+rowCount(row));
      }
      return {rows:[...counts].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count).slice(0,5),sampled:d.sampled===true};
    });
    const contacts = get("/management/v1/counter/"+counter+"/goals").then(async g=>{
      const selected=goalsFor(g), keys=Object.keys(selected).filter(k=>selected[k]!==null);
      const values={call:null,max:null};
      if(!keys.length || new Set(keys.map(k=>selected[k])).size!==keys.length)return {values,sampled:false};
      const d=await report({metrics:keys.map(k=>"ym:s:goal"+selected[k]+"reaches").join(",")});
      if(!Array.isArray(d?.totals)||d.totals.length!==keys.length||!d.totals.every(finite))throw Error("UNAVAILABLE");
      keys.forEach((k,i)=>values[k]=d.totals[i]);
      return {values,sampled:d.sampled===true};
    });
    const results=await Promise.allSettled([summary,sources,products,contacts]);
    const [totals,sourceReport,bouquets,goals]=results.map(r=>r.status==="fulfilled"?r.value:null);
    // Separate API requests may return inconsistent or incomplete results.
    // Only show an empty state when visits are confirmed to be zero.
    const traffic=sourceReport?.rows.length || (totals?.visits===0 && !sourceReport?.partial)
      ? sourceReport : null;
    return {period,totals,traffic,bouquets,goals,updatedAt:clock().toISOString()};
  }
  return function readCatalog(days) {
    const period=catalogMarketingPeriod(days,clock()),key=days+":"+period.to,now=clock().getTime();
    const hit=cache.get(key);
    if(hit&&now-hit.time<300000)return Promise.resolve(hit.value);
    if(pending.has(key))return pending.get(key);
    const task=read(period).then(value=>{
      for(const [k,v] of cache)if(now-v.time>=300000)cache.delete(k);
      cache.set(key,{time:now,value});
      return value;
    }).finally(()=>pending.delete(key));
    pending.set(key,task);return task;
  };
}
