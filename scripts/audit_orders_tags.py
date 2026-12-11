"""Inventory cabinet version tags and read their live dependencies."""
import json
from pathlib import Path
import re
import subprocess
import time
from urllib.parse import urlencode

FUNCTION = "d4ebrvmkuoghtbka22dc"
FOLDER = "b1gjt1k44vium5o01gkh"
CABINET_GATEWAY = "d5d8n30de6866saefqi9"
TEST_VERSION = "d4e2egcp0meg5ljm6c14"
RECOVERY_VERSIONS = {"d4e7s3e25j3tutrjcq6b", "d4eohia42bknqet44ipl"}
ID = r"[a-z0-9]{20}"
TAG = r"[A-Za-z0-9_$-]{1,64}"
GATEWAY_API = "https://serverless-apigateway.api.cloud.yandex.net/apigateways/v1/apigateways"
TRIGGERS_API = "https://serverless-triggers.api.cloud.yandex.net/triggers/v1/triggers"


def pages(fetch, path, field, query):
    collected = []
    seen = set()
    while True:
        response = fetch(path + "?" + urlencode({"pageSize": 100, **query}))
        values = response.get(field)
        if not isinstance(values, list):
            raise ValueError("Unexpected inventory response.")
        collected.extend(values)
        page_token = response.get("nextPageToken")
        if not page_token:
            return collected
        if not isinstance(page_token, str) or page_token in seen or len(seen) >= 9:
            raise ValueError("Incomplete inventory pagination.")
        seen.add(page_token)
        query = {**query, "pageToken": page_token}


def references(value, tags):
    serialized = json.dumps(value, ensure_ascii=False)
    return {tag for tag in tags if tag in serialized}


def inventory(cloud, latest):
    versions = pages(cloud, "/versions", "versions", {"functionId": FUNCTION})
    tag_versions = {}
    for version in versions:
        version_id = version.get("id", "")
        tags = version.get("tags", [])
        if not re.fullmatch(ID, version_id) or not isinstance(tags, list):
            raise ValueError("Unexpected version metadata.")
        for tag in tags:
            if tag in tag_versions or not re.fullmatch(TAG, tag):
                raise ValueError("Unknown or duplicate tag format.")
            tag_versions[tag] = version_id
    if tag_versions.get("$latest") != latest:
        raise ValueError("Latest tag does not match the verified version.")
    return versions, tag_versions


def audit(token, latest, cloud, request):
    fetch = lambda url: request(url, token)
    versions, tag_versions = inventory(cloud, latest)
    tag_set = set(tag_versions)
    print(f"Cabinet versions: {len(versions)}; tags: {len(tag_set)}", flush=True)

    for tag, version_id in sorted(tag_versions.items()):
        print(f"Tag {tag}: version={version_id}; protected={version_id in RECOVERY_VERSIONS | {latest, TEST_VERSION} or tag == '$latest'}")
    cloud_refs = set()
    gateway_count, gateway_tags = gateway_dependencies(fetch, tag_set)
    cloud_refs.update(gateway_tags)

    triggers = pages(fetch, TRIGGERS_API, "triggers", {"folderId": FOLDER})
    for trigger in triggers:
        trigger_id = trigger.get("id", "")
        if not re.fullmatch(ID, trigger_id):
            raise ValueError("Trigger identity could not be verified.")
        configuration = fetch(f"{TRIGGERS_API}/{trigger_id}")
        used = references(configuration, tag_set)
        cloud_refs.update(used)
        cabinet_integration = FUNCTION in json.dumps(configuration)
        print(f"Trigger {trigger_id}: cabinet target={cabinet_integration}; literal tags={','.join(sorted(used)) or '-'}")
    print(f"Verified cloud inventory: {gateway_count} Gateway(s); {len(triggers)} trigger(s)")

    workflow_refs = set()
    for path in sorted(Path(".github/workflows").glob("*")):
        if path.suffix in {".yml", ".yaml"}:
            used = {tag for tag in tag_set if tag in path.read_text()}
            if used:
                workflow_refs.update(used)
                print(f"Workflow {path.name}: literal tags={','.join(sorted(used))}")
    for tag, version_id in sorted(tag_versions.items()):
        if tag != "$latest":
            protected = version_id in RECOVERY_VERSIONS | {latest, TEST_VERSION}
            print(f"Dependency summary {tag}: cloud={tag in cloud_refs}; workflow={tag in workflow_refs}; protected version={protected}")


