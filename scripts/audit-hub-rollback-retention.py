"""One-shot metadata-only rollback retention audit; never copies or tags a version."""
import datetime as dt
import json
import runpy
import urllib.error
import urllib.parse
from pathlib import Path

a=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-consistency.py")))
d=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-diff.py")))
MANIFEST={"purpose":"hub-rollback-retention-readonly","priorAuditRun":51619291903,
          "currentVersion":a["ACTIVE"],"previousVersion":a["PREVIOUS"],"requestDate":"2026-12-24"}
ROOT_TYPES={"dummy","http","cloud_functions","object_storage","serverless_containers",
            "cloud_datastreams","cloud_ymq","cloud_log","cloud_workflows","websocket","ydb"}
SAFE_METHODS={"get","head"}
METHODS=d["METHODS"]

def status(v):
    value=v.get("status")
    return value if isinstance(value,str) and value in d["STATUS"] else "UNKNOWN"

def tags(v):
    value=v.get("tags",[])
    if not isinstance(value,list) or not all(isinstance(s,str) and s for s in value) or len(set(value))!=len(value):
        raise ValueError("invalid version tags")
    return set(value)

def retention(active,current,previous,r,now):
    if not a["metadata_ok"](active,r,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],now):
        raise ValueError("latest identity not verified")
    if not a["metadata_ok"](current,r,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],now):
        raise ValueError("current source identity not verified")
    if r["settings"](active)!=r["settings"](current):
        raise ValueError("current source settings drift")
    # Older metadata may be OBSOLETE; retain exact identity and compare settings
    # without interpreting it as usable or restoring it.
    if (previous.get("id")!=a["PREVIOUS"] or previous.get("description")!=a["PREVIOUS_DESCRIPTION"]
        or previous.get("functionId")!=r["FID"]):
        raise ValueError("previous identity not verified")
    active_tags=tags(active);current_tags=tags(current);old_tags=tags(previous)
    if active_tags!=current_tags:raise ValueError("current tags changed")
    old_status=status(previous)
    previous_settings_match=r["settings"](current)==r["settings"](previous)
    return {"currentStatus":status(current),"currentHasLatestTag":"$latest" in current_tags,
            "currentHasOtherTag":bool(current_tags-{"$latest"}),
            "previousStatus":old_status,"previousTagCount":len(old_tags),
            "previousSettingsMatchCurrent":previous_settings_match,
            "previousDatabaseMatchesCurrent":bool(current.get("environment",{}).get("YDB_CONNECTION_STRING"))
                and current["environment"]["YDB_CONNECTION_STRING"]==previous.get("environment",{}).get("YDB_CONNECTION_STRING"),
            "previousEligibleUnderExistingActiveGuard":old_status=="ACTIVE" and previous_settings_match,
            "currentSourceMetadataVerified":True,
            "oldVersionAtRiskOfRemoval":old_status in {"OBSOLETE","DELETING"}}

def root_report(spec,fid,origin):
    summary=d["gateway_report"](spec,fid)
    routes=spec["paths"]
    root=routes.get("/")
    if not isinstance(root,dict):raise ValueError("root not available")
    methods=set(root)&METHODS
    integrations=[]
    for method in sorted(methods):
        op=root[method]
        integ=op.get("x-yc-apigateway-integration") if isinstance(op,dict) else None
        integ=integ if isinstance(integ,dict) else {}
        kind=integ.get("type")
        code=integ.get("http_code")
        headers=integ.get("http_headers")
        headers=headers if isinstance(headers,dict) else {}
        location=next((v for k,v in headers.items() if isinstance(k,str) and k.lower()=="location"),None)
        target_known=isinstance(location,str) and location in {"/cabinet",origin+"/cabinet",a["PAGES"]}
        integrations.append({"method":method,"type":kind if isinstance(kind,str) and kind in ROOT_TYPES else "UNKNOWN",
                             "dummyStatusCode":code if type(code) is int and 100<=code<=599 else None,
                             "hasLocationHeader":location is not None,"locationMatchesKnownDestination":target_known})
    without_root={**spec,"paths":{k:v for k,v in routes.items() if k!="/"}}
    return {"knownCabinetRoutesMatch":a["gateway_check"](without_root,fid),
            "rootOnlyReadMethods":bool(methods) and methods<=SAFE_METHODS and set(root)==methods,
            "rootAllStaticResponses":bool(integrations) and all(x["type"]=="dummy" for x in integrations),
            "rootIntegrations":integrations,"extraRouteCount":summary["extraRouteCount"],
            "explicitApiOrdersRoute":summary["explicitApiOrdersRoute"],
            "apiOrdersPrefixRoute":summary["apiOrdersPrefixRoute"],
            "dynamicRouteCount":summary["dynamicRouteCount"]}

def audit(r,gateway_url,now):
    token=r["oidc"](); request=r["request"];base=r["FUNCTION"]
    def latest():
        return request(base+"/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}),token)
    def version(vid):return request(base+"/versions/"+vid,token)
    def spec():return json.loads(request(gateway_url+":spec?format=JSON",token)["openapiSpec"])
    active=latest();current=version(a["ACTIVE"]);previous=version(a["PREVIOUS"]);first=spec()
    report=retention(active,current,previous,r,now)
    gateway=root_report(first,r["FID"],r["ORIGIN"])
    after=latest();old_after=version(a["PREVIOUS"]);again=spec()
    if (not a["metadata_ok"](after,r,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],now)
        or r["settings"](active)!=r["settings"](after) or tags(active)!=tags(after)
        or previous.get("id")!=old_after.get("id") or status(previous)!=status(old_after)
        or tags(previous)!=tags(old_after) or r["settings"](previous)!=r["settings"](old_after)
        or first!=again):
        raise ValueError("metadata changed")
    return report,gateway

def main():
    if json.loads(Path("deploy/hub-rollback-retention-audit.json").read_text())!=MANIFEST:
        print("Unexpected audit manifest.");return 1
    try:
        from release_founder_gateway import GATEWAY_URL
        r=runpy.run_path("scripts/release-orders-oidc.py")
        report,gateway=audit(r,GATEWAY_URL,dt.datetime.now(dt.timezone.utc))
        print("ROLLBACK_RETENTION "+json.dumps(report,sort_keys=True),flush=True)
        print("ROOT_ROUTE "+json.dumps(gateway,sort_keys=True),flush=True)
        print("Metadata only; no copy, tag, handler call, data query, Gateway change, release or rollback.")
        return 0
    except urllib.error.HTTPError as error:
        print("Rollback retention audit blocked: HTTP "+str(error.code)+".")
    except (Exception,SystemExit):
        print("Rollback retention audit inconclusive.")
    return 1

if __name__=="__main__":
    raise SystemExit(main())
