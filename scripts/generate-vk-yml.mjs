import { readFile, writeFile } from "node:fs/promises";

const sourcePath = "data/flowera-catalog-draft.json";
const outputPath = "vk.yml";
const catalog = JSON.parse(await readFile(sourcePath, "utf8"));
const hidden = new Set((Array.isArray(catalog.hiddenProductIds)?catalog.hiddenProductIds:[]).map(String));


// Seasonal priority is a presentation hint, not a change to product availability or category.
let seasonalPriority = [];
try {
  const settings = JSON.parse(await readFile("assets/seasonal/settings.json", "utf8"));
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Ulyanovsk", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date()).map(p => [p.type, p.value]));
  const today = parts.year + "-" + parts.month + "-" + parts.day;
  if (settings.mode === "newyear" || (settings.mode === "auto" && today >= settings.from && today <= settings.through)) {
    seasonalPriority = ["78126530", "78126431", "78030466", "78128976", "78130362"];
  }
} catch { /* Missing seasonal settings must not interrupt normal catalog exports. */ }
const seasonalRank = p => {
  const rank = seasonalPriority.indexOf(String(p.productId));
  return rank < 0 ? seasonalPriority.length : rank;
};

const categoryIds = new Map([
  ["Авторские букеты", 1],
  ["Монобукеты", 2],
  ["Свадебные букеты", 3],
  ["Композиции", 4],
  ["Цветы поштучно", 5],
  ["Открытки", 6]
]);

const escapeXml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;");

const products = (Array.isArray(catalog.products) ? catalog.products : [])
  .filter((p) =>
    p.isActive === true &&
    p.isArchived !== true &&
    !hidden.has(String(p.productId)) &&
    p.reviewStatus === "price_approved" &&
    Number.isFinite(Number(p.floweraPrice)) &&
    Number(p.floweraPrice) > 0 &&
    categoryIds.has(p.floweraCategory) &&
    Array.isArray(p.images) &&
    p.images.some((url) => typeof url === "string" && /^https:\/\//i.test(url))
  )
  .sort((a,b) => seasonalRank(a) - seasonalRank(b));

if (products.length === 0) {
  throw new Error("No approved Flowera products with valid prices, categories, and photos; refusing to overwrite the VK feed.");
}

const offers = products.map((p) => {
  const picture = p.images.find((url) => typeof url === "string" && /^https:\/\//i.test(url));
  const name = String(p.name ?? "").trim();
  if (!name || name.length > 120) {
    throw new Error(`Invalid VK product name for product ${p.productId}`);
  }

  // VK requires a description. Keep real source descriptions unchanged;
  // for empty descriptions, use a transparent manager-confirmation note.
  const description = String(p.description ?? "").trim()
    || "Букет от Flowera. Состав, наличие и актуальную стоимость уточняйте у менеджера перед заказом.";

  return [
    `      <offer id="${escapeXml(p.productId)}" available="true">`,
    `        <name>${escapeXml(name)}</name>`,
    `        <vendor>Flowera</vendor>`,
    `        <vendorCode>${escapeXml(p.productId)}</vendorCode>`,
    `        <price>${Math.round(Number(p.floweraPrice))}</price>`,
    `        <currencyId>RUB</currencyId>`,
    `        <categoryId>${categoryIds.get(p.floweraCategory)}</categoryId>`,
    `        <picture>${escapeXml(picture)}</picture>`,
    `        <description>${escapeXml(description.slice(0, 3000))}</description>`,
    "      </offer>"
  ].join("\n");
});

const categories = [...categoryIds.entries()]
  .filter(([name]) => products.some((p) => p.floweraCategory === name))
  .map(([name, id]) => `        <category id="${id}">${escapeXml(name)}</category>`)
  .join("\n");

const date = new Date().toISOString().slice(0, 16).replace("T", " ");
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<yml_catalog date="${date}">
  <shop>
    <name>Flowera</name>
    <company>Flowera</company>
    <currencies>
      <currency id="RUB" rate="1"/>
    </currencies>
    <categories>
${categories}
    </categories>
    <offers>
${offers.join("\n")}
    </offers>
  </shop>
</yml_catalog>
`;

await writeFile(outputPath, xml + "\n", "utf8");
console.log(`Generated ${outputPath}: ${products.length} approved products.`);
