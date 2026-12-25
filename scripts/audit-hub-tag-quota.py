"""Read-only exact version-tag inventory and quota, no changes or invocations."""
import json
import re
import runpy
import subprocess
import urllib.error
import urllib.parse
from pathlib import Path

TARGET="d4etiqdbqomspldfkv4t"
ROOT=Path(__file__).resolve().parent
TAG_ID="serverless.functionTags.count"

def quota(req,token,folder):
    meta=req("https://resource-manager.api.cloud.yandex.net/resource-manager/v1/folders/"+folder,token)
    cloud=meta.get("cloudId")
    if meta.get("id")!=folder or not isinstance(cloud,str) or not re.fullmatch(r"[a-z0-9]{20}",cloud):
        raise ValueError("folder identity unavailable")
    params=urllib.parse.urlencode({"resource.id":cloud,"resource.type":"resource-manager.cloud"})
    q=req("https://quota-manager.api.cloud.yandex.net/quota-manager/v1/quotaLimits/"+TAG_ID+"?"+params,token)
    lim=q.get("limit"); usage=q.get("usage")
    if q.get("quotaId")!=TAG_ID or type(lim) not in (int,float) or type(usage) not in (int,float) or lim<1 or usage<0:
        raise ValueError("quota response invalid")
    return {"limit":lim,"usage":usage,"quotaId":TAG_ID}

def repo_refs(tag):
    result=subprocess.run(["git","grep","-l","-F","-e",tag,"--",".github","scripts","deploy","docs","index.html","manager.html"],
                        capture_output=True,text=True,check=False)
    if result.returncode not in (0,1):return None
    return len(result.stdout.splitlines())

def report(versions,mapping,protected,cloud_refs,trigger_refs):
    rows=[]
    for tag,vid in sorted(mapping.items()):
        v=next((v for v in versions if v.get("id")==vid),None)
        if not v: raise ValueError("missing version in inventory")
        status=v.get("status")
        if status not in ("ACTIVE","OBSOLETE","CREATING","DELETING"):status="UNKNOWN"
        # Only operational tag and version identifiers; never descriptions, settings or logs.
        rows.append({"tag":tag,"version":vid,"status":status,"aliasesOnVersion":sum(x==vid for x in mapping.values()),
                     "protectedKnownVersion":vid in protected or tag=="$latest",
                     "gatewayLiteralReference":None if cloud_refs is None else tag in cloud_refs,
                     "triggerLiteralReference":None if trigger_refs is None else tag in trigger_refs,
                     "repoReferenceFileCount":None if tag=="$latest" else repo_refs(tag)})
    return rows

def main():
    r=runpy.run_path(str(ROOT/"release-orders-oidc.py"))
    a=runpy.run_path(str(ROOT/"audit_orders_tags.py"))
    c=runpy.run_path(str(ROOT/"audit-hub-release-consistency.py"))
    token=r["oidc"]()
    req=r["request"]; base=r["FUNCTION"]; fetch=lambda url:req(url,token); cloud=lambda path:fetch(base+path)
    def current():
        return cloud("/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}))
    import datetime as dt
    v=current()
    if not c["metadata_ok"](v,r,TARGET,c["ACTIVE_DESCRIPTION"],dt.datetime.now(dt.timezone.utc)):
        raise ValueError("current version changed; stop")
    versions,mapping=a["inventory"](cloud,TARGET)
    print("TAG_COUNT "+str(len(mapping)),flush=True)
    try:
        print("TAG_QUOTA "+json.dumps(quota(req,token,r["FOLDER"]),sort_keys=True),flush=True)
    except urllib.error.HTTPError as e:
        print("TAG_QUOTA unavailable HTTP "+str(e.code),flush=True)
    except (ValueError,TypeError):
        print("TAG_QUOTA unavailable",flush=True)
    gr=None;tr=None
    try:
        _,gr=a["gateway_dependencies"](fetch,set(mapping))
    except urllib.error.HTTPError as e:
        print("Gateway dependency inventory unavailable HTTP "+str(e.code),flush=True)
    except (ValueError,TypeError,KeyError):
        print("Gateway dependency inventory incomplete",flush=True)
    try:
        rows=a["pages"](fetch,a["TRIGGERS_API"],"triggers",{"folderId":r["FOLDER"]})
        used=set()
        for row in rows:
            tid=row.get("id","")
            if not re.fullmatch(a["ID"],tid): raise ValueError("trigger identity")
            used.update(a["references"](fetch(a["TRIGGERS_API"]+"/"+tid),set(mapping)))
        tr=used
        print("Trigger inventory count "+str(len(rows)),flush=True)
    except urllib.error.HTTPError as e:
        print("Trigger dependency inventory unavailable HTTP "+str(e.code),flush=True)
    except (ValueError,TypeError,KeyError):
        print("Trigger dependency inventory incomplete",flush=True)
    _,again=a["inventory"](cloud,TARGET)
    after=current()
    if again!=mapping or after.get("id")!=TARGET or r["settings"](v)!=r["settings"](after):
        raise ValueError("inventory changed; stop")
    protected=a["RECOVERY_VERSIONS"]|{a["TEST_VERSION"],TARGET}
    for row in report(versions,mapping,protected,gr,tr):
        print("TAG_ROW "+json.dumps(row,sort_keys=True),flush=True)
    print("READ_ONLY: no tag, quota, IAM, deployment, invocation or resource changes. External references not established.",flush=True)

def self_test():
    global repo_refs
    old=repo_refs
    try:
        repo_refs=lambda _:0
        rows=report([{"id":"v","status":"ACTIVE"}],{"$latest":"v","other":"v"},{"v"},None,{"other"})
        assert rows[0]["aliasesOnVersion"]==2 and rows[1]["triggerLiteralReference"] is True
        assert rows[1]["gatewayLiteralReference"] is None
        def req(url,t):
            if "folders/" in url:return {"id":"f","cloudId":"a"*20}
            assert "resource.id=" in url and "resource.type=" in url
            return {"quotaId":TAG_ID,"limit":12,"usage":10}
        assert quota(req,"t","f")["limit"]==12
    finally: repo_refs=old
    print("Inventory and quota fixture checks passed; no cloud connection.")

if __name__=="__main__":
    import sys
    if sys.argv[1:]==["--self-test"]:
        self_test();raise SystemExit(0)
    if sys.argv[1:]!=["--read-only"]:raise SystemExit("Explicit read-only mode required.")
    try:main()
    except urllib.error.HTTPError as e:
        print("Inventory blocked HTTP "+str(e.code));raise SystemExit(1)
    except (Exception,SystemExit):
        print("Inventory inconclusive");raise SystemExit(1)
