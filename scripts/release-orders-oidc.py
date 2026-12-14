"""Manual deployment against the existing Flowera cabinet and its OIDC federation."""
import base64
import hashlib
import json
import os
import re
import secrets
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

FID = "d4ebrvmkuoghtbka22dc"
FOLDER = "b1gjt1k44vium5o01gkh"
RUNTIME_ACCOUNT = "aje7q4aeuj58p13srq4v"
DEPLOY_ACCOUNT = "ajeou16ip4l9s0eck3a0"
AUDIENCE = "https://github.com/Rr1ckk"
SUBJECT = "repo:Rr1ckk@160657872/Flowera-max@1476055789:ref:refs/heads/main"
ORIGIN = "https://d5d8n30de6866saefqi9.trruwy79.apigw.yandexcloud.net"
STOREFRONT = "https://rr1ckk.github.io"
FUNCTION = "https://serverless-functions.api.cloud.yandex.net/functions/v1"
OPERATIONS = "https://operation.api.cloud.yandex.net/operations"
KEYS = ("runtime", "entrypoint", "resources", "executionTimeout", "serviceAccountId", "environment",
        "namedServiceAccounts", "concurrency", "connectivity", "secrets", "logOptions", "storageMounts",
        "asyncInvocationConfig", "tmpfsSize", "mounts", "metadataOptions")
ID = r"[a-z0-9]{20}"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


opener = urllib.request.build_opener(NoRedirect())


def request(url, token, data=None, form=False):
    headers = {"Authorization": "Bearer " + token} if token else {}
    if data is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
        data = (urllib.parse.urlencode(data) if form else json.dumps(data)).encode()
    with opener.open(urllib.request.Request(url, headers=headers, data=data), timeout=20) as response:
        return json.load(response)


def oidc():
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"]
    url += ("&" if "?" in url else "?") + urllib.parse.urlencode({"audience": AUDIENCE})
    jwt = request(url, os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])["value"]
    part = jwt.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    if (claims.get("iss"), claims.get("aud"), claims.get("sub")) != ("https://token.actions.githubusercontent.com", AUDIENCE, SUBJECT):
        raise ValueError("Federation claims changed")
    return request("https://auth.yandex.cloud/oauth/token", "", {
        "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "audience": DEPLOY_ACCOUNT, "subject_token": jwt,
        "subject_token_type": "urn:ietf:params:oauth:token-type:id_token"
    }, form=True)["access_token"]


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def settings(version):
    return {key: version[key] for key in KEYS if version.get(key) not in (None, {}, [])}


def smoke(orders, closed=False):
    probes = [("/cabinet", "GET", {}, 200)]
    if orders:
        probes += [("/cabinet/orders", "GET", {}, 303), ("/api/orders", "POST", {}, 403),
                   ("/api/orders", "OPTIONS", {"Origin": STOREFRONT, "Access-Control-Request-Method": "POST"}, 204)]
    if closed:
        probes += [("/api/orders", "GET", {}, 404), ("/api/orders", "OPTIONS", {}, 404),
                   ("/api/orders", "OPTIONS", {"Origin": STOREFRONT, "Access-Control-Request-Method": "POST"}, 404),
                   ("/api/orders", "POST", {}, 404), ("/cabinet/orders", "GET", {}, 404),
                   ("/cabinet/orders", "POST", {}, 404)]
    for path, method, headers, expected in probes:
        try:
            with opener.open(urllib.request.Request(ORIGIN + path, method=method, headers=headers), timeout=10) as response:
                status = response.status
                if orders and method == "OPTIONS" and response.headers.get("Access-Control-Allow-Origin") != STOREFRONT:
                    return False
        except urllib.error.HTTPError as error:
            status = error.code
        except OSError:
            return False
        if status != expected:
            return False
    return True


def check_closed_gateway(layout):
    if layout == "legacy":
        return smoke(False, closed=True)
    if layout == "protected":
        from release_founder_gateway import public_checks
        return public_checks(ORIGIN, opener) and closed_cors_probe()
    return False


def closed_cors_probe():
    headers = {"Origin": STOREFRONT, "Access-Control-Request-Method": "POST"}
    try:
        with opener.open(urllib.request.Request(ORIGIN + "/api/orders", method="OPTIONS", headers=headers), timeout=10):
            return False
    except urllib.error.HTTPError as error:
        return error.code == 404
    except OSError:
        return False


def closed_gateway_mode():
    # Accept only complete, known closed-intake layouts. Keep the same
    # layout for all post-mutation checks, never fall back to a weaker one.
    for layout in ("protected", "legacy"):
        if check_closed_gateway(layout):
            return layout
    return None


