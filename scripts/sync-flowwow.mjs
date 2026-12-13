import { mkdir, readFile, writeFile } from "node:fs/promises";
import { buildCatalog } from "./catalog-auto-sync.mjs";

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
  if (payload.items.length === 0 && products.length < total) throw new Error("Incomplete Flowwow catalog response");
  if (products.length >= total) break;
  page += 1;
}

// Keep Flowwow's source price and discount separately.
// Derive new Flowera prices from the undiscounted source price in buildCatalog.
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

// Refuse to silently discard manual decisions if the existing snapshot is corrupt.
let previousDraft = { products: [] };
try {
  previousDraft = JSON.parse(await readFile("data/flowera-catalog-draft.json", "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (normalized.length !== total || new Set(normalized.map(p=>String(p.productId))).size !== normalized.length || normalized.some(p=>!/^\d+$/.test(String(p.productId)))) throw new Error("Incomplete or duplicate Flowwow catalog");
const draft = buildCatalog(normalized, previousDraft, feed.syncedAt);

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
