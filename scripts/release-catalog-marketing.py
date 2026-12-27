"""One reviewed update of the existing closed cabinet. No Gateway writes, DB migration or test orders."""
import base64
import datetime
import json
import os
import re
import runpy
import secrets
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from release_founder_gateway import gateway_spec

BASELINE = "d4eeh1cam7u0ke8g6i6l"
DESCRIPTION = "Flowera orders 49372518107 catalog active"
CANDIDATE_COMMIT = "ee8b217915e38f368fc1933a1c14ba57bace054a"
SOURCE_FILES = ("scripts/build-catalog-marketing-cloud-candidate.py",
                "scripts/catalog-marketing-reader.mjs", "scripts/catalog-marketing-page.mjs")
ROOT = Path(__file__).resolve().parent.parent

def verified_source():
    expected = {"change":"catalog-marketing","approvedPr":97,"candidateCommit":CANDIDATE_COMMIT,
                "baselineVersion":BASELINE,"baselineRun":49372518107}
    if json.loads((ROOT / "deploy/catalog-marketing-release.json").read_text()) != expected:
        raise SystemExit("Unexpected release manifest.")
    for name in SOURCE_FILES:
        previous = subprocess.check_output(["git","show",CANDIDATE_COMMIT+":"+name], cwd=ROOT)
        if previous != (ROOT / name).read_bytes():
            raise SystemExit("Approved marketing candidate source changed.")

def valid_baseline(current, r):
    env = current.get("environment", {})
    refs = current.get("secrets", [])
    keys = [x.get("environmentVariable") for x in refs]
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
        and {"FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS","FLOWERA_ORDER_FLORIST_IDS","FLOWERA_ORDER_RATE_SECRET","YANDEX_ANALYTICS_TOKEN"} <= set(keys)
        and keys.count("YANDEX_ANALYTICS_TOKEN")==1)

def guest_marketing(r):
    for headers,state in [({},"missing"),({"Cookie":"__Host-flowera="+secrets.token_urlsafe(32)},"unrecognized")]:
        req=urllib.request.Request(r["ORIGIN"]+"/cabinet?view=marketing&days=1",headers=headers)
        try:
            with r["opener"].open(req,timeout=10) as res:
                page=res.read(262144)
                if (res.status!=200 or res.headers.get("X-Flowera-Session")!=state
                    or "Посещения каталога".encode() in page or "Статистика Яндекс Бизнеса".encode() in page
                    or b'action="/cabinet/logout"' in page):
                    return False
        except (OSError,urllib.error.HTTPError):
            return False
    return True

def main():
    verified_source()
    with tempfile.TemporaryDirectory() as tmp:
        package = Path(tmp) / "candidate.zip"
        runpy.run_path("scripts/build-catalog-marketing-cloud-candidate.py")["build"](package)
        r = runpy.run_path("scripts/release-orders-oidc.py")
        token = r["oidc"]()
        request, fid, api = r["request"], r["FID"], r["FUNCTION"]
        def latest():
            return request(api + "/versions:byTag?" + urllib.parse.urlencode({"functionId":fid,"tag":"$latest"}),token)
        current = latest()
        if not valid_baseline(current,r) or not r["check_closed_gateway"]("protected"):
            raise SystemExit("Reviewed active baseline, analytics reference or protected Gateway differs. No deployment.")
        settings = r["settings"](current)
        original = gateway_spec(token,request)
        saved = request(api+"/versions/"+BASELINE,token)
        if saved.get("id")!=BASELINE or saved.get("functionId")!=fid or saved.get("status")!="ACTIVE" or r["settings"](saved)!=settings:
            raise SystemExit("Rollback source not verified. No deployment.")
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
                    and guest_marketing(r) and latest().get("id")==version and gateway_spec(token,request)==original)
        if not healthy(BASELINE,DESCRIPTION):
            raise SystemExit("Current cabinet read-only health check failed. No deployment.")
        print("Closed baseline, existing analytics secret reference, and rollback source verified.",flush=True)
        runid = os.environ.get("GITHUB_RUN_ID","")
        if not re.fullmatch(r"\d+",runid):
            raise SystemExit("Missing workflow run ID.")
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
            print("Catalog marketing cabinet release verified:",new,flush=True)
            print("Existing settings and secrets retained; public order intake remains closed; anonymous marketing access denied.")
            print("Authenticated report and actual Metrica data still require owner verification.")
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
