"""One approved editor enablement: exact #148 ZIP, only draft flag changed."""
import base64
from copy import deepcopy
import datetime as dt
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from release_founder_gateway import GATEWAY_URL,GATEWAY
from prepare_catalog_draft_gateway import prepare,unique_object,ROUTES

ACTIVE="d4eesiijtbsmtb3n4plh"
DESC="Flowera HUB combined stage A 52336990285"
TAG="hub-stage-a-reserve-20261228"
DIGEST="edc7a8da82142866fb1dda1e9cab65cd9c21e8c686652ecb30ac0a853b2a5084"
GATEWAY_SHA="28945d0d69a20163e43c38e0327714bbd7ce90d1440bd8298314c36a0ec63060"
FLAG="FLOWERA_CATALOG_DRAFTS_ENABLED"
MANIFEST={"change":"hub-stage-d-owner-drafts","approvedPr":148,"stageAVersion":ACTIVE,
          "stageCGatewayRun":52343217490,"schemaCheckRun":52338970548,"reserveTag":TAG,
          "candidateSha256":DIGEST,"approvalDate":"2026-12-28"}
class Stop(ValueError):pass
def require(ok,reason):
    if not ok:raise Stop(reason)

def enabling(settings):
    result=deepcopy(settings)
    require(isinstance(result.get("environment"),dict) and result["environment"].get(FLAG)!="1","Editor not disabled")
    result["environment"][FLAG]="1"
    return result

def deploy(ready,create,healthy,can_restore):
    require(ready(),"Preflight changed; no version creation")
    new=create(True)
    try:
        if healthy(new,True):return new
    except (Exception,SystemExit):pass
    require(can_restore(new),"Candidate state or reserve uncertain; do not overwrite")
    restored=create(False)
    require(healthy(restored,False),"Rollback health not confirmed; inspect")
    print("STAGE D ROLLBACK VERIFIED:",restored,flush=True)
    raise Stop("Editor enablement failed; disabled version restored")

