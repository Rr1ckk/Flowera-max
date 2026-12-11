import { mkdir, readFile, writeFile } from "node:fs/promises";

const token = process.env.FLOWWOW_API_TOKEN;
const shopId = process.env.FLOWWOW_SHOP_ID || "385598";

if (!token) throw new Error("Missing FLOWWOW_API_TOKEN repository secret");

const endpoint = `https://apis.flowwow.com/apiseller/products?shopId=${encodeURIComponent(shopId)}`;
const limit = 1000;
const products = [];
let page = 0;
let total = Infinity;

while (products.length < total) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ page, limit })
  });

  if (!response.ok) {
    // Do not print the response body: API errors can contain private information.
    throw new Error(`Flowwow API returned HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (!Array.isArray(payload.items) || !Number.isInteger(Number(payload.total))) {
    throw new Error("Unexpected Flowwow response: expected total and items[]");
  }

  total = Number(payload.total);
  products.push(...payload.items);
  if (payload.items.length === 0 || products.length >= total) break;
  page += 1;
}

// Keep Flowwow's source price and discount separately.
// Do not calculate Flowera prices until the displayed-price semantics are verified.
const normalized = products.map((p) => ({
  productId: p.productId ?? null,
  name: p.name ?? "",
  description: p.description ?? "",
  isActive: p.isActive === true,
  isArchived: p.isArchived === true,
  available: p.available ?? null,
  stock: p.stock ?? null,
  sourceCategoryId: p.categoryId ?? null,
  sourceSubCategoryId: p.subCategoryId ?? null,
  flowwowPrice: p.price ?? null,
  flowwowPriceNumeric: p.pricef ?? null,
  flowwowDiscount: p.discount ?? null,
  flowwowDiscountFraction: p.discountf ?? null,
  flowwowCurrency: p.currency_code ?? null,
  images: Array.isArray(p.images) ? p.images : [],
  flowwowUrl: p.url ?? ""
}));

const feed = {
  source: "Flowwow Seller API",
  shopId: Number(shopId),
  syncedAt: new Date().toISOString(),
  total: normalized.length,
  products: normalized
};

// Preserve Flowera's reviewed category and manually approved price across syncs.
let previousDraft = { products: [] };
try {
  previousDraft = JSON.parse(await readFile("data/flowera-catalog-draft.json", "utf8"));
} catch {
  // First sync or missing draft: create a fresh review draft.
}
const previousById = new Map(
  (Array.isArray(previousDraft.products) ? previousDraft.products : [])
    .map((p) => [String(p.productId), p])
);

// Exclude individual wax-coated bulbs, not the entire seasonal category.
const excludedBulbIds = new Set(["78013929", "78013956", "78013906"]);
const draftProducts = normalized
  .filter((p) => p.isActive && !p.isArchived && !excludedBulbIds.has(String(p.productId)) && !(String(p.sourceCategoryId) === "41" && /луковиц/iu.test(p.name)))
  .map((p) => {
    const previous = previousById.get(String(p.productId)) ?? {};
    const hasApprovedPrice = previous.floweraPrice !== null
      && previous.floweraPrice !== undefined
      && Number(previous.floweraPrice) > 0
      && (previous.reviewStatus === "price_approved"
        || ["manual", "manual_approved", "approved_flowwow_ratio"].includes(previous.priceMode));
    const hasReviewedCategory = typeof previous.floweraCategory === "string"
      && previous.floweraCategory.length > 0;
    return {
      ...p,
      floweraCategory: hasReviewedCategory ? previous.floweraCategory : "",
      floweraPrice: hasApprovedPrice ? previous.floweraPrice : null,
      priceMode: hasApprovedPrice ? (previous.priceMode ?? "manual_approved") : null,
      priceSource: hasApprovedPrice ? (previous.priceSource ?? "manual_approved") : null,
      reviewStatus: hasApprovedPrice && hasReviewedCategory
        ? "price_approved"
        : hasApprovedPrice
          ? "price_approved_category_needed"
          : hasReviewedCategory
            ? "category_approved_price_needed"
            : "needs_review"
    };
  });

const draft = {
  note: "Working draft only. Review assortment, assign Flowera categories and set Flowera prices before publishing.",
  syncedAt: feed.syncedAt,
  total: draftProducts.length,
  ...(Array.isArray(previousDraft.hiddenProductIds)?{hiddenProductIds:[...new Set(previousDraft.hiddenProductIds.map(String).filter(id=>/^\d+$/.test(id)))]}:{}),
  products: draftProducts
};

await mkdir("data", { recursive: true });
const outputs = [
  ["data/flowwow-products.json", feed],
  ["data/flowera-catalog-draft.json", draft]
];

for (const [path, value] of outputs) {
  const content = JSON.stringify(value, null, 2) + "\n";
  let previous = "";
  try { previous = await readFile(path, "utf8"); } catch {}
  await writeFile(path, content);
  console.log(`${path}: ${value.total} products. ${previous === content ? "No changes." : "Updated."}`);
}
