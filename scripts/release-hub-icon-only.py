"""One scoped, owner-approved icon-only release. No Gateway, IAM, schema or order writes."""
import base64, datetime as dt, hashlib, json, os, re, runpy, sys, time
import urllib.error, urllib.parse, urllib.request
from pathlib import Path
from release_founder_gateway import GATEWAY_URL, gateway_spec

BASELINE="d4etiqdbqomspldfkv4t"
TAG="hub-reserve-20261225"
BASE_DESC="Flowera orders 50584842470 catalog active HUB design"
ICON_SHA="2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d"
MANIFEST={"change":"hub-icon-only","approvedPr":146,"baselineVersion":BASELINE,
          "baselineRun":50584842470,"reserveTag":TAG,"approvalDate":"2026-12-28"}

def require(ok, reason):
    if not ok: raise ValueError(reason)

def gateway_ok(spec, fid, root_report, origin):
    try:
        report=root_report(spec,fid,origin)
        if not (report["knownCabinetRoutesMatch"] and report["rootOnlyReadMethods"]
          and report["rootAllStaticResponses"] and report["extraRouteCount"]==1
          and not report["explicitApiOrdersRoute"] and not report["apiOrdersPrefixRoute"]
          and report["dynamicRouteCount"]==0): return False
        root=spec["paths"]["/"]
        if set(root)!={"get"}: return False
        static=root["get"]["x-yc-apigateway-integration"]
        if static.get("type")!="dummy" or static.get("http_code")!=200: return False
        accounts=set()
        for path, methods in spec["paths"].items():
            if path=="/": continue
            for op in methods.values():
                x=op["x-yc-apigateway-integration"]
                if x.get("type")!="cloud_functions" or not re.fullmatch(r"[a-z0-9]{20}",x.get("service_account_id","")): return False
                accounts.add(x["service_account_id"])
        return len(accounts)==1
    except (KeyError, TypeError, ValueError, AttributeError): return False

def guest_ok(page, headers, expected_icon):
    matches=re.findall(rb'<link rel="icon" type="image/png" sizes="192x192" href="data:image/png;base64,([A-Za-z0-9+/=]+)">',page)
    if (b'action="/cabinet/login" method="post"' not in page or b'name="password"' not in page
        or b'action="/cabinet/logout"' in page or b'class="hub-word">HUB</span>' not in page
        or headers.get("Cache-Control")!="no-store"): return False
    if not expected_icon: return not matches and not re.search(rb'<link[^>]+rel=["\'](?:shortcut )?icon',page,re.I)
    if len(matches)!=1: return False
    try: return hashlib.sha256(base64.b64decode(matches[0],validate=True)).hexdigest()==ICON_SHA and "img-src data:" in headers.get("Content-Security-Policy","")
    except ValueError: return False

def guest(r, expected_icon):
    for path in ("/cabinet","/cabinet?view=marketing&days=1"):
        try:
            with r["opener"].open(urllib.request.Request(r["ORIGIN"]+path,headers={"Cache-Control":"no-cache"}),timeout=10) as resp:
                if resp.status!=200 or not guest_ok(resp.read(524288),resp.headers,expected_icon): return False
        except (OSError,urllib.error.HTTPError): return False
    return True

