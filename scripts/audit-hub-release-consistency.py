"""One-shot read-only Pages / HUB / Gateway / rollback metadata consistency audit."""
import datetime as dt
import json
import re
import runpy
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ACTIVE = "d4etiqdbqomspldfkv4t"
ACTIVE_DESCRIPTION = "Flowera orders 50584842470 catalog active HUB design"
PREVIOUS = "d4eo5komp75bref14v2m"
PREVIOUS_DESCRIPTION = "Flowera orders 49750595247 catalog active"
MANIFEST = {"purpose":"hub-release-consistency-readonly","activeRun":50584842470,
            "activeVersion":ACTIVE,"previousVersion":PREVIOUS,"requestDate":"2026-12-24"}
PAGES = "https://rr1ckk.github.io/Flowera-max/"
FILES = ("index.html","manager.html","data/flowera-catalog-draft.json")
ROUTES = {"/cabinet":{"get"}, "/cabinet/login":{"post"}, "/cabinet/logout":{"post"},
          "/cabinet/orders":{"get","post"}, "/cabinet/finance":{"get","post"},
          "/cabinet/staff":{"get","post"}, "/cabinet/founder-setup":{"get","post"}}
LIMIT = 8*1024*1024

def metadata_ok(version, r, vid, desc, now):
    if (not isinstance(version,dict) or version.get("id") != vid or version.get("description") != desc
        or version.get("functionId") != r["FID"] or version.get("status") != "ACTIVE"
        or version.get("runtime") != "nodejs22" or version.get("entrypoint") != "index.handler"
        or version.get("serviceAccountId") != r["RUNTIME_ACCOUNT"]):
        return False
    env = version.get("environment")
    if (not isinstance(env,dict) or env.get("CABINET_ORIGIN") != r["ORIGIN"]
        or any(k in env for k in ("FLOWERA_ORDER_CONTROL_OWNER_PIN","FLOWERA_ORDER_CATALOG_URL"))):
        return False
    try:
        cutoff=dt.datetime.fromisoformat(env["FLOWERA_CATALOG_NOTICES_ENABLED_SINCE"].replace("Z","+00:00"))
        if cutoff.tzinfo is None or cutoff>now: return False
        url=urllib.parse.urlsplit(env["YDB_CONNECTION_STRING"])
        paths=urllib.parse.parse_qs(url.query).get("database",[])
        if (url.scheme!="grpcs" or not url.hostname or not url.hostname.endswith(".yandexcloud.net")
            or url.username or url.password or url.fragment or len(paths)!=1
            or not re.fullmatch(r"/ru-central1/[a-z0-9]{20}/[a-z0-9]{20}",paths[0])): return False
    except (ValueError,TypeError,KeyError,AttributeError): return False
    refs=version.get("secrets")
    if not isinstance(refs,list) or not all(isinstance(x,dict) for x in refs):return False
    keys=[x.get("environmentVariable") for x in refs]
    if any(keys.count(k)!=1 for k in ("FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS","FLOWERA_ORDER_FLORIST_IDS",
                                       "FLOWERA_ORDER_RATE_SECRET","YANDEX_ANALYTICS_TOKEN")):return False
    return True

def gateway_check(spec, fid):
    paths=spec.get("paths") if isinstance(spec,dict) else None
    if not isinstance(paths,dict): return False
    if set(paths)!=set(ROUTES): return False
    for path, methods in ROUTES.items():
        operations=paths[path]
        if not isinstance(operations,dict) or set(operations)!=methods:return False
        for method in methods:
            operation=operations[method]
            integration=operation.get("x-yc-apigateway-integration") if isinstance(operation,dict) else None
            if (not isinstance(integration,dict) or integration.get("function_id")!=fid
                or str(integration.get("payload_format_version"))!="2.0"
                or (integration.get("tag") or "$latest")!="$latest"):
                return False
    return True

def read_public(opener, path):
    if path not in FILES:raise ValueError("unexpected path")
    url=PAGES+path
    req=urllib.request.Request(url,method="GET",headers={"Cache-Control":"no-cache","Accept-Encoding":"identity"})
    with opener.open(req,timeout=15) as result:
        if result.status!=200 or result.geturl()!=url:raise ValueError("unexpected response")
        raw=result.read(LIMIT+1)
        if len(raw)>LIMIT:raise ValueError("response too large")
        return raw

