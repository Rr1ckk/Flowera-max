"""One approved metadata-only retention tag for the recorded active HUB.
No release, invocation, data read, IAM change, copy or rollback. Never retry a write.
"""
import datetime as dt
import json
import re
import runpy
import sys
import time
import urllib.error
import urllib.parse
from pathlib import Path

TARGET="d4etiqdbqomspldfkv4t"
TAG="hub-reserve-20261225"
MAX_TAGS=10
ROOT=Path(__file__).resolve().parent

def tags(v):
    raw=v.get("tags",[])
    if not isinstance(raw,list) or len(raw)!=len(set(raw)) or any(not isinstance(x,str) or not x for x in raw):
        raise ValueError("invalid tags")
    return set(raw)

def reserve(read,write,wait,metadata,settings,gateway_ok,fid):
    def by_tag(tag):
        return read("/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":tag}))
    def version():
        return read("/versions/"+TARGET)
    def validate(v):
        if not metadata(v) or v.get("id")!=TARGET or v.get("functionId")!=fid:
            raise ValueError("unexpected source")
        return tags(v)
    def snapshot():
        latest=by_tag("$latest"); exact=version()
        t=validate(latest)
        if validate(exact)!=t or settings(latest)!=settings(exact) or "$latest" not in t:
            raise ValueError("metadata drift")
        return latest,t
    def list_tags():
        seen=set(); tag_map={}; token=""
        for _ in range(10):
            params={"functionId":fid,"pageSize":"100"}
            if token: params["pageToken"]=token
            page=read("/versions?"+urllib.parse.urlencode(params))
            rows=page.get("versions")
            if not isinstance(rows,list): raise ValueError("missing version list")
            for v in rows:
                vid=v.get("id")
                if not isinstance(vid,str) or vid in seen or v.get("functionId")!=fid:
                    raise ValueError("unexpected version list")
                seen.add(vid)
                for tag in tags(v):
                    if tag in tag_map: raise ValueError("duplicate tag")
                    tag_map[tag]=vid
            token=page.get("nextPageToken","")
            if not token: return tag_map
            if not isinstance(token,str): raise ValueError("bad pagination")
        raise ValueError("incomplete version list")
    first,initial=snapshot()
    spec=read("gateway")
    if not gateway_ok(spec): raise ValueError("gateway not closed")
    all_tags=list_tags()
    if all_tags.get("$latest")!=TARGET or {t for t,v in all_tags.items() if v==TARGET}!=initial:
        raise ValueError("listing differs")
    if TAG in all_tags and all_tags[TAG]!=TARGET: raise ValueError("tag already assigned elsewhere")
    if TAG not in initial and len(all_tags)>=MAX_TAGS: raise ValueError("conservative tag quota reached")
    again,t=snapshot()
    if settings(first)!=settings(again) or t!=initial or read("gateway")!=spec:
        raise ValueError("preflight changed")
    if TAG not in initial:
        write("/versions/"+TARGET+":setTag",{"tag":TAG})
        wait()
    # Read-only verification even on an already-preserved version.
    final,after=snapshot()
    held=by_tag(TAG)
    if (validate(held)!=after or settings(first)!=settings(final) or settings(first)!=settings(held)
        or after!=initial|{TAG} or read("gateway")!=spec):
        raise ValueError("post-check inconclusive")
    return {"reserved":True,"tag":TAG,"latestUnchanged":True,"gatewayUnchanged":True,
            "createdNewVersion":False,"writePerformed":TAG not in initial}

class WouldWrite(Exception):
    pass

