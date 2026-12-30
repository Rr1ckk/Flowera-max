import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {isDeepStrictEqual} from "node:util";
import {createFlowwowPageLoader} from "./flowwow-page-loader.mjs";
import {collectFlowwowSnapshot} from "./flowwow-snapshot-guard.mjs";
import {loadPreviousDraft,validatePreviousDraft} from "./flowwow-previous-draft-guard.mjs";
import {buildCatalog} from "./catalog-auto-sync.mjs";

const id=p=>String(p.productId);
function visible(draft){
  const hidden=new Set(draft.hiddenProductIds.map(String));
  return new Set(draft.products.filter(p=>p.isActive===true && p.isArchived!==true &&
    p.reviewStatus==="price_approved" && Number(p.floweraPrice)>0 && !hidden.has(id(p))).map(id));
}

// Only project fields used by catalog eligibility, pricing and visibility.
function project(p){
  return {productId:p.productId,isActive:p.isActive,isArchived:p.isArchived,name:p.name??"",
    sourceCategoryId:p.categoryId??null,sourceSubCategoryId:p.subCategoryId??null,
    flowwowPrice:p.price??null,flowwowPriceNumeric:p.pricef??null,
    flowwowCurrency:p.currency_code??null,images:Array.isArray(p.images)?p.images:[]};
}

export async function compareSnapshots(readDraft,makeLoader){
  let code="baseline";
  try{
    const previous=await loadPreviousDraft(readDraft);
    const now=new Date().toISOString();
    if(Date.parse(previous.syncedAt)>=Date.parse(now))return {code:"freshness"};
    const snapshots=[];
    for(const pass of ["first","second"]){
      code=pass+"-snapshot";
      const rows=await collectFlowwowSnapshot(makeLoader());
      if(rows.some(p=>typeof p.isActive!=="boolean" || typeof p.isArchived!=="boolean"))
        return {code:"availability"};
      snapshots.push(new Map(rows.map(p=>[id(p),p])));
    }
    const [first,second]=snapshots;
    // The snapshot guard already requires declared total == unique rows on each pass.
    const totals={firstTotal:first.size,secondTotal:second.size};
    if(!isDeepStrictEqual(first,second))return {code:"inconsistent",...totals};

    code="draft";
    const draft=buildCatalog([...first.values()].map(project),previous,now);
    const retained=new Set(draft.products.map(id));
    const oldVisible=visible(previous),nextVisible=visible(draft);
    const counts={...totals,previous:previous.products.length,retained:0,archived:0,inactive:0,
      filtered:0,absent:0,previousVisible:oldVisible.size,visibleRetained:0};
    for(const key of previous.products.map(id)){
      const p=first.get(key);
      if(!p)counts.absent++;
      else if(p.isArchived)counts.archived++;
      else if(!p.isActive)counts.inactive++;
      else if(!retained.has(key))counts.filtered++;
      else counts.retained++;
      if(oldVisible.has(key) && nextVisible.has(key))counts.visibleRetained++;
    }
    counts.newSourceIds=first.size-(counts.previous-counts.absent);
    if(counts.absent)return {code:"unconfirmed-absence",...counts};
    if(!draft.products.length)return {code:"empty-draft",...counts};
    validatePreviousDraft(draft);
    if(counts.retained/counts.previous<0.8 ||
       (oldVisible.size && counts.visibleRetained/oldVisible.size<0.8))
      return {code:"retention",...counts};
    return {code:"consistent",...counts};
  }catch{
    return {code};
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const report=await compareSnapshots(
    ()=>readFile("data/flowera-catalog-draft.json","utf8"),
    ()=>createFlowwowPageLoader({token:process.env.FLOWWOW_API_TOKEN,shopId:process.env.FLOWWOW_SHOP_ID}));
  console.log(JSON.stringify(report));
  if(report.code!=="consistent")process.exitCode=1;
}