def live(package):
    data=package.read_bytes()
    require(hashlib.sha256(data).hexdigest()==DIGEST,"Exact package digest differs")
    require(json.loads(Path("deploy/hub-stage-d-release.json").read_text())==MANIFEST,"Unexpected manifest")
    require(os.environ.get("GITHUB_EVENT_NAME")=="push" and os.environ.get("GITHUB_REF")=="refs/heads/main"
            and os.environ.get("GITHUB_REPOSITORY")=="Rr1ckk/Flowera-max" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1","Not approved first main run")
    run=os.environ.get("GITHUB_RUN_ID","");require(re.fullmatch(r"\d+",run),"Invalid run")
    a=runpy.run_path("scripts/audit-hub-release-consistency.py")
    r=runpy.run_path("scripts/release-orders-oidc.py")
    root=runpy.run_path("scripts/audit-hub-rollback-retention.py")
    icon=runpy.run_path("scripts/release-hub-icon-only.py")
    stage=runpy.run_path("scripts/release-hub-stage-a.py")
    c=runpy.run_path("scripts/release-hub-stage-c.py")
    inv=runpy.run_path("scripts/audit_orders_tags.py")
    quota=runpy.run_path("scripts/audit-hub-tag-quota.py")
    token=r["oidc"]();req=r["request"];fid=r["FID"];api=r["FUNCTION"];opener=r["opener"]
    def cloud(path,data=None):return req(api+path,token,data)
    def by_tag(tag):return cloud("/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":tag}))
    def read():return json.loads(req(GATEWAY_URL+":spec?format=JSON",token)["openapiSpec"],object_pairs_hook=unique_object)
    def gm():return req(GATEWAY_URL,token)
    original=read();meta=gm();current=by_tag("$latest");settings=r["settings"](current);enabled=enabling(settings)
    require(c["digest"](original)==GATEWAY_SHA,"Stage C Gateway digest differs")
    before=deepcopy(original)
    for path in ROUTES:before["paths"].pop(path)
    require(icon["gateway_ok"](before,fid,root["root_report"],r["ORIGIN"]) and prepare(before,fid)==original,"Gateway delta not exact")
    opts=meta.get("logOptions") or {}
    require(meta.get("id")==GATEWAY and meta.get("status")=="ACTIVE" and meta.get("folderId")==r["FOLDER"]
        and opts.get("disabled") is not True and opts.get("folderId")==r["FOLDER"]
        and opts.get("minLevel") in (None,"LEVEL_UNSPECIFIED","UNSPECIFIED"),"Gateway metadata differs")
    def same_gateway():return read()==original and gm()==meta
    def older():
        return (stage["tagged"](by_tag(stage["TAG"]),stage["BASELINE"],stage["TAG"],r,settings)
            and stage["tagged"](by_tag(stage["OLDER_TAG"]),stage["OLDER"],stage["OLDER_TAG"],r,settings))
    def baseline(v):
        return (a["metadata_ok"](v,r,ACTIVE,DESC,dt.datetime.now(dt.timezone.utc))
            and r["settings"](v)==settings and stage["disabled"](v) and (v.get("logOptions") or {}).get("disabled") is True)
    def base_live():
        v=by_tag("$latest")
        return baseline(v) and "$latest" in v.get("tags",[]) and older() and same_gateway()
    require(baseline(current) and base_live(),"Disabled Stage A or older reserves differ")
    def private():
        try:
            with opener.open("https://functions.yandexcloud.net/"+fid,timeout=10):return False
        except urllib.error.HTTPError as e:return e.code in (401,403)
        except OSError:return False
    def check(path,method,expected,headers=None,body=None,error=None,no_store=False):
        try:
            with opener.open(urllib.request.Request(r["ORIGIN"]+path,method=method,headers=headers or {},data=body),timeout=10) as resp:
                code=resp.status; hs=resp.headers; raw=resp.read(8192) if error else b""
        except urllib.error.HTTPError as e:
            code=e.code;hs=e.headers;raw=e.read(8192) if error else b""
        except OSError:return False
        return code==expected and (not no_store or "no-store" in hs.get("Cache-Control","")) and (not error or json.loads(raw)=={"error":error})
    def pages_closed():
        raw=a["read_public"](opener,"index.html")
        return re.findall(rb"\bconst\s+DIRECT_ORDER_ENABLED\s*=\s*(true|false)\s*;",raw)==[b"false"]
    def probes(on):
        if not private() or not icon["guest"](r,True) or not pages_closed():return False
        if not all(check(p,"GET",s) for p,s in (("/cabinet/orders",303),("/cabinet/finance",401),("/cabinet/staff",401),("/api/orders",404))):return False
        page="/cabinet/catalog";draft="/cabinet/api/catalog-draft"
        if on:
            return (check(page,"GET",401,no_store=True) and check(draft,"GET",401,error="UNAUTHORIZED",no_store=True)
                and check(draft,"POST",401,{"Origin":r["ORIGIN"],"Content-Type":"application/json"},b"{}",error="UNAUTHORIZED",no_store=True)
                and check(draft,"POST",403,{"Origin":"https://example.invalid","Content-Type":"application/json"},b"{}",error="FORBIDDEN",no_store=True))
        return all(check(p,m,404) for p,m in ((page,"GET"),(draft,"GET"),(draft,"POST")))
    require(probes(False) and base_live(),"Disabled baseline health not confirmed")
    # Fresh schema metadata, never reads or writes rows; same existing DB identity.
    connection=current["environment"]["YDB_CONNECTION_STRING"]
    url=urllib.parse.urlsplit(connection);dbpath=urllib.parse.parse_qs(url.query)["database"][0];dbid=dbpath.rsplit("/",1)[1]
    db=req("https://ydb.api.cloud.yandex.net/ydb/v1/databases/"+dbid,token)
    require(db.get("id")==dbid and db.get("name","").rsplit("/",1)[-1]=="flowera-db" and db.get("status")=="RUNNING"
            and db.get("folderId") in (None,r["FOLDER"]),"Working database identity differs")
    child={k:os.environ[k] for k in ("PATH","HOME","NODE_PATH","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE") if k in os.environ}
    child.update(YDB_IAM_TOKEN=token,YDB_CONNECTION_STRING=connection,YDB_LOG_LEVEL="none")
    check_schema=subprocess.run(["node","scripts/create-hub-stage-b-schema.mjs","--describe-only"],env=child,
                    timeout=90,capture_output=True,text=True,check=False)
    require(check_schema.returncode==0 and "STAGE B READONLY: PRESENT_MATCH;" in check_schema.stdout,"Schema metadata not confirmed; no writes")
    print("STAGE D SCHEMA MATCH; no DDL or row operations.",flush=True)
    def wait(op,label):
        oid=op.get("id","");require(re.fullmatch(r["ID"],oid),label+" operation unknown")
        print(label+" operation submitted:",oid,flush=True)
        for _ in range(45):
            require(op.get("id")==oid,label+" operation identity changed")
            if op.get("done") is True:
                require("error" not in op,label+" operation failed; inspect")
                return op.get("response",{})
            time.sleep(2)
            op=req(r["OPERATIONS"]+"/"+oid,token)
        raise Stop(label+" operation timeout; inspect before retry")
    _,tags=inv["inventory"](cloud,ACTIVE)
    require(TAG not in tags or tags[TAG]==ACTIVE,"Reserve tag belongs to another version")
    if TAG not in tags:
        print("STAGE D checking live reserve tag quota.",flush=True)
        q=quota["quota"](req,token,r["FOLDER"])
        require(q["usage"]+1<=q["limit"],"No available tag quota")
        print("STAGE D TAG QUOTA:",q["usage"],"/",q["limit"],flush=True)
        require(base_live() and inv["inventory"](cloud,ACTIVE)[1]==tags,"Concurrent change before tag")
        wait(cloud("/versions/"+ACTIVE+":setTag",{"tag":TAG}),"Reserve")
    _,after=inv["inventory"](cloud,ACTIVE)
    require(after=={**tags,TAG:ACTIVE},"Tag inventory differs")
    def anchor():return stage["tagged"](by_tag(TAG),ACTIVE,TAG,r,settings) and older()
    require(anchor() and base_live(),"Disabled version reserve not verified")
    print("STAGE D RESERVE VERIFIED:",TAG,flush=True)
    desc_on="Flowera HUB owner drafts "+run
    desc_off="Flowera HUB owner drafts rollback "+run
    def create(on):
        content={"content":base64.b64encode(data).decode()} if on else {"versionId":ACTIVE}
        target=enabled if on else settings
        out=wait(cloud("/versions",{**target,**content,"functionId":fid,"description":desc_on if on else desc_off}),"Version")
        vid=out.get("id","");require(re.fullmatch(r["ID"],vid),"Created version ID unknown")
        print("Stage D version:",vid,flush=True)
        return vid
    def healthy(vid,on):
        v=by_tag("$latest")
        return (a["metadata_ok"](v,r,vid,desc_on if on else desc_off,dt.datetime.now(dt.timezone.utc))
            and r["settings"](v)==(enabled if on else settings) and "$latest" in v.get("tags",[])
            and (v.get("logOptions") or {}).get("disabled") is True and anchor() and same_gateway()
            and probes(on) and by_tag("$latest").get("id")==vid and same_gateway())
    def ready():return base_live() and anchor()
    def can_restore(vid):return by_tag("$latest").get("id")==vid and anchor() and same_gateway()
    new=deploy(ready,create,healthy,can_restore)
    print("STAGE D VERIFIED:",new,"; guest page/API GET and POST denied, cross-origin rejected, exact Gateway unchanged and public orders closed. Owners must verify actual login.",flush=True)

