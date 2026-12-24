"""Read-only public storefront content and Pages build provenance audit."""
import collections
import html.parser
import json
import os
import re
import runpy
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

a=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-diff.py")))
MANIFEST={"purpose":"storefront-content-readonly","priorAuditRun":51619291903,"requestDate":"2026-12-24"}
API="https://api.github.com/repos/Rr1ckk/Flowera-max/pages"
REGIONS={
 "directCheckout":(r"^const DIRECT_ORDER_ENABLED=",r"^const ORDER_DRAFT_STORAGE_KEY="),
 "draftPrivacy":(r"^const ORDER_DRAFT_STORAGE_KEY=",r"^const CARD_LINES="),
 "deliveryValidation":(r"^function syncDelivery\(",r"^orderForm\.addEventListener\(\"submit\""),
 "prepareMaxOrder":(r"^orderForm\.addEventListener\(\"submit\"",r"^async function copyOrderText\("),
 "maxActions":(r"^async function copyOrderText\(",r"^function renderShelfCards\("),
 "catalogLoader":(r"^async function loadCatalog\(",r"^document\.getElementById\(\"catalogsearch\"\)"),
}

class Inventory(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.blocks={"script":[],"style":[]}
        self.block=None
        self.forms=[]
        self.form=None
    def handle_starttag(self,tag,attrs):
        raw=self.get_starttag_text()
        if tag in self.blocks and self.block is None:
            self.block=[tag,raw,dict(attrs),[]]
        if tag=="form":
            if self.form is not None:raise ValueError("nested form")
            self.form=[dict(attrs).get("id"),[raw]]
        elif self.form is not None:
            self.form[1].append(raw)
    def handle_startendtag(self,tag,attrs):
        if self.form is not None:self.form[1].append(self.get_starttag_text())
    def handle_endtag(self,tag):
        if self.block is not None and tag==self.block[0]:
            kind,raw,attrs,data=self.block
            self.blocks[kind].append((raw,attrs,"".join(data)))
            self.block=None
        if self.form is not None:
            self.form[1].append("</"+tag+">")
            if tag=="form":
                self.forms.append((self.form[0],"".join(self.form[1])))
                self.form=None
    def handle_data(self,data):
        if self.block is not None:self.block[3].append(data)
        if self.form is not None:self.form[1].append(data)
    def handle_entityref(self,name):self.handle_data("&"+name+";")
    def handle_charref(self,name):self.handle_data("&#"+name+";")
    def handle_comment(self,data):self.handle_data("<!--"+data+"-->")

def inventory(raw):
    p=Inventory()
    p.feed(raw.decode("utf-8-sig"))
    p.close()
    if p.block or p.form:raise ValueError("unclosed block")
    return p

def unique_main(p):
    inline=[b[2] for b in p.blocks["script"] if not b[1].get("src")]
    best=[s for s in inline if "const DIRECT_ORDER_ENABLED=" in s]
    if len(best)!=1:raise ValueError("main script not identifiable")
    return best[0]

def region(script,markers):
    starts=list(re.finditer(markers[0],script,re.M));ends=list(re.finditer(markers[1],script,re.M))
    if len(starts)!=1 or len(ends)!=1 or starts[0].start()>=ends[0].start():return None
    return script[starts[0].start():ends[0].start()]

def block_stats(before,after):
    # Compare as ordered inventories, plus multiplicities for added/removed blocks.
    old=collections.Counter((x[0],x[2]) for x in before)
    new=collections.Counter((x[0],x[2]) for x in after)
    return {"checkout":len(before),"published":len(after),"identical":sum((old&new).values()),
            "addedOrChanged":sum((new-old).values()),"removedOrChanged":sum((old-new).values()),
            "orderedEqual":[(x[0],x[2]) for x in before]==[(x[0],x[2]) for x in after]}

def content_report(expected,public):
    before=inventory(expected);after=inventory(public)
    old=unique_main(before);new=unique_main(after)
    states={}
    for name,markers in REGIONS.items():
        x=region(old,markers);y=region(new,markers)
        states[name]="unverified" if x is None or y is None else "same" if x==y else "different"
    def orderform(p):
        values=[v for k,v in p.forms if k=="orderform"]
        return values[0] if len(values)==1 else None
    x=orderform(before);y=orderform(after)
    old_external=[(b[0],b[1].get("src")) for b in before.blocks["script"] if b[1].get("src")]
    new_external=[(b[0],b[1].get("src")) for b in after.blocks["script"] if b[1].get("src")]
    flags=re.findall(r"\bconst\s+DIRECT_ORDER_ENABLED\s*=\s*(true|false)\s*;",new)
    return {"exactBytesMatch":expected==public,
            "styleBlocks":block_stats(before.blocks["style"],after.blocks["style"]),
            "scriptBlocks":block_stats(before.blocks["script"],after.blocks["script"]),
            "externalScriptsMatch":old_external==new_external,
            "mainScriptMatch":old==new,"checkoutMainScriptBytes":len(old.encode()),"publishedMainScriptBytes":len(new.encode()),
            "orderFormMarkup":"unverified" if x is None or y is None else "same" if x==y else "different",
            "criticalRegions":states,"directOrderFlagDisabled":flags==["false"]}

def api_get(opener,suffix,token):
    if suffix not in ("","/builds/latest"):raise ValueError("unapproved API path")
    url=API+suffix
    headers={"Accept":"application/vnd.github+json","Authorization":"Bearer "+token,
             "X-GitHub-Api-Version":"2022-11-28","User-Agent":"Flowera-readonly-audit"}
    req=urllib.request.Request(url,method="GET",headers=headers)
    with opener.open(req,timeout=15) as result:
        if result.status!=200 or result.geturl()!=url:raise ValueError("unexpected API response")
        raw=result.read(1024*1024+1)
        if len(raw)>1024*1024:raise ValueError("API response too large")
        return json.loads(raw)

def safe_status(value):
    return value if isinstance(value,str) and value in {"built","building","queued","errored","failed","cancelled","null"} else "unknown"

def provenance(site,build,checkout,public,read_blob):
    source=site.get("source") if isinstance(site,dict) else None
    source=source if isinstance(source,dict) else {}
    branch=source.get("branch");path=source.get("path")
    mode=site.get("build_type") if isinstance(site,dict) else None
    commit=build.get("commit") if isinstance(build,dict) else None
    valid_commit=isinstance(commit,str) and bool(re.fullmatch(r"[a-f0-9]{40}",commit))
    report={"buildType":mode if isinstance(mode,str) and mode in {"legacy","workflow"} else "unknown",
            "sourceBranch":"main" if branch=="main" else "other" if isinstance(branch,str) else "unknown",
            "sourcePath":path if path in ("/","/docs") else "unknown",
            "latestBuildStatus":safe_status(build.get("status")) if isinstance(build,dict) else "unknown",
            "latestBuildCommit":commit if valid_commit else None,
            "latestBuildMatchesCheckout":valid_commit and checkout==commit,
            "latestBuildSourceReadable":False,"latestBuildSourceMatchesPublic":False}
    if valid_commit and path in ("/","/docs"):
        try:
            blob=read_blob(commit,"index.html" if path=="/" else "docs/index.html")
            report["latestBuildSourceReadable"]=True
            report["latestBuildSourceMatchesPublic"]=blob==public
        except (ValueError,subprocess.SubprocessError,OSError):pass
    return report

def blob(commit,path):
    if not re.fullmatch(r"[a-f0-9]{40}",commit) or path not in ("index.html","docs/index.html"):
        raise ValueError("unexpected source ref")
    raw=subprocess.check_output(["git","show",commit+":"+path],stderr=subprocess.DEVNULL,timeout=15)
    if len(raw)>a["a"]["LIMIT"]:raise ValueError("source too large")
    return raw

def main():
    if json.loads(Path("deploy/storefront-content-audit.json").read_text())!=MANIFEST:
        print("Unexpected audit manifest.");return 1
    r=runpy.run_path("scripts/release-orders-oidc.py")
    try:
        expected=Path("index.html").read_bytes()
        public=a["get_page"](r["opener"],"")
        alias=a["get_page"](r["opener"],"index.html")
        report=content_report(expected,public)
        report["rootAndIndexMatch"]=public==alias
        report["stable"]=public==a["get_page"](r["opener"],"")
        print("STOREFRONT_CONTENT "+json.dumps(report,sort_keys=True),flush=True)
    except urllib.error.HTTPError as error:
        print("Public content audit blocked: HTTP "+str(error.code)+".",flush=True);return 1
    except Exception:
        print("Public content audit inconclusive.",flush=True);return 1
    token=os.environ.get("PAGES_AUDIT_TOKEN","")
    if not token:print("Pages build metadata token unavailable.");return 1
    def read(label,suffix):
        try:return api_get(r["opener"],suffix,token)
        except urllib.error.HTTPError as error:
            print("Pages "+label+" metadata blocked: HTTP "+str(error.code)+".",flush=True)
        except Exception:
            print("Pages "+label+" metadata inconclusive.",flush=True)
        return None
    site=read("site","")
    build=read("build","/builds/latest")
    checkout=subprocess.check_output(["git","rev-parse","HEAD"],timeout=10).decode().strip()
    print("PAGES_PROVENANCE "+json.dumps(provenance(site,build,checkout,public,blob),sort_keys=True),flush=True)
    print("Only public GET and repository Pages metadata GET. No cloud contact, script execution, order submission, publication, or settings change.")
    return 0 if report["stable"] else 1

if __name__=="__main__":
    raise SystemExit(main())
