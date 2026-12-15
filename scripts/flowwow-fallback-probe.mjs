// Read-only diagnostic: ephemeral CI credential only for GitHub API; never for Pages.
import {createReadOnlyCatalogAdapters,CatalogReadError} from "./flowwow-fallback-http.mjs";
import {createCatalogStateReader} from "./flowwow-fallback-state.mjs";
import {runCatalogFallback} from "./flowwow-fallback-runner.mjs";
const readState=createCatalogStateReader(createReadOnlyCatalogAdapters({readToken:process.env.FLOWWOW_PROBE_READ_TOKEN||undefined}));
const outcome=await runCatalogFallback({readState:async()=>{
 try{return await readState();}
 catch(error){
  if(error instanceof CatalogReadError)console.log(JSON.stringify({diagnostic:error.stage,code:error.code}));
  else console.log(JSON.stringify({diagnostic:"state-validation",code:"unverified"}));
  throw error;
 }
}});
console.log(JSON.stringify(outcome));
if(outcome.action==="alert")process.exitCode=1;
