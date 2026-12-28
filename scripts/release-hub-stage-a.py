"""One-shot #148 Stage A only: exact ZIP, editor OFF, no DB/routes/IAM/notice writes."""
import base64
import datetime as dt
import hashlib
import json
import os
import re
import runpy
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from release_founder_gateway import GATEWAY_URL, gateway_spec

BASELINE = "d4efgcm12tsf9k9mjrf2"
BASE_DESC = "Flowera HUB icon-only 52281479780"
TAG = "hub-icon-reserve-20261228"
OLDER = "d4etiqdbqomspldfkv4t"
OLDER_TAG = "hub-reserve-20261225"
DIGEST = "edc7a8da82142866fb1dda1e9cab65cd9c21e8c686652ecb30ac0a853b2a5084"
FLAG = "FLOWERA_CATALOG_DRAFTS_ENABLED"
MANIFEST = {"change":"hub-combined-stage-a-disabled","approvedPr":148,"baselineVersion":BASELINE,
            "reserveTag":TAG,"candidateSha256":DIGEST,"approvalDate":"2026-12-28"}

class GateError(ValueError):
    pass

def require(ok, reason):
    if not ok:
        raise GateError(reason)

def disabled(v):
    env = v.get("environment")
    refs = v.get("secrets", [])
    return (isinstance(env, dict) and env.get(FLAG) != "1" and isinstance(refs,list)
            and all(isinstance(s,dict) and s.get("environmentVariable") != FLAG for s in refs))

def tagged(v, vid, tag, r, settings):
    return (v.get("id") == vid and v.get("functionId") == r["FID"] and v.get("status") == "ACTIVE"
            and tag in v.get("tags",[]) and r["settings"](v) == settings and disabled(v))

