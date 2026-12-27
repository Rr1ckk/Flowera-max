"""Compare the closed cabinet release and catalog-notice candidate; no cloud writes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from release_orders_compat import reviewed_release

def read_archive(path):
    with zipfile.ZipFile(path) as archive:
        names = [n for n in archive.namelist() if not n.endswith("/")]
        if len(names) != len(set(names)):
            raise SystemExit("Duplicate archive entry.")
        return {name: archive.read(name) for name in names}

def build(output=None):
    old_commit = reviewed_release["commit"]
    root = Path.cwd()
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        baseline = folder / "baseline.zip"
        subprocess.run([sys.executable, "scripts/rebuild-orders-baseline.py", str(baseline)], check=True)
        historical = folder / "historical"
        subprocess.run(["git", "archive", "--format=tar", old_commit, "scripts", "deploy"], stdout=(folder / "old.tar").open("wb"), check=True)
        historical.mkdir()
        subprocess.run(["tar", "-xf", str(folder / "old.tar"), "-C", str(historical)], check=True)
        if (historical / "deploy/orders-baseline.json").read_bytes() != (root / "deploy/orders-baseline.json").read_bytes():
            raise SystemExit("Recorded baseline manifest changed.")
        previous = folder / "old.zip"
        proposed = folder / "new.zip"
        subprocess.run([sys.executable, str(historical / "scripts/build-orders-cloud-candidate.py"), str(baseline), str(previous)], check=True)
        subprocess.run([sys.executable, "scripts/build-orders-cloud-candidate.py", str(baseline), str(proposed)], check=True)
        old, new = read_archive(previous), read_archive(proposed)
        added = set(new) - set(old)
        changed = {n for n in set(old) & set(new) if old[n] != new[n]}
        if set(old) - set(new) or added != {"catalog-notices-runtime.mjs","catalog-notices-core.mjs","ydb-catalog-notices.mjs"} or changed != {"orders-entry.mjs"}:
            raise SystemExit("Unexpected candidate package difference.")
        # Confirm exact entry point insertion, not unrelated code changes.
        source = old["orders-entry.mjs"].decode()
        imp = 'import {createMaxSender, MaxDeliveryError} from "./max-order-inbox.mjs";'
        marker = '  const run = createOrderQuery(driver, sdk);'
        if source.count(imp) != 1 or source.count(marker) != 1:
            raise SystemExit("Historical entry point changed.")
        expected = source.replace(imp, imp + '\nimport {isCatalogNoticeAction, catalogNoticeAction} from "./catalog-notices-runtime.mjs";').replace(marker, marker + '\n  if (isCatalogNoticeAction(event)) {\n    const result = await catalogNoticeAction({event,env:process.env,run,makeSender:token=>createMaxSender({token})});\n    return reply(result.status,result.body);\n  }')
        if new["orders-entry.mjs"] != expected.encode():
            raise SystemExit("Unexpected entry point modifications.")
        if output is not None:
            Path(output).write_bytes(proposed.read_bytes())
        print("Package comparison passed: one existing module changed, three new modules, all other entries identical.")

def cloud_check():
    import runpy
    import urllib.error
    import urllib.parse
    import urllib.request
    release = runpy.run_path("scripts/release-orders-oidc.py")
    token = release["oidc"]()
    fid = release["FID"]
    request = release["request"]
    endpoint = release["FUNCTION"]
    def latest():
        return request(endpoint + "/versions:byTag?" + urllib.parse.urlencode({"functionId":fid,"tag":"$latest"}), token)
    current = latest()
    if not release["reviewed_launch_audit"](current, reviewed_release["version"], release["closed_gateway_mode"]()):
        raise SystemExit("Active release or protected gateway differs from reviewed baseline.")
    env = current.get("environment", {})
    refs = {x.get("environmentVariable") for x in current.get("secrets", [])}
    if (current.get("functionId") != fid or current.get("status") != "ACTIVE" or
        current.get("runtime") != "nodejs22" or current.get("entrypoint") != "index.handler" or
        current.get("serviceAccountId") != release["RUNTIME_ACCOUNT"] or env.get("CABINET_ORIGIN") != release["ORIGIN"] or
        env.get("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE") or
        not {"FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS"} <= refs):
        raise SystemExit("Unexpected active cabinet runtime or secret references.")
    try:
        with release["opener"].open("https://functions.yandexcloud.net/" + fid, timeout=10):
            raise SystemExit("Anonymous direct function invocation not denied.")
    except urllib.error.HTTPError as error:
        if error.code not in (401,403):
            raise SystemExit("Could not confirm anonymous invocation denial.") from None
    if latest().get("id") != current["id"] or not release["check_closed_gateway"]("protected"):
        raise SystemExit("Active version changed during checks.")
    print("Read-only cloud preflight passed for " + current["id"] + ". No deployment, database writes, or messages.")
    return release, token, current

if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--cloud",action="store_true")
    args=p.parse_args()
    build()
    if args.cloud:
        cloud_check()
