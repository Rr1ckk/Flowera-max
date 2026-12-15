// Transport-independent watchdog orchestration. Dry-run by default.
// reserveAttempt MUST durably and atomically insert a unique key only if absent.
// Claims must not expire or be automatically removed after an ambiguous dispatch.
// This module provides no cloud storage or GitHub network adapter.
import {decideCatalogFallback} from "./flowwow-fallback-policy.mjs";
const result=(action,reason,extra={})=>({action,reason,...extra});
const generation=s=>"flowwow:"+new Date(Date.parse(s.syncedAt)).toISOString();
export async function runCatalogFallback({readState,reserveAttempt,recordOutcome,dispatch,enabled=false}={}){
  if(typeof readState!=="function")return result("alert","missing-state-reader");
  let first;
  try{first=await readState();}catch{return result("alert","state-read-failed");}
  const decision=decideCatalogFallback(first);
  if(decision.action!=="dispatch")return decision;
  if(enabled!==true)return result("dry-run","would-dispatch");
  if([reserveAttempt,recordOutcome,dispatch].some(f=>typeof f!=="function"))return result("alert","missing-dispatch-adapter");
  const key=generation(first);
  let claimed;
  try{claimed=await reserveAttempt(key);}catch{return result("alert","claim-unverified");}
  if(claimed===false)return result("alert","already-reserved");
  if(claimed!==true)return result("alert","claim-unverified");
  // Even if recording fails, the durable claim remains and must never be reused automatically.
  async function finish(action,reason,outcome){
    try{if(await recordOutcome(key,outcome)!==true)return result("alert","outcome-unverified",{dispatchState:outcome});}
    catch{return result("alert","outcome-unverified",{dispatchState:outcome});}
    return result(action,reason);
  }
  let latest;
  try{latest=await readState();}catch{return finish("alert","state-recheck-failed","not-sent");}
  const check=decideCatalogFallback(latest);
  if(check.action!=="dispatch" || generation(latest)!==key ||
      latest.mainCatalogSha!==first.mainCatalogSha || latest.publishedCatalogSha!==first.publishedCatalogSha)
    return finish("alert","state-changed-after-claim","not-sent");
  try{
    // Adapter must perform a single POST without retries, redirects or arbitrary target selection.
    const response=await dispatch({repository:"Rr1ckk/Flowera-max",workflow:"flowwow-sync.yml",ref:"main"});
    if(response?.accepted===true)return finish("submitted","dispatch-accepted","accepted");
    // A non-acknowledged result is deliberately not retried.
    return finish("alert","dispatch-unconfirmed","unknown");
  }catch{return finish("alert","dispatch-unconfirmed","unknown");}
}