def gateway_dependencies(fetch, tag_set):
    used_tags = set()
    gateways = pages(fetch, GATEWAY_API, "apiGateways", {"folderId": FOLDER})
    gateway_ids = {item.get("id", "") for item in gateways}
    if CABINET_GATEWAY not in gateway_ids or any(not re.fullmatch(ID, item) for item in gateway_ids):
        raise ValueError("Gateway inventory could not be verified.")
    for gateway_id in sorted(gateway_ids):
        spec = json.loads(fetch(f"{GATEWAY_API}/{gateway_id}:spec?format=JSON")["openapiSpec"])
        if not isinstance(spec.get("paths"), dict):
            raise ValueError("Gateway specification could not be verified.")
        used = references(spec, tag_set)
        used_tags.update(used)
        cabinet_integration = FUNCTION in json.dumps(spec)
        print(f"Gateway {gateway_id}: cabinet integration={cabinet_integration}; literal tags={','.join(sorted(used)) or '-'}")

    return len(gateways), used_tags


def remove_test_copy_tag(token, latest_id, cloud, request, latest):
    tag = "copy-48027935929-1"
    test_copy_id = "d4eplp1tsrv4cn62pqbe"
    if test_copy_id in RECOVERY_VERSIONS | {latest_id, TEST_VERSION}:
        raise ValueError("Test copy is protected.")
    versions, tags = inventory(cloud, latest_id)
    matches = [item for item in versions if item.get("id") == test_copy_id]
    if len(matches) != 1 or matches[0].get("functionId") != FUNCTION or matches[0].get("status") != "ACTIVE" or (
        matches[0].get("description") != "Flowera deployment smoke test: unchanged package"
    ):
        raise ValueError("Test-copy provenance could not be confirmed.")
    if tag not in tags:
        print("The reviewed test tag is already absent. No mutation.")
        return
    if tags[tag] != test_copy_id:
        raise ValueError("The reviewed test tag points to a different version.")
    _, gateway_tags = gateway_dependencies(lambda url: request(url, token), {tag})
    tracked = subprocess.run(
        ["git", "grep", "-q", "-F", tag, "--", ".github/workflows", "docs", "deploy",
         "scripts", ":(exclude)scripts/audit_orders_tags.py"], check=False)
    if tag in gateway_tags or tracked.returncode != 1:
        raise ValueError("A Gateway or repository dependency was found or could not be checked.")
    if latest().get("id") != latest_id:
        raise ValueError("Working version changed during dependency checks.")

    print("Gateway and repository dependencies checked. Trigger usage zero was separately confirmed in Cloud Shell.")
    operation = cloud("/versions/" + test_copy_id + ":removeTag", {"tag": tag})
    operation_id = operation.get("id", "")
    if not re.fullmatch(ID, operation_id):
        raise ValueError("Tag removal did not return a valid operation ID.")
    for _ in range(25):
        if operation.get("done"):
            break
        time.sleep(2)
        operation = request("https://operation.api.cloud.yandex.net/operations/" + operation_id, token)
    if not operation.get("done") or "error" in operation:
        raise ValueError("Tag removal did not finish successfully.")
    versions_after, tags_after = inventory(cloud, latest_id)
    if tags_after != {key: value for key, value in tags.items() if key != tag} or (
        {item["id"] for item in versions_after} != {item["id"] for item in versions}
    ) or latest().get("id") != latest_id:
        raise ValueError("Post-removal version inventory differs from the expected single tag removal.")
    print(f"Removed {tag} from {test_copy_id}; preserved every version and all other tags.")