def reviewed_founder_control(current, expected, source, baseline_version, gateway_mode):
    environment = current.get("environment", {})
    return (expected == "d4e2tq41cqj7gj7suqr3"
            and current.get("id") == expected
            and current.get("description") == "Flowera orders founder cabinet 48982440775"
            and source == baseline_version == "d4e7s3e25j3tutrjcq6b"
            and gateway_mode == "protected"
            and bool(re.fullmatch(r"[a-f0-9]{32}:[a-f0-9]{64}", environment.get("FLOWERA_FOUNDER_RECIPIENT_PIN", "")))
            and "FLOWERA_ORDER_CONTROL_OWNER_PIN" not in environment
            and "FLOWERA_ORDER_CATALOG_URL" not in environment)


MIXED_RELEASES = {
    "d4ej74tbmjpjrritunep": "Flowera orders 49033084571",
    "d4eqseflc16255ut4gtc": "Flowera orders 49040254529",
    "d4efofdoa5i6b9phhvue": "Flowera orders 49041889829",
    "d4ebsjv8snhvob6chs9c": "Flowera orders 49046263145",
}


def reviewed_mixed_control(current, expected, source, baseline_version, gateway_mode):
    return (expected in MIXED_RELEASES and current.get("id") == expected
            and current.get("description") == MIXED_RELEASES[expected]
            and source == baseline_version == "d4e7s3e25j3tutrjcq6b"
            and gateway_mode == "protected"
            and not any(k in current.get("environment", {}) for k in
                        ("FLOWERA_ORDER_CONTROL_OWNER_PIN", "FLOWERA_ORDER_CATALOG_URL")))


# Read-only audit is pinned to the reviewed closed catalog-active release.
# Closed privacy release 49372518107 retained catalog activation and protected routes.
def reviewed_launch_audit(current, expected, gateway_mode):
    return (expected == "d4eeh1cam7u0ke8g6i6l"
            and current.get("id") == expected
            and current.get("description") == "Flowera orders 49372518107 catalog active"
            and gateway_mode == "protected"
            and not any(k in current.get("environment", {}) for k in
                        ("FLOWERA_ORDER_CONTROL_OWNER_PIN", "FLOWERA_ORDER_CATALOG_URL")))


def logging_summary(resource):
    """Metadata only. Never inspect or print user log payloads or destination IDs."""
    opts = resource.get("logOptions") or {}
    if not isinstance(opts, dict):
        return "unknown", "unknown"
    if opts.get("disabled") is True:
        return "disabled", "not applicable"
    level = opts.get("minLevel")
    if level not in ("TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"):
        level = "unspecified"
    return ("enabled" if opts.get("disabled") is False else "default/unspecified"), level


