// Conservative gate for explicitly marked fallback dispatches.
// Called after the workflow has acquired its concurrency slot and reset to latest main.
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {validatePreviousDraft} from "./flowwow-previous-draft-guard.mjs";
const AGE=7*60*60*1000;
export function fallbackFreshness(draft,now=Date.now()){
 const validated=validatePreviousDraft(draft);
 const synced=Date.parse(validated.syncedAt);
 if(!Number.isFinite(now)||!Number.isFinite(synced)||synced>now)throw new Error("Unverified catalog time");
 return now-synced<AGE?"skip":"sync";
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const catalog=JSON.parse(await readFile("data/flowera-catalog-draft.json","utf8"));
  console.log(fallbackFreshness(catalog));
 }catch{console.error("Fallback freshness validation failed.");process.exitCode=1;}
}
