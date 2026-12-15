// Pure watchdog decision only. No network, credentials, timers, or dispatch.
const time=v=>typeof v==="string"?Date.parse(v):NaN;
const active=new Set(["queued","in_progress","requested","waiting","pending"]);
const validSha=v=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
export function decideCatalogFallback({now,syncedAt,publishedSyncedAt,mainCatalogSha,publishedCatalogSha,runs,workflowEnabled,runHistoryComplete}={}){
 const current=time(now),catalog=time(syncedAt),published=time(publishedSyncedAt);
 const result=(action,reason)=>({action,reason});
 if(![current,catalog,published].every(Number.isFinite)||catalog>current||published>current||published>catalog||
    !validSha(mainCatalogSha)||!validSha(publishedCatalogSha)||workflowEnabled!==true||runHistoryComplete!==true||
    !Array.isArray(runs))return result("alert","unverified-state");
 for(const r of runs){
   if(!r||!Number.isFinite(time(r.createdAt))||time(r.createdAt)>current||
     (!active.has(r.status)&&r.status!=="completed"))return result("alert","unverified-run-history");
 }
 const hour=3600000;
 if(active.size && runs.some(r=>active.has(r.status)))return result("skip","run-active");
 if(catalog!==published||mainCatalogSha!==publishedCatalogSha)return result("alert","publication-not-confirmed");
 if(current-catalog<7*hour)return result("skip","catalog-fresh");
 if(runs.some(r=>current-time(r.createdAt)<hour))return result("skip","recent-attempt");
 return result("dispatch","catalog-stale");
}
