"""Rebuild the Pages staging output from exact checked-out public sources, offline."""
import runpy
import shutil
import tempfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
ASSETS=("storefront-seo.css","nunito-variable.ttf","flowera-logo-horizontal.svg")
MAX_BYTES=8*1024*1024

def build_reference(expected, root=ROOT):
    # The normal Pages workflow calls this same builder on a fresh _site.
    builder=runpy.run_path(str(ROOT/"scripts/build-storefront-seo.py"))
    with tempfile.TemporaryDirectory() as tmp:
        stage=Path(tmp)/"_site"
        (stage/"assets").mkdir(parents=True)
        (stage/"data").mkdir()
        for name in ASSETS:
            shutil.copyfile(root/"assets"/name,stage/"assets"/name)
        for name in ("index.html","data/flowera-catalog-draft.json"):
            raw=expected[name]
            if not isinstance(raw,bytes) or len(raw)>MAX_BYTES:raise ValueError("Invalid source")
            (stage/name).write_bytes(raw)
        builder["build"](stage)
        def read(name):
            path=stage/name
            if path.stat().st_size>MAX_BYTES:raise ValueError("Generated file too large")
            return path.read_bytes()
        product_pages=sorted((stage/"bouquets").glob("*/index.html"))
        if not product_pages:raise ValueError("No generated product pages")
        sample=product_pages[0].relative_to(stage).as_posix()
        result={"home":read("index.html"),"sitemap":read("sitemap.xml"),
                "productCount":len(product_pages),"samplePath":sample,"sample":read(sample)}
        if (stage/"new-year/index.html").is_file():result["seasonal"]=read("new-year/index.html")
        return result