def snapshot_check(blobs, expected, generated_home):
    storefront=blobs["index.html"]
    editor=blobs["manager.html"]
    catalog=json.loads(blobs["data/flowera-catalog-draft.json"])
    if not isinstance(catalog,dict) or not isinstance(catalog.get("products"),list):
        raise ValueError("invalid catalog")
    stamp=dt.datetime.fromisoformat(catalog["syncedAt"].replace("Z","+00:00"))
    if stamp.tzinfo is None:raise ValueError("invalid time")
    flags=re.findall(rb"\bconst\s+DIRECT_ORDER_ENABLED\s*=\s*(true|false)\s*;",storefront)
    return {"storefrontMatchesGenerated":storefront==generated_home,
            "editorMatchesCheckout":editor==expected["manager.html"],
            "catalogMatchesCheckout":blobs[FILES[2]]==expected[FILES[2]],
            "directOrderFlagDisabled":flags==[b"false"],
            "bothReferenceCatalog":(b"./data/flowera-catalog-draft.json" in storefront and
                                    b"./data/flowera-catalog-draft.json" in editor)}

def cloud_check(r, gateway_url, now):
    token=r["oidc"]()
    request=r["request"]
    base=r["FUNCTION"]
    def latest():
        return request(base+"/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}),token)
    def version(vid):
        return request(base+"/versions/"+vid,token)
    def spec():
        return json.loads(request(gateway_url+":spec?format=JSON",token)["openapiSpec"])
    def safe(label, fn):
        try:return fn()
        except urllib.error.HTTPError as error:
            print("Cloud metadata "+label+" blocked: HTTP "+str(error.code)+".",flush=True)
        except (Exception,SystemExit):
            print("Cloud metadata "+label+" inconclusive.",flush=True)
        return None
    active=safe("latest",latest)
    direct=safe("current-source",lambda:version(ACTIVE))
    previous=safe("previous-source",lambda:version(PREVIOUS))
    original=safe("gateway",spec)
    after=safe("latest-recheck",latest)
    again=safe("gateway-recheck",spec)
    valid=metadata_ok(active,r,ACTIVE,ACTIVE_DESCRIPTION,now)
    direct_ok=metadata_ok(direct,r,ACTIVE,ACTIVE_DESCRIPTION,now)
    previous_ok=metadata_ok(previous,r,PREVIOUS,PREVIOUS_DESCRIPTION,now)
    return {
        "activeHubMatches":valid,
        "currentRollbackSourceReadable":direct_ok and valid and r["settings"](direct)==r["settings"](active),
        "previousPreHubSourceReadable":previous_ok,
        "previousSettingsMatchActive":valid and previous_ok and r["settings"](previous)==r["settings"](active),
        "protectedGatewayExactRouteContract":gateway_check(original,r["FID"]),
        "cloudMetadataStable":valid and metadata_ok(after,r,ACTIVE,ACTIVE_DESCRIPTION,now)
              and r["settings"](active)==r["settings"](after) and isinstance(original,dict) and original==again,
    }

def main():
    if json.loads(Path("deploy/hub-release-consistency-audit.json").read_text())!=MANIFEST:
        print("Unexpected audit manifest.");return 1
    r=runpy.run_path("scripts/release-orders-oidc.py")
    try:
        expected={p:Path(p).read_bytes() for p in FILES}
        first={p:read_public(r["opener"],p) for p in FILES}
        reference=runpy.run_path(str(Path(__file__).with_name("storefront_release_reference.py")))["build_reference"](expected)
        pages=snapshot_check(first,expected,reference["home"])
        second={p:read_public(r["opener"],p) for p in FILES}
        pages["pagesStableDuringCheck"]=first==second
        print("PAGES_CONSISTENCY "+json.dumps(pages,sort_keys=True),flush=True)
    except urllib.error.HTTPError as error:
        print("Pages check blocked: HTTP "+str(error.code)+".",flush=True);pages={}
    except Exception:
        print("Pages check inconclusive.",flush=True);pages={}
    try:
        from release_founder_gateway import GATEWAY_URL
        cloud=cloud_check(r,GATEWAY_URL,dt.datetime.now(dt.timezone.utc))
        print("CLOUD_CONSISTENCY "+json.dumps(cloud,sort_keys=True),flush=True)
    except urllib.error.HTTPError as error:
        print("Cloud metadata check blocked: HTTP "+str(error.code)+".",flush=True);cloud={}
    except (Exception,SystemExit):
        print("Cloud metadata check inconclusive.",flush=True);cloud={}
    print("Source metadata only: no binary package retrieval, handler invocation, writes, IAM, rollout or rollback.")
    return 0 if pages and cloud and all(pages.values()) and all(cloud.values()) else 1

if __name__=="__main__":
    raise SystemExit(main())
