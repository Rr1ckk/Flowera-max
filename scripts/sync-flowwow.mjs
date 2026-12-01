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

// Keep only fields needed to review and display products.
// Flowwow prices are deliberately not copied into Flowera's public catalog data.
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

// Draft excludes inactive items and bulb products (not part of Flowera's assortment).
// Flowera category and Flowera price remain blank until manually approved.
const draftProducts = normalized
  .filter((p) => p.isActive && p.sourceCategoryId !== 41)
  .map((p) => ({
    ...p,
    floweraCategory: "",
    floweraPrice: null,
    reviewStatus: "needs_review"
  }));

const draft = {
  note: "Working draft only. Review assortment, assign Flowera categories and set Flowera prices before publishing.",
  syncedAt: feed.syncedAt,
  total: draftProducts.length,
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
