// One narrowly scoped POST adapter. No secret acquisition, storage, retries or deployment.
// A caller must supply a short-lived installation token from a separately approved source.
import {isInstallationToken} from "./flowwow-fallback-token.mjs";
const repository="Rr1ckk/Flowera-max";
const workflow="flowwow-sync.yml";
const endpoint="https://api.github.com/repos/"+repository+"/actions/workflows/"+workflow+"/dispatches";
export function createFallbackDispatch({getToken,fetchImpl=fetch,timeoutMs=10000}={}){
 if(typeof getToken!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw new Error("Invalid dispatch adapter configuration");
 return async target=>{
  if(target?.repository!==repository||target?.workflow!==workflow||target?.ref!=="main")
    throw new Error("Unapproved dispatch target");
  let token;
  try{token=await getToken();}catch{throw new Error("Dispatch authorization unavailable");}
  if(!isInstallationToken(token))throw new Error("Expected GitHub installation token");
  let response;
  try{
   response=await fetchImpl(endpoint,{
    method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(timeoutMs),
    headers:{Accept:"application/vnd.github+json","Authorization":"Bearer "+token,
      "Content-Type":"application/json","X-GitHub-Api-Version":"2026-03-10"},
    body:JSON.stringify({ref:"main",inputs:{fallback:true}})
   });
  }catch{throw new Error("Dispatch response not confirmed");}
  // API 2026-03-10 returns HTTP 200 with a run ID, not HTTP 204.
  // Never read error bodies or retry an uncertain POST.
  if(response.status!==200||!response.body){try{await response.body?.cancel();}catch{}return {accepted:false};}
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{
   for(;;){const {done,value}=await reader.read();if(done)break;
    total+=value.byteLength;if(total>65536)return {accepted:false};chunks.push(Buffer.from(value));}
   const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
   const id=data.workflow_run_id;
   if(!Number.isSafeInteger(id)||id<1||
      data.run_url!=="https://api.github.com/repos/"+repository+"/actions/runs/"+id||
      data.html_url!=="https://github.com/"+repository+"/actions/runs/"+id)return {accepted:false};
   return {accepted:true,runId:id};
  }catch{return {accepted:false};}
  finally{try{await reader.cancel();}catch{}reader.releaseLock();}
 };
}
