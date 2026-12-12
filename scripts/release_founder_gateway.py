"""Add only the authenticated cabinet routes needed for the co-founder release."""
from copy import deepcopy
import json
import re
import time
import urllib.error
import urllib.request

GATEWAY = "d5d8n30de6866saefqi9"
FUNCTION = "d4ebrvmkuoghtbka22dc"
GATEWAY_URL = "https://serverless-apigateway.api.cloud.yandex.net/apigateways/v1/apigateways/" + GATEWAY
OPERATIONS = "https://operation.api.cloud.yandex.net/operations"
PRIVATE_PATHS = {
    "/cabinet/orders": 303, "/cabinet/finance": 401,
    "/cabinet/staff": 401, "/cabinet/founder-setup": 200,
}
ID = r"[a-z0-9]{20}"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def raw_event(path, method="GET"):
    return {"version": "2.0", "rawPath": path, "requestContext": {"http": {"method": method}}}


def gateway_spec(token, request):
    try:
        return json.loads(request(GATEWAY_URL + ":spec?format=JSON", token)["openapiSpec"])
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Gateway specification read failed: HTTP {error.code}.") from None


def build_spec(original):
    candidate = deepcopy(original)
    paths = candidate.get("paths", {})
    require(isinstance(paths, dict) and "/api/orders" not in paths and
            not any(path in paths for path in PRIVATE_PATHS), "Unexpected Gateway route baseline.")
    templates = {"get": paths.get("/cabinet", {}).get("get"), "post": paths.get("/cabinet/login", {}).get("post")}
    for method, template in templates.items():
        integration = template.get("x-yc-apigateway-integration", {}) if isinstance(template, dict) else {}
        require(integration.get("function_id") == FUNCTION and str(integration.get("payload_format_version")) == "2.0"
                and (integration.get("tag") or "$latest") == "$latest", f"Unexpected existing cabinet {method} integration.")
    for path in PRIVATE_PATHS:
        operations = {}
        for method, template in templates.items():
            operations[method] = {"x-yc-apigateway-integration": deepcopy(template["x-yc-apigateway-integration"]),
                                  "responses": {"default": {"description": "Cabinet response"}}}
        paths[path] = operations
    return candidate


def apply_spec(token, request, opener, spec):
    data = json.dumps({"updateMask": "openapiSpec", "openapiSpec": json.dumps(spec)}).encode()
    change = urllib.request.Request(GATEWAY_URL, data=data, method="PATCH", headers={
        "Authorization": "Bearer " + token, "Content-Type": "application/json"
    })
    try:
        with opener.open(change, timeout=25) as result:
            operation = json.load(result)
        operation_id = operation.get("id", "")
        require(re.fullmatch(ID, operation_id), "Gateway update operation was not confirmed.")
        for _ in range(45):
            if operation.get("done"):
                require("error" not in operation, "Gateway update operation failed.")
                return
            time.sleep(2)
            operation = request(OPERATIONS + "/" + operation_id, token)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Gateway update or operation retrieval failed: HTTP {error.code}.") from None
    raise SystemExit("Gateway update timed out; compare the active specification before retrying.")


def public_checks(origin, opener):
    for path, method, expected in (
        ("/cabinet", "GET", 200),
        *((path, "GET", status) for path,status in PRIVATE_PATHS.items()),
        ("/api/orders", "GET", 404), ("/api/orders", "OPTIONS", 404), ("/api/orders", "POST", 404),
        ("/cabinet/staff", "POST", 401), ("/cabinet/finance", "POST", 401),
    ):
        try:
            with opener.open(urllib.request.Request(origin + path, method=method), timeout=7) as result:
                status = result.status
        except urllib.error.HTTPError as error:
            status = error.code
        except OSError:
            return False
        if status != expected:
            return False
    return True


