// Server only. Never pass the OAuth token, raw API responses or counter IDs to the browser.
const base="https://api-metrika.yandex.net";
const definitions=[
 ["phone","make-call","клик на позвонить"],
 ["route","make-route","построить маршрут"],
 ["site","site","призыв к действию"],
 ["vk","vkontakte","переход во вконтакте"]
];
const fail=code=>Object.assign(new Error(code),{code});
export function marketingPeriods(days,now=new Date()){
 if(![7,30,90].includes(days))throw fail("BAD_REQUEST");
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Samara",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(p=>[p.type,p.value]));
 const today=Date.UTC(+parts.year,+parts.month-1,+parts.day);
 const day=n=>new Date(today-n*86400000).toISOString().slice(0,10);
 return {current:{from:day(days),to:day(1)},previous:{from:day(days*2),to:day(days+1)}};
}
export function createMarketingReader({token,fetcher=fetch,clock=()=>new Date()}={}){
 if(typeof token!=="string"||!token.trim()||/\s/.test(token))throw fail("UNAVAILABLE");
 const cache=new Map(),pending=new Map();
 async function get(path,params={}){
  const url=new URL(path,base);
  url.search=new URLSearchParams(params).toString();
  try{
   const r=await fetcher(url,{headers:{Authorization:"OAuth "+token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
   if(!r.ok)throw Error();
   return await r.json();
  }catch{throw fail("UNAVAILABLE")}
 }
 const id=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
 async function read(periods){
  const data=await get("/management/v1/counters",{per_page:1000});
  const candidates=(Array.isArray(data?.counters)?data.counters:[]).filter(c=>c.source==="sprav"&&/flowera|фловера|флауэра/i.test(String(c.name)));
  if(candidates.length!==1||!id(candidates[0].id))throw fail("UNAVAILABLE");
  const cid=id(candidates[0].id);
  const g=await get("/management/v1/counter/"+cid+"/goals");
  const goals=Array.isArray(g?.goals)?g.goals:[];
  const selected=definitions.map(([key,code,name])=>{
   const exact=goals.filter(x=>Array.isArray(x.conditions)&&x.conditions.some(c=>c?.url===code));
   const matches=exact.length?exact:goals.filter(x=>String(x.name).toLowerCase().includes(name));
   return {key,id:matches.length===1?id(matches[0].id):null};
  });
  const known=selected.filter(x=>x.id!==null);
  if(!known.length||new Set(known.map(x=>x.id)).size!==known.length)throw fail("UNAVAILABLE");
  const metrics=known.map(x=>"ym:s:goal"+x.id+"reaches").join(",");
  async function report(period){
   const d=await get("/stat/v1/data",{ids:cid,metrics,date1:period.from,date2:period.to,accuracy:"full"});
   if(!Array.isArray(d?.totals)||d.totals.length!==known.length||d.totals.some(x=>typeof x!=="number"||!Number.isFinite(x)||x<0))throw fail("UNAVAILABLE");
   const values=Object.fromEntries(selected.map(x=>[x.key,null]));
   known.forEach((x,i)=>{values[x.key]=d.totals[i]});
   return {...period,values,sampled:d.sampled===true};
  }
  const [current,previous]=await Promise.all([report(periods.current),report(periods.previous)]);
  return {current,previous,updatedAt:clock().toISOString(),source:"yandex_business"};
 }
 return async function marketing(days){
  const periods=marketingPeriods(days,clock()),key=days+":"+periods.current.to,now=clock().getTime();
  const hit=cache.get(key);
  if(hit&&now-hit.time<300000)return hit.value;
  if(pending.has(key))return pending.get(key);
  const task=read(periods).then(value=>{
   for(const [k,v] of cache)if(now-v.time>=300000)cache.delete(k);
   cache.set(key,{time:now,value});return value;
  }).finally(()=>pending.delete(key));
  pending.set(key,task);return task;
 };
}
