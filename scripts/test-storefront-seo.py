"""Offline checks for a clean Pages build. No credentials or external services."""
import json
import re
import runpy
import shutil
import tempfile
import unittest
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEO = runpy.run_path(str(ROOT / "scripts/build-storefront-seo.py"))
BASE = "https://rr1ckk.github.io/Flowera-max/"
DRAFT = Path("data/flowera-catalog-draft.json")


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.html = path.read_text(encoding="utf-8")
        self.tags = []
        self.feed(self.html)
        self.close()

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))

    def find(self, tag, **attrs):
        return [a for k, a in self.tags if k == tag and all(a.get(key) == v for key, v in attrs.items())]

    def schema(self):
        raw, = re.findall(r'<script type="application/ld\+json">(.*?)</script>', self.html, re.S)
        return json.loads(raw)


class StorefrontTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.site = Path(work.name) / "_site"
        for name in [DRAFT, "index.html", "assets/storefront-seo.css",
                     "assets/nunito-variable.ttf", "assets/flowera-logo-horizontal.svg"]:
            dest = self.site / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        self.raw = (self.site / DRAFT).read_bytes()
        self.sample = {
            "productId": "123", "name": "Полевой", "floweraPrice": 2300,
            "isActive": True, "isArchived": False, "reviewStatus": "price_approved",
            "images": ["https://example.invalid/photo.jpg"], "floweraCategory": "Монобукеты",
        }

    def fixture(self, *rows, hidden=()):
        (self.site / DRAFT).write_text(json.dumps({"products": rows, "hiddenProductIds": hidden}),
                                      encoding="utf-8")

    def build(self):
        SEO["build"](self.site)
        tree = ET.parse(self.site / "sitemap.xml")
        return [node.text for node in tree.findall(".//{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]

    def test_real_catalog_links_prices_and_metadata(self):
        urls = self.build()
        self.assertEqual(self.raw, (self.site / DRAFT).read_bytes())
        home = Page(self.site / "index.html")
        self.assertEqual(home.schema()["@type"], "Florist")
        self.assertEqual(home.schema()["telephone"], "+79050351489")
        self.assertEqual([x["content"] for x in home.find("meta", name="description")],
                         [SEO["DESCRIPTION"]])
        self.assertEqual(len(home.find("title")), 1)
        for key in ("og:title", "og:description", "og:url"):
            self.assertEqual(len(home.find("meta", property=key)), 1)
        self.assertEqual([x["href"] for x in home.find("link", rel="canonical")], [BASE])
        self.assertFalse(home.find("meta", name="robots"))
        # Keep all approved link-preview and icon metadata from the source.
        source_page = Page(ROOT / "index.html")
        for tag, attrs in source_page.tags:
            if (tag == "meta" and (attrs.get("property", "").startswith("og:")
                                   or attrs.get("name", "").startswith("twitter:"))
                    or tag == "link" and attrs.get("rel") in ("icon", "apple-touch-icon")):
                self.assertEqual(home.tags.count((tag, attrs)), 1)
        # Original app scripts, including order handling and consent, must stay intact.
        original = (ROOT / "index.html").read_text(encoding="utf-8")
        scripts = r"<script>(.*?)</script>"
        self.assertEqual(re.findall(scripts, original, re.S), re.findall(scripts, home.html, re.S))
        links = [a["href"] for a in home.find("a") if a.get("href", "").startswith(BASE + "bouquets/")]
        expected = {o.attrib["id"]: o for o in ET.parse(ROOT / "yandex.yml").findall("./shop/offers/offer")}
        self.assertTrue(expected)
        product_urls = [BASE + f"bouquets/{sku}/" for sku in expected]
        seasonal_ids = {sku for sku, offer in expected.items() if offer.findtext("categoryId") == str(SEO["SEARCH"]["yandexCategoryId"])}
        seasonal_url = SEO["SEASONAL_URL"]
        self.assertCountEqual(urls, [BASE, *product_urls, *([seasonal_url] if seasonal_ids else [])])
        self.assertCountEqual(links, product_urls)
        if seasonal_ids:
            self.assertTrue(home.find("a", href=seasonal_url))
            landing = Page(self.site / "new-year/index.html")
            self.assertEqual(landing.find("link", rel="canonical")[0]["href"], seasonal_url)
            self.assertCountEqual([a["href"] for a in landing.find("a") if a.get("href", "").startswith(BASE + "bouquets/")],
                                  [BASE + f"bouquets/{sku}/" for sku in seasonal_ids])
            self.assertEqual(len(landing.find("img", loading="lazy")), len(seasonal_ids))
        self.assertEqual(len(set(urls)), len(urls))
        for sku, offer in expected.items():
            with self.subTest(sku=sku):
                page = Page(self.site / "bouquets" / sku / "index.html")
                canonical = BASE + f"bouquets/{sku}/"
                self.assertEqual([a["href"] for a in page.find("link", rel="canonical")], [canonical])
                self.assertTrue(page.find("a", href=BASE + "?bouquet=" + sku))
                self.assertEqual(len(page.find("title")), 1)
                self.assertEqual(len(page.find("h1")), 1)
                self.assertEqual(len(page.find("p", **{"class": "composition"})), 1)
                self.assertTrue(page.find("a", href="tel:+79050351489"))
                self.assertTrue(page.find("meta", name="description")[0]["content"])
                self.assertEqual(len(page.find("script")), 1)
                data = page.schema()
                self.assertEqual(data["@type"], "Product")
                self.assertEqual(data["sku"], sku)
                self.assertEqual(data["name"], offer.findtext("name"))
                self.assertEqual(data["image"], offer.findtext("picture"))
                self.assertTrue(page.find("img", src=data["image"], alt=data["name"]))
                self.assertEqual(data["offers"]["@type"], "Offer")
                self.assertEqual(data["offers"]["priceCurrency"], "RUB")
                self.assertEqual(str(data["offers"]["price"]), offer.findtext("price"))
                self.assertEqual(data["offers"]["url"], canonical)
                self.assertNotIn("availability", data["offers"])
                self.assertEqual(page.html.split("<body", 1)[1].count(SEO["NOTICE"]), 1)

    def test_seasonal_category_is_curated_and_never_exposes_hidden_items(self):
        chosen = sorted(SEO["SEASONAL_IDS"])
        self.fixture(dict(self.sample, productId=chosen[0], name="Ёлочка", floweraCategory="Композиции", description="Точный состав"),
                     dict(self.sample, productId=chosen[1], floweraCategory="Композиции"),
                     dict(self.sample, productId=chosen[2], floweraCategory="Монобукеты"),
                     dict(self.sample, productId="999", floweraCategory="Композиции"),
                     hidden=[chosen[1]])
        urls = self.build()
        self.assertIn(SEO["SEASONAL_URL"], urls)
        landing = Page(self.site / "new-year/index.html")
        self.assertEqual([a["href"] for a in landing.find("a") if a.get("href", "").startswith(BASE + "bouquets/")], [BASE + f"bouquets/{chosen[0]}/"])
        page = Page(self.site / f"bouquets/{chosen[0]}/index.html")
        self.assertIn("новогодняя композиция в Ульяновске", page.html)
        self.assertEqual(page.schema()["description"], "Точный состав")
        self.assertEqual(page.schema()["name"], "Ёлочка")
        self.assertEqual(Page(self.site / f"bouquets/{chosen[2]}/index.html").schema()["category"], "Монобукеты")

    def test_google_verification_file_remains_unchanged_and_outside_sitemap(self):
        verification = "google0ca178c0de6cfcab.html"
        target = self.site / verification
        original = (ROOT / verification).read_bytes()
        target.write_bytes(original)
        urls = self.build()
        self.assertEqual(target.read_bytes(), original)
        self.assertNotIn(BASE + verification, urls)

    def test_preserves_designed_social_card_and_replaces_search_description(self):
        self.fixture(self.sample)
        index = self.site / "index.html"
        # Test the layout even when the source branch predates the social metadata.
        head_tags = """<meta name="description" content="Old search summary">
<meta property="og:title" content="Flowera — цветы рядом">
<meta property="og:description" content="Цветы по поводу. Цветы без повода.">
<meta property="og:image" content="https://example.invalid/card.png">
<meta name="twitter:title" content="Flowera — цветы рядом">
<link rel="icon" href="assets/flowera-catalog-icon-v1.png">"""
        # Use a minimal independent fixture so no assumptions about a particular
        # version of the design are needed.
        html = ('<!doctype html><html><head><title>Flowera — цветы рядом</title>\n'
                + head_tags + '</head><body><div class="home-service"></div></body></html>')
        index.write_text(html, encoding="utf-8")
        self.build()
        page = Page(index)
        self.assertEqual([m["content"] for m in page.find("meta", name="description")],
                         [SEO["DESCRIPTION"]])
        self.assertNotIn("Old search summary", page.html)
        for raw in head_tags.splitlines()[1:]:
            self.assertEqual(page.html.count(raw), 1)
        for key in ("og:title", "og:description", "og:url", "og:image"):
            self.assertEqual(len(page.find("meta", property=key)), 1)
        self.assertEqual(page.find("meta", property="og:url")[0]["content"], BASE)

    def test_duplicate_metadata_and_wrong_canonical_fail_before_output(self):
        self.fixture(self.sample)
        index = self.site / "index.html"
        original = ('<html><head><title>Flowera — цветы рядом</title>{}'
                    '</head><body><div class="home-service"></div></body></html>')
        for tags in ('<meta name="description" content="a"><meta name="description" content="b">',
                     '<link rel="canonical" href="https://example.invalid/">'):
            index.write_text(original.format(tags), encoding="utf-8")
            with self.assertRaises(ValueError):
                self.build()
            self.assertFalse((self.site / "sitemap.xml").exists())
            self.assertFalse((self.site / "bouquets").exists())

    def test_hidden_unapproved_archived_and_invalid_are_not_published(self):
        changes = [{"isActive": False}, {"isArchived": True}, {"reviewStatus": "needs_review"},
                   {"floweraPrice": 0}, {"images": ["javascript:alert(1)"]}, {"name": " "},
                   {"floweraPrice": False}, {"images": []}, {"floweraCategory": ""}]
        rows = [dict(self.sample, productId=n, **fields) for n, fields in enumerate(changes)]
        self.fixture(self.sample, dict(self.sample, productId="300", name="Не показывать"),
                     *rows, hidden=[300])
        self.assertEqual(self.build(), [BASE, BASE + "bouquets/123/"])
        self.assertNotIn("Не показывать", Page(self.site / "index.html").html)
        self.assertEqual([p.name for p in (self.site / "bouquets").iterdir()], ["123"])

    def test_safe_text_and_no_private_fields(self):
        name = 'Лето & "осень" </script><script>window.injected=true</script>'
        self.fixture(dict(self.sample, name=name, description='<img src=x onerror="injected">',
                          flowwowPrice="INTERNAL_ONLY", priceSource="PRIVATE_SOURCE"))
        self.build()
        for filename in ["index.html", "bouquets/123/index.html"]:
            page = Page(self.site / filename)
            self.assertNotIn("<script>window.injected", page.html)
            self.assertNotIn("INTERNAL_ONLY", page.html)
            self.assertNotIn("PRIVATE_SOURCE", page.html)
            self.assertFalse(page.find("img", src="x"))
        self.assertEqual(page.schema()["name"], name)

    def test_invalid_or_duplicate_ids_and_empty_export_fail_before_output(self):
        for rows in [[], [self.sample, dict(self.sample, productId=123)],
                     [dict(self.sample, productId="../manager")],
                     [dict(self.sample, productId="9" * 21)]]:
            self.fixture(*rows)
            with self.assertRaises(ValueError):
                self.build()
            self.assertFalse((self.site / "sitemap.xml").exists())
            self.assertFalse((self.site / "bouquets").exists())

    def test_unexpected_template_or_reused_output_fails_closed(self):
        index = self.site / "index.html"
        original = index.read_bytes()
        index.write_text("<html></html>", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "template"):
            self.build()
        index.write_bytes(original)
        self.build()
        with self.assertRaisesRegex(ValueError, "fresh"):
            self.build()


if __name__ == "__main__":
    unittest.main()