def main(package):
    require(json.loads(Path("deploy/hub-icon-only-release.json").read_text())==MANIFEST,"Unexpected manifest")
    require(os.environ.get("GITHUB_EVENT_NAME")=="push" and os.environ.get("GITHUB_REF")=="refs/heads/main" and os.environ.get("GITHUB_REPOSITORY")=="Rr1ckk/Flowera-max","Not approved main push")
    r=runpy.run_path("scripts/release-orders-oidc.py")
    audit=runpy.run_path("scripts/audit-hub-release-consistency.py")
    root=runpy.run_path("scripts/audit-hub-rollback-retention.py")
    token=r["oidc"](); req=r["request"]; api=r["FUNCTION"]; fid=r["FID"]
    def by_tag(tag): return req(api+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":tag}),token)
    def ver(vid): return req(api+"/versions/"+vid,token)
    def spec(): return gateway_spec(token,req)
    def gm(): return req(GATEWAY_URL,token)
    def baseline(v):
        return (audit["metadata_ok"](v,r,BASELINE,BASE_DESC,dt.datetime.now(dt.timezone.utc))
                and (v.get("logOptions") or {}).get("disabled") is True)
    original=spec(); gateway=gm()
    require(gateway_ok(original,fid,root["root_report"],r["ORIGIN"]),"Gateway contract changed")
    opts=gateway.get("logOptions") or {}
    require(gateway.get("status")=="ACTIVE" and gateway.get("folderId")==r["FOLDER"] and opts.get("disabled") is not True and opts.get("folderId")==r["FOLDER"] and opts.get("minLevel") in (None,"LEVEL_UNSPECIFIED","UNSPECIFIED"),"Gateway logging metadata differs")
    function=req(api+"/functions/"+fid,token)
    require(function.get("name")=="flowera-cabinet" and function.get("folderId")==r["FOLDER"],"Unexpected function")
    current=by_tag("$latest"); saved=ver(BASELINE); reserved=by_tag(TAG)
    settings=r["settings"](current)
    require(all(baseline(v) and r["settings"](v)==settings and TAG in v.get("tags",[]) and "$latest" in v.get("tags",[]) for v in (current,saved,reserved)),"ACTIVE baseline or reserve differs")
    def unchanged(): return spec()==original and gm().get("logOptions")==gateway.get("logOptions")
    def private():
        try:
            with r["opener"].open("https://functions.yandexcloud.net/"+fid,timeout=10): return False
        except urllib.error.HTTPError as error: return error.code in (401,403)
        except OSError: return False
    def health(vid,desc,icon):
        v=by_tag("$latest"); reserve=by_tag(TAG)
        return (v.get("id")==vid and v.get("status")=="ACTIVE" and v.get("description")==desc
           and r["settings"](v)==settings and baseline(reserve) and r["settings"](reserve)==settings and TAG in reserve.get("tags",[])
           and unchanged() and private() and r["check_closed_gateway"]("protected")
           and guest(r,icon) and by_tag("$latest").get("id")==vid and unchanged())
    require(health(BASELINE,BASE_DESC,False),"Pre-release health did not pass")
    require(by_tag("$latest").get("id")==BASELINE and unchanged(),"Concurrent change")
    run=os.environ.get("GITHUB_RUN_ID","")
    require(re.fullmatch(r"\d+",run),"Invalid workflow run")
    def create(content,desc):
        op=req(api+"/versions",token,{**settings,**content,"functionId":fid,"description":desc})
        oid=op.get("id","")
        require(re.fullmatch(r["ID"],oid),"Unknown operation; inspect, never retry")
        for _ in range(45):
            if op.get("done") is True:
                vid=op.get("response",{}).get("id","")
                require("error" not in op and re.fullmatch(r["ID"],vid),"Operation not confirmed; inspect")
                return vid
            time.sleep(2)
            op=req(r["OPERATIONS"]+"/"+oid,token)
            require(op.get("id")==oid,"Operation identity changed")
        raise ValueError("Operation timed out; inspect")
    print("LIVE PREFLIGHT PASS: closed routes, disabled function logging, reserve, guest baseline and settings verified.",flush=True)
    description="Flowera HUB icon-only "+run
    new=create({"content":base64.b64encode(Path(package).read_bytes()).decode()},description)
    print("Icon candidate version:",new,flush=True)
    try:
        if health(new,description,True):
            print("ICON RELEASE VERIFIED:",new,flush=True); return
    except (Exception,SystemExit): pass
    # Only restore verified prior package if candidate remains latest and Gateway unchanged.
    require(by_tag("$latest").get("id")==new and unchanged(),"Candidate health failed or concurrent update; inspect")
    reserve=by_tag(TAG)
    require(baseline(reserve) and r["settings"](reserve)==settings,"Reserve no longer verified")
    rollback_desc="Flowera HUB icon rollback "+run
    restored=create({"versionId":BASELINE},rollback_desc)
    require(health(restored,rollback_desc,False),"Rollback health not confirmed; inspect")
    print("ROLLBACK VERIFIED:",restored,flush=True)
    raise ValueError("Icon release failed and prior package restored")

def self_test():
    from copy import deepcopy
    fid="f"*20; origin="https://example.invalid"
    root=runpy.run_path("scripts/audit-hub-rollback-retention.py")
    contract=root["a"]["ROUTES"]
    path={p:{m:{"x-yc-apigateway-integration":{"type":"cloud_functions","function_id":fid,"payload_format_version":"2.0","service_account_id":"s"*20,"tag":""}} for m in methods} for p,methods in contract.items()}
    path["/"]={"get":{"x-yc-apigateway-integration":{"type":"dummy","http_code":200}}}
    good={"paths":path}
    assert gateway_ok(good,fid,root["root_report"],origin)
    for kind in ("open","wrong_type","wrong_sa","root_write","bad_version"):
        bad=deepcopy(good)
        if kind=="open": bad["paths"]["/api/orders"]={"post":{}}
        if kind=="wrong_type": bad["paths"]["/cabinet/login"]["post"]["x-yc-apigateway-integration"]["type"]="dummy"
        if kind=="wrong_sa": bad["paths"]["/cabinet/login"]["post"]["x-yc-apigateway-integration"]["service_account_id"]="q"*20
        if kind=="root_write": bad["paths"]["/"]["post"]=bad["paths"]["/"]["get"]
        if kind=="bad_version": bad["paths"]["/cabinet/login"]["post"]["x-yc-apigateway-integration"]["payload_format_version"]="1.0"
        assert not gateway_ok(bad,fid,root["root_report"],origin)
    page=b'<span class="hub-word">HUB</span><form action="/cabinet/login" method="post"><input name="password"></form>'
    hdr={"Cache-Control":"no-store"}
    assert guest_ok(page,hdr,False) and not guest_ok(page,hdr,True)
    png=Path("scripts/hub-assets/flowera-hub-icon-v1.png").read_bytes()
    link=b'<link rel="icon" type="image/png" sizes="192x192" href="data:image/png;base64,'+base64.b64encode(png)+b'">'
    csp={**hdr,"Content-Security-Policy":"default-src 'none'; img-src data:"}
    assert guest_ok(page+link,csp,True) and not guest_ok(page+link,hdr,True)
    assert not guest_ok(page+link+link,csp,True) and not guest_ok(page+link,csp,False)
    print("12 gateway and HTML guard assertions passed; no cloud calls.")

if __name__=="__main__":
    if sys.argv[1:]==["--self-test"]: self_test()
    elif len(sys.argv)==2:
        try: main(sys.argv[1])
        except urllib.error.HTTPError as e: raise SystemExit("Cloud HTTP "+str(e.code)+". Inspect before retry.") from None
        except (Exception,SystemExit): raise SystemExit("Release stopped; inspect prior output and live metadata before retry.") from None
    else: raise SystemExit("Explicit package or --self-test required.")
