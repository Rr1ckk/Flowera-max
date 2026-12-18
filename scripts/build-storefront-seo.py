"""Generate public HTML in a fresh Pages staging directory, without network access."""
import json
import re
import sys
import xml.etree.ElementTree as ET
from html import escape
from pathlib import Path
from urllib.parse import urlsplit

BASE = "https://rr1ckk.github.io/Flowera-max/"
PHONE = "+79050351489"
CITY = "Ульяновск"
SHOP = {
    "@type": "Florist", "@id": BASE + "#flowera", "name": "Flowera", "url": BASE,
    "telephone": PHONE, "areaServed": [CITY, "Ульяновская область"],
    "address": {"@type": "PostalAddress", "addressLocality": CITY, "addressCountry": "RU"},
}
TITLE = "Flowera — доставка цветов и букетов в Ульяновске 24/7"
DESCRIPTION = ("Цветы в Ульяновске с круглосуточной доставкой по городу и области. "
               "Авторские букеты, розы и композиции Flowera. Цены, фотографии и самовывоз.")
NOTICE = "Наличие и окончательную цену подтвердит менеджер."
SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9"


def public_image(value):
    if not isinstance(value, str) or not value.startswith("https://"):
        return False
    parsed = urlsplit(value)
    return bool(parsed.hostname and "@" not in parsed.netloc and
                not re.search(r'[\s<>"\\\x00-\x1f]', value))


def products(data):
    """Match the storefront's visibility rules. Never serialize the raw draft."""
    hidden = set(map(str, data.get("hiddenProductIds", [])))
    seen = set()
    for raw in data["products"]:
        sku = str(raw.get("productId", ""))
        if (raw.get("isActive") is not True or raw.get("isArchived") is True
                or sku in hidden or raw.get("reviewStatus") != "price_approved"):
            continue
        name = raw.get("name")
        category = raw.get("floweraCategory")
        images = raw.get("images")
        if not (isinstance(name, str) and name.strip() and isinstance(category, str)
                and category.strip() and isinstance(images, list)):
            continue
        image = next((src for src in images if public_image(src)), None)
        price = raw.get("floweraPrice")
        if not image or not isinstance(price, int) or isinstance(price, bool) or price <= 0:
            continue
        if not re.fullmatch(r"[0-9]{1,20}", sku) or sku in seen:
            raise ValueError("Invalid or duplicate public product ID")
        seen.add(sku)
        description = raw.get("description")
        yield {"id": sku, "name": name.strip(), "category": category.strip(),
               "price": price, "image": image, "url": BASE + "bouquets/" + sku + "/",
               "text": description.strip() if isinstance(description, str) else ""}
    if not seen:
        raise ValueError("No public products")


def rub(price):
    return f"{price:,}".replace(",", "\u00a0") + "\u00a0₽"


def metadata(title, description, url, entity, image=None):
    # JSON-LD belongs in a raw text element. HTML escaping would break JSON.
    schema = json.dumps({"@context": "https://schema.org", **entity},
                        ensure_ascii=False).replace("<", r"\u003c")
    tags = [
        f'<title>{escape(title)}</title>',
        f'<meta name="description" content="{escape(description)}">',
        f'<link rel="canonical" href="{url}">',
        f'<meta property="og:url" content="{url}">',
        f'<meta property="og:title" content="{escape(title)}">',
        f'<meta property="og:description" content="{escape(description)}">',
        f'<link rel="stylesheet" href="{BASE}assets/storefront-seo.css">',
        f'<script type="application/ld+json">{schema}</script>',
    ]
    if image:
        tags.append(f'<meta property="og:image" content="{escape(image)}">')
    return "\n".join(tags)


