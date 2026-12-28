"""One authorized additive YDB table migration; never change functions, Gateway or IAM."""
import datetime as dt
import json
import os
import re
import runpy
import subprocess
import sys
import urllib.error
import urllib.parse
from pathlib import Path
from release_founder_gateway import GATEWAY_URL, gateway_spec

ACTIVE="d4eesiijtbsmtb3n4plh"
DESC="Flowera HUB combined stage A 52336990285"
RESERVE="d4efgcm12tsf9k9mjrf2"
TAG="hub-icon-reserve-20261228"
OLDER="d4etiqdbqomspldfkv4t"
OLDER_TAG="hub-reserve-20261225"
MANIFEST={"change":"hub-stage-b-schema-only","approvedPr":148,"stageAVersion":ACTIVE,"stageARun":52336990285,
          "table":"flowera_catalog_drafts","approvalDate":"2026-12-28"}

CHECK_MANIFEST={"change":"hub-stage-b-readonly-outcome","stageAVersion":ACTIVE,"uncertainRun":52338384361,
                "table":"flowera_catalog_drafts","requestDate":"2026-12-28"}

class Stop(ValueError):pass
def require(ok,reason):
    if not ok:raise Stop(reason)

def live(inspect=False):
    manifest="deploy/hub-stage-b-schema-check.json" if inspect else "deploy/hub-stage-b-schema.json"
    require(json.loads(Path(manifest).read_text())==(CHECK_MANIFEST if inspect else MANIFEST),"Unexpected manifest")
    require(os.environ.get("GITHUB_EVENT_NAME")=="push" and os.environ.get("GITHUB_REF")=="refs/heads/main"
            and os.environ.get("GITHUB_REPOSITORY")=="Rr1ckk/Flowera-max"
            and os.environ.get("GITHUB_RUN_ATTEMPT")=="1","Not approved first main run")
    a=runpy.run_path("scripts/audit-hub-release-consistency.py")
    r=runpy.run_path("scripts/release-orders-oidc.py")
    root=runpy.run_path("scripts/audit-hub-rollback-retention.py")
    icon=runpy.run_path("scripts/release-hub-icon-only.py")
    stage=runpy.run_path("scripts/release-hub-stage-a.py")
    token=r["oidc"]();request=r["request"];fid=r["FID"];base=r["FUNCTION"]
    def by_tag(tag):
        return request(base+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":tag}),token)
    def spec():return gateway_spec(token,request)
    def gm():return request(GATEWAY_URL,token)
    original=spec();meta=gm();current=by_tag("$latest")
    settings=r["settings"](current)
    def active_ok(v):
        return (a["metadata_ok"](v,r,ACTIVE,DESC,dt.datetime.now(dt.timezone.utc))
                and r["settings"](v)==settings and "$latest" in v.get("tags",[])
                and (v.get("logOptions") or {}).get("disabled") is True and stage["disabled"](v))
    def baseline_ok():
        saved,older=by_tag(TAG),by_tag(OLDER_TAG)
        return (active_ok(by_tag("$latest")) and stage["tagged"](saved,RESERVE,TAG,r,settings)
                and stage["tagged"](older,OLDER,OLDER_TAG,r,settings) and spec()==original
                and gm().get("logOptions")==meta.get("logOptions"))
    require(active_ok(current) and icon["gateway_ok"](original,fid,root["root_report"],r["ORIGIN"])
            and meta.get("status")=="ACTIVE" and meta.get("folderId")==r["FOLDER"] and baseline_ok(),
            "Active disabled Stage A or closed Gateway/reserve drift")
    connection=current["environment"]["YDB_CONNECTION_STRING"]
    url=urllib.parse.urlsplit(connection);paths=urllib.parse.parse_qs(url.query).get("database",[])
    require(url.scheme=="grpcs" and url.hostname and url.hostname.endswith(".yandexcloud.net")
            and not url.username and not url.password and not url.fragment and len(paths)==1
            and re.fullmatch(r"/ru-central1/[a-z0-9]{20}/[a-z0-9]{20}",paths[0]),"Unexpected database target")
    dbid=paths[0].rsplit("/",1)[1]
    db=request("https://ydb.api.cloud.yandex.net/ydb/v1/databases/"+dbid,token)
    require(db.get("id")==dbid and db.get("name","").rsplit("/",1)[-1]=="flowera-db"
            and db.get("status")=="RUNNING" and db.get("folderId") in (None,r["FOLDER"]),"Working database identity not confirmed")
    require(baseline_ok(),"Concurrent cloud change")
    child={k:os.environ[k] for k in ("PATH","HOME","NODE_PATH","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE") if k in os.environ}
    child.update({"YDB_IAM_TOKEN":token,"YDB_CONNECTION_STRING":connection,"YDB_LOG_LEVEL":"none"})
    print("STAGE B PREFLIGHT PASS: exact active version, both reserves, closed Gateway, existing database; editor OFF.",flush=True)
    try:
        result=subprocess.run(["node","scripts/create-hub-stage-b-schema.mjs","--describe-only" if inspect else "--live"],env=child,timeout=100,check=False).returncode
    except subprocess.TimeoutExpired:
        raise Stop("Schema operation timeout; inspect metadata without retry") from None
    require(baseline_ok(),"After schema attempt, version or Gateway metadata changed; inspect")
    print("STAGE B BASELINE UNCHANGED: no release, route, IAM or public intake mutation.",flush=True)
    require(result==0,"Schema unconfirmed; do not retry or change permissions automatically")

if __name__=="__main__":
    try:
        require(sys.argv[1:] in ([],["--inspect"]),"Unexpected mode")
        live(sys.argv[1:]==["--inspect"])
    except Stop as error:raise SystemExit("STAGE B STOP: "+str(error)) from None
    except urllib.error.HTTPError as error:raise SystemExit("STAGE B Cloud HTTP "+str(error.code)+"; inspect, no retry.") from None
    except (Exception,SystemExit):raise SystemExit("STAGE B stopped; inspect safely, no blind retry.") from None
