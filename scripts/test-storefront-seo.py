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
        self.assertIn("Ульяновске", home.find("meta", name="description")[0]["content"])
        self.assertEqual([x["href"] for x in home.find("link", rel="canonical")], [BASE])
        self.assertFalse(home.find("meta", name="robots"))
        # Original app scripts, including order handling and consent, must stay intact.
        original = (ROOT / "index.html").read_text(encoding="utf-8")
        scripts = r"<script>(.*?)</script>"
        self.assertEqual(re.findall(scripts, original, re.S), re.findall(scripts, home.html, re.S))
        links = [a["href"] for a in home.find("a") if a.get("href", "").startswith(BASE + "bouquets/")]
        expected = {o.attrib["id"]: o for o in ET.parse(ROOT / "yandex.yml").findall("./shop/offers/offer")}
        self.assertTrue(expected)
        self.assertCountEqual(urls, [BASE] + [BASE + f"bouquets/{sku}/" for sku in expected])
        self.assertCountEqual(links, urls[1:])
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
