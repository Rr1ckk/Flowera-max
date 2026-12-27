import hashlib
from pathlib import Path
import runpy
import tempfile
import unittest
import zipfile

module=runpy.run_path(str(Path(__file__).with_name("build-hub-editor-release-candidate.py")))
build=module["build"]
entries=module["entries"]

class Candidate(unittest.TestCase):
    def test_reproducible_and_exact_delta(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp=Path(tmp)
            base=tmp/"base.zip"
            original={
                "index.js":b'exports.handler=async(event,context)=>{ const {routeOrders}=await import(\'./orders-entry.mjs\');return "hub-lockup" };',
                "orders-entry.mjs":b"catalogMarketingResponse",
                "cloud-cabinet-ui.mjs":b"hub-word view=marketing",
                "catalog-marketing-reader.mjs":b"fixture",
                "catalog-marketing-page.mjs":b"fixture",
                "order-service.mjs":b"immutable order fixture",
            }
            with zipfile.ZipFile(base,"w") as z:
                for name,value in original.items():z.writestr(name,value)
            digest=hashlib.sha256(base.read_bytes()).hexdigest()
            a,b=tmp/"a.zip",tmp/"b.zip"
            build(base,a,digest);build(base,b,digest)
            self.assertEqual(a.read_bytes(),b.read_bytes())
            new=entries(a.read_bytes())
            self.assertEqual(set(new)-set(original),module["ADDED"])
            self.assertEqual({n for n in original if original[n]!=new[n]},{"index.js"})
            self.assertTrue(new["index.js"].endswith(module["SUFFIX"]))
            self.assertEqual(hashlib.sha256(new[module["ICON"]]).hexdigest(),module["ICON_SHA256"])
            with self.assertRaises(SystemExit):build(base,tmp/"bad.zip","0"*64)
            self.assertFalse((tmp/"bad.zip").exists())
            self.assertEqual(hashlib.sha256(base.read_bytes()).hexdigest(),digest)

    def test_rejects_duplicate_or_unsafe_entries(self):
        import io
        for name in ("../bad","/absolute","back\\slash"):
            raw=io.BytesIO()
            with zipfile.ZipFile(raw,"w") as z:z.writestr(name,b"fixture")
            with self.assertRaises(SystemExit):entries(raw.getvalue())

if __name__=="__main__":unittest.main()
