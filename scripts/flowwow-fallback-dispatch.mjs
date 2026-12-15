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
    body:JSON.stringify({ref:"main",return_run_details:false})
   });
  }catch{throw new Error("Dispatch response not confirmed");}
  // The documented empty 204 acknowledges acceptance, not completion.
  // Never read error bodies, and never retry an uncertain POST.
  try{await response.body?.cancel();}catch{}
  return {accepted:response.status===204};
 };
}