def self_test():
    orig={"environment":{"x":"y"},"runtime":"nodejs22"}
    new=enabling(orig)
    assert new=={"environment":{"x":"y",FLAG:"1"},"runtime":"nodejs22"} and FLAG not in orig["environment"]
    for mode in ("success","rollback","unknown","concurrent","blocked"):
        writes=[]
        def create(on):
            writes.append(on)
            if mode=="unknown":raise Stop("unknown")
            return "a" if on else "b"
        def healthy(vid,on):return not(on and mode in ("rollback","concurrent"))
        try:assert deploy(lambda:mode!="blocked",create,healthy,lambda _:mode!="concurrent")=="a" and mode=="success"
        except Stop:assert mode!="success"
        assert writes==([] if mode=="blocked" else [True,False] if mode=="rollback" else [True])
    print("New Stage D flag-only change, success, rollback, unknown, concurrent and preflight tests passed.")

if __name__=="__main__":
    try:
        if sys.argv[1:]==["--self-test"]:self_test()
        elif len(sys.argv)==2:live(Path(sys.argv[1]))
        else:raise Stop("Explicit package or self-test required")
    except Stop as e:raise SystemExit("STAGE D STOP: "+str(e)) from None
    except urllib.error.HTTPError as e:raise SystemExit("STAGE D HTTP "+str(e.code)+"; inspect before retry") from None
    except (Exception,SystemExit):raise SystemExit("STAGE D unconfirmed; inspect safely before retry") from None
