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
  if (!Array.isArray(payload.items) || !Number.isInteger(Number(payload.total))) {
    throw new Error("Unexpected Flowwow response: expected total and items[]");
  }

  total = Number(payload.total);
  products.push(...payload.items);

  if (payload.items.length === 0 || products.length >= total) break;
  page += 1;
}

// Keep the original API object so fields not yet mapped (such as photo data)
// are preserved. Flowwow prices are stored as source data only and are never
// used as Flowera retail prices.
const output = {
  source: "Flowwow Seller API",
  shopId: Number(shopId),
  syncedAt: new Date().toISOString(),
  total: products.length,
  products: products.map((p) => ({
    offerId: p.offerId ?? null,
    productId: p.productId ?? null,
    name: p.name ?? "",
    isActive: p.isActive ?? null,
    type: p.type ?? null,
    available: p.available ?? null,
    stock: p.stock ?? null,
    flowwowPrice: p.price ?? null,
    discount: p.discount ?? null,
    currencyCode: p.currencyCode ?? null,
    raw: p
  }))
};

await mkdir("data", { recursive: true });
const path = "data/flowwow-products.json";
const content = JSON.stringify(output, null, 2) + "\n";
let previous = "";
try { previous = await readFile(path, "utf8"); } catch {}
await writeFile(path, content);
console.log(`Retrieved ${products.length} Flowwow products. ${previous === content ? "No changes." : "Feed updated."}`);
