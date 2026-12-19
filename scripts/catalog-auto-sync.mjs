// Flowera catalog publication policy. No network or file access in this module.
const heldLegacyIds = new Set(["77528849","77759477","76677800","77986139","78059619","77575908","78061850","78044174","76677629","75992384","78112764","75982937","77687440","77863470","76560686","77415695","77820594","75282218","77645234"]);
const excludedBulbIds = new Set(["78013929","78013956","78013906"]);
const allowedCategories = new Set(["Авторские букеты","Монобукеты","Свадебные букеты","Композиции","Цветы поштучно","Открытки"]);
const initialAutoPublished = new Set(["78188096","78188127","78188472","78188484","78188505","78188540","78188570"]);
// Both offers were first observed published in the 13:21 UTC snapshot, before monitor deployment.
const secondAutoPublished = new Set(["77385727","78191952"]);
const validTimestamp = x => typeof x === "string" && Number.isFinite(Date.parse(x));
const idOf = p => String(p.productId ?? "");
const eligible = p => /^\d+$/.test(idOf(p)) && p.isActive === true && p.isArchived !== true && !excludedBulbIds.has(idOf(p)) && !(String(p.sourceCategoryId) === "41" && /луковиц/iu.test(p.name));
export function autoCategory(p) {
  const pair = String(p.sourceCategoryId)+"/"+String(p.sourceSubCategoryId);
  if (pair === "1/3" || ["41/129","41/452","41/465"].includes(pair)) return "Композиции";
  // The mono source group is mixed in the existing catalog. Use the mono default;
  // a manually corrected Flowera category always wins on subsequent syncs.
  if (pair === "1/1") return "Монобукеты";
  if (pair === "1/2") return "Авторские букеты";
  return "";
}
export function autoPrice(p) {
  const raw = p.flowwowPrice ?? p.flowwowPriceNumeric;
  if (typeof raw !== "number" && (typeof raw !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(raw.trim()))) return null;
  if (p.flowwowCurrency != null && !["RUB","RUR","643"].includes(String(p.flowwowCurrency).toUpperCase())) return null;
  const value = Number(raw);
  const result = Math.round(value / 1.4 / 50) * 50;
  return Number.isFinite(value) && value > 0 && Number.isSafeInteger(result) && result > 0 ? result : null;
}
const hasPhoto = p => Array.isArray(p.images) && p.images.some(u => typeof u === "string" && /^https:\/\//i.test(u));
const validName = p => typeof p.name === "string" && p.name.trim().length > 0 && p.name.trim().length <= 120;
const approved = p => p && Number.isFinite(Number(p.floweraPrice)) && Number(p.floweraPrice)>0 && (p.reviewStatus === "price_approved" || ["manual","manual_approved","approved_flowwow_ratio"].includes(p.priceMode));
// Only an explicit, published override is authoritative. Never infer one from
// the existing source description. Both XML feeds cap descriptions at 3000.
export function validateDescriptionOverride(value){
  if(typeof value!=="string" || !value.trim() || value.length>3000 ||
      /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value))
    throw new Error("Invalid manual description override");
  return value;
}
const descriptionSettings = p => Object.hasOwn(p,"descriptionOverride") ? {descriptionOverride:validateDescriptionOverride(p.descriptionOverride)} : {};
const settings = p => ({productId:p.productId,floweraCategory:p.floweraCategory,floweraPrice:p.floweraPrice,priceMode:p.priceMode,priceSource:p.priceSource,reviewStatus:p.reviewStatus,...(validTimestamp(p.firstPublishedAt)?{firstPublishedAt:p.firstPublishedAt}:{}),...descriptionSettings(p)});
export function buildCatalog(normalized, previousDraft, syncedAt) {
  if (!Array.isArray(normalized) || !previousDraft || !Array.isArray(previousDraft.products)) throw new Error("Invalid catalog snapshot");
  const previousById = new Map((Array.isArray(previousDraft.retainedApprovals)?previousDraft.retainedApprovals:[]).map(p=>[idOf(p),p]));
  for (const p of previousDraft.products) previousById.set(idOf(p),p);
  const hidden = new Set((Array.isArray(previousDraft.hiddenProductIds)?previousDraft.hiddenProductIds:[]).map(String).filter(id=>/^\d+$/.test(id)));
  const products = normalized.filter(eligible).map(p=>{
    const old = previousById.get(idOf(p)) ?? {};
    const oldCategory = allowedCategories.has(old.floweraCategory) ? old.floweraCategory : "";
    // Preserve existing approved prices, including all legacy approvals. Only prices
    // explicitly created by this new automation follow Flowwow on later syncs.
    const fixedPrice = approved(old) && old.priceMode !== "auto_flowwow_ratio";
    const canAuto = !heldLegacyIds.has(idOf(p)) || old.reviewStatus === "price_approved" || old.priceMode === "auto_flowwow_ratio";
    const category = oldCategory || (canAuto ? autoCategory(p) : "");
    const candidate = canAuto && category && validName(p) && hasPhoto(p) ? autoPrice(p) : null;
    const price = fixedPrice ? old.floweraPrice : candidate;
    const priceMode = fixedPrice ? (old.priceMode ?? "manual_approved") : candidate !== null ? "auto_flowwow_ratio" : old.priceMode === "auto_flowwow_ratio" ? old.priceMode : null;
    const priceSource = fixedPrice ? (old.priceSource ?? "manual_approved") : candidate !== null ? "auto_flowwow_ratio" : null;
    const firstPublishedAt = validTimestamp(old.firstPublishedAt) ? old.firstPublishedAt :
      initialAutoPublished.has(idOf(p)) && old.reviewStatus === "price_approved" ? "2026-12-13T07:24:48.026Z" :
      secondAutoPublished.has(idOf(p)) && old.reviewStatus === "price_approved" ? "2026-12-13T13:21:09.908Z" :
      old.reviewStatus !== "price_approved" && price !== null && category && validName(p) && hasPhoto(p) && !hidden.has(idOf(p)) ? syncedAt : null;
    const manualDescription=descriptionSettings(old);
    const {descriptionOverride: _sourceOverride,...source}=p;
    return {...source,...manualDescription,...(Object.hasOwn(manualDescription,"descriptionOverride")?{description:manualDescription.descriptionOverride}:{}),...(firstPublishedAt?{firstPublishedAt}:{}),floweraCategory:category,floweraPrice:price,priceMode,priceSource,reviewStatus:price !== null && category ? "price_approved" : price !== null ? "price_approved_category_needed" : category ? "category_approved_price_needed" : "needs_review"};
  });
  // Inactive / absent products must not publish, but their manual choices should
  // survive temporary removal and reactivation.
  const liveIds = new Set(products.map(idOf));
  const retainedApprovals = [...previousById.values()].filter(p=>!liveIds.has(idOf(p)) && (approved(p)||allowedCategories.has(p.floweraCategory)||Object.hasOwn(p,"descriptionOverride"))).map(settings);
  return {note:"New supported active offers publish automatically; manual approvals and hidden IDs are preserved. Legacy held or unsupported offers require review.",syncedAt,total:products.length,hiddenProductIds:[...hidden],retainedApprovals,products};
}
