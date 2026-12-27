"""Categorize #129 discrepancies without retrieving private content or mutating services."""
import datetime as dt
import json
import re
import runpy
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

a=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-consistency.py")))
MANIFEST={"purpose":"hub-release-difference-readonly","priorAuditRun":51617660143,
          "activeVersion":a["ACTIVE"],"previousVersion":a["PREVIOUS"],"requestDate":"2026-12-24"}
METHODS={"get","post","put","patch","delete","options","head","trace","x-yc-apigateway-any-method"}
STATUS={"CREATING","ACTIVE","OBSOLETE","DELETING"}
# Documented Function.GetVersion statuses; unknown states remain blocked.
SETTINGS_KEYS=("runtime","entrypoint","resources","executionTimeout","serviceAccountId","environment",
        "namedServiceAccounts","concurrency","connectivity","secrets","logOptions","storageMounts",
        "asyncInvocationConfig","tmpfsSize","mounts","metadataOptions")

def normalized(raw):
    return raw.removeprefix(b"\xef\xbb\xbf").replace(b"\r\n",b"\n").rstrip(b"\n")

def page_report(raw, expected, historical):
    matches=[sha for sha,blob in historical if raw==blob]
    flags=re.findall(rb"\bconst\s+DIRECT_ORDER_ENABLED\s*=\s*(true|false)\s*;",raw)
    return {"matchesCheckout":raw==expected,
            "matchesAfterLineEndingNormalization":normalized(raw)==normalized(expected),
            "matchingRecentIndexRevision":matches[0] if matches else None,
            "directOrderFlagDisabled":flags==[b"false"],
            "referencesCatalog":b"./data/flowera-catalog-draft.json" in raw,
            "publishedBytes":len(raw),"checkoutBytes":len(expected)}

def history():
    refs=subprocess.check_output(["git","log","--first-parent","-n","25","--format=%H","--","index.html"],timeout=30).decode().splitlines()
    result=[]
    for sha in refs:
        if not re.fullmatch(r"[a-f0-9]{40}",sha):raise ValueError("unexpected revision")
        raw=subprocess.check_output(["git","show",sha+":index.html"],timeout=15)
        if len(raw)>a["LIMIT"]:raise ValueError("historical page too large")
        result.append((sha,raw))
    return result

def get_page(opener,suffix):
    if suffix not in ("","index.html"):raise ValueError("unapproved page")
    url=a["PAGES"]+suffix
    req=urllib.request.Request(url,method="GET",headers={"Cache-Control":"no-cache","Accept-Encoding":"identity"})
    with opener.open(req,timeout=15) as result:
        if result.status!=200 or result.geturl()!=url:raise ValueError("unexpected response")
        raw=result.read(a["LIMIT"]+1)
        if len(raw)>a["LIMIT"]:raise ValueError("page too large")
        return raw

def previous_report(previous,active,r,now):
    if not isinstance(previous,dict) or not isinstance(active,dict):raise ValueError("metadata missing")
    env=previous.get("environment")
    env=env if isinstance(env,dict) else {}
    refs=previous.get("secrets")
    refs=refs if isinstance(refs,list) and all(isinstance(x,dict) for x in refs) else []
    required=("FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS","FLOWERA_ORDER_FLORIST_IDS","FLOWERA_ORDER_RATE_SECRET","YANDEX_ANALYTICS_TOKEN")
    keys=[x.get("environmentVariable") for x in refs]
    try:
        cutoff=dt.datetime.fromisoformat(env["FLOWERA_CATALOG_NOTICES_ENABLED_SINCE"].replace("Z","+00:00"))
        cutoff_ok=cutoff.tzinfo is not None and cutoff<=now
    except (AttributeError,TypeError,KeyError,ValueError):cutoff_ok=False
    status=previous.get("status")
    return {"idMatches":previous.get("id")==a["PREVIOUS"],
            "descriptionMatches":previous.get("description")==a["PREVIOUS_DESCRIPTION"],
            "functionMatches":previous.get("functionId")==r["FID"],
            "status":status if isinstance(status,str) and status in STATUS else "UNKNOWN",
            "runtimeMatches":previous.get("runtime")=="nodejs22",
            "entrypointMatches":previous.get("entrypoint")=="index.handler",
            "serviceAccountMatches":previous.get("serviceAccountId")==r["RUNTIME_ACCOUNT"],
            "originMatches":env.get("CABINET_ORIGIN")==r["ORIGIN"],
            "controlEnvironmentAbsent":not any(k in env for k in ("FLOWERA_ORDER_CONTROL_OWNER_PIN","FLOWERA_ORDER_CATALOG_URL")),
            "cutoffValid":cutoff_ok,"requiredRefsUnambiguous":all(keys.count(k)==1 for k in required),
            "databaseConnectionMatchesActive":bool(env.get("YDB_CONNECTION_STRING")) and env.get("YDB_CONNECTION_STRING")==active.get("environment",{}).get("YDB_CONNECTION_STRING"),
            "changedSettingGroups":[key for key in SETTINGS_KEYS if r["settings"](previous).get(key)!=r["settings"](active).get(key)],
            "matchesPriorContract":a["metadata_ok"](previous,r,a["PREVIOUS"],a["PREVIOUS_DESCRIPTION"],now)}

