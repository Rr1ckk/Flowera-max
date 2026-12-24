"""One-shot public GET-only verification against the real SEO staging builder."""
import hashlib
import json
import re
import runpy
import urllib.error
import urllib.request
from pathlib import Path

a=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-consistency.py")))
build=runpy.run_path(str(Path(__file__).with_name("storefront_release_reference.py")))["build_reference"]
MANIFEST={"purpose":"storefront-generated-reference-readonly","priorAuditRun":51621696854,"requestDate":"2026-12-24"}
FIXED=("", "index.html","manager.html","data/flowera-catalog-draft.json","sitemap.xml","new-year/")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*_args,**_kwargs):return None

def read(opener,path):
    if path not in FIXED and not re.fullmatch(r"bouquets/[0-9]{1,20}/",path):
        raise ValueError("unapproved public path")
    url=a["PAGES"]+path
    req=urllib.request.Request(url,method="GET",headers={"Cache-Control":"no-cache","Accept-Encoding":"identity"})
    with opener.open(req,timeout=15) as result:
        if result.status!=200 or result.geturl()!=url:raise ValueError("unexpected page response")
        raw=result.read(a["LIMIT"]+1)
        if len(raw)>a["LIMIT"]:raise ValueError("response too large")
        return raw

def paths(reference):
    sample=reference["samplePath"]
    if not re.fullmatch(r"bouquets/[0-9]{1,20}/index\.html",sample):raise ValueError("unexpected sample path")
    return (*FIXED[:5],sample.removesuffix("index.html"),*(("new-year/",) if "seasonal" in reference else ()))

def compare(expected,reference,live):
    result=a["snapshot_check"](live,expected,reference["home"])
    result.update({
        "rootMatchesGenerated":live[""]==reference["home"],
        "rootAndIndexMatch":live[""]==live["index.html"],
        "sitemapMatchesGenerated":live["sitemap.xml"]==reference["sitemap"],
        "sampleProductMatchesGenerated":live[reference["samplePath"].removesuffix("index.html")]==reference["sample"],
    })
    if "seasonal" in reference:
        result["seasonalPageMatchesGenerated"]=live["new-year/"]==reference["seasonal"]
    return result

def main():
    if json.loads(Path("deploy/storefront-generated-audit.json").read_text())!=MANIFEST:
        print("Unexpected audit manifest.");return 1
    try:
        expected={p:Path(p).read_bytes() for p in a["FILES"]}
        reference=build(expected)
        targets=paths(reference)
        opener=urllib.request.build_opener(NoRedirect())
        live={p:read(opener,p) for p in targets}
        result=compare(expected,reference,live)
        result["snapshotStableDuringCheck"]=all(live[p]==read(opener,p) for p in targets)
        print("GENERATED_CONSISTENCY "+json.dumps(result,sort_keys=True),flush=True)
        print("GENERATED_EVIDENCE "+json.dumps({"productCount":reference["productCount"],
            "generatedBytes":len(reference["home"]),"publishedBytes":len(live["index.html"]),
            "generatedSha256":hashlib.sha256(reference["home"]).hexdigest(),
            "publishedSha256":hashlib.sha256(live["index.html"]).hexdigest()},sort_keys=True),flush=True)
        print("Read-only verification against staging output, not raw source. No publication or cloud calls.")
        return 0 if all(result.values()) else 1
    except urllib.error.HTTPError as error:
        print("Generated audit blocked: HTTP "+str(error.code)+".")
    except Exception:
        print("Generated audit inconclusive.")
    return 1

if __name__=="__main__":
    raise SystemExit(main())
