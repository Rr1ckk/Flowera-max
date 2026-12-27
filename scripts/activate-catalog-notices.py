"""Explicit activation of reviewed disabled release; fixed control to both owners."""
import base64
import datetime
import os
import re
import runpy
import tempfile
import time
import urllib.error
import urllib.parse
from pathlib import Path
from check_catalog_notice_support import build
from release_founder_gateway import gateway_spec

STAGED="d4ej0n57hu310ica6u4f"
STAGED_DESCRIPTION="Flowera orders 49142988373 catalog disabled"

def main():
    if os.environ.get("APPROVAL")!="FLOWERA CATALOG ACTIVATE APPROVED":
        raise SystemExit("Explicit activation approval required.")
    with tempfile.TemporaryDirectory() as temp:
        package=Path(temp)/"catalog.zip"
        build(package)
        r=runpy.run_path("scripts/release-orders-oidc.py")
        token=r["oidc"]()
        request=r["request"]
        fid=r["FID"]
        api=r["FUNCTION"]
        def latest():
            return request(api+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":"$latest"}),token)
        current=latest()
        settings=r["settings"](current)
        env=settings.get("environment",{})
        refs={x.get("environmentVariable") for x in settings.get("secrets",[])}
        if (current.get("id")!=STAGED or current.get("description")!=STAGED_DESCRIPTION
            or current.get("functionId")!=fid or current.get("status")!="ACTIVE"
            or settings.get("runtime")!="nodejs22" or settings.get("entrypoint")!="index.handler"
            or settings.get("serviceAccountId")!=r["RUNTIME_ACCOUNT"] or env.get("CABINET_ORIGIN")!=r["ORIGIN"]
            or any(k in env for k in ("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE","FLOWERA_ORDER_CATALOG_URL","FLOWERA_ORDER_CONTROL_OWNER_PIN"))
            or not {"FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS"}<=refs
            or not r["check_closed_gateway"]("protected")):
            raise SystemExit("Reviewed disabled stage changed. Stop for review.")
        original=gateway_spec(token,request)
        def invoke(action):
            return request("https://functions.yandexcloud.net/"+fid+"?integration=raw",token,{"action":action})
        def exact(action,status,body):
            result=invoke(action)
            return result.get("statusCode")==status and result.get("body")==body
        def anonymous_denied():
            try:
                with r["opener"].open("https://functions.yandexcloud.net/"+fid,timeout=10):
                    return False
            except urllib.error.HTTPError as e:
                return e.code in (401,403)
        if not (anonymous_denied() and exact("flowera-catalog-notices-check",200,"Catalog notice read-only check passed.") and exact("flowera-catalog-notices-run",409,"Catalog notifications disabled.")):
            raise SystemExit("Existing disabled handler not confirmed.")
        runid=os.environ["GITHUB_RUN_ID"]
        if not re.fullmatch(r"\d+",runid):
            raise SystemExit("Invalid run identifier.")
        activated=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00","Z")
        enabled={**settings,"environment":{**env,"FLOWERA_CATALOG_NOTICES_ENABLED_SINCE":activated}}
        description="Flowera orders "+runid+" catalog active"
        def create(config,content,desc):
            op=request(api+"/versions",token,{**config,**content,"functionId":fid,"description":desc})
            opid=op.get("id","")
            if not re.fullmatch(r["ID"],opid):
                raise SystemExit("Version operation not confirmed. Inspect cloud state.")
            for _ in range(45):
                if op.get("done"):
                    version=op.get("response",{}).get("id","")
                    if "error" in op or not re.fullmatch(r["ID"],version):
                        raise SystemExit("Version operation failed. Inspect cloud state.")
                    return version
                time.sleep(2)
                op=request(r["OPERATIONS"]+"/"+opid,token)
            raise SystemExit("Version operation timed out. Inspect cloud state.")
        if latest().get("id")!=STAGED or gateway_spec(token,request)!=original:
            raise SystemExit("Concurrent release detected.")
        new=create(enabled,{"content":base64.b64encode(package.read_bytes()).decode()},description)
        print("Activation candidate:",new,flush=True)
        try:
            if latest().get("id")!=new or r["settings"](latest())!=enabled or not anonymous_denied() or gateway_spec(token,request)!=original or not r["check_closed_gateway"]("protected"):
                raise SystemExit("Candidate identity or protected routes differ.")
            if not exact("flowera-catalog-notices-check",200,"Catalog notice read-only check passed."):
                raise SystemExit("Catalog check failed.")
            # Fixed test only. A repeat can resume after an expired lease. No
            # caller-defined recipients, no real orders, and no ordinary send
            # until both control rows are confirmed by the runtime.
            if not exact("flowera-catalog-notices-control",200,"Catalog control acknowledged by both owners."):
                raise SystemExit("Both owner acknowledgements not confirmed.")
            if latest().get("id")!=new or gateway_spec(token,request)!=original or not r["check_closed_gateway"]("protected"):
                raise SystemExit("Post-control verification failed.")
            print("Both owner MAX acknowledgements verified; catalog activation:",new,flush=True)
            print("Activation cutoff:",activated,flush=True)
        except (Exception,SystemExit):
            if latest().get("id")==new:
                restored=create(settings,{"versionId":STAGED},"Flowera orders "+runid+" catalog restore")
                if latest().get("id")!=restored or not r["check_closed_gateway"]("protected") or gateway_spec(token,request)!=original:
                    raise SystemExit("Rollback health not confirmed. Inspect immediately.")
                print("Disabled catalog stage restored:",restored,flush=True)
            raise SystemExit("Activation not confirmed. Inspect control and cloud state before repeating.") from None
if __name__=="__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        raise SystemExit("Cloud request failed with HTTP "+str(error.code)+". Inspect state before repeating.") from None
