import { readFile, writeFile } from "node:fs/promises";
import { holidayPriority } from "../assets/seasonal/holiday-policy.mjs";

const sourcePath = "data/flowera-catalog-draft.json";
const outputPath = "yandex.yml";
const catalog = JSON.parse(await readFile(sourcePath, "utf8"));
const hidden = new Set((Array.isArray(catalog.hiddenProductIds)?catalog.hiddenProductIds:[]).map(String));


// Seasonal priority is a presentation hint, not a change to product availability or category.
let seasonalPriority = [];
try {
  const settings = JSON.parse(await readFile("assets/seasonal/settings.json", "utf8"));
  seasonalPriority=holidayPriority(catalog.products,hidden,settings);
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

const offerUrl = (productId) => {
  const url = new URL("https://rr1ckk.github.io/Flowera-max/");
  url.searchParams.set("bouquet", String(productId));
  url.searchParams.set("utm_source", "yandex_maps");
  url.searchParams.set("utm_medium", "organic");
  url.searchParams.set("utm_campaign", "flowera_local");
  url.searchParams.set("utm_content", "yml_offer");
  return url.href;
};

const offers = (Array.isArray(catalog.products) ? catalog.products : [])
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
  .sort((a,b) => seasonalRank(a) - seasonalRank(b))
  .map((p) => {
    const picture = p.images.find((url) => typeof url === "string" && /^https:\/\//i.test(url));
    const description = String(p.description ?? "").trim().slice(0, 3000);
    const shortDescription = description.slice(0, 250);
    const name = String(p.name ?? "").trim();
    if (!name || name.length > 250) {
      throw new Error(`Invalid product name for product ${p.productId}`);
    }

    return [
      `      <offer id="${escapeXml(p.productId)}">`,
      `        <name>${escapeXml(name)}</name>`,
      `        <vendor>Flowera</vendor>`,
      `        <price>${Number(p.floweraPrice)}</price>`,
      `        <currencyId>RUB</currencyId>`,
      `        <categoryId>${categoryIds.get(p.floweraCategory)}</categoryId>`,
      `        <picture>${escapeXml(picture)}</picture>`,
      description ? `        <description>${escapeXml(description)}</description>` : "",
      /^\d{1,20}$/.test(String(p.productId)) ? `        <url>${escapeXml(offerUrl(p.productId))}</url>` : "",
      "      </offer>"
    ].filter(Boolean).join("\n");
  });

if (offers.length === 0) {
  throw new Error("No approved Flowera products with valid prices, categories, and photos; refusing to overwrite the Yandex feed.");
}

const categories = [...categoryIds.entries()]
  .filter(([name]) => offers.some((offer) => offer.includes(`<categoryId>${categoryIds.get(name)}</categoryId>`)))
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
console.log(`Generated ${outputPath}: ${offers.length} approved products.`);
