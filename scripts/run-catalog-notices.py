"""Separate scheduled private invocation; skips all unreviewed or disabled versions."""
import re
import runpy
import urllib.error
import urllib.parse
r=runpy.run_path("scripts/release-orders-oidc.py")
try:
    token=r["oidc"]()
    fid=r["FID"]
    request=r["request"]
    active=request(r["FUNCTION"]+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":"$latest"}),token)
    env=active.get("environment",{})
    refs={x.get("environmentVariable") for x in active.get("secrets",[])}
    if (active.get("functionId")!=fid or active.get("status")!="ACTIVE"
        or not re.fullmatch(r"Flowera orders \d+ catalog active",active.get("description",""))
        or not env.get("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE")
        or any(k in env for k in ("FLOWERA_ORDER_CATALOG_URL","FLOWERA_ORDER_CONTROL_OWNER_PIN"))
        or not {"FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS"}<=refs):
        print("Catalog notices skipped: no activated catalog release.")
        raise SystemExit(0)
    result=request("https://functions.yandexcloud.net/"+fid+"?integration=raw",token,{"action":"flowera-catalog-notices-run"})
except urllib.error.HTTPError as e:
    raise SystemExit("Private catalog invocation HTTP "+str(e.code)+".") from None
if result.get("statusCode")!=200 or result.get("body")!="Catalog notice run acknowledged.":
    raise SystemExit("Catalog notification run not acknowledged; inspect active release and queue.")
print("Catalog notification run acknowledged; no recipient data logged.")
