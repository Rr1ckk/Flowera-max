// Dedicated GitHub App token provider. Credentials are supplied by a future secret adapter.
// Does not create an app, install it, fetch a cloud secret, or persist a token.
import {createPrivateKey,sign} from "node:crypto";
import {isInstallationToken} from "./flowwow-fallback-token.mjs";
const identifier=v=>typeof v==="string"&&/^[1-9]\d{0,19}$/.test(v);
const b64=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
export function createFallbackTokenProvider({appId,installationId,readPrivateKey,fetchImpl=fetch,now=Date.now,timeoutMs=10000}={}){
 if(!identifier(appId)||!identifier(installationId)||typeof readPrivateKey!=="function"||
   !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw new Error("Invalid app configuration");
 return async()=>{
  try{
   const key=createPrivateKey(await readPrivateKey());
   if(key.asymmetricKeyType!=="rsa"||key.asymmetricKeyDetails.modulusLength<2048)throw Error();
   const timestamp=now(),seconds=Math.floor(timestamp/1000);
   if(!Number.isFinite(seconds))throw Error();
   const payload=b64({alg:"RS256",typ:"JWT"})+"."+b64({iat:seconds-60,exp:seconds+480,iss:appId});
   const jwt=payload+"."+sign("RSA-SHA256",Buffer.from(payload),key).toString("base64url");
   const response=await fetchImpl("https://api.github.com/app/installations/"+installationId+"/access_tokens",{
    method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(timeoutMs),
    headers:{Accept:"application/vnd.github+json",Authorization:"Bearer "+jwt,"Content-Type":"application/json","X-GitHub-Api-Version":"2026-03-10"},
    body:JSON.stringify({repositories:["Flowera-max"],permissions:{actions:"write"}})
   });
   if(response.status!==201||!response.body){try{await response.body?.cancel();}catch{}throw Error();}
   const reader=response.body.getReader(),chunks=[];let total=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;
    total+=value.byteLength;if(total>1024*1024)throw Error();chunks.push(Buffer.from(value));}}
   finally{try{await reader.cancel();}catch{}reader.releaseLock();}
   const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
   const expires=Date.parse(data.expires_at),permissions=data.permissions;
   if(!isInstallationToken(data.token)||!Number.isFinite(expires)||expires<=now()+60000||expires>timestamp+3660000||
    permissions?.actions!=="write"||Object.entries(permissions).some(([k,v])=>k!=="actions"&&!(k==="metadata"&&v==="read"))||
    !Array.isArray(data.repositories)||data.repositories.length!==1||
    data.repositories[0]?.full_name?.toLowerCase()!=="rr1ckk/flowera-max")throw Error();
   return data.token;
  }catch{throw new Error("Restricted installation authorization not confirmed");}
 };
}
