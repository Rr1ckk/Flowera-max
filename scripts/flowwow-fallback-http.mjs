// Read-only public GitHub and Pages transport. No POST, credentials or arbitrary URLs.
const repository="Rr1ckk/Flowera-max";
const api="https://api.github.com/repos/"+repository;
const pages="https://rr1ckk.github.io/Flowera-max/";
const workflow="/actions/workflows/flowwow-sync.yml";
const paths=new Set(["data/flowera-catalog-draft.json","yandex.yml","vk.yml"]);
const validSha=s=>typeof s==="string"&&/^[a-f0-9]{40}$/.test(s);
const positive=v=>Number.isSafeInteger(v)&&v>0;
export class CatalogReadError extends Error {
 constructor(stage,code){super("Catalog read failed");this.stage=stage;this.code=code;}
}
export function createReadOnlyCatalogAdapters({fetchImpl=fetch,timeoutMs=10000,readToken}={}){
 if(readToken!==undefined && (typeof readToken!=="string"||!readToken||readToken.length>8192||!/^[A-Za-z0-9_.-]+$/.test(readToken)))throw new Error("Invalid read token");
 if(!positive(timeoutMs)||timeoutMs>30000)throw new Error("Invalid read timeout");
 async function bytes(url,accept){
  const github=url.startsWith(api+"/");
  const stage=github?(url.includes("/runs?")?"github-history":url.includes("/contents/")?"github-artifact":url.includes("/git/ref/")?"github-ref":"github-workflow"):"pages-artifact";
  const headers={Accept:accept,"Cache-Control":"no-cache"};
  if(github&&readToken!==undefined)headers.Authorization="Bearer "+readToken;
  let res;
  try{res=await fetchImpl(url,{method:"GET",redirect:"error",cache:"no-store",headers,signal:AbortSignal.timeout(timeoutMs)});}
  catch{throw new CatalogReadError(stage,"transport");}
  if(res.status!==200 || !res.body){try{await res.body?.cancel();}catch{}throw new CatalogReadError(stage,Number.isInteger(res.status)&&res.status>=100&&res.status<=599?"http-"+res.status:"invalid-response");}
  const limit=20*1024*1024;
  const reader=res.body.getReader(),chunks=[];let size=0;
  try{
   for(;;){const {done,value}=await reader.read();if(done)break;
    size+=value.byteLength;if(size>limit)throw new CatalogReadError(stage,"size-limit");chunks.push(Buffer.from(value));}
  }catch(error){if(error instanceof CatalogReadError)throw error;throw new CatalogReadError(stage,"body-read");}finally{try{await reader.cancel();}catch{}reader.releaseLock();}
  if(!size)throw new CatalogReadError(stage,"empty-response");
  return Buffer.concat(chunks,size);
 }
 const json=async path=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await bytes(api+path,"application/vnd.github+json")));
 const checkPath=path=>{if(!paths.has(path))throw new Error("Unexpected catalog path");};
 async function page(index){
  const v=await json(workflow+"/runs?branch=main&per_page=100&page="+index);
  if(!Number.isSafeInteger(v?.total_count)||v.total_count<0||v.total_count>1000||!Array.isArray(v.workflow_runs))
    throw new Error("Unverified workflow history");
  if(v.workflow_runs.length!==Math.min(100,Math.max(0,v.total_count-(index-1)*100)))
    throw new Error("Incomplete workflow history page");
  for(const r of v.workflow_runs){
   if(!positive(r?.id)||!positive(r.workflow_id)||r.head_branch!=="main"||
      r.head_repository?.full_name?.toLowerCase()!==repository.toLowerCase()||
      typeof r.status!=="string"||!Number.isFinite(Date.parse(r.created_at)))
    throw new Error("Unverified workflow run");
  }
  return v;
 }
 return {
  readMainHead:async()=>{const v=await json("/git/ref/heads/main");
    if(v.ref!=="refs/heads/main"||v.object?.type!=="commit"||!validSha(v.object.sha))throw new Error("Unverified main ref");
    return v.object.sha;},
  readMainArtifact:async(ref,path)=>{checkPath(path);if(!validSha(ref))throw new Error("Invalid pinned ref");
    return bytes(api+"/contents/"+path+"?ref="+ref,"application/vnd.github.raw+json");},
  readPublicArtifact:async path=>{checkPath(path);return bytes(pages+path,"*/*");},
  readWorkflow:()=>json(workflow),
  readRunHistory:async()=>{
    const first=await page(1),all=[...first.workflow_runs],ids=new Set(all.map(r=>r.id));
    if(ids.size!==all.length)throw new Error("Duplicate workflow runs");
    for(let i=2;i<=Math.ceil(first.total_count/100);i++){
      const next=await page(i);
      if(next.total_count!==first.total_count)throw new Error("Workflow history changed");
      for(const r of next.workflow_runs){if(ids.has(r.id))throw new Error("Duplicate workflow runs");ids.add(r.id);all.push(r);}
    }
    const final=await page(1);
    const signature=v=>JSON.stringify(v.workflow_runs.map(r=>[r.id,r.status,r.created_at,r.workflow_id]));
    if(final.total_count!==first.total_count||signature(final)!==signature(first)||all.length!==first.total_count||
       new Set(all.map(r=>r.workflow_id)).size>1)throw new Error("Workflow history changed");
    return {complete:true,runs:all.map(r=>({status:r.status,createdAt:r.created_at}))};
  }
 };
}