def live(*, readonly=False):
    a=runpy.run_path(str(ROOT/"audit-hub-release-consistency.py"))
    b=runpy.run_path(str(ROOT/"audit-hub-rollback-retention.py"))
    r=runpy.run_path(str(ROOT/"release-orders-oidc.py"))
    from release_founder_gateway import GATEWAY_URL
    if a["ACTIVE"]!=TARGET: raise ValueError("approved version changed")
    token=r["oidc"]()
    base=r["FUNCTION"]
    req=r["request"]
    op={}
    def read(path):
        if path=="gateway":
            return json.loads(req(GATEWAY_URL+":spec?format=JSON",token)["openapiSpec"])
        return req(base+path,token)
    def write(path,body):
        if readonly: raise WouldWrite("preflight passed, tag absent")
        if path!="/versions/"+TARGET+":setTag" or body!={"tag":TAG} or op:
            raise ValueError("unapproved write")
        response=req(base+path,token,body)
        oid=response.get("id")
        if not isinstance(oid,str) or not re.fullmatch(r"[a-z0-9]{20}",oid):
            raise ValueError("unknown operation; do not retry")
        op.update(response)
    def wait():
        for _ in range(15):
            if op.get("done") is True:
                if "error" in op: raise ValueError("operation error; inspect metadata, do not retry")
                return
            time.sleep(2)
            result=req(r["OPERATIONS"]+"/"+op["id"],token)
            if result.get("id")!=op["id"]: raise ValueError("operation identity changed")
            op.update(result)
        raise ValueError("operation timeout; inspect metadata, do not retry")
    def gateway_ok(spec):
        result=b["root_report"](spec,r["FID"],r["ORIGIN"])
        return (result["knownCabinetRoutesMatch"] and result["rootOnlyReadMethods"]
                and result["rootAllStaticResponses"] and result["extraRouteCount"]==1
                and not result["explicitApiOrdersRoute"] and not result["apiOrdersPrefixRoute"]
                and result["dynamicRouteCount"]==0)
    if readonly:
        v=read("/versions/"+TARGET)
        latest=read("/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}))
        print("HUB_RESERVE_OBSERVATION "+json.dumps({"expectedVersion":v.get("id")==TARGET,
             "active":v.get("status")=="ACTIVE","latestMatches":latest.get("id")==TARGET,
             "expectedTagPresent":TAG in tags(v)},sort_keys=True),flush=True)
    return reserve(read,write,wait,lambda v:a["metadata_ok"](v,r,TARGET,a["ACTIVE_DESCRIPTION"],dt.datetime.now(dt.timezone.utc)),
                   r["settings"],gateway_ok,r["FID"])

def self_test():
    from copy import deepcopy
    fid="test-function"
    def variant(mode):
        current={"id":TARGET,"functionId":fid,"status":"ACTIVE","tags":["$latest"],"settings":{"x":1}}
        old={"id":"old","functionId":fid,"status":"OBSOLETE","tags":[]}
        spec={"closed":True}
        writes=[]
        if mode=="already":current["tags"].append(TAG)
        if mode=="wrong":current["id"]="different"
        if mode=="obsolete":current["status"]="OBSOLETE"
        if mode=="collision":old["tags"]=[TAG]
        if mode=="quota":old["tags"]=["t"+str(i) for i in range(9)]
        if mode=="open":spec["closed"]=False
        def read(path):
            if path=="gateway":return deepcopy(spec)
            if path.startswith("/versions?"):return {"versions":[deepcopy(current),deepcopy(old)]}
            if path.startswith("/versions:byTag?"):
                tag=urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)["tag"][0]
                if tag in current["tags"]:return deepcopy(current)
                if tag in old["tags"]:return deepcopy(old)
                raise ValueError("unknown tag")
            if path=="/versions/"+TARGET:return deepcopy(current)
            raise AssertionError(path)
        def write(path,body):
            assert path=="/versions/"+TARGET+":setTag" and body=={"tag":TAG}
            writes.append(path);current["tags"].append(TAG)
            if mode=="postdrift":spec["closed"]=False
        try:
            result=reserve(read,write,lambda:None,lambda v:v["status"]=="ACTIVE",lambda v:v["settings"],lambda s:s["closed"],fid)
        except ValueError:
            assert mode not in {"normal","already"}
            assert len(writes)==(1 if mode=="postdrift" else 0)
        else:
            assert mode in {"normal","already"} and result["reserved"]
            assert len(writes)==(1 if mode=="normal" else 0)
    for mode in ("normal","already","wrong","obsolete","collision","quota","open","postdrift"):variant(mode)
    print("8 synthetic retention guard cases passed; no cloud request.")

if __name__=="__main__":
    if sys.argv[1:]==["--self-test"]:
        self_test()
    elif sys.argv[1:]==["--read-only-inspection"]:
        try:
            print("HUB_RETENTION "+json.dumps(live(readonly=True),sort_keys=True),flush=True)
        except WouldWrite:
            print("Retention not present; preflight passed. No write attempted.")
        except urllib.error.HTTPError as error:
            print("Read-only inspection blocked: HTTP "+str(error.code)+".")
            raise SystemExit(1)
        except ValueError as error:
            safe={"invalid tags","unexpected source","metadata drift","missing version list",
                  "unexpected version list","duplicate tag","bad pagination","incomplete version list",
                  "gateway not closed","listing differs","tag already assigned elsewhere",
                  "conservative tag quota reached","preflight changed","post-check inconclusive",
                  "approved version changed"}
            print("Read-only inspection stopped: "+(str(error) if str(error) in safe else "unclassified validation")+".")
            raise SystemExit(1)
        except (Exception,SystemExit):
            print("Read-only inspection inconclusive.")
            raise SystemExit(1)
    elif sys.argv[1:]==["--approved-retention-only"]:
        try:
            print("HUB_RETENTION "+json.dumps(live(),sort_keys=True),flush=True)
        except urllib.error.HTTPError as error:
            print("Retention blocked or uncertain: HTTP "+str(error.code)+". Do not retry blindly.",flush=True)
            raise SystemExit(1)
        except (Exception,SystemExit):
            print("Retention inconclusive. Inspect metadata; no automatic retry.",flush=True)
            raise SystemExit(1)
    else:
        raise SystemExit("Explicit retention mode required.")
