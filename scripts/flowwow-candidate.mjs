// Isolated candidate: prepares a replacement in memory, never writes files or publishes.
import {collectFlowwowSnapshot} from "./flowwow-snapshot-guard.mjs";
import {loadPreviousDraft,validatePreviousDraft} from "./flowwow-previous-draft-guard.mjs";
import {buildCatalog} from "./catalog-auto-sync.mjs";
export async function prepareFlowwowCandidate({readDraft,loadPage,shopId,syncedAt,minRetainedFraction,pagination},onCheck=()=>{}){
  onCheck("configuration");
  if (!/^\d+$/.test(String(shopId)) || !Number.isSafeInteger(Number(shopId)) || Number(shopId)<1 ||
      typeof syncedAt!=="string" || !Number.isFinite(Date.parse(syncedAt)) ||
      typeof minRetainedFraction!=="number" || !Number.isFinite(minRetainedFraction) ||
      minRetainedFraction<=0 || minRetainedFraction>1) throw new Error("Invalid candidate configuration");
  onCheck("previous");
  const previous=await loadPreviousDraft(readDraft);
  onCheck("freshness");
  if(Date.parse(syncedAt)<=Date.parse(previous.syncedAt))throw new Error("Candidate snapshot is not newer");
  onCheck("snapshot");
  const products=await collectFlowwowSnapshot(loadPage,pagination);
  onCheck("availability");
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
  onCheck("draft");
  const draft=validatePreviousDraft(buildCatalog(normalized,previous,syncedAt));
  const candidateIds=new Set(draft.products.map(p=>String(p.productId)));
  const retained=previous.products.filter(p=>candidateIds.has(String(p.productId))).length;
  onCheck("catalog-retention",{catalogRequired:previous.products.length,catalogRetained:retained});
  if(retained/previous.products.length<minRetainedFraction)
    throw new Error("Unexpected loss of previous catalog products");
  const visibleIds=d=>new Set(d.products.filter(p=>p.isActive===true && p.isArchived!==true &&
    p.reviewStatus==="price_approved" && Number(p.floweraPrice)>0 &&
    !d.hiddenProductIds.map(String).includes(String(p.productId))).map(p=>String(p.productId)));
  const oldVisible=visibleIds(previous),nextVisible=visibleIds(draft);
  const visibleRetained=[...oldVisible].filter(id=>nextVisible.has(id)).length;
  onCheck("visible-retention",{visibleRequired:oldVisible.size,visibleRetained});
  if(oldVisible.size && visibleRetained/oldVisible.size<minRetainedFraction)
    throw new Error("Unexpected loss of previously visible catalog products");
  return {feed:{source:"Flowwow Seller API",shopId:Number(shopId),syncedAt,total:normalized.length,products:normalized},draft};
}
