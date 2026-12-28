"""Approved Stage C: PATCH only the existing Gateway's two disabled editor paths."""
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
from release_founder_gateway import GATEWAY_URL, GATEWAY, OPERATIONS
from prepare_catalog_draft_gateway import prepare, unique_object, ROUTES

ACTIVE="d4eesiijtbsmtb3n4plh"
DESC="Flowera HUB combined stage A 52336990285"
MANIFEST={"change":"hub-stage-c-disabled-gateway","approvedPr":148,"stageAVersion":ACTIVE,
          "schemaCheckRun":52338970548,"approvalDate":"2026-12-28"}

class Stop(ValueError):pass
def require(ok,reason):
    if not ok:raise Stop(reason)

def digest(spec):
    return hashlib.sha256(json.dumps(spec,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()

def transition(original,candidate,read,stable,healthy,patch):
    # Only terminal operation outcomes permit a compensating write.
    require(read()==original and stable() and healthy(original),"Preflight changed; no PATCH")
    result=patch(candidate)
    observed=read()
    if result and observed==candidate and stable() and healthy(candidate):
        return "VERIFIED"
    if observed==original and stable() and healthy(original):
        raise Stop("Change failed; original Gateway verified unchanged")
    require(observed==candidate and stable(),"Unconfirmed or concurrent Gateway change; do not overwrite")
    require(patch(original),"Rollback operation failed; inspect live state")
    require(read()==original and stable() and healthy(original),"Rollback health not confirmed")
    print("STAGE C ROLLBACK VERIFIED",flush=True)
    raise Stop("Candidate failed; original Gateway restored")

def live():
    require(json.loads(Path("deploy/hub-stage-c-gateway.json").read_text())==MANIFEST,"Unexpected manifest")
    require(os.environ.get("GITHUB_EVENT_NAME")=="push" and os.environ.get("GITHUB_REF")=="refs/heads/main"
            and os.environ.get("GITHUB_REPOSITORY")=="Rr1ckk/Flowera-max" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1",
            "Not approved first main run")
    a=runpy.run_path("scripts/audit-hub-release-consistency.py")
    r=runpy.run_path("scripts/release-orders-oidc.py")
    root=runpy.run_path("scripts/audit-hub-rollback-retention.py")
    icon=runpy.run_path("scripts/release-hub-icon-only.py")
    stage=runpy.run_path("scripts/release-hub-stage-a.py")
    token=r["oidc"]();request=r["request"];fid=r["FID"];base=r["FUNCTION"];opener=r["opener"]
    def by_tag(tag):
        return request(base+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":tag}),token)
    def read():
        return json.loads(request(GATEWAY_URL+":spec?format=JSON",token)["openapiSpec"],object_pairs_hook=unique_object)
    def gm():return request(GATEWAY_URL,token)
    original=read();meta=gm();current=by_tag("$latest");settings=r["settings"](current)
    require(icon["gateway_ok"](original,fid,root["root_report"],r["ORIGIN"]),"Closed Gateway baseline differs")
    opts=meta.get("logOptions") or {}
    require(meta.get("id")==GATEWAY and meta.get("folderId")==r["FOLDER"] and meta.get("status")=="ACTIVE"
            and opts.get("disabled") is not True and opts.get("folderId")==r["FOLDER"]
            and opts.get("minLevel") in (None,"LEVEL_UNSPECIFIED","UNSPECIFIED"),"Gateway identity/logging differs")
    def identity(v):
        return {k:x for k,x in v.items() if k not in ("updatedAt","status")}
    def stable():
        v=by_tag("$latest");m=gm()
        return (a["metadata_ok"](v,r,ACTIVE,DESC,dt.datetime.now(dt.timezone.utc)) and "$latest" in v.get("tags",[])
                and r["settings"](v)==settings and stage["disabled"](v)
                and (v.get("logOptions") or {}).get("disabled") is True
                and stage["tagged"](by_tag(stage["TAG"]),stage["BASELINE"],stage["TAG"],r,settings)
                and stage["tagged"](by_tag(stage["OLDER_TAG"]),stage["OLDER"],stage["OLDER_TAG"],r,settings)
                and m.get("status")=="ACTIVE" and identity(m)==identity(meta))
    require(stable(),"Active disabled Stage A or reserves differ")
    candidate=prepare(original,fid)
    require(set(candidate["paths"])-set(original["paths"])==set(ROUTES),"Unexpected route delta")
    def status(path,method,expected):
        try:
            with opener.open(urllib.request.Request(r["ORIGIN"]+path,method=method),timeout=10) as resp:
                return resp.status==expected
        except urllib.error.HTTPError as e:return e.code==expected
        except OSError:return False
    def healthy(expected):
        try:
            if read()!=expected or not stable():return False
            if not icon["guest"](r,True):return False
            for p,m,code in (("/cabinet/orders","GET",303),("/cabinet/staff","GET",401),("/cabinet/finance","GET",401),
                             ("/api/orders","GET",404),("/cabinet/catalog","GET",404),
                             ("/cabinet/api/catalog-draft","GET",404),("/cabinet/api/catalog-draft","POST",404)):
                if not status(p,m,code):return False
            return read()==expected and stable()
        except (Exception,SystemExit):return False
    def patch(spec):
        # Narrow update mask; never touch IAM, function, YDB, names, logging or endpoint.
        data=json.dumps({"updateMask":"openapiSpec","openapiSpec":json.dumps(spec)}).encode()
        change=urllib.request.Request(GATEWAY_URL,data=data,method="PATCH",headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"})
        try:
            with opener.open(change,timeout=25) as result:operation=json.load(result)
        except (Exception,SystemExit):
            raise Stop("PATCH outcome unknown; inspect read-only before retry") from None
        oid=operation.get("id","")
        require(re.fullmatch(r["ID"],oid),"PATCH operation identity unknown; inspect")
        print("Gateway operation submitted:",oid,flush=True)
        for _ in range(45):
            require(operation.get("id")==oid,"Gateway operation identity changed")
            if operation.get("done") is True:return "error" not in operation
            time.sleep(2)
            try:operation=request(OPERATIONS+"/"+oid,token)
            except (Exception,SystemExit):raise Stop("Gateway operation status unknown; inspect read-only") from None
        raise Stop("Gateway operation timeout; inspect read-only before retry")
    print("STAGE C baseline SHA256:",digest(original),flush=True)
    print("STAGE C candidate SHA256:",digest(candidate),flush=True)
    result=transition(original,candidate,read,stable,healthy,patch)
    require(result=="VERIFIED","Stage C not verified")
    print("STAGE C VERIFIED: two routes / three methods; all old paths/config retained; editor OFF; 404 on every editor method; public order path closed.",flush=True)

def self_test():
    from copy import deepcopy
    fid="f"*20;sa="s"*20
    integ={"type":"cloud_functions","function_id":fid,"payload_format_version":"2.0","service_account_id":sa}
    paths={k:{m:{"x-yc-apigateway-integration":deepcopy(integ)} for m in methods} for k,methods in {
        "/cabinet":["get"],"/cabinet/login":["post"],"/cabinet/orders":["get","post"],
        "/cabinet/staff":["get","post"],"/cabinet/finance":["get","post"]}.items()}
    original={"paths":paths}
    candidate=prepare(original,fid)
    assert set(candidate["paths"])-set(paths)==set(ROUTES)
    for mode in ("success","rollback","rejected","unknown","concurrent"):
        observed=original;writes=[]
        def read():return observed
        def patch(spec):
            nonlocal observed
            writes.append(spec)
            if mode=="unknown":raise Stop("unknown")
            if mode=="rejected":return False
            observed=spec
            if mode=="concurrent":observed={"foreign":True}
            return True
        def health(spec):return not(mode=="rollback" and spec==candidate)
        try:
            result=transition(original,candidate,read,lambda:True,health,patch)
            assert mode=="success" and result=="VERIFIED"
        except Stop:assert mode!="success"
        assert len(writes)==(2 if mode=="rollback" else 1)
        if mode=="rollback":assert observed==original and writes[-1]==original
    print("New Stage C success, rollback, rejection, unknown and concurrent-change tests passed; no network.")

if __name__=="__main__":
    try:
        if sys.argv[1:]==["--self-test"]:self_test()
        elif not sys.argv[1:]:live()
        else:raise Stop("Invalid mode")
    except Stop as e:raise SystemExit("STAGE C STOP: "+str(e)) from None
    except urllib.error.HTTPError as e:raise SystemExit("STAGE C HTTP "+str(e.code)+"; inspect before retry") from None
    except (Exception,SystemExit):raise SystemExit("STAGE C unconfirmed; inspect safely before any retry") from None
