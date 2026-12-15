"""PR 82. Offline plan by default. Only the dedicated cleanup function can execute."""
import argparse
import hashlib
import tempfile
import zipfile
from urllib.request import Request, urlopen
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
from decimal import Decimal

STATE = Path("pr82-state.json")
FOLDER = "resource-manager folder"
SA = "iam service-account"
FUNCTION = "serverless function"
TRIGGER = "serverless trigger"
DB = "ydb database"
SECRET = "lockbox secret"
ID = re.compile("[a-z0-9]{20}")
GUARD_SHA = "d0896ace3bcb5757ebca63eb0648035dd5d8ac0d803fa1411443e86f7eff679e"
# RU + 76 marker hours + guard + calls + gets + ancillary allowance.
BASE = Decimal("3.54816") + Decimal("2.0824") + Decimal("0.011") + Decimal("1.969") + Decimal("0.038") + Decimal("0.30")


def save(s):
    tmp = STATE.with_suffix(".tmp")
    with tmp.open("x") as f:
        json.dump(s, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(STATE)


def yc(s, kind, op, *args):
    scope = ["--cloud-id", s["cloud"]]
    if kind not in (FOLDER, "resource-manager cloud", "organization-manager organization", "iam"):
        scope += ["--folder-id", s["ids"]["folder"]]
    result = subprocess.run(["yc", *kind.split(), *op.split(), *args, *scope,
                             "--format", "json", "--no-pager"],
                            check=True, stdout=subprocess.PIPE, timeout=300)
    return json.loads(result.stdout or b"null")


def resources(s):
    yield "folder", FOLDER, []
    yield "worker", SA, []
    yield "timer", SA, []
    yield "fn", FUNCTION, []
    yield "guard", FUNCTION, []
    yield "expiry", TRIGGER, []
    yield "marker", SECRET, ["--payload", '[{"key":"SANDBOX_MARKER","text_value":"synthetic-only"}]']
    yield "db", DB, ["--serverless", "--sls-provisioned-rcu", "0",
                     "--sls-enable-throttling-rcu", "--sls-throttling-rcu", "10",
                     "--sls-storage-size", "1GB"]


def check(s, key, kind, obj):
    scope = ("cloud_id", s["cloud"]) if kind == FOLDER else ("folder_id", s["ids"]["folder"])
    if (obj.get(scope[0]) != scope[1] or obj.get("id") != s["ids"][key]
            or obj.get("name") != s["run"] + "-" + key
            or obj.get("labels", {}).get("pr82") != s["run"]):
        raise RuntimeError("Identity mismatch: " + key)


def expiry(now):
    # Three fixed UTC slots in a single hour, including across day/year boundaries.
    start = int(now // 60 + 201) * 60
    minute = start // 60 % 60
    return start + (60 - minute) * 60 if minute > 49 else start


def schedule(start):
    t = time.gmtime(start)
    minutes = ",".join(str(t.tm_min + i) for i in (0, 5, 10))
    return f"{minutes} {t.tm_hour} {t.tm_mday} {t.tm_mon} ? {t.tm_year}"


def isolate(s):
    # Only the empty, non-executable preparation stage can pass here.
    ids = s["ids"]
    for key, kind in (("folder", FOLDER), ("worker", SA), ("timer", SA),
                      ("fn", FUNCTION), ("guard", FUNCTION)):
        check(s, key, kind, yc(s, kind, "get", "--id", ids[key]))
    if yc(s, FUNCTION, "version list", "--function-id", ids["fn"]) != []:
        raise RuntimeError("test code present")
    cloud = yc(s, "resource-manager cloud", "get", "--id", s["cloud"])
    owner = yc(s, "iam", "whoami")
    if owner.get("type") not in ("userAccount", "federatedUser"):
        raise RuntimeError("owner required")
    required = {(ids["folder"], "resource-manager.editor"), (ids["guard"], "functions.functionInvoker")}
    observed = set()
    for kind, target in (("organization-manager organization", cloud["organization_id"]),
                         ("resource-manager cloud", s["cloud"]), (FOLDER, ids["folder"]),
                         (FUNCTION, ids["fn"]), (FUNCTION, ids["guard"]),
                         (SA, ids["worker"]), (SA, ids["timer"])):
        rows = yc(s, kind, "list-access-bindings", "--id", target)
        if not isinstance(rows, list):
            raise RuntimeError("unknown IAM")
        for row in rows:
            subject = row["subject"]
            if subject["id"] == owner["id"] and subject["type"] == owner["type"]:
                continue
            if (subject == {"id": ids["timer"], "type": "serviceAccount"} and
                    (target, row["role_id"]) in required):
                observed.add((target, row["role_id"]))
                continue
            raise RuntimeError("unreviewed IAM principal")
    if observed != (required if s.get("grant_started") else set()):
        raise RuntimeError("guard bindings not confirmed")
    if yc(s, TRIGGER, "list") != []:
        raise RuntimeError("unexpected trigger")


def rest(method, url, body=None):
    token = subprocess.check_output(["yc", "iam", "create-token"], timeout=30).decode().strip()
    req = Request(url, method=method, headers={"Authorization": "Bearer " + token,
                  "Content-Type": "application/json"},
                  data=None if body is None else json.dumps(body).encode())
    with urlopen(req, timeout=20) as response:
        return json.load(response)


def arm(s):
    ids = s["ids"]
    source = Path(__file__).with_name("cleanup.py")
    code = source.read_bytes()
    if hashlib.sha256(code).hexdigest() != GUARD_SHA:
        raise RuntimeError("guard source changed")
    isolate(s)
    s["grant_started"] = True
    save(s)
    for kind, target, role in [(FOLDER, "folder", "resource-manager.editor"),
                               (FUNCTION, "guard", "functions.functionInvoker")]:
        yc(s, kind, "add-access-binding", "--id", ids[target], "--role", role,
           "--subject", "serviceAccount:" + ids["timer"])
    with tempfile.TemporaryDirectory() as tmp:
        package = Path(tmp) / "guard.zip"
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr("cleanup.py", code)
        version = yc(s, FUNCTION, "version create", "--function-id", ids["guard"],
                     "--runtime", "python312", "--entrypoint", "cleanup.handler",
                     "--memory", "128MB", "--execution-timeout", "15s", "--tags", "expiry",
                     "--service-account-id", ids["timer"], "--source-path", str(package),
                     "--environment", f"TARGET={ids['folder']},CLOUD={s['cloud']},RUN={s['run']},EXPIRES={s['expires']}")
    if (version["function_id"] != ids["guard"] or version["service_account_id"] != ids["timer"]
            or "expiry" not in version["tags"] or version["status"] != "ACTIVE"):
        raise RuntimeError("guard not ready")
    isolate(s)
    if time.time() + 7200 >= s["expires"]:
        raise TimeoutError("insufficient lifetime")
    timer = {"cronExpression": schedule(s["expires"]), "payload": s["run"],
             "invokeFunction": {"functionId": ids["guard"], "functionTag": "expiry",
                                "serviceAccountId": ids["timer"]}}
    url = "https://serverless-triggers.api.cloud.yandex.net/triggers/v1/triggers"
    body = {"folderId": ids["folder"], "name": s["run"] + "-expiry",
            "labels": {"pr82": s["run"]}, "rule": {"timer": timer}}
    op = rest("POST", url, body)
    for _ in range(30):
        if op.get("done"):
            break
        if not ID.fullmatch(op["id"]):
            raise RuntimeError("operation")
        time.sleep(2)
        op = rest("GET", "https://operation.api.cloud.yandex.net/operations/" + op["id"])
    trigger = op["response"]["id"]
    if not ID.fullmatch(trigger):
        raise RuntimeError("trigger")
    ids["expiry"] = trigger
    save(s)
    current = rest("GET", url + "/" + trigger)
    if (current["status"] != "ACTIVE" or current["id"] != trigger
            or any(current[k] != v for k, v in body.items())):
        raise RuntimeError("wrong schedule, retry or target")
    return {**current, "folder_id": current["folderId"]}


def create(s):
    for key, kind, args in resources(s):
        if time.time() > min(s["deadline"] - 1800, s["expires"] - 900):
            raise TimeoutError("cleanup reserve")
        s["pending"] = key
        save(s)
        labels = "pr82=" + s["run"]
        if kind == FOLDER:
            labels += ",expires=" + str(s["expires"])
        obj = arm(s) if kind == TRIGGER else yc(
            s, kind, "create", "--name", s["run"] + "-" + key, "--labels", labels, *args)
        if not ID.fullmatch(obj["id"]):
            raise ValueError(key)
        s["ids"][key] = obj["id"]
        s["pending"] = None
        save(s)
        check(s, key, kind, obj)
        if kind == FOLDER and obj["labels"]["expires"] != str(s["expires"]):
            raise RuntimeError("deadline label")
        if kind == DB:
            cfg = obj["serverless_database"]
            if (not cfg["enable_throttling_rcu_limit"] or int(cfg["throttling_rcu_limit"]) != 10
                    or int(cfg.get("provisioned_rcu_limit", 0)) != 0
                    or not 0 < int(cfg["storage_size_limit"]) <= 2**30):
                raise RuntimeError("unexpected YDB limits")


def destroy(s):
    if not re.fullmatch("pr82-[0-9a-f]{12}", s["run"]) or not ID.fullmatch(s["cloud"]):
        raise ValueError("state")
    ids = s["ids"]
    if (not set(ids).issubset({key for key, _, _ in resources(s)})
            or not all(ID.fullmatch(v) for v in ids.values())):
        raise ValueError("id")
    if "folder" in ids:
        check(s, "folder", FOLDER, yc(s, FOLDER, "get", "--id", ids["folder"]))
    failures = []
    items = list(resources(s))
    for key, kind, _ in reversed(items):
        if key not in ids or kind == FOLDER:
            continue
        if key in ("expiry", "guard", "timer") and (failures or s.get("pending") in ("marker", "db")):
            continue
        try:
            if key == "timer" and s.get("grant_started"):
                check(s, key, kind, yc(s, kind, "get", "--id", ids[key]))
                yc(s, FOLDER, "remove-access-binding", "--id", ids["folder"],
                   "--role", "resource-manager.editor", "--subject", "serviceAccount:" + ids[key])
                s["grant_started"] = False
                save(s)
            rows = yc(s, kind, "list")
            if not isinstance(rows, list):
                raise ValueError("inventory")
            obj = next((r for r in rows if r["id"] == ids[key]), None)
            if obj:
                check(s, key, kind, obj)
                yc(s, kind, "delete", "--id", ids[key])
            del ids[key]
            save(s)
        except Exception as exc:
            failures.append((key, str(exc)))
    if failures or s.get("pending") or set(ids) - {"folder"}:
        raise RuntimeError((failures, "inspect by run label", s["run"], s.get("pending")))
    if "folder" in ids:
        for kind in (DB, SECRET, TRIGGER, FUNCTION, SA):
            if yc(s, kind, "list") != []:
                raise RuntimeError("inspect remaining " + kind)
        if s.pop("delete_empty_folder", False):
            yc(s, FOLDER, "delete", "--id", ids["folder"], "--delete-after", "0s")
            print("Folder deletion requested. Verify independently:", ids["folder"])
        else:
            print("Empty scope retained for owner inventory:", ids["folder"])


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["plan", "prepare", "destroy"], nargs="?", default="plan")
    parser.add_argument("--cloud")
    parser.add_argument("--extra-rub", type=Decimal)
    parser.add_argument("--approved-run")
    parser.add_argument("--verified-empty-folder", action="store_true")
    parser.add_argument("--approve-folder-cleanup-iam", action="store_true")
    args = parser.parse_args()
    if args.action == "plan":
        print("Offline only. Run ID for approval:", "pr82-" + secrets.token_hex(6))
        print("Base RUB", BASE, "plus verified extras and 2 RUB reserve")
        for key, kind, _ in resources({"ids": {}}):
            print(key, kind)
        return
    if args.action == "destroy":
        s = json.loads(STATE.read_text())
        if args.approved_run != s["run"]:
            parser.error("run mismatch")
        s["delete_empty_folder"] = args.verified_empty_folder
        destroy(s)
        return
    if (not ID.fullmatch(args.cloud or "") or not re.fullmatch("pr82-[0-9a-f]{12}", args.approved_run or "")
            or not args.approve_folder_cleanup_iam or args.extra_rub is None or not args.extra_rub.is_finite()
            or args.extra_rub <= 0 or BASE + args.extra_rub + 2 >= 10):
        parser.error("approval, cloud, cleanup IAM and bounded cost required")
    s = dict(run=args.approved_run, cloud=args.cloud, ids={}, deadline=time.time()+14400, expires=expiry(time.time()))
    with STATE.open("x") as f:
        json.dump(s, f)
    try:
        create(s)
        print("No application timers. Cleaning up in 5 minutes or on interrupt.")
        time.sleep(300)
    finally:
        destroy(s)


if __name__ == "__main__":
    main()
