// Diagnostic-only package: no active runtime, journal or token provider imports.
import {createReadOnlyCatalogAdapters} from "./flowwow-fallback-http.mjs";
import {createCatalogStateReader} from "./flowwow-fallback-state.mjs";
import {decideCatalogFallback} from "./flowwow-fallback-policy.mjs";
export async function handler(){
 let outcome;
 if(process.env.FLOWWOW_FALLBACK_MODE && process.env.FLOWWOW_FALLBACK_MODE!=="observe"){
  outcome={action:"alert",reason:"activation-disabled"};
 }else{
  try{
   const readState=createCatalogStateReader(createReadOnlyCatalogAdapters());
   const decision=decideCatalogFallback(await readState());
   outcome=decision.action==="dispatch"?{action:"dry-run",reason:"would-dispatch"}:decision;
  }catch{outcome={action:"alert",reason:"state-read-failed"};}
 }
 console.log(JSON.stringify(outcome));
 return outcome;
}