def release_cabinet(*, token, origin, recipient, current, original_settings, settings, content, create, latest, request, opener, routes_live=False, preserve_invitation=False):
    old = current["id"]
    original = gateway_spec(token, request)
    next_spec = original if routes_live else build_spec(original)
    if routes_live:
        require("/api/orders" not in original.get("paths", {}) and all(
            path in original.get("paths", {}) for path in PRIVATE_PATHS), "Existing protected Gateway routes did not match.")
    probe = raw_event("/cabinet/founder-setup")
    probe["headers"] = {"x-flowera-founder-probe": settings["environment"]["FLOWERA_FOUNDER_RECIPIENT_PIN"].split(":")[0]}
    candidate_id = None
    invitation_started = False
    endpoint = "https://functions.yandexcloud.net/" + FUNCTION + "?integration=raw"

    def invoke(event):
        try:
            return request(endpoint, token, event)
        except urllib.error.HTTPError as error:
            raise SystemExit(f"Private founder verification: HTTP {error.code}.") from None

    try:
        require(latest().get("id") == old, "Concurrent cabinet release detected.")
        candidate_id = create(settings, content)
        print("New protected cabinet version:", candidate_id, flush=True)
        for _ in range(15):
            marker = invoke(probe)
            ready = marker.get("statusCode") == 200 and marker.get("body") == "Protected founder package verified."
            ready = ready and all(invoke(raw_event(path)).get("statusCode") == status for path,status in PRIVATE_PATHS.items())
            denied = ready and all(invoke(raw_event(path, "POST")).get("statusCode") == 401
                                   for path in ("/cabinet/finance", "/cabinet/staff"))
            if denied:
                break
            time.sleep(4)
        else:
            raise SystemExit("Private route protection could not be verified.")
        require(latest().get("id") == candidate_id and gateway_spec(token, request) == original,
                "Concurrent cabinet or Gateway update detected.")
        if not routes_live:
            apply_spec(token, request, opener, next_spec)
        for _ in range(10):
            if public_checks(origin, opener):
                break
            time.sleep(4)
        else:
            raise SystemExit("Gateway did not confirm the protected cabinet routes and closed intake.")
        print("Cabinet routes verified; unauthorized financial and staff access denied.", flush=True)
        require(latest().get("id") == candidate_id, "Cabinet changed before founder invitation.")
        # Check real Gateway form headers and origin handling without credentials
        # or invitation values. An empty same-origin form is invalid, while an
        # external-origin request must still be forbidden.
        setup_url = origin + "/cabinet/founder-setup"
        with opener.open(setup_url, timeout=10) as response:
            require(response.headers.get("Referrer-Policy") == "same-origin",
                    "Founder form referrer policy did not match.")
        for source, expected_status in ((origin, 400), ("https://example.invalid", 403)):
            try:
                with opener.open(urllib.request.Request(setup_url, data=b"", method="POST",
                        headers={"Origin": source, "Content-Type": "application/x-www-form-urlencoded"}), timeout=10) as response:
                    status = response.status
            except urllib.error.HTTPError as error:
                status = error.code
            require(status == expected_status, "Founder form origin smoke check failed.")
        print("Founder form origin policy verified through Gateway.", flush=True)
        if preserve_invitation:
            print("Existing founder invitation preserved; no new account or invitation created.")
            print("Active cabinet version:", candidate_id, "rollback source:", old)
            return
        invitation_started = True
        invitation = invoke({"action": "flowera-provision-founder", "recipient": recipient})
        category = invitation.get("body", "")
        reason = category if isinstance(category, str) and re.fullmatch(r"FOUNDER_[A-Z0-9a-z_.]{1,75}", category) else "UNKNOWN"
        require(invitation.get("statusCode") == 200 and category == "Founder invitation accepted by MAX.",
                "Founder invitation did not confirm: application HTTP " + str(invitation.get("statusCode")) + " " + reason)
        print("Anna's one-time setup invitation was accepted by MAX. Awaiting her own password setup.")
        print("Active cabinet version:", candidate_id, "rollback source:", old)
    except (SystemExit, Exception):
        if candidate_id and not invitation_started and latest().get("id") == candidate_id:
            active_spec = gateway_spec(token, request)
            if not routes_live and active_spec == next_spec:
                apply_spec(token, request, opener, original)
                active_spec = gateway_spec(token, request)
            require(active_spec == original, "Gateway changed unexpectedly; automatic rollback stopped.")
            restored = create(original_settings,
                              {"versionId": old, "description": "Flowera orders cabinet rollback"})
            print("Working cabinet restored from original version:", restored)
        raise
