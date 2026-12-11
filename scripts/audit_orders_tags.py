"""Inventory cabinet version tags and read their live dependencies."""
import json
from pathlib import Path
import re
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


def audit(token, latest, cloud, request):
    fetch = lambda url: request(url, token)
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
    tag_set = set(tag_versions)
    print(f"Cabinet versions: {len(versions)}; tags: {len(tag_set)}", flush=True)

    for tag, version_id in sorted(tag_versions.items()):
        print(f"Tag {tag}: version={version_id}; protected={version_id in RECOVERY_VERSIONS | {latest, TEST_VERSION} or tag == '$latest'}")
    cloud_refs = set()
    gateways = pages(fetch, GATEWAY_API, "apiGateways", {"folderId": FOLDER})
    gateway_ids = {item.get("id", "") for item in gateways}
    if CABINET_GATEWAY not in gateway_ids or any(not re.fullmatch(ID, item) for item in gateway_ids):
        raise ValueError("Gateway inventory could not be verified.")
    for gateway_id in sorted(gateway_ids):
        spec = json.loads(fetch(f"{GATEWAY_API}/{gateway_id}:spec?format=JSON")["openapiSpec"])
        if not isinstance(spec.get("paths"), dict):
            raise ValueError("Gateway specification could not be verified.")
        used = references(spec, tag_set)
        cloud_refs.update(used)
        cabinet_integration = FUNCTION in json.dumps(spec)
        print(f"Gateway {gateway_id}: cabinet integration={cabinet_integration}; literal tags={','.join(sorted(used)) or '-'}")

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
    print(f"Verified cloud inventory: {len(gateways)} Gateway(s); {len(triggers)} trigger(s)")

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
