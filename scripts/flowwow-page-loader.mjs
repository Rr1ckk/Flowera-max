// Read-only Flowwow products POST. No production wiring in this draft.
import {setTimeout as delay} from "node:timers/promises";
import {performance} from "node:perf_hooks";
const retryable = status => status === 429 || (status >= 500 && status <= 599);
function retryAfterMs(value, wallNow) {
  if (typeof value !== "string" || !value.trim()) return 0;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const time = Date.parse(value);
  return Number.isFinite(time) ? Math.max(0,time-wallNow()) : 0;
}
export function createFlowwowPageLoader({token,shopId,fetchImpl=fetch,sleep=delay,now=()=>performance.now(),wallNow=Date.now,random=Math.random,attemptTimeoutMs=10000,budgetMs=60000,maxAttempts=3}={}) {
  if (typeof token !== "string" || !token.trim() || !/^\d+$/.test(String(shopId)) ||
      !Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs<1 || attemptTimeoutMs>60000 ||
      !Number.isSafeInteger(budgetMs) || budgetMs<1 || budgetMs>300000 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts<1 || maxAttempts>3) throw new Error("Invalid Flowwow loader configuration");
  const deadline=now()+budgetMs;
  const endpoint="https://apis.flowwow.com/apiseller/products?shopId="+encodeURIComponent(shopId);
  return async ({page,limit})=>{
    if (!Number.isSafeInteger(page) || page<0 || !Number.isSafeInteger(limit) || limit<1) throw new Error("Invalid Flowwow page request");
    for(let attempt=1;attempt<=maxAttempts;attempt++){
      const remaining=Math.floor(deadline-now());
      if(remaining<1) throw new Error("Flowwow request budget exhausted");
      const signal=AbortSignal.timeout(Math.min(attemptTimeoutMs,remaining));
      let response,waitMs=0;
      try{
        response=await fetchImpl(endpoint,{
          method:"POST",redirect:"error",signal,
          headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
          body:JSON.stringify({page,limit})
        });
      }catch(error){
        if(!signal.aborted && !(error instanceof TypeError)) throw new Error("Flowwow request failed");
        if(attempt===maxAttempts) throw new Error("Flowwow transport retries exhausted");
      }
      if(response){
        if(response.ok){
          try{
            const payload=await response.json();
            if(signal.aborted || now()>=deadline) throw new Error("deadline");
            return payload;
          }catch(error){
            if(!signal.aborted) throw new Error("Invalid or expired Flowwow response");
            if(attempt===maxAttempts) throw new Error("Flowwow transport retries exhausted");
          }
        }else{
          waitMs=retryAfterMs(response.headers?.get("retry-after"),wallNow);
          // Never read or log API error bodies; best effort cancellation is not awaited.
          try{Promise.resolve(response.body?.cancel()).catch(()=>{});}catch{}
          if(!retryable(response.status)) throw new Error("Flowwow API returned HTTP "+response.status);
          if(attempt===maxAttempts) throw new Error("Flowwow HTTP retries exhausted: "+response.status);
        }
      }
      const backoff=Math.max(waitMs,250*2**(attempt-1)+Math.floor(Math.max(0,Math.min(1,random()))*250));
      if(!Number.isFinite(backoff) || backoff>=deadline-now()) throw new Error("Flowwow retry exceeds request budget");
      await sleep(backoff);
    }
    throw new Error("Flowwow retries exhausted");
  };
}
