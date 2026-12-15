// Isolated candidate: prepares a replacement in memory, never writes files or publishes.
import {collectFlowwowSnapshot} from "./flowwow-snapshot-guard.mjs";
import {loadPreviousDraft,validatePreviousDraft} from "./flowwow-previous-draft-guard.mjs";
import {buildCatalog} from "./catalog-auto-sync.mjs";
export async function prepareFlowwowCandidate({readDraft,loadPage,shopId,syncedAt,minRetainedFraction,pagination}){
  if (!/^\d+$/.test(String(shopId)) || !Number.isSafeInteger(Number(shopId)) || Number(shopId)<1 ||
      typeof syncedAt!=="string" || !Number.isFinite(Date.parse(syncedAt)) ||
      typeof minRetainedFraction!=="number" || !Number.isFinite(minRetainedFraction) ||
      minRetainedFraction<=0 || minRetainedFraction>1) throw new Error("Invalid candidate configuration");
  const previous=await loadPreviousDraft(readDraft);
  if(Date.parse(syncedAt)<=Date.parse(previous.syncedAt))throw new Error("Candidate snapshot is not newer");
  const products=await collectFlowwowSnapshot(loadPage,pagination);
  const normalized=products.map(p=>{
    if(typeof p.isActive!=="boolean" || typeof p.isArchived!=="boolean")
      throw new Error("Invalid Flowwow availability flags");
    return {
      productId:p.productId,name:p.name??"",description:p.description??"",
      isActive:p.isActive,isArchived:p.isArchived,available:p.available??null,stock:p.stock??null,
      sourceCategoryId:p.categoryId??null,sourceSubCategoryId:p.subCategoryId??null,
      flowwowPrice:p.price??null,flowwowPriceNumeric:p.pricef??null,
      flowwowDiscount:p.discount??null,flowwowDiscountFraction:p.discountf??null,
      flowwowCurrency:p.currency_code??null,images:Array.isArray(p.images)?p.images:[],flowwowUrl:p.url??""
    };
  });
  const draft=validatePreviousDraft(buildCatalog(normalized,previous,syncedAt));
  const candidateIds=new Set(draft.products.map(p=>String(p.productId)));
  const retained=previous.products.filter(p=>candidateIds.has(String(p.productId))).length;
  if(retained/previous.products.length<minRetainedFraction)
    throw new Error("Unexpected loss of previous catalog products");
  return {feed:{source:"Flowwow Seller API",shopId:Number(shopId),syncedAt,total:normalized.length,products:normalized},draft};
}
