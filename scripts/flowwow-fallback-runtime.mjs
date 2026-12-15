// Runtime assembly. No deployment, IAM or DDL. Default: read-only.
// Live use requires a separately approved secret and dedicated database adapter.
import {createReadOnlyCatalogAdapters} from "./flowwow-fallback-http.mjs";
import {createCatalogStateReader} from "./flowwow-fallback-state.mjs";
import {runCatalogFallback} from "./flowwow-fallback-runner.mjs";
import {createFallbackTokenProvider} from "./flowwow-fallback-app-auth.mjs";
import {createFallbackDispatch} from "./flowwow-fallback-dispatch.mjs";
import {createFallbackJournal} from "./ydb-flowwow-fallback.mjs";
export function createFallbackRuntime({mode="observe",readState,readToken,fetchImpl=fetch,now=Date.now,
 appId,installationId,readPrivateKey,openJournal}={}){
 if(!["observe","active"].includes(mode))throw new Error("Unapproved fallback mode");
 const read=readState??createCatalogStateReader({...createReadOnlyCatalogAdapters({fetchImpl,readToken}),now:()=>new Date(now()).toISOString()});
 if(mode==="observe")return async()=>runCatalogFallback({readState:read});
 if(typeof openJournal!=="function")throw new Error("Missing isolated journal");
 const dispatch=createFallbackDispatch({getToken:createFallbackTokenProvider({appId,installationId,readPrivateKey,fetchImpl,now}),fetchImpl});
 return async()=>{
  let session;
  const journal=async()=>{
   if(!session)session=await openJournal();
   if(typeof session?.run!=="function"||typeof session?.close!=="function")throw new Error("Unverified journal");
   return createFallbackJournal(session.run);
  };
  let result;
  try{
   result=await runCatalogFallback({readState:read,enabled:true,
    reserveAttempt:async key=>(await journal()).reserveAttempt(key),
    recordOutcome:async(key,outcome)=>(await journal()).recordOutcome(key,outcome),dispatch});
  }finally{
   if(typeof session?.close==="function"){
    try{await session.close();}catch{return {action:"alert",reason:"journal-close-unconfirmed",priorAction:result?.action??"unknown"};}
   }
  }
  return result;
 };
}
