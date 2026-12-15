"""PR 82. Owner-only scaffold, no IAM grants, versions of code or activation."""
import argparse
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
# Four hours, 10 RU/s, one marker. No executable function version.
BASE = Decimal("3.54816") + Decimal("0.1096")


def save(s):
    tmp = STATE.with_suffix(".tmp")
    with tmp.open("x") as f:
        json.dump(s, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(STATE)


def yc(s, kind, op, *args):
    scope = ["--cloud-id", s["cloud"]]
    if kind != FOLDER:
        scope += ["--folder-id", s["ids"]["folder"]]
    result = subprocess.run(["yc", *kind.split(), *op.split(), *args, *scope,
                             "--format", "json", "--no-pager"],
                            check=True, stdout=subprocess.PIPE, timeout=300)
    return json.loads(result.stdout or b"null")


def resources(s):
    ids = s["ids"]
    yield "folder", FOLDER, []
    yield "worker", SA, []
    yield "timer", SA, []
    yield "fn", FUNCTION, []
    for job, cron in [("max", "0/5 * * * ?"), ("catalog", "2,17,32,47 * * * ?")]:
        yield job, TRIGGER, ["--cron-expression", cron, "--payload", job,
                            "--invoke-function-id", ids.get("fn", ""),
                            "--invoke-function-tag", "pr82-off",
                            "--invoke-function-service-account-id", ids.get("timer", "")]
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


def create(s):
    for key, kind, args in resources(s):
        if time.time() > s["deadline"] - 1800:
            raise TimeoutError("cleanup reserve")
        s["pending"] = key
        save(s)
        obj = yc(s, kind, "create timer" if kind == TRIGGER else "create",
                 "--name", s["run"] + "-" + key, "--labels", "pr82=" + s["run"], *args)
        if not ID.fullmatch(obj["id"]):
            raise ValueError(key)
        s["ids"][key] = obj["id"]
        s["pending"] = None
        save(s)
        check(s, key, kind, obj)
        if kind == TRIGGER:
            yc(s, kind, "pause", "--id", obj["id"])
            if yc(s, kind, "get", "--id", obj["id"])["status"] != "PAUSED":
                raise RuntimeError("not paused")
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
    if not all(ID.fullmatch(v) for v in ids.values()):
        raise ValueError("id")
    if "folder" in ids:
        check(s, "folder", FOLDER, yc(s, FOLDER, "get", "--id", ids["folder"]))
    failures = []
    items = list(resources(s))
    for key, kind, _ in reversed(items):
        if key not in ids or kind == FOLDER:
            continue
        try:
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
    parser.add_argument("--watchdog-confirmed", action="store_true")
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
            or not args.watchdog_confirmed or args.extra_rub is None or not args.extra_rub.is_finite()
            or args.extra_rub <= 0 or BASE + args.extra_rub + 2 >= 10):
        parser.error("approval, cloud, external cleanup and bounded cost required")
    s = dict(run=args.approved_run, cloud=args.cloud, ids={}, deadline=time.time()+14400)
    with STATE.open("x") as f:
        json.dump(s, f)
    try:
        create(s)
        print("Inert scaffold. Cleaning up in 5 minutes or on interrupt.")
        time.sleep(300)
    finally:
        destroy(s)


if __name__ == "__main__":
    main()
