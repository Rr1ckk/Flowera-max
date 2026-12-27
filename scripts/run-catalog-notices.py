"""Separate scheduled private invocation; metadata-only mode never invokes the handler."""
import argparse
import datetime as dt
import re
import runpy
import urllib.error
import urllib.parse

# Exact reviewed design release: successful run 50584842470 (20 Dec 2026).
# Do not match arbitrary suffixes, rollback descriptions or unidentified versions.
HUB_RELEASE_ID = "d4etiqdbqomspldfkv4t"
HUB_RELEASE_DESCRIPTION = "Flowera orders 50584842470 catalog active HUB design"
LEGACY_DESCRIPTION = re.compile(r"Flowera orders \d+ catalog active")
REQUIRED_REFS = {"FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS"}


def rejection(active, release, now):
    if not isinstance(active, dict):
        return "invalid-metadata"
    if active.get("functionId") != release["FID"] or active.get("status") != "ACTIVE":
        return "function-identity-or-status"
    description = active.get("description")
    version = active.get("id")
    if not isinstance(version, str) or not re.fullmatch(r"[a-z0-9]{20}", version) or not isinstance(description, str):
        return "release-identity"
    if version == HUB_RELEASE_ID:
        if description != HUB_RELEASE_DESCRIPTION:
            return "release-description"
    elif not LEGACY_DESCRIPTION.fullmatch(description):
        return "release-description"
    if (active.get("runtime") != "nodejs22" or active.get("entrypoint") != "index.handler"
            or active.get("serviceAccountId") != release["RUNTIME_ACCOUNT"]):
        return "runtime-settings"
    env = active.get("environment")
    if not isinstance(env, dict) or env.get("CABINET_ORIGIN") != release["ORIGIN"]:
        return "environment-settings"
    if any(k in env for k in ("FLOWERA_ORDER_CATALOG_URL", "FLOWERA_ORDER_CONTROL_OWNER_PIN")):
        return "control-deployment"
    cutoff = env.get("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE")
    try:
        activated = dt.datetime.fromisoformat(cutoff.replace("Z", "+00:00"))
        if activated.tzinfo is None or activated > now:
            return "invalid-activation-cutoff"
    except (AttributeError, TypeError, ValueError):
        return "invalid-activation-cutoff"
    refs = active.get("secrets")
    if not isinstance(refs, list) or not all(isinstance(item, dict) for item in refs):
        return "invalid-secret-references"
    keys = [item.get("environmentVariable") for item in refs]
    if any(keys.count(key) != 1 for key in REQUIRED_REFS):
        return "missing-or-ambiguous-secret-references"
    return None


def main(*, metadata_only=False, release=None, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    release = release if release is not None else runpy.run_path("scripts/release-orders-oidc.py")
    try:
        token = release["oidc"]()
        fid, request = release["FID"], release["request"]
        active = request(release["FUNCTION"] + "/versions:byTag?" + urllib.parse.urlencode(
            {"functionId": fid, "tag": "$latest"}), token)
        reason = rejection(active, release, now)
        if reason is not None:
            print("Catalog notices skipped: no activated catalog release. Reason: " + reason + ".")
            return 1 if metadata_only else 0
        if metadata_only:
            print("Catalog notice metadata guard passed. No handler invoked; delivery unverified.")
            return 0
        result = request("https://functions.yandexcloud.net/" + fid + "?integration=raw", token,
                         {"action": "flowera-catalog-notices-run"})
    except urllib.error.HTTPError as error:
        print("Private catalog metadata or invocation HTTP " + str(error.code) + ".")
        return 1
    except Exception:
        print("Private catalog metadata or invocation unavailable.")
        return 1
    if not isinstance(result, dict) or result.get("statusCode") != 200 or result.get("body") != "Catalog notice run acknowledged.":
        print("Catalog notification run not acknowledged; inspect active release and queue.")
        return 1
    print("Catalog notification run acknowledged; no recipient data logged.")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata-only", action="store_true", help="Never invoke the private notification handler")
    args = parser.parse_args()
    raise SystemExit(main(metadata_only=args.metadata_only))
