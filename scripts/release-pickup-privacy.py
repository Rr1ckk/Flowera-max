"""Manual closed privacy patch; no Gateway writes, DB migration or test orders."""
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
from release_founder_gateway import gateway_spec

BASELINE = "d4ekh4hc5637gh46126e"
DESCRIPTION = "Flowera orders 49143585748 catalog active"
APPROVAL = "FLOWERA PICKUP PRIVACY APPROVED"

def valid_baseline(current, r):
    env = current.get("environment", {})
    refs = {x.get("environmentVariable") for x in current.get("secrets", [])}
    try:
        cutoff = datetime.datetime.fromisoformat(env.get("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE", "").replace("Z","+00:00"))
        valid_cutoff = cutoff.tzinfo is not None and cutoff <= datetime.datetime.now(datetime.timezone.utc)
    except (TypeError, ValueError, AttributeError):
        valid_cutoff = False
    return (current.get("id") == BASELINE and current.get("description") == DESCRIPTION
        and current.get("functionId") == r["FID"] and current.get("status") == "ACTIVE"
        and current.get("runtime") == "nodejs22" and current.get("entrypoint") == "index.handler"
        and current.get("serviceAccountId") == r["RUNTIME_ACCOUNT"]
        and env.get("CABINET_ORIGIN") == r["ORIGIN"] and valid_cutoff
        and not any(k in env for k in ("FLOWERA_ORDER_CONTROL_OWNER_PIN", "FLOWERA_ORDER_CATALOG_URL"))
        and {"FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS","FLOWERA_ORDER_FLORIST_IDS","FLOWERA_ORDER_RATE_SECRET"} <= refs)

def main():
    mode = os.environ.get("MODE")
    if mode not in ("preflight", "release") or (mode == "release" and os.environ.get("APPROVAL") != APPROVAL):
        raise SystemExit("Invalid mode or missing explicit release approval.")
    with tempfile.TemporaryDirectory() as tmp:
        package = Path(tmp) / "candidate.zip"
        runpy.run_path("scripts/check-pickup-privacy-package.py")["build"](package)
        r = runpy.run_path("scripts/release-orders-oidc.py")
        token = r["oidc"]()
        request, fid, api = r["request"], r["FID"], r["FUNCTION"]
        def latest():
            return request(api + "/versions:byTag?" + urllib.parse.urlencode({"functionId":fid,"tag":"$latest"}),token)
        current = latest()
        if not valid_baseline(current,r) or not r["check_closed_gateway"]("protected"):
            raise SystemExit("Reviewed active baseline or protected Gateway differs.")
        settings = r["settings"](current)
        original = gateway_spec(token,request)
        def healthy(version, description):
            live = latest()
            if (live.get("id") != version or live.get("status") != "ACTIVE"
                    or live.get("description") != description or r["settings"](live) != settings
                    or gateway_spec(token,request) != original or not r["check_closed_gateway"]("protected")):
                return False
            try:
                with r["opener"].open("https://functions.yandexcloud.net/"+fid,timeout=10):
                    return False
            except urllib.error.HTTPError as e:
                if e.code not in (401,403):
                    return False
            result = request("https://functions.yandexcloud.net/"+fid+"?integration=raw",token,
                             {"action":"flowera-catalog-notices-check"})
            return (result.get("statusCode")==200 and result.get("body")=="Catalog notice read-only check passed."
                    and latest().get("id")==version and gateway_spec(token,request)==original)
        if not healthy(BASELINE,DESCRIPTION):
            raise SystemExit("Current cabinet read-only health check failed.")
        print("Closed baseline and active catalog handler verified. Activation cutoff and runtime configuration retained.",flush=True)
        if mode == "preflight":
            print("Preflight only: no release, Gateway changes, order writes or MAX sends.")
            return
        runid = os.environ.get("GITHUB_RUN_ID","")
        if not re.fullmatch(r"\d+",runid):
            raise SystemExit("Missing workflow run ID.")
        # Keep the catalog-active description contract used by its scheduled worker.
        description = "Flowera orders "+runid+" catalog active"
        def create(content, desc):
            op = request(api+"/versions",token,{**settings,**content,"functionId":fid,"description":desc})
            if not re.fullmatch(r["ID"],op.get("id","")):
                raise SystemExit("Version operation not confirmed; inspect before retry.")
            opid = op["id"]
            for _ in range(45):
                if op.get("done"):
                    v = op.get("response",{}).get("id","")
                    if "error" in op or not re.fullmatch(r["ID"],v):
                        raise SystemExit("Version operation failed; inspect before retry.")
                    return v
                time.sleep(2)
                op = request(r["OPERATIONS"]+"/"+opid,token)
            raise SystemExit("Version operation timed out; inspect before retry.")
        if latest().get("id")!=BASELINE or gateway_spec(token,request)!=original:
            raise SystemExit("Concurrent release detected.")
        new = create({"content":base64.b64encode(package.read_bytes()).decode()},description)
        print("Candidate version created:",new,flush=True)
        try:
            if not healthy(new,description):
                raise SystemExit("Candidate health not confirmed.")
            print("Closed privacy patch verified:",new,flush=True)
            print("No Gateway update, database migration, test order or MAX send requested.")
        except (Exception,SystemExit):
            if latest().get("id")==new:
                restore = create({"versionId":BASELINE},description)
                if not healthy(restore,description):
                    raise SystemExit("Rollback health not confirmed; inspect immediately.")
                print("Prior package restored with catalog active:",restore,flush=True)
            raise SystemExit("Release not confirmed; inspect before repeating.") from None

if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as e:
        raise SystemExit("Cloud request HTTP "+str(e.code)+". Inspect state before retrying.") from None
