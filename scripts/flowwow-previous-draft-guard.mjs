// Validate the existing draft before a future synchronization may build a replacement.
import {categories} from "./catalog-edit-core.mjs";
import {validateDescriptionOverride} from "./catalog-auto-sync.mjs";
const topKeys = new Set(["note","syncedAt","total","hiddenProductIds","retainedApprovals","products"]);
const settingKeys = ["productId","floweraCategory","floweraPrice","priceMode","priceSource","reviewStatus","firstPublishedAt","descriptionOverride"];
const productKeys = new Set([...settingKeys,"name","description","isActive","isArchived","available","stock","sourceCategoryId","sourceSubCategoryId","flowwowPrice","flowwowPriceNumeric","flowwowDiscount","flowwowDiscountFraction","flowwowCurrency","images","flowwowUrl"]);
const retainedKeys = new Set(settingKeys);
const statuses = new Set(["price_approved","price_approved_category_needed","category_approved_price_needed","needs_review"]);
const modes = new Set([null,"manual","manual_approved","approved_flowwow_ratio","auto_flowwow_ratio"]);
const plain = v => v !== null && typeof v === "object" && !Array.isArray(v);
const idOf = v => (typeof v === "string" || Number.isSafeInteger(v)) && /^[1-9]\d*$/.test(String(v)) ? String(v) : null;
const known = (obj,keys) => plain(obj) && Object.keys(obj).every(k=>keys.has(k));
const validTime = v => typeof v === "string" && Number.isFinite(Date.parse(v));
export function validatePreviousDraft(draft) {
  if (!known(draft,topKeys) || !validTime(draft.syncedAt) ||
      !Array.isArray(draft.products) || draft.products.length === 0 ||
      draft.total !== draft.products.length || !Array.isArray(draft.hiddenProductIds) ||
      !Array.isArray(draft.retainedApprovals)) throw new Error("Invalid previous catalog structure");
  const ids = new Set();
  for (const [entries,keys] of [[draft.products,productKeys],[draft.retainedApprovals,retainedKeys]]) {
    for (const p of entries) {
      if (!known(p,keys)) throw new Error("Unknown previous catalog fields");
      if (Object.hasOwn(p,"descriptionOverride")) {
        const description=validateDescriptionOverride(p.descriptionOverride);
        if (keys===productKeys && p.description!==description) throw new Error("Inconsistent manual description override");
      }
      const id = idOf(p.productId);
      if (!id || ids.has(id)) throw new Error("Invalid or duplicate previous catalog ID");
      ids.add(id);
      const cat = categories.includes(p.floweraCategory);
      const price = Number.isSafeInteger(p.floweraPrice) && p.floweraPrice > 0;
      if ((!cat && p.floweraCategory !== "") || (!price && p.floweraPrice !== null) ||
          !statuses.has(p.reviewStatus) || !modes.has(p.priceMode) || !modes.has(p.priceSource) ||
          (p.firstPublishedAt !== undefined && !validTime(p.firstPublishedAt))) {
        throw new Error("Invalid previous catalog settings");
      }
      const expected = price && cat ? "price_approved" : price ? "price_approved_category_needed" : cat ? "category_approved_price_needed" : "needs_review";
      if (p.reviewStatus !== expected || (price && (p.priceMode === null || p.priceSource === null))) throw new Error("Inconsistent previous catalog approval");
    }
  }
  const hidden = draft.hiddenProductIds.map(idOf);
  if (hidden.includes(null) || new Set(hidden).size !== hidden.length) throw new Error("Invalid hidden product IDs");
  return draft;
}
// No fallback to an empty previous catalog, even on ENOENT. Initial import is a separate operation.
export async function loadPreviousDraft(readDraft) {
  const raw = await readDraft();
  return validatePreviousDraft(JSON.parse(raw));
}
