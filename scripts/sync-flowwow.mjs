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
    const body = await response.text();
    throw new Error(`Flowwow API returned HTTP ${response.status}: ${body.slice(0, 500)}`);
  }

  const payload = await response.json();
  if (!Array.isArray(payload.items)) {
    throw new Error("Unexpected Flowwow response: items[] is missing");
  }

  total = Number(payload.total ?? payload.items.length);
  products.push(...payload.items);

  if (payload.items.length === 0 || products.length >= total) break;
  page += 1;
}

const safeProducts = products.map((p) => ({
  offerId: p.offerId ?? null,
  productId: p.productId ?? null,
  name: p.name ?? "",
  description: p.description ?? "",
  url: p.url ?? "",
  images: Array.isArray(p.images) ? p.images : [],
  isActive: Boolean(p.isActive),
  isArchived: Boolean(p.isArchived),
  available: Number(p.available ?? 0),
  stock: Number(p.stock ?? 0),
  categoryId: p.categoryId ?? null,
  subCategoryId: p.subCategoryId ?? null,
  type: p.type ?? null
}));

const output = {
  source: "Flowwow Seller API",
  shopId: Number(shopId),
  syncedAt: new Date().toISOString(),
  total: safeProducts.length,
  products: safeProducts
};

await mkdir("data", { recursive: true });
const path = "data/flowwow-products.json";
const content = JSON.stringify(output, null, 2) + "\n";
let previous = "";
try { previous = await readFile(path, "utf8"); } catch {}
await writeFile(path, content);
console.log(`Retrieved ${safeProducts.length} Flowwow products. ${previous === content ? "No changes." : "Feed updated."}`);
