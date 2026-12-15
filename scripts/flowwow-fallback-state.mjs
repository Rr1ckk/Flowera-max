// Read-only state assembly. Fixed public paths; no credentials, writes, or dispatch.
// Transport methods must return exact UTF-8 bytes and verified complete run history.
import {createHash} from "node:crypto";
import {validatePreviousDraft} from "./flowwow-previous-draft-guard.mjs";
const artifacts=["data/flowera-catalog-draft.json","yandex.yml","vk.yml"];
const sha=v=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
function fingerprint(values){
  const hash=createHash("sha256");
  for(let i=0;i<artifacts.length;i++){
    const bytes=values[i];
    if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>20*1024*1024)throw new Error("Unverified catalog artifact");
    hash.update(artifacts[i]+"\0"+bytes.length+"\0");hash.update(bytes);
  }
  return hash.digest("hex");
}
function draft(bytes){
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  return validatePreviousDraft(JSON.parse(text));
}
export function createCatalogStateReader({readMainHead,readMainArtifact,readPublicArtifact,readWorkflow,readRunHistory,now=()=>new Date().toISOString()}={}){
  return async()=>{
    const head=await readMainHead();
    if(!sha(head))throw new Error("Unverified main");
    const [main,published,workflow,history]=await Promise.all([
      Promise.all(artifacts.map(path=>readMainArtifact(head,path))),
      Promise.all(artifacts.map(path=>readPublicArtifact(path))),
      readWorkflow(),readRunHistory()
    ]);
    const mainCatalogSha=fingerprint(main),publishedCatalogSha=fingerprint(published);
    const m=draft(main[0]),p=draft(published[0]);
    // Main can advance while reading; do not make a dispatch decision from mixed generations.
    if(await readMainHead()!==head)throw new Error("Main advanced during state read");
    return {now:now(),syncedAt:m.syncedAt,publishedSyncedAt:p.syncedAt,
      mainCatalogSha,publishedCatalogSha,workflowEnabled:workflow?.state==="active"&&workflow?.path===".github/workflows/flowwow-sync.yml",
      runHistoryComplete:history?.complete===true,runs:history?.runs};
  };
}