def main(package):
    data = package.read_bytes()
    require(hashlib.sha256(data).hexdigest() == DIGEST, "Archive digest mismatch")
    require(json.loads(Path("deploy/hub-stage-a-release.json").read_text()) == MANIFEST, "Unexpected manifest")
    require(os.environ.get("GITHUB_EVENT_NAME") == "push" and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_REPOSITORY") == "Rr1ckk/Flowera-max"
            and os.environ.get("GITHUB_RUN_ATTEMPT") == "1", "Not an authorized first main run")
    run = os.environ.get("GITHUB_RUN_ID","")
    require(re.fullmatch(r"\d+",run), "Invalid run")
    r = runpy.run_path("scripts/release-orders-oidc.py")
    audit = runpy.run_path("scripts/audit-hub-release-consistency.py")
    root = runpy.run_path("scripts/audit-hub-rollback-retention.py")
    icon = runpy.run_path("scripts/release-hub-icon-only.py")
    token = r["oidc"]()
    req, api, fid = r["request"], r["FUNCTION"], r["FID"]
    def by_tag(tag):
        return req(api+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":tag}),token)
    def spec():
        return gateway_spec(token,req)
    def gm():
        return req(GATEWAY_URL,token)
    def base_ok(v):
        return (audit["metadata_ok"](v,r,BASELINE,BASE_DESC,dt.datetime.now(dt.timezone.utc))
                and (v.get("logOptions") or {}).get("disabled") is True and disabled(v))
    original, gateway = spec(), gm()
    require(icon["gateway_ok"](original,fid,root["root_report"],r["ORIGIN"]), "Closed Gateway contract differs")
    opts = gateway.get("logOptions") or {}
    require(gateway.get("status") == "ACTIVE" and gateway.get("folderId") == r["FOLDER"]
            and opts.get("disabled") is not True and opts.get("folderId") == r["FOLDER"]
            and opts.get("minLevel") in (None,"LEVEL_UNSPECIFIED","UNSPECIFIED"), "Gateway logging metadata changed")
    function = req(api+"/functions/"+fid,token)
    require(function.get("name") == "flowera-cabinet" and function.get("folderId") == r["FOLDER"], "Unexpected function")
    current, reserve, older = by_tag("$latest"), by_tag(TAG), by_tag(OLDER_TAG)
    settings = r["settings"](current)
    require(base_ok(current) and base_ok(reserve)
            and all(tagged(v,BASELINE,TAG,r,settings) and "$latest" in v.get("tags",[]) for v in (current,reserve))
            and tagged(older,OLDER,OLDER_TAG,r,settings), "Active baseline/reserves/settings mismatch")
    require(current.get("resources",{}).get("memory") in ("268435456",268435456)
            and current.get("executionTimeout") in ("30s","30.0s","30.000s"), "Unexpected resource limits")
    def same_gateway():
        meta = gm()
        return (spec() == original and meta.get("status") == "ACTIVE" and meta.get("logOptions") == gateway.get("logOptions"))
    def anchor():
        a, b = by_tag(TAG), by_tag(OLDER_TAG)
        return base_ok(a) and tagged(a,BASELINE,TAG,r,settings) and tagged(b,OLDER,OLDER_TAG,r,settings)
    def private():
        try:
            with r["opener"].open("https://functions.yandexcloud.net/"+fid,timeout=10):
                return False
        except urllib.error.HTTPError as error:
            return error.code in (401,403)
        except OSError:
            return False
    def get_status(path, expected):
        try:
            with r["opener"].open(urllib.request.Request(r["ORIGIN"]+path,method="GET"),timeout=10) as resp:
                return resp.status == expected
        except urllib.error.HTTPError as e:
            return e.code == expected
        except OSError:
            return False
    def pages_closed():
        try:
            raw = audit["read_public"](r["opener"], "index.html")
            return re.findall(rb"\bconst\s+DIRECT_ORDER_ENABLED\s*=\s*(true|false)\s*;", raw) == [b"false"]
        except (Exception,SystemExit):
            return False
    def health(vid, desc):
        v = by_tag("$latest")
        return (v.get("id") == vid and v.get("functionId") == fid and v.get("status") == "ACTIVE"
                and v.get("description") == desc and "$latest" in v.get("tags",[])
                and r["settings"](v) == settings and disabled(v) and anchor() and same_gateway() and private()
                and icon["guest"](r,True) and pages_closed() and get_status("/cabinet/orders",303)
                and get_status("/cabinet/finance",401) and get_status("/cabinet/staff",401)
                and all(get_status(p,404) for p in ("/api/orders","/cabinet/catalog","/cabinet/api/catalog-draft"))
                and by_tag("$latest").get("id") == vid and same_gateway())
    require(health(BASELINE,BASE_DESC), "Baseline health not verified")
    require(by_tag("$latest").get("id")==BASELINE and anchor() and same_gateway(), "Concurrent change")
    def create(content,desc):
        op = req(api+"/versions",token,{**settings,**content,"functionId":fid,"description":desc})
        oid = op.get("id","")
        require(re.fullmatch(r["ID"],oid),"Unknown operation: inspect before retry")
        print("Cloud version operation submitted:",oid,flush=True)
        for _ in range(45):
            if op.get("done") is True:
                vid = op.get("response",{}).get("id","")
                require("error" not in op and re.fullmatch(r["ID"],vid),"Operation not confirmed; inspect")
                return vid
            time.sleep(2)
            op = req(r["OPERATIONS"]+"/"+oid,token)
            require(op.get("id")==oid,"Operation identity changed")
        raise ValueError("Operation timed out; inspect, never retry blindly")
    print("STAGE A PREFLIGHT PASS: reserves, same settings, closed routes, editor OFF, icon.",flush=True)
    desc = "Flowera HUB combined stage A "+run
    new = create({"content":base64.b64encode(data).decode()},desc)
    print("Stage A candidate version:",new,flush=True)
    try:
        if health(new,desc):
            print("STAGE A VERIFIED:",new,flush=True)
            return
    except (Exception,SystemExit):
        pass
    # Never overwrite a concurrent release; only copy the approved reserve.
    require(by_tag("$latest").get("id")==new and anchor() and same_gateway(),"Candidate health unconfirmed or concurrent change; inspect")
    rollback_desc="Flowera HUB combined stage A rollback "+run
    restored=create({"versionId":BASELINE},rollback_desc)
    require(health(restored,rollback_desc),"Rollback health unconfirmed; inspect")
    print("STAGE A ROLLBACK VERIFIED:",restored,flush=True)
    raise GateError("Stage A failed; prior icon version restored")

def self_test():
    r={"FID":"f"*20,"settings":lambda v:v["settings"]}
    v={"id":BASELINE,"functionId":r["FID"],"status":"ACTIVE","tags":[TAG,"$latest"],
       "settings":{"runtime":"nodejs22"},"environment":{},"secrets":[]}
    assert disabled(v) and tagged(v,BASELINE,TAG,r,v["settings"])
    for bad in ({**v,"status":"OBSOLETE"},{**v,"tags":["$latest"]},{**v,"environment":{FLAG:"1"}},
                {**v,"secrets":[{"environmentVariable":FLAG}]},{**v,"id":OLDER}):
        assert not tagged(bad,BASELINE,TAG,r,v["settings"])
    assert disabled({**v,"environment":{FLAG:"0"}})
    assert not disabled({**v,"environment":None})
    print("8 new disabled-stage and reserve guard assertions passed; no cloud calls.")

if __name__=="__main__":
    if sys.argv[1:]==["--self-test"]:
        self_test()
    elif len(sys.argv)==2:
        try:
            main(Path(sys.argv[1]))
        except GateError as e:
            raise SystemExit("Stage A stopped: "+str(e)+". Inspect state before retry.") from None
        except urllib.error.HTTPError as e:
            raise SystemExit("Cloud HTTP "+str(e.code)+". Inspect state before retry.") from None
        except (Exception,SystemExit):
            raise SystemExit("Stage A stopped; inspect prior output and live metadata before retry.") from None
    else:
        raise SystemExit("Explicit exact archive or --self-test required.")
