"""Offline-only catalog editor gateway overlay. No API credentials, SDK, or network."""
from copy import deepcopy
import argparse
import hashlib
import hmac
import json
from pathlib import Path
import re

ROUTES = {"/cabinet/catalog": ("get",),
          "/cabinet/api/catalog-draft": ("get", "post")}
TEMPLATES = (("/cabinet", "get"), ("/cabinet/login", "post"),
             ("/cabinet/orders", "get"), ("/cabinet/orders", "post"),
             ("/cabinet/staff", "get"), ("/cabinet/finance", "get"))
INTEGRATION = "x-yc-apigateway-integration"

def require(condition, message):
    if not condition:
        raise ValueError(message)

def prepare(original, function_id):
    require(isinstance(original, dict) and isinstance(original.get("paths"), dict),
            "Expected reviewed OpenAPI specification.")
    require(isinstance(function_id, str) and re.fullmatch(r"[a-z0-9]{20}", function_id),
            "Expected exact approved cabinet function ID.")
    paths = original["paths"]
    require(not any(not isinstance(p, str) or p.startswith("/api/") or p == "/api"
                    or "{" in p or "*" in p for p in paths),
            "Public order routes or wildcard routing detected; closed baseline not confirmed.")
    require(not set(ROUTES) & paths.keys(), "Editor paths already exist; do not overwrite.")
    # Reject global CORS configuration: the editor accepts same-origin requests only.
    global_options = original.get("x-yc-apigateway", {})
    require(isinstance(global_options, dict) and
            not any("cors" in k.lower() for k in (*original.keys(),*global_options.keys()) if isinstance(k,str)),
            "Global CORS configuration needs separate review.")
    samples = []
    for path, method in TEMPLATES:
        operation = paths.get(path, {}).get(method, {})
        integration = operation.get(INTEGRATION, {}) if isinstance(operation,dict) else {}
        require(isinstance(integration,dict) and integration.get("type") == "cloud_functions"
                and integration.get("function_id") == function_id
                and str(integration.get("payload_format_version")) == "2.0"
                and (integration.get("tag") or "$latest") == "$latest"
                and isinstance(integration.get("service_account_id"),str)
                and re.fullmatch(r"[a-z0-9]{20}", integration["service_account_id"]),
                "Existing cabinet integration differs; review before adding editor.")
        # No request transformation, injected headers or alternate transport.
        require(set(integration) <= {"type","function_id","tag","service_account_id","payload_format_version"},
                "Unexpected integration settings; review manually.")
        samples.append(integration)
    require(all(i == samples[0] for i in samples), "Existing cabinet integrations differ.")
    result = deepcopy(original)
    for path, methods in ROUTES.items():
        result["paths"][path] = {method: {
            INTEGRATION: deepcopy(samples[0]),
            "responses": {"default": {"description": "Private catalog editor response"}}
        } for method in methods}
    require({k:v for k,v in result["paths"].items() if k not in ROUTES} == paths
            and {k:v for k,v in result.items() if k != "paths"} ==
                {k:v for k,v in original.items() if k != "paths"}, "Unexpected specification change.")
    return result

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate specification field.")
        result[key] = value
    return result

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--baseline-sha256",required=True)
    parser.add_argument("--function-id",required=True)
    args = parser.parse_args()
    try:
        raw = args.baseline.read_bytes()
        require(bool(re.fullmatch(r"[a-f0-9]{64}", args.baseline_sha256)) and
                hmac.compare_digest(hashlib.sha256(raw).hexdigest(), args.baseline_sha256),
                "Reviewed gateway baseline SHA-256 differs.")
        spec = prepare(json.loads(raw,object_pairs_hook=unique_object),args.function_id)
        with args.output.open("x", encoding="utf-8") as file:
            json.dump(spec,file,ensure_ascii=False,indent=2)
            file.write("\n")
        print("Offline candidate created: only two private paths and three HTTP methods added.")
    except (ValueError,OSError) as exc:
        # CLI accepts only a verified file; no request payload or specification contents printed.
        raise SystemExit("Gateway candidate rejected: " + (str(exc) if isinstance(exc,ValueError) and not isinstance(exc,json.JSONDecodeError) else "invalid file or output unavailable.")) from None

if __name__ == "__main__":
    main()
