// Server-only, read-only adapter. Never expose credentials, raw API replies or
// query text through browser responses, artifacts, or workflow logs.
const SITE = "https://rr1ckk.github.io/Flowera-max/";
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ANALYTICS_URL = "https://www.googleapis.com/webmasters/v3/sites/" +
  encodeURIComponent(SITE) + "/searchAnalytics/query";
const INSPECT_URL = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const day = 86_400_000;
const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit"
});
const nonempty = v => typeof v === "string" && v.length > 0 && !/\s/.test(v);
const finite = n => typeof n === "number" && Number.isFinite(n) && n >= 0;
const status = (state, reason) => ({state, ...(reason ? {reason} : {})});

export function searchConsolePeriod(days, now = new Date()) {
  if (![7, 30].includes(days)) throw new RangeError("Only 7- or 30-day periods are supported.");
  const parts = Object.fromEntries(formatter.formatToParts(now).map(x=>[x.type,x.value]));
  const today = Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day));
  // Allow three days for finalized Search Console metrics. Dates use Pacific time.
  const end = today - 3*day;
  const iso = n=>new Date(n).toISOString().slice(0,10);
  return {startDate:iso(end-(days-1)*day),endDate:iso(end)};
}

export function createGoogleSearchConsoleReader({
  clientId,clientSecret,refreshToken,fetcher=fetch,clock=()=>new Date()
}={}) {
  const configured = [clientId,clientSecret,refreshToken].every(nonempty);
  let saved = null, pending = null;
  async function safeJson(url, method, body, headers) {
    try {
      const r = await fetcher(url,{method,body,headers,redirect:"error",
        cache:"no-store",signal:AbortSignal.timeout(8000)});
      if(!r.ok) return status("unavailable",
        r.status===429 ? "rate_limited" :
        r.status===401||r.status===403 ? "access_denied" :
        r.status===400&&url===TOKEN_URL ? "authorization_required" : "upstream_error");
      const value=await r.json();
      return value && typeof value==="object" && !Array.isArray(value)
        ? {state:"ok",value} : status("unavailable","invalid_response");
    } catch { return status("unavailable","upstream_error"); }
  }
  async function refresh() {
    const encoded=new URLSearchParams({client_id:clientId,client_secret:clientSecret,
      refresh_token:refreshToken,grant_type:"refresh_token"}).toString();
    const r=await safeJson(TOKEN_URL,"POST",encoded,{"Content-Type":"application/x-www-form-urlencoded",
      Accept:"application/json"});
    if(r.state!=="ok")return r;
    const v=r.value;
    if(!nonempty(v.access_token)||typeof v.token_type!=="string"||
        v.token_type.toLowerCase()!=="bearer"||!finite(v.expires_in)||
        v.expires_in<=60||v.expires_in>86400) return status("unavailable","invalid_response");
    // Google can omit scope when unchanged. When reported, fail closed on wider grants.
    if(v.scope!==undefined && (typeof v.scope!=="string"||
       v.scope.trim().split(/\s+/).some(s=>s!==SCOPE)))return status("unavailable","scope_mismatch");
    saved={token:v.access_token,validUntil:clock().getTime()+(v.expires_in-60)*1000};
    return {state:"ok",token:saved.token};
  }
  async function access() {
    if(!configured)return status("not_configured");
    if(saved&&saved.validUntil>clock().getTime())return {state:"ok",token:saved.token};
    if(!pending)pending=refresh().finally(()=>{pending=null});
    return pending;
  }
  async function read(url, data) {
    const a=await access();
    if(a.state!=="ok")return a;
    const r=await safeJson(url,"POST",JSON.stringify(data),{Authorization:"Bearer "+a.token,
      "Content-Type":"application/json",Accept:"application/json"});
    if(r.state!=="ok"&&r.reason==="access_denied")saved=null;
    return r;
  }
  async function summary(days=7) {
    const period=searchConsolePeriod(days,clock());
    const r=await read(ANALYTICS_URL,{...period,type:"web",dataState:"final",aggregationType:"byProperty",rowLimit:1});
    if(r.state!=="ok")return {...r,period,metrics:null};
    const rows=r.value.rows;
    if(rows===undefined||(Array.isArray(rows)&&rows.length===0))
      return {...status("no_data"),period,metrics:null};
    if(!Array.isArray(rows)||rows.length!==1||!rows[0]||
      !["clicks","impressions","ctr","position"].every(k=>finite(rows[0][k]))||
      rows[0].clicks>rows[0].impressions||rows[0].ctr>1)
      return {...status("unavailable","invalid_response"),period,metrics:null};
    const {clicks,impressions,ctr,position}=rows[0];
    return {state:"ok",period,metrics:{clicks,impressions,ctr,
      position:impressions>0?position:null}};
  }
  async function inspect(productId) {
    if(productId!==undefined && (typeof productId!=="string"||!/^\d{1,20}$/.test(productId)))
      throw new TypeError("Expected a numeric bouquet ID.");
    const inspectionUrl=productId===undefined?SITE:SITE+"bouquets/"+productId+"/";
    const r=await read(INSPECT_URL,{siteUrl:SITE,inspectionUrl,languageCode:"ru-RU"});
    if(r.state!=="ok")return {...r,url:inspectionUrl};
    const result=r.value.inspectionResult?.indexStatusResult;
    if(!result||!["PASS","FAIL","NEUTRAL","PARTIAL","VERDICT_UNSPECIFIED"].includes(result.verdict))
      return {...status("unavailable","invalid_response"),url:inspectionUrl};
    const last=result.lastCrawlTime;
    return {state:"ok",url:inspectionUrl,verdict:result.verdict,
      lastCrawlTime:typeof last==="string"&&Number.isFinite(Date.parse(last))?new Date(last).toISOString():null};
  }
  return Object.freeze({summary,inspect});
}