def main():
    mode, expected = os.environ["MODE"], os.environ["EXPECTED_VERSION"]
    require(mode in {"preflight", "diagnose", "tls-diagnose", "max-diagnose", "max-cloud-diagnose", "tags-audit", "remove-tested-copy-tag", "finance-schema", "launch-audit", "founder-status", "founder-stage", "migrate", "stage", "stage-control", "control-existing", "verify", "rollback"} and re.fullmatch(ID, expected), "Invalid mode or baseline version.")
    if mode not in {"preflight", "diagnose", "tls-diagnose", "tags-audit", "founder-status", "launch-audit"}:
        require(os.environ.get("APPROVAL") == "FLOWERA ORDERS APPROVED", "Approval phrase required.")
    token = oidc()

    def cloud(path, data=None):
        return request(FUNCTION + path, token, data)

    def latest():
        return cloud("/versions:byTag?" + urllib.parse.urlencode({"functionId": FID, "tag": "$latest"}))

    def version(version_id):
        value = cloud("/versions/" + version_id)
        require(value.get("id") == version_id and value.get("functionId") == FID and value.get("status") == "ACTIVE",
                "Version belongs to another function or is unavailable.")
        return value

    def create(source_settings, content):
        try:
            operation = cloud("/versions", {**source_settings, **content, "functionId": FID})
        except urllib.error.HTTPError as error:
            if error.code == 429:
                try:
                    details = json.load(error)
                    message = str(details.get("message", "")).lower()
                    if "quota" in message or "versions count" in message:
                        print("Cloud Functions rejected version creation because a quota was reached.")
                    elif "rate" in message or "too many requests" in message:
                        print("Cloud Functions rate-limited version creation.")
                except (ValueError, AttributeError):
                    pass
                print("Cloud Functions version creation returned HTTP 429.")
            raise
        operation_id = operation.get("id", "")
        require(re.fullmatch(ID, operation_id), "Missing operation ID. Inspect current Cloud state.")
        for _ in range(45):
            if operation.get("done"):
                if "error" in operation:
                    code = operation["error"].get("code")
                    raise SystemExit("Cloud version operation failed (code " +
                                     (str(code) if isinstance(code, int) else "unknown") + ").")
                result = operation["response"]["id"]
                require(re.fullmatch(ID, result) and latest().get("id") == result, "Latest version changed unexpectedly.")
                return result
            time.sleep(2)
            operation = request(OPERATIONS + "/" + operation_id, token)
        raise SystemExit("Operation timed out. Inspect Cloud state before repeating.")

    current = version(expected)
    function = cloud("/functions/" + FID)
    require(function.get("name") == "flowera-cabinet" and function.get("folderId") == FOLDER and latest().get("id") == expected,
            "Live function or baseline differs.")
    require(current.get("runtime") == "nodejs22" and current.get("entrypoint") == "index.handler"
            and current.get("serviceAccountId") == RUNTIME_ACCOUNT and current.get("environment", {}).get("CABINET_ORIGIN") == ORIGIN,
            "Unexpected cabinet runtime configuration.")
    require(smoke(False), "Cabinet read-only smoke test failed.")
    print("OIDC, current cabinet and immutable rollback source verified:", expected)
    if mode == "verify":
        require(smoke(True), "Public Gateway smoke checks failed. Restore the saved Gateway specification.")
        print("Public routes verified after the signed-off control test.")
        return
    if mode == "rollback":
        target = os.environ.get("ROLLBACK_VERSION", "")
        require(re.fullmatch(ID, target) and target != expected, "Provide the previous immutable version ID.")
        saved = version(target)
        require(latest().get("id") == expected, "Concurrent release detected.")
        restored = create(settings(saved), {"versionId": target, "description": "Flowera orders rollback"})
        require(smoke(False), "Rollback created, cabinet smoke test failed.")
        print("Rollback confirmed:", restored)
        return

    gateway_mode = closed_gateway_mode()
    require(gateway_mode is not None, "Public order intake or protected cabinet routes did not match.")
    print("Closed intake; Gateway layout:", gateway_mode)

    def closed_smoke():
        return check_closed_gateway(gateway_mode)

    try:
        with opener.open("https://functions.yandexcloud.net/" + FID, timeout=10):
            raise SystemExit("Anonymous direct invocation was not denied.")
    except urllib.error.HTTPError as error:
        require(error.code in (401, 403), "Anonymous direct invocation denial could not be verified.")
    print("Public order routes closed and anonymous direct invocation denied.")
    if mode == "tls-diagnose":
        probe = subprocess.run(["node", "scripts/run-max-tls-probe.mjs"], timeout=20, check=False)
        require(probe.returncode == 0, "MAX TLS probe did not reach HTTP from the Node.js 22 runner.")
        return
    if mode == "diagnose":
        from diagnose_orders_release import diagnose

        diagnose(token, current, cloud, request)
        return
    if mode == "tags-audit":
        from audit_orders_tags import audit

        audit(token, current["id"], cloud, request)
        return
    if mode == "remove-tested-copy-tag":
        from audit_orders_tags import remove_test_copy_tag

        remove_test_copy_tag(token, expected, cloud, request, latest)
        require(closed_smoke(), "Public route verification failed after test tag removal.")
        return
    secret_id, secret_version = os.environ["LOCKBOX_ID"], os.environ["LOCKBOX_VERSION"]
    require(all(re.fullmatch(ID, value) for value in (secret_id, secret_version)), "Both GitHub Variables must contain valid Lockbox IDs.")
    names = ("FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS", "FLOWERA_ORDER_FLORIST_IDS", "FLOWERA_ORDER_RATE_SECRET")
    prior_control = {}
    prior_ids, prior_versions = set(), set()
    if mode in {"preflight", "stage-control", "launch-audit"}:
        try:
            prior_control = cloud("/versions/d4e2egcp0meg5ljm6c14")
        except urllib.error.HTTPError:
            print("Previous private version metadata unavailable for comparison.")
    if prior_control.get("functionId") == FID:
        old_refs = [ref for ref in prior_control.get("secrets", []) if ref.get("environmentVariable") in names]
        if {ref.get("environmentVariable") for ref in old_refs} == set(names):
            prior_ids = {ref.get("id") for ref in old_refs}
            prior_versions = {ref.get("versionId") for ref in old_refs}
        print("Previous private version provides all four Lockbox references:", bool(prior_ids))
        print("Order secret reference matches the previous private version:", prior_ids == {secret_id})
        print("Order secret version differs from the previous private version:", bool(prior_versions and
              secret_version not in prior_versions))
    lockbox = "https://lockbox.api.cloud.yandex.net/lockbox/v1/secrets/"
    try:
        metadata = request(lockbox + secret_id, token)
    except urllib.error.HTTPError as error:
        if error.code != 404 or len(prior_ids) != 1 or len(prior_versions) != 1 or secret_id in prior_ids:
            raise SystemExit(f"Order Lockbox secret metadata: HTTP {error.code}") from None
        anchor = next(iter(prior_ids))
        require(isinstance(anchor, str) and re.fullmatch(ID, anchor), "Previous Lockbox reference was not usable.")
        try:
            metadata = request(lockbox + anchor, token)
        except urllib.error.HTTPError as previous_error:
            raise SystemExit(f"Configured order secret: HTTP 404; previous order secret: HTTP {previous_error.code}") from None
        active_version = metadata.get("currentVersion", {}).get("id", "")
        require(metadata.get("id") == anchor and metadata.get("name") == "flowera-orders"
                and metadata.get("folderId") == FOLDER and metadata.get("status") == "ACTIVE",
                "Previous reference does not resolve to the expected active order secret.")
        version_in_id = active_version == secret_id and secret_version in prior_versions
        version_in_version = active_version == secret_version
        print("Configured secret ID is the active Lockbox version ID:", version_in_id)
        print("Configured version matches the verified order secret's current version:", version_in_version)
        require((version_in_id or version_in_version) and active_version not in prior_versions,
                "GitHub Variables do not identify the verified new active order secret version.")
        secret_id, secret_version = anchor, active_version
        print("Resolved the verified new order secret version using the previous private version's secret ID.")
    try:
        bindings = request(lockbox + secret_id + ":listAccessBindings", token)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Order Lockbox runtime access bindings: HTTP {error.code}") from None
    print("Order Lockbox secret metadata and access bindings reachable.")
    selected = metadata.get("currentVersion", {})
    require(metadata.get("name") == "flowera-orders" and metadata.get("folderId") == FOLDER
            and metadata.get("status") == "ACTIVE" and selected.get("id") == secret_version
            and selected.get("status") == "ACTIVE" and set(names) <= set(selected.get("payloadEntryKeys", [])),
            "Order Lockbox secret, active version or key metadata did not match.")
    require(any(item.get("roleId") == "lockbox.payloadViewer"
                and item.get("subject", {}).get("id") == RUNTIME_ACCOUNT
                for item in bindings.get("accessBindings", [])), "Existing runtime Lockbox access was not confirmed.")
    print("Active Lockbox version, four key names and runtime binding verified.")
    if mode == "max-cloud-diagnose":
        from max_cloud_diagnostic import run_diagnostic

        run_diagnostic(token, secret_id, secret_version, request, opener)
        require(latest().get("id") == expected and closed_smoke(),
                "Working cabinet post-check did not match its baseline.")
        return
    if mode == "max-diagnose":
        from diagnose_max_delivery import diagnose

        diagnose(token, secret_id, secret_version)
        return
    if mode == "preflight":
        return
    if mode in {"migrate", "finance-schema", "founder-status", "stage-control", "control-existing", "launch-audit"}:
        connection = current.get("environment", {}).get("YDB_CONNECTION_STRING", "")
        endpoint = urllib.parse.urlsplit(connection)
        path = urllib.parse.parse_qs(endpoint.query).get("database", [])
        require(endpoint.scheme == "grpcs" and endpoint.hostname and endpoint.hostname.endswith(".yandexcloud.net")
                and not endpoint.username and not endpoint.password and len(path) == 1
                and re.fullmatch(r"/ru-central1/[a-z0-9]{20}/[a-z0-9]{20}", path[0]),
                "Unexpected cabinet YDB endpoint.")
        database_id = path[0].rsplit("/", 1)[-1]
        db = request("https://ydb.api.cloud.yandex.net/ydb/v1/databases/" + database_id, token)
        require(db.get("id") == database_id and db.get("name", "").rsplit("/", 1)[-1] == "flowera-db"
                and db.get("status") == "RUNNING", "Configured database is not the running flowera-db.")
        require(latest().get("id") == expected, "Concurrent cloud release detected.")
        child_env = {key: os.environ[key] for key in ("PATH", "HOME", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE")
                     if key in os.environ}
        child_env.update({"NODE_PATH": os.environ["RUNNER_TEMP"] + "/flowera-ydb/node_modules",
                          "YDB_CONNECTION_STRING": connection, "YDB_IAM_TOKEN": token})
    if mode == "launch-audit":
        require(reviewed_launch_audit(current, expected, gateway_mode),
                "Only the closed privacy release verified by run 49372518107 without control overrides may be audited.")
        result = subprocess.run(["node", "scripts/audit-order-readiness.mjs"], env=child_env, timeout=90)
        require(result.returncode == 0, "Read-only order readiness audit failed.")
        require(latest().get("id") == expected and closed_smoke(), "Cabinet or closed routes changed.")
        from release_founder_gateway import gateway_spec, GATEWAY_URL, GATEWAY
        from prepare_public_orders_gateway import build_public_orders_spec
        original = gateway_spec(token, request)
        candidate = build_public_orders_spec(original)
        gateway = request(GATEWAY_URL, token)
        require(gateway.get("id") == GATEWAY and gateway.get("status") == "ACTIVE",
                "Gateway metadata unavailable or unexpected.")
        for label, resource in (("Function", current), ("Gateway", gateway)):
            state, level = logging_summary(resource)
            print(label + " logging: " + state + "; minimum level: " + level)
        # Private IAM invocation. Only preflight and early rejection paths;
        # these never reach the limiter or database write code.
        private_url = "https://functions.yandexcloud.net/" + FID + "?integration=raw"
        def probe(method, origin, body=None):
            event = {"version":"2.0", "rawPath":"/api/orders",
                     "requestContext":{"http":{"method":method,"sourceIp":"192.0.2.42"}},
                     "headers":{"origin":origin,"content-type":"application/json"}}
            if body is not None:
                event["body"] = body
            return request(private_url, token, event)
        cors = probe("OPTIONS", STOREFRONT)
        headers = {str(k).lower():v for k,v in (cors.get("headers") or {}).items()}
        require(cors.get("statusCode") == 204 and headers.get("access-control-allow-origin") == STOREFRONT,
                "Private CORS preflight failed.")
        require(probe("OPTIONS", "https://example.invalid").get("statusCode") == 403,
                "Unexpected origin accepted.")
        require(probe("POST", STOREFRONT, "{").get("statusCode") == 400,
                "Malformed JSON not rejected.")
        print("Private CORS and malformed JSON checks passed; no valid order was submitted.")
        print("Logging metadata is not evidence of absent personal data in log entries.")
        require(latest().get("id") == expected and gateway_spec(token, request) == original and closed_smoke(),
                "Gateway or cabinet changed during planning.")
        require(set(candidate["paths"]) - set(original["paths"]) == {"/api/orders"},
                "Unexpected candidate route difference.")
        print("Read-only Gateway candidate: add only OPTIONS and POST /api/orders; all cabinet routes preserved.")
        print("No Gateway update attempted. Privacy review, log settings and explicit owner launch approval remain required.")
        print("Read-only audit completed; no order, stock or Gateway changes.")
        return
    if mode == "founder-status":
        result = subprocess.run(["node", "scripts/founder-live-status.mjs"], env=child_env, timeout=60)
        require(result.returncode == 0, "Founder account status could not be verified.")
        return
    if mode == "finance-schema":
        result = subprocess.run(["node", "scripts/create-finance-schema.mjs"], env=child_env, timeout=100)
        require(result.returncode == 0, "Closed finance schema could not be prepared.")
        require(latest().get("id") == expected and closed_smoke(), "Cabinet or closed routes changed.")
        return
    if mode == "migrate":
        result = subprocess.run(["node", "scripts/migrate-orders-ydb.mjs"], env=child_env, timeout=180)
        require(result.returncode == 0, "Orders schema migration incomplete. Inspect the reported table and status.")
        require(closed_smoke(), "Public order routes changed during migration.")
        return
    if mode != "control-existing":
        digest = os.environ["BASELINE_SHA256"]
        require(all(re.fullmatch(ID, value) for value in (secret_id, secret_version)), "Verified Lockbox IDs required.")
        archive = Path("reviewed-baseline/cabinet.zip")
        if expected == "d4eqseflc16255ut4gtc":
            require(mode == "stage-control" and not os.environ.get("BASELINE_ARTIFACT_RUN"),
                    "Cabinet integration requires the recorded baseline and mixed private control.")
        if not os.environ.get("BASELINE_ARTIFACT_RUN"):
            baseline = json.loads(Path("deploy/orders-baseline.json").read_text())
            if baseline["version"] != expected:
                source = os.environ.get("ROLLBACK_VERSION", "")
                deployed_orders = "d4ecjoa9m30kubpini30"
                orders_restore = (expected == "d4eup5a5mdio8jcpr8r6"
                                  and current.get("description") == "Flowera orders control rollback")
                orders_release = source == baseline["version"] and (
                    (expected == deployed_orders and current.get("description") == "Flowera orders 48816028278")
                    or orders_restore)
                # The second baseline is the exact rollback copy confirmed by run 48818618115.
                # Do not compare it to the older, pre-orders recovery package.
                restored = not orders_release and (source == baseline["version"] and re.fullmatch(ID, source)
                            and current.get("description") == "Flowera orders control rollback"
                            and settings(current) == settings(version(source)))
                founder_source = (
                    (expected == "d4e745dni4ma5i9a93nh" and current.get("description") == "Flowera orders 48820103052")
                    or (expected == "d4ev96u3kag68mk5ludj" and current.get("description") == "Flowera orders cabinet rollback")
                    or (expected == "d4e7eg7its8d6lk6ue26" and current.get("description") == "Flowera orders founder cabinet 48824370475")
                    or (expected == "d4efi9bf197djrga5eqk" and current.get("description") == "Flowera orders founder cabinet 48825494803")
                    or (expected == "d4ehr7btc5ao8l3s255s" and current.get("description") == "Flowera orders founder cabinet 48857547436")
                    or (expected == "d4ec0r5e5c06ohr67i26" and current.get("description") == "Flowera orders founder cabinet 48981234993"))
                founder_baseline = mode == "founder-stage" and founder_source and source == baseline["version"]
                # Run 48982440775 rebuilt the exact reviewed baseline and preserved
                # the existing founder invitation. Preflight 49032336696 confirmed
                # this immutable version and its protected Gateway.
                founder_control = mode == "stage-control" and reviewed_founder_control(
                    current, expected, source, baseline["version"], gateway_mode)
                workshop_control = mode == "stage-control" and reviewed_mixed_control(
                    current, expected, source, baseline["version"], gateway_mode)
                require(founder_baseline or founder_control or workshop_control or (mode == "stage-control" and (restored or orders_release)),
                        "Active cabinet differs from the recorded baseline or its verified orders release.")
            digest = baseline["sha256"]
            subprocess.run(["python3", "scripts/rebuild-orders-baseline.py", str(archive)], check=True)
        require(re.fullmatch(r"[a-f0-9]{64}", digest) and hashlib.sha256(archive.read_bytes()).hexdigest() == digest,
                "Baseline ZIP differs from reviewed artifact.")
    candidate_settings = settings(current)
    names = ("FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS", "FLOWERA_ORDER_FLORIST_IDS", "FLOWERA_ORDER_RATE_SECRET")
    candidate_settings["secrets"] = [ref for ref in current.get("secrets", []) if ref["environmentVariable"] not in names]
    candidate_settings["secrets"] += [
        {"id": secret_id, "versionId": secret_version, "key": name, "environmentVariable": name} for name in names
    ]
    if mode == "stage-control" and (expected == "d4e2tq41cqj7gj7suqr3" or expected in MIXED_RELEASES):
        def refs(value):
            return {tuple(ref.get(key) for key in ("id", "versionId", "key", "environmentVariable"))
                    for ref in value.get("secrets", [])}
        require(refs(candidate_settings) == refs(current), "Current founder secret bindings differ; stop for review.")
        require(candidate_settings.get("environment") == current.get("environment"),
                "Current founder environment changed; stop for review.")
    if mode != "control-existing":
        with tempfile.TemporaryDirectory() as work:
            package = Path(work) / "orders.zip"
            subprocess.run(["python3", "scripts/build-orders-cloud-candidate.py", str(archive), str(package)], check=True)
            content = base64.b64encode(package.read_bytes()).decode()
    require(latest().get("id") == expected, "Concurrent release detected.")
    if mode == "founder-stage":
        from release_founder_gateway import release_cabinet
        dispatch = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()).get("inputs", {})
        recipient = dispatch.get("founder_recipient", "")
        require(isinstance(recipient, str) and re.fullmatch(r"[1-9][0-9]{0,15}", recipient),
                "A valid founder MAX destination is required.")
        salt = secrets.token_hex(16)
        pin = hashlib.sha256((salt + ":" + recipient).encode()).hexdigest()
        original_settings = settings(current)
        def comparable_refs(refs):
            return {tuple(ref.get(field) for field in ("id", "versionId", "key", "environmentVariable")) for ref in refs}

        require(comparable_refs(candidate_settings["secrets"]) == comparable_refs(original_settings.get("secrets", [])),
                "Owner notification secret bindings unexpectedly changed.")
        candidate_settings["environment"] = {**candidate_settings["environment"],
                                              "FLOWERA_FOUNDER_RECIPIENT_PIN": salt + ":" + pin}
        release_cabinet(token=token, origin=ORIGIN, recipient=recipient, current=current,
                        original_settings=original_settings, settings=candidate_settings, create=create,
                        content={"content":content, "description":"Flowera orders founder cabinet " + os.environ["GITHUB_RUN_ID"]},
                        latest=latest, request=request, opener=opener, routes_live=expected in {"d4e7eg7its8d6lk6ue26", "d4efi9bf197djrga5eqk", "d4ehr7btc5ao8l3s255s", "d4ec0r5e5c06ohr67i26"},
                        preserve_invitation=expected in {"d4ehr7btc5ao8l3s255s", "d4ec0r5e5c06ohr67i26"})
        return
    if mode in {"stage-control", "control-existing"}:
        dispatch = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()).get("inputs", {})
        recipients = dispatch.get("control_owner_ids", "")
        if recipients:
            owners = recipients.split(",")
            require(len(owners) == 2 and len(set(owners)) == 2
                    and all(re.fullmatch(r"[1-9][0-9]{0,15}", owner) for owner in owners),
                    "Two distinct valid control recipients are required.")
            child_env["FLOWERA_EXPECTED_CONTROL_OWNERS"] = recipients
        invoke_url = "https://functions.yandexcloud.net/" + FID + "?integration=raw"

        def invoke(path, method="GET", body=None, tag=None, probe=None):
            event = {"version": "2.0", "rawPath": path,
                     "requestContext": {"http": {"method": method, "sourceIp": "192.0.2.42"}}}
            if probe is not None:
                event["headers"] = {"x-flowera-control-probe": probe}
            if body is not None:
                event.update(headers={"origin": STOREFRONT, "content-type": "application/json"},
                             body=json.dumps(body), isBase64Encoded=False)
            try:
                url = invoke_url if tag is None else invoke_url + "&" + urllib.parse.urlencode({"tag": tag})
                return request(url, token, event)
            except urllib.error.HTTPError as error:
                raise SystemExit("Private IAM invocation failed: HTTP " + str(error.code)) from None

        def wait_for_orders(tag=None):
            for _ in range(12):
                try:
                    if invoke("/cabinet/orders", tag=tag).get("statusCode") == 303:
                        return True
                except SystemExit as error:
                    if str(error) not in {"Private IAM invocation failed: HTTP 404", "Private IAM invocation failed: HTTP 503"}:
                        raise
                time.sleep(4)
            return False

        def wait_for_owner_control(salt):
            for _ in range(15):
                result = invoke("/api/orders", method="OPTIONS", probe=salt)
                if result.get("statusCode") == 200 and result.get("body") == "Verified control recipients.":
                    print("Verified both configured MAX recipients on the newly active control version.", flush=True)
                    return
                if result.get("statusCode") == 409 and result.get("body") == "Control recipients differ from Lockbox.":
                    raise SystemExit("The active Lockbox version does not configure exactly the two requested owners.")
                time.sleep(4)
            raise SystemExit("Could not identify the new private owner-control version before sending.")

        require(invoke("/cabinet").get("statusCode") == 200, "Private baseline invocation returned an unexpected response.")
        print("Private invocation permission verified.")
        order_id = str(uuid.uuid4())
        product = "99" + str(secrets.randbelow(10**18)).zfill(18)
        catalog = {"products": [{"productId": product, "name": "КОНТРОЛЬ Flowera",
                                "floweraPrice": 1, "isActive": True, "reviewStatus": "price_approved",
                                "floweraCategory": "Букеты", "images": ["https://example.invalid/control"]}]}
        workshop = ""
        if mode == "stage-control" and expected in MIXED_RELEASES:
            require(recipients and not os.environ.get("EXISTING_CONTROL_VERSION"), "Mixed control requires both verified owners and a new private test version.")
            workshop = "98" + str(secrets.randbelow(10**18)).zfill(18)
            catalog["products"].append({**catalog["products"][0], "productId": workshop, "name": "КОНТРОЛЬ — сборка под заказ"})
        control_settings = {**candidate_settings, "environment": {
            **candidate_settings["environment"], "FLOWERA_ORDER_CATALOG_URL":
            "data:application/json;base64," + base64.b64encode(json.dumps(catalog).encode()).decode()}}
        if recipients:
            salt = secrets.token_hex(16)
            owner_pin = hashlib.sha256((salt + ":" + ",".join(sorted(owners))).encode()).hexdigest()
            control_settings["environment"]["FLOWERA_ORDER_CONTROL_OWNER_PIN"] = salt + ":" + owner_pin
        existing_control = os.environ.get("EXISTING_CONTROL_VERSION", "")
        if mode == "control-existing":
            require(existing_control == "d4e2egcp0meg5ljm6c14", "Only the reviewed private test version may be reused.")
        if existing_control:
            require(re.fullmatch(ID, existing_control) and existing_control != expected, "Invalid existing control version.")
            saved = version(existing_control)
            environment = dict(saved.get("environment", {}))
            catalog_url = environment.pop("FLOWERA_ORDER_CATALOG_URL", "")
            prefix = "data:application/json;base64,"
            require(saved.get("description") == "Flowera private control"
                    and saved.get("serviceAccountId") == RUNTIME_ACCOUNT and environment == candidate_settings["environment"]
                    and catalog_url.startswith(prefix), "Existing version does not match the reviewed private control.")
            saved_catalog = json.loads(base64.b64decode(catalog_url[len(prefix):], validate=True))
            product = saved_catalog["products"][0]["productId"]
            catalog["products"][0]["productId"] = product
            def secret_refs(value):
                return {tuple(ref.get(key) for key in ("id", "versionId", "key", "environmentVariable"))
                        for ref in value.get("secrets", [])}

            require(saved.get("runtime") == current.get("runtime")
                    and saved.get("entrypoint") == current.get("entrypoint")
                    and secret_refs(saved) == secret_refs(candidate_settings),
                    "Existing private version uses unexpected runtime or Lockbox references.")
            require(re.fullmatch(r"99[0-9]{18}", product) and saved_catalog == catalog,
                    "Existing control catalog does not match the synthetic fixture.")
        payload = {"key": order_id, "items": [{"id": product, "quantity": 1, "price": 100}],
                   "phone": "+70000000000", "method": "Самовывоз", "comment": "КОНТРОЛЬ — вымышленный заказ"}
        if workshop:
            payload["items"].append({"id": workshop, "quantity": 1, "price": 100})
        control_tag = "orders-control"
        control_version = None
        new = None

        def control_db(action):
            return subprocess.run(["node", "scripts/control-orders-ydb.mjs", action, order_id, product, workshop],
                                  env=child_env, timeout=35, check=False).returncode == 0

        if existing_control and control_tag not in saved.get("tags", []):
            try:
                cloud("/versions:byTag?" + urllib.parse.urlencode({"functionId": FID, "tag": control_tag}))
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
            else:
                raise SystemExit("The reserved control tag already points to another version.")
            operation = cloud("/versions/" + existing_control + ":setTag", {"tag": control_tag})
            require(re.fullmatch(ID, operation.get("id", "")), "Control tag operation was not confirmed.")
            for _ in range(25):
                if operation.get("done"):
                    break
                time.sleep(2)
                operation = request(OPERATIONS + "/" + operation["id"], token)
            require(operation.get("done") and "error" not in operation, "Could not tag the existing private control version.")
        if existing_control:
            tagged = cloud("/versions:byTag?" + urllib.parse.urlencode({"functionId": FID, "tag": control_tag}))
            require(tagged.get("id") == existing_control and latest().get("id") == expected,
                    "Control tag or working version changed unexpectedly.")
            require(wait_for_orders(control_tag), "Existing tagged version did not serve its private cabinet route.")
            print("Reusing existing private control version:", existing_control)
        require(control_db("prepare"), "Could not prepare an isolated control fixture.")
        try:
            require(latest().get("id") == expected, "Concurrent release detected.")
            if not existing_control:
                control_version = create(control_settings, {"content": content, "description": "Flowera private control"})
                print("Temporary control version without extra tags:", control_version)
            # The existing tagged version may use stale credentials. New launches probe the
            # current function privately and wait for its order route before sending a request.
            invocation_tag = control_tag if existing_control else None
            require(closed_smoke(), "Cabinet or closed routes failed after control deployment.")
            if recipients and not existing_control:
                wait_for_owner_control(salt)
            require(wait_for_orders(invocation_tag), "The control version did not serve its private cabinet route.")
            require(latest().get("id") == (control_version or expected), "Concurrent release detected before control order.")
            first = invoke("/api/orders", "POST", payload, tag=invocation_tag)
            require(first.get("statusCode") == 200,
                    "Private control submit failed with application status " + str(first.get("statusCode")) +
                    (" (recipient guard)" if first.get("body") == "Control notification recipients do not match." else ""))
            receipt = json.loads(first["body"])
            require(receipt.get("number") == "FL-" + order_id.upper() and receipt.get("status") == "received"
                    and receipt.get("total") == (200 if workshop else 100), "Unexpected control order receipt.")
            print("Control order receipt returned:", receipt["number"], flush=True)
            repeated = invoke("/api/orders", "POST", payload, tag=invocation_tag)
            require(repeated.get("statusCode") == 200 and json.loads(repeated["body"]) == receipt,
                    "Control order was not idempotent.")
            print("Duplicate request returned the original control order receipt.", flush=True)
            require(control_db("check"), "MAX acknowledgement or reservation was not verified.")
            print("Control order verified:", receipt["number"])
            require(control_db("clean"), "Synthetic fixture cleanup failed.")
            require(latest().get("id") == (control_version or expected), "Concurrent release detected after control order.")
            if mode == "control-existing":
                require(closed_smoke(), "Public routes changed during private control.")
                print("Private control completed on the existing version; working version preserved.")
                return
            new = create(candidate_settings, {"content": content, "description": "Flowera orders " + os.environ["GITHUB_RUN_ID"]})
            print("Final closed cabinet version:", new)
            require(closed_smoke() and wait_for_orders(),
                    "Final cabinet or closed routes failed verification.")
            print("Closed release verified. The deployment identity no longer needs temporary YDB access.")
            return
        except (SystemExit, Exception):
            live = latest().get("id")
            if live in {control_version, new} and live:
                restored = create(settings(current), {"versionId": expected, "description": "Flowera orders control rollback"})
                require(closed_smoke(), "Rollback created, cabinet health unconfirmed.")
                print("Closed cabinet restored as:", restored)
            if live == expected or live in {control_version, new}:
                if not control_db("clean"):
                    print("Synthetic fixture cleanup could not be confirmed.")
            raise

    new = create(candidate_settings, {"content": content, "description": "Flowera orders " + os.environ["GITHUB_RUN_ID"]})
    print("Created cabinet version:", new)
    for _ in range(5):
        if closed_smoke():
            print("Server staged; public order routes remain closed. Run the private control test before exposing the Gateway route.")
            return
        time.sleep(4)
    require(latest().get("id") == new, "Smoke failed and latest changed. Inspect before rollback.")
    restored = create(settings(current), {"versionId": expected, "description": "Flowera orders automatic rollback"})
    require(smoke(False), "Previous version copied, cabinet health unconfirmed.")
    raise SystemExit("Release smoke failed. Previous cabinet restored as " + restored)


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        raise SystemExit("Cloud request failed with HTTP " + str(error.code) + ". Inspect state before retry.") from None
    except (OSError, ValueError, KeyError, IndexError, subprocess.CalledProcessError):
        raise SystemExit("Release could not be confirmed. Check inputs and current Cloud state.") from None