def gateway_report(spec,fid):
    paths=spec.get("paths") if isinstance(spec,dict) else None
    if not isinstance(paths,dict) or not all(isinstance(p,str) and isinstance(v,dict) for p,v in paths.items()):
        raise ValueError("spec missing")
    known=a["ROUTES"]
    extra=set(paths)-set(known)
    missing=set(known)-set(paths)
    counts={"missingIntegration":0,"functionMismatch":0,"tagMismatch":0,"payloadMismatch":0,"unknownOperationKeys":0}
    differences={}
    for path in sorted(known):
        ops=paths.get(path,{})
        actual=set(ops)&METHODS
        if actual!=known[path]:
            differences[path]={"missing":sorted(known[path]-actual),"extra":sorted(actual-known[path])}
        counts["unknownOperationKeys"]+=len(set(ops)-METHODS)
        for method in actual:
            op=ops[method]
            integration=op.get("x-yc-apigateway-integration") if isinstance(op,dict) else None
            if not isinstance(integration,dict):
                counts["missingIntegration"]+=1;continue
            counts["functionMismatch"]+=integration.get("function_id")!=fid
            counts["tagMismatch"]+=(integration.get("tag") or "$latest")!="$latest"
            counts["payloadMismatch"]+=str(integration.get("payload_format_version"))!="2.0"
    return {"knownRoutesMissing":len(missing),"extraRouteCount":len(extra),
            "explicitApiOrdersRoute":any(p.rstrip("/") == "/api/orders" for p in paths),
            "apiOrdersPrefixRoute":any(p.startswith("/api/orders/") for p in paths),
            "dynamicRouteCount":sum("{" in p or "}" in p or "*" in p for p in paths),
            "rootRoutePresent":"/" in paths,
            "knownMethodDifferences":differences,**counts,
            "matchesPriorExactRouteContract":a["gateway_check"](spec,fid)}

def cloud(r,gateway_url,now):
    token=r["oidc"](); request=r["request"];base=r["FUNCTION"]
    def latest():
        return request(base+"/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}),token)
    def spec():return json.loads(request(gateway_url+":spec?format=JSON",token)["openapiSpec"])
    active=latest()
    if not a["metadata_ok"](active,r,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],now):raise ValueError("active identity changed")
    old=request(base+"/versions/"+a["PREVIOUS"],token)
    first=spec()
    previous=previous_report(old,active,r,now)
    gateway=gateway_report(first,r["FID"])
    after=latest();again=spec()
    stable=a["metadata_ok"](after,r,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],now) and r["settings"](active)==r["settings"](after) and first==again
    if not stable:raise ValueError("cloud changed")
    return previous,gateway

def main():
    if json.loads(Path("deploy/hub-release-difference-audit.json").read_text())!=MANIFEST:
        print("Unexpected audit manifest.");return 1
    r=runpy.run_path("scripts/release-orders-oidc.py");success=True
    try:
        expected=Path("index.html").read_bytes()
        historical=history()
        root=get_page(r["opener"],"")
        alias=get_page(r["opener"],"index.html")
        report={"root":page_report(root,expected,historical),"explicitIndex":page_report(alias,expected,historical),
                "rootAndIndexMatch":root==alias,"stable":root==get_page(r["opener"],"") and alias==get_page(r["opener"],"index.html"),
                "historyRevisionsCompared":len(historical)}
        print("PAGES_DIFFERENCE "+json.dumps(report,sort_keys=True),flush=True)
        if not report["stable"]:success=False
    except urllib.error.HTTPError as error:
        print("Pages diagnosis blocked: HTTP "+str(error.code)+".",flush=True);success=False
    except Exception:
        print("Pages diagnosis inconclusive.",flush=True);success=False
    try:
        from release_founder_gateway import GATEWAY_URL
        previous,gateway=cloud(r,GATEWAY_URL,dt.datetime.now(dt.timezone.utc))
        print("PREVIOUS_DIFFERENCE "+json.dumps(previous,sort_keys=True),flush=True)
        print("GATEWAY_DIFFERENCE "+json.dumps(gateway,sort_keys=True),flush=True)
    except urllib.error.HTTPError as error:
        print("Cloud diagnosis blocked: HTTP "+str(error.code)+".",flush=True);success=False
    except (Exception,SystemExit):
        print("Cloud diagnosis inconclusive.",flush=True);success=False
    print("Diagnostic completion only, not a release gate. No raw metadata, route names outside the reviewed set, handler invocation, writes, deploy or rollback.")
    return 0 if success else 1

if __name__=="__main__":
    raise SystemExit(main())