def product_page(item):
    name, sku, photo = item["name"], item["id"], item["image"]
    price, url, category = item["price"], item["url"], item["category"]
    title = f"{name} — {rub(price)} в Ульяновске | Flowera"
    description = (f"{category} · {name} за {rub(price)}. Доставка 24/7 по Ульяновску и области "
                   "или самовывоз. " + NOTICE)
    product = {
        "@type": "Product", "name": name, "sku": sku, "image": photo, "url": url,
        "description": item["text"] or description, "category": category,
        "offers": {"@type": "Offer", "url": url, "price": price,
                   "priceCurrency": "RUB", "seller": SHOP},
    }
    text = item["text"] or f"Чтобы уточнить состав у флориста, назовите номер {sku}."
    return f"""<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#efe8d8">
{metadata(title, description, url, product, photo)}
</head>
<body class="flowera-product">
<header>
  <a href="{BASE}" aria-label="На главную Flowera"><img width="148" height="30"
     src="{BASE}assets/flowera-logo-horizontal.svg" alt="Flowera"></a>
  <a href="{BASE}#bouquets">Все букеты</a>
</header>
<main>
  <img class="photo" src="{escape(photo)}" alt="{escape(name)}" fetchpriority="high"
       width="800" height="800" referrerpolicy="no-referrer">
  <article>
    <p class="category">{escape(category)}</p>
    <h1>{escape(name)}</h1>
    <p class="price">{rub(price)}</p>
    <p class="composition">{escape(text)}</p>
    <p class="delivery">Доставка по Ульяновску и области 24/7 · Самовывоз</p>
    <a class="open" href="{BASE}?bouquet={sku}">Открыть в каталоге</a>
    <a class="call" href="tel:{PHONE}">Позвонить флористу</a>
    <p class="notice">{NOTICE}</p>
  </article>
</main>
</body>
</html>
"""


def directory(items):
    groups = {}
    for item in items:
        groups.setdefault(item["category"], []).append(
            f'<li><a href="{item["url"]}"><span>{escape(item["name"])}</span>'
            f'<span>{rub(item["price"])}</span></a></li>')
    lists = "".join(f'<h3>{escape(cat)}</h3><ul>{"".join(rows)}</ul>'
                    for cat, rows in groups.items())
    return (f'<details class="flowera-directory">'
            f'<summary>Все букеты и композиции · {len(items)}</summary>'
            f'<p id="bouquets">Цветы в Ульяновске с доставкой по городу и области или самовывозом.</p>'
            f'{lists}<p>{NOTICE}</p></details>')


def homepage(html, items):
    title = "<title>Flowera — цветы рядом</title>"
    marker = '<div class="home-service">'
    if html.count(title) != 1 or html.count(marker) != 1:
        raise ValueError("Unexpected home template")
    # Keep the application and its launch parameters intact.
    page = html.replace(title, metadata(TITLE, DESCRIPTION, BASE, SHOP))
    return page.replace(marker, directory(items) + "\n " + marker)


def build(site):
    if site.name != "_site" or site.is_symlink() or (site / "bouquets").exists():
        raise ValueError("Use a fresh _site staging directory")
    for asset in ["storefront-seo.css", "nunito-variable.ttf", "flowera-logo-horizontal.svg"]:
        if not (site / "assets" / asset).is_file():
            raise ValueError("Missing storefront asset " + asset)
    draft = json.loads((site / "data/flowera-catalog-draft.json").read_text(encoding="utf-8"))
    items = list(products(draft))
    index = site / "index.html"
    home = homepage(index.read_text(encoding="utf-8"), items)
    sitemap = ET.Element("urlset", xmlns=SITEMAP_NS)
    for url in [BASE, *(item["url"] for item in items)]:
        ET.SubElement(ET.SubElement(sitemap, "url"), "loc").text = url
    for item in items:
        target = site / "bouquets" / item["id"]
        target.mkdir(parents=True)
        (target / "index.html").write_text(product_page(item), encoding="utf-8")
    index.write_text(home, encoding="utf-8")
    ET.ElementTree(sitemap).write(site / "sitemap.xml", encoding="utf-8", xml_declaration=True)
    print(f"Generated {len(items)} product pages and {len(sitemap)} canonical sitemap URLs.")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
