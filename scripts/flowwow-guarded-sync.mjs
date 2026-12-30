// Guarded synchronization. Repository publication remains the workflow's single git commit.
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createFlowwowPageLoader} from "./flowwow-page-loader.mjs";
import {prepareFlowwowCandidate} from "./flowwow-candidate.mjs";
import {stageFlowwowArtifacts} from "./flowwow-stage-artifacts.mjs";
export async function runGuardedSync({root,loadPage,shopId,syncedAt,minRetainedFraction,pagination},setStage=()=>{}){
  setStage("baseline");
  const draftPath=join(root,"data","flowera-catalog-draft.json");
  const seasonPath=join(root,"assets","seasonal","settings.json");
  const previousBytes=await readFile(draftPath,"utf8");
  const seasonBytes=await readFile(seasonPath,"utf8");
  const previousDraft=JSON.parse(previousBytes);
  const seasonalSettings=JSON.parse(seasonBytes);
  const fetchPage=async request=>{
    setStage("source");
    const page=await loadPage(request);
    setStage("candidate","snapshot");
    return page;
  };
  const candidate=await prepareFlowwowCandidate({readDraft:async()=>previousBytes,loadPage:fetchPage,shopId,syncedAt,minRetainedFraction,pagination},
    check=>setStage("candidate",check));
  setStage("feeds");
  const result=await stageFlowwowArtifacts({candidate,previousDraft,seasonalSettings,minRetainedFraction});
  setStage("baseline");
  // Refuse to overwrite changes detected while building. Git push also rejects a changed main.
  if(await readFile(draftPath,"utf8")!==previousBytes || await readFile(seasonPath,"utf8")!==seasonBytes)
    throw new Error("Local baseline changed during synchronization");
  // No writes until all four outputs have passed validation. A failed write is fatal;
  // the calling workflow uses set -e and never stages or commits a failed build.
  setStage("write");
  for(const [path,content] of Object.entries(result.artifacts))await writeFile(join(root,path),content,"utf8");
  return {offers:result.offers,total:candidate.draft.total,hashes:result.hashes};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  let stage="configuration";
  try{
    const token=process.env.FLOWWOW_API_TOKEN,shopId=process.env.FLOWWOW_SHOP_ID;
    const minRetainedFraction=Number(process.env.FLOWWOW_MIN_RETAINED_FRACTION);
    const loadPage=createFlowwowPageLoader({token,shopId});
    const result=await runGuardedSync({root:process.cwd(),loadPage,shopId,syncedAt:new Date().toISOString(),minRetainedFraction},(value,check)=>{
      stage=check ? value+" reason="+check : value;
    });
    console.log("Validated catalog: "+result.total+" entries, "+result.offers+" exportable offers.");
  }catch{
    // Do not dump arbitrary source errors or credentials to public CI logs.
    console.error("Guarded Flowwow sync stopped (stage="+stage+"); no publication should be attempted.");
    process.exitCode=1;
  }
}
