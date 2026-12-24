import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock
import json

m=runpy.run_path(str(Path(__file__).with_name("audit-storefront-content.py")))
SOURCE=b'''<!doctype html><html><head><style>.x{color:red}</style><script src="asset.js"></script></head><body>
<form id="orderform"><input name="name"></form>
<script>
const DIRECT_ORDER_ENABLED=false;
function buildDirectOrder(){return 1}
const ORDER_DRAFT_STORAGE_KEY="draft";
const CARD_LINES={};
function syncDelivery(){}
orderForm.addEventListener("submit",async e=>{});
async function copyOrderText(){}
function renderShelfCards(){}
async function loadCatalog(){}
document.getElementById("catalogsearch")
</script></body></html>'''

class Checks(unittest.TestCase):
    def test_exact_content(self):
        r=m["content_report"](SOURCE,SOURCE)
        self.assertTrue(r["exactBytesMatch"]);self.assertTrue(r["mainScriptMatch"])
        self.assertTrue(r["styleBlocks"]["orderedEqual"]);self.assertTrue(r["externalScriptsMatch"])
        self.assertEqual(set(r["criticalRegions"].values()),{"same"});self.assertEqual(r["orderFormMarkup"],"same")
    def test_css_only_drift(self):
        r=m["content_report"](SOURCE,SOURCE.replace(b"color:red",b"color:blue"))
        self.assertFalse(r["styleBlocks"]["orderedEqual"]);self.assertTrue(r["mainScriptMatch"])
        self.assertEqual(set(r["criticalRegions"].values()),{"same"})
    def test_critical_script_and_form_drift(self):
        r=m["content_report"](SOURCE,SOURCE.replace(b"return 1",b"return 2").replace(b'name="name"',b'name="other"'))
        self.assertEqual(r["criticalRegions"]["directCheckout"],"different")
        self.assertEqual(r["criticalRegions"]["prepareMaxOrder"],"same")
        self.assertEqual(r["orderFormMarkup"],"different")
    def test_missing_region_is_not_equal(self):
        r=m["content_report"](SOURCE,SOURCE.replace(b"function syncDelivery()",b"function renamed()"))
        self.assertEqual(r["criticalRegions"]["deliveryValidation"],"unverified")
    def test_external_script_diff_and_flag(self):
        r=m["content_report"](SOURCE,SOURCE.replace(b"asset.js",b"new.js").replace(b"ENABLED=false",b"ENABLED=true"))
        self.assertFalse(r["externalScriptsMatch"]);self.assertFalse(r["directOrderFlagDisabled"])
    def test_pages_build_provenance(self):
        sha="a"*40
        site={"source":{"branch":"main","path":"/"},"build_type":"legacy"}
        build={"commit":sha,"status":"built"}
        read=Mock(return_value=SOURCE)
        r=m["provenance"](site,build,sha,SOURCE,read)
        self.assertTrue(r["latestBuildSourceMatchesPublic"]);self.assertTrue(r["latestBuildSourceReadable"])
        read.assert_called_once_with(sha,"index.html")
    def test_unknown_api_fields_never_printed_or_used(self):
        read=Mock()
        r=m["provenance"]({"source":{"branch":"SYNTHETIC_PRIVATE","path":"SYNTHETIC_PRIVATE"}},{"commit":"SYNTHETIC_PRIVATE","status":"SYNTHETIC_PRIVATE"},"a"*40,SOURCE,read)
        read.assert_not_called();self.assertNotIn("SYNTHETIC_PRIVATE",json.dumps(r))

if __name__=="__main__":unittest.main()
