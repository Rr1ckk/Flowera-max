"""One-shot read-only aggregate on the pinned last known successful HUB version."""
import datetime as dt
import json
import os
import re
import runpy
import subprocess
import urllib.error
import urllib.parse
from pathlib import Path

VERSION = "d4etiqdbqomspldfkv4t"
DESCRIPTION = "Flowera orders 50584842470 catalog active HUB design"
MANIFEST = {"purpose": "catalog-notice-aggregate-readonly", "reviewedRun": 50584842470,
            "expectedVersion": VERSION, "requestDate": "2026-12-24"}
FIELDS = {"pending", "due", "notDueOrUnknown", "acknowledged", "controlAckRows"}


def connection_for(active, r, now):
    if (not isinstance(active, dict) or active.get("id") != VERSION or active.get("description") != DESCRIPTION
        or active.get("functionId") != r["FID"] or active.get("status") != "ACTIVE"
        or active.get("runtime") != "nodejs22" or active.get("entrypoint") != "index.handler"
        or active.get("serviceAccountId") != r["RUNTIME_ACCOUNT"]):
        raise ValueError("version identity or settings differ")
    env = active.get("environment")
    if not isinstance(env, dict) or env.get("CABINET_ORIGIN") != r["ORIGIN"] or any(
        key in env for key in ("FLOWERA_ORDER_CONTROL_OWNER_PIN", "FLOWERA_ORDER_CATALOG_URL")):
        raise ValueError("unexpected control environment")
    cutoff = dt.datetime.fromisoformat(env.get("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE", "").replace("Z","+00:00"))
    if cutoff.tzinfo is None or cutoff > now:
        raise ValueError("activation cutoff invalid")
    refs = active.get("secrets")
    if not isinstance(refs, list) or not all(isinstance(item, dict) for item in refs):
        raise ValueError("invalid refs")
    keys = [item.get("environmentVariable") for item in refs]
    if any(keys.count(key) != 1 for key in ("FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS")):
        raise ValueError("required references differ")
    connection = env.get("YDB_CONNECTION_STRING", "")
    endpoint = urllib.parse.urlsplit(connection)
    path = urllib.parse.parse_qs(endpoint.query).get("database", [])
    if (endpoint.scheme != "grpcs" or not endpoint.hostname or not endpoint.hostname.endswith(".yandexcloud.net")
        or endpoint.username or endpoint.password or endpoint.fragment or len(path) != 1
        or not re.fullmatch(r"/ru-central1/[a-z0-9]{20}/[a-z0-9]{20}", path[0])):
        raise ValueError("unexpected cabinet YDB endpoint")
    return connection, path[0].rsplit("/", 1)[-1]


def validate_counts(value):
    if (not isinstance(value, dict) or set(value) != FIELDS
        or any(type(n) is not int or not 0 <= n <= 2**53-1 for n in value.values())
        or value["due"] + value["notDueOrUnknown"] != value["pending"]):
        raise ValueError("invalid aggregate")
    return value


def main():
    stage = "manifest"
    try:
        if json.loads(Path("deploy/catalog-notice-queue-audit.json").read_text()) != MANIFEST:
            raise ValueError("unexpected manifest")
        stage = "authentication"
        r = runpy.run_path("scripts/release-orders-oidc.py")
        token = r["oidc"]()
        request = r["request"]
        def latest():
            return request(r["FUNCTION"] + "/versions:byTag?" + urllib.parse.urlencode(
                {"functionId": r["FID"], "tag": "$latest"}), token)
        stage = "release-metadata"
        active = latest()
        connection, database_id = connection_for(active, r, dt.datetime.now(dt.timezone.utc))
        # Verify the currently configured DB using metadata only.
        stage = "database-metadata"
        database = request("https://ydb.api.cloud.yandex.net/ydb/v1/databases/" + database_id, token)
        if (database.get("id") != database_id or database.get("name", "").rsplit("/",1)[-1] != "flowera-db"
            or database.get("status") != "RUNNING"):
            raise ValueError("unexpected database")
        if latest().get("id") != VERSION:
            raise ValueError("concurrent release")
        stage = "aggregate-query"
        child = {key: os.environ[key] for key in ("PATH","HOME","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE") if key in os.environ}
        child.update({"NODE_PATH": os.environ["RUNNER_TEMP"] + "/flowera-ydb/node_modules",
                      "YDB_CONNECTION_STRING": connection, "YDB_IAM_TOKEN": token})
        result = subprocess.run(["node", "scripts/audit-catalog-notice-queue.mjs"],
                                env=child, timeout=60, capture_output=True, text=True)
        if result.returncode or len(result.stdout) > 1024:
            raise ValueError("aggregate unavailable")
        counts = validate_counts(json.loads(result.stdout))
        stage = "release-recheck"
        after = latest()
        connection_for(after, r, dt.datetime.now(dt.timezone.utc))
        if r["settings"](after) != r["settings"](active):
            raise ValueError("concurrent release settings")
        print("Verified pinned HUB metadata; aggregate query completed.")
        print(json.dumps(counts, sort_keys=True))
        print("Counts cover persisted queue rows only, not unqueued catalog events or actual owner receipt.")
        print("No data mutation, handler invocation, IAM change, real send or release.")
        return 0
    except urllib.error.HTTPError as error:
        print("Catalog notice audit blocked at " + stage + ": HTTP " + str(error.code) + ".")
    except Exception:
        print("Catalog notice audit inconclusive at " + stage + ".")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
