import json
import runpy
import tempfile
import unittest
from pathlib import Path

m=runpy.run_path(str(Path(__file__).with_name("audit-storefront-generated.py")))
builder=runpy.run_path(str(Path(__file__).with_name("storefront_release_reference.py")))
INDEX='''<!doctype html><html><head><title>Flowera — цветы рядом</title></head><body>
<div class="home-service"></div><script>const DIRECT_ORDER_ENABLED=false; "./data/flowera-catalog-draft.json"</script></body></html>'''.encode("utf-8")
def offer(pid,patch=None):
    return {"productId":pid,"isActive":True,"isArchived":False,"reviewStatus":"price_approved",
            "floweraPrice":1000,"floweraCategory":"Synthetic","name":"Synthetic bouquet",
            "images":["https://example.invalid/synthetic.jpg"],**(patch or {})}
def source(items):
    return {"index.html":INDEX,"manager.html":b'"./data/flowera-catalog-draft.json"',
            "data/flowera-catalog-draft.json":json.dumps({"products":items,"hiddenProductIds":["3"],"syncedAt":"2026-12-24T00:00:00Z"}).encode()}

class Checks(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        (self.root/"assets").mkdir()
        for asset in builder["ASSETS"]:(self.root/"assets"/asset).write_bytes(b"synthetic asset")
        self.raw=source([offer("1"),offer("2",{"reviewStatus":"hold"}),offer("3")])
        self.ref=builder["build_reference"](self.raw,self.root)
        self.live={**self.raw,"":self.ref["home"],"index.html":self.ref["home"],"sitemap.xml":self.ref["sitemap"],
                  self.ref["samplePath"].removesuffix("index.html"):self.ref["sample"]}
    def test_real_builder_generates_only_visible_public_products(self):
        self.assertEqual(self.ref["productCount"],1)
        self.assertIn(b'type="application/ld+json"',self.ref["home"])
        self.assertIn(b"bouquets/1/",self.ref["sitemap"])
        self.assertNotIn(b"bouquets/2/",self.ref["sitemap"]);self.assertNotIn(b"bouquets/3/",self.ref["sitemap"])
        self.assertNotEqual(self.raw["index.html"],self.ref["home"])
    def test_generated_reference_correctly_passes(self):
        self.assertTrue(all(m["compare"](self.raw,self.ref,self.live).values()))
    def test_raw_source_is_not_the_published_reference(self):
        changed={**self.live,"index.html":self.raw["index.html"]}
        self.assertFalse(m["compare"](self.raw,self.ref,changed)["storefrontMatchesGenerated"])
    def test_injected_script_detected(self):
        changed={**self.live,"index.html":self.ref["home"]+b"<script>unexpected()</script>"}
        self.assertFalse(m["compare"](self.raw,self.ref,changed)["storefrontMatchesGenerated"])
    def test_catalog_page_sitemap_and_sample_mismatches(self):
        for path,flag in (("data/flowera-catalog-draft.json","catalogMatchesCheckout"),
                          ("sitemap.xml","sitemapMatchesGenerated"),
                          (self.ref["samplePath"].removesuffix("index.html"),"sampleProductMatchesGenerated")):
            changed={**self.live,path:self.live[path]+b" "}
            self.assertFalse(m["compare"](self.raw,self.ref,changed)[flag])
    def test_invalid_sample_path_blocks(self):
        with self.assertRaises(ValueError):m["paths"]({**self.ref,"samplePath":"https://example.invalid/"})

if __name__=="__main__":unittest.main()
