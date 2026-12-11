"""One approved temporary IAM-only MAX diagnostic. It does not access the cabinet or YDB."""
import base64
import io
import json
import os
from pathlib import Path
import re
import time
import urllib.error
import urllib.request
import zipfile

API = "https://serverless-functions.api.cloud.yandex.net/functions/v1"
OP = "https://operation.api.cloud.yandex.net/operations"
FOLDER = "b1gjt1k44vium5o01gkh"
RUNTIME_ACCOUNT = "aje7q4aeuj58p13srq4v"
CABINET = "d4ebrvmkuoghtbka22dc"
ID = r"[a-z0-9]{20}"


def package():
    source = Path(__file__).resolve().parent
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in ("max-tls.mjs", "diagnose-max-tls.mjs", "max-russiantrustedca.pem"):
            archive.write(source / name, name)
        archive.write(source / "max-diagnostic-handler.cjs", "index.js")
    return base64.b64encode(output.getvalue()).decode()


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run_diagnostic(token, secret_id, secret_version, request, opener):
    run_id = os.environ.get("GITHUB_RUN_ID", "")
    require(re.fullmatch(r"[0-9]{1,24}", run_id), "Invalid diagnostic run ID.")
    name = "flowera-max-diag-" + run_id

    def call(label, url, data=None):
        try:
            return request(url, token, data)
        except urllib.error.HTTPError as error:
            raise SystemExit(f"{label}: HTTP {error.code}") from None

    def wait(label, operation):
        operation_id = operation.get("id", "")
        require(re.fullmatch(ID, operation_id), label + ": no valid operation ID.")
        for _ in range(45):
            if operation.get("done"):
                if "error" in operation:
                    code = operation["error"].get("code")
                    raise SystemExit(label + ": operation failed, code " + (str(code) if isinstance(code, int) else "unknown"))
                return operation.get("response", {})
            time.sleep(2)
            operation = call(label, OP + "/" + operation_id)
        raise SystemExit(label + ": operation timed out. Inspect the temporary function: " + name)

    print("Temporary diagnostic function name:", name, flush=True)
    created = wait("Create temporary function", call("Create temporary function", API + "/functions", {
        "folderId":FOLDER, "name":name, "description":"Approved temporary Flowera MAX diagnostics",
        "labels":{"purpose":"flowera-max-diag", "github-run":run_id}
    }))
    function_id = created.get("id", "")
    require(re.fullmatch(ID, function_id) and function_id != CABINET, "Temporary function creation was not verified.")

    try:
        details = call("Read temporary function", API + "/functions/" + function_id)
        require(details.get("id") == function_id and details.get("name") == name and details.get("folderId") == FOLDER
                and details.get("labels", {}).get("github-run") == run_id, "Temporary function identity mismatch.")
        bindings = call("Check temporary function ACL", API + "/functions/" + function_id + ":listAccessBindings")
        require(not bindings.get("nextPageToken") and not bindings.get("accessBindings"),
                "Unexpected ACL on the temporary function.")
        refs = [{"id":secret_id, "versionId":secret_version, "key":key, "environmentVariable":key}
                for key in ("FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS")]
        version = wait("Create diagnostic version", call("Create diagnostic version", API + "/versions", {
            "functionId":function_id, "runtime":"nodejs22", "entrypoint":"index.handler",
            "resources":{"memory":"134217728"}, "executionTimeout":"30s", "serviceAccountId":RUNTIME_ACCOUNT,
            "logOptions":{"disabled":True}, "content":package(), "secrets":refs,
            "description":"Isolated diagnostic version without YDB"
        }))
        require(version.get("functionId") == function_id and re.fullmatch(ID, version.get("id", "")),
                "Diagnostic version identity mismatch.")
        endpoint = "https://functions.yandexcloud.net/" + function_id + "?integration=raw"
        # Verify that the effective invocation policy denies anonymous requests.
        try:
            request(endpoint, "", {"mode":"invalid"})
        except urllib.error.HTTPError as error:
            require(error.code in (401,403), "Anonymous invocation policy could not be verified.")
        else:
            raise SystemExit("Anonymous invocation was not denied; no MAX credentials were used.")
        print("Isolated function is private to IAM.", flush=True)

        for mode in ("tls", "identity", "send"):
            event = {"mode":mode}
            if mode == "send":
                event["confirm"] = "SEND FLOWERA TEST"
            outcome = call("Private diagnostic " + mode, endpoint, event)
            info = outcome.get("trustStores", {})
            tls = outcome.get("tls", {})
            status = {key:outcome[key] for key in ("ok", "code", "identity", "message") if key in outcome}
            print("Yandex Cloud diagnostic", mode, json.dumps({
                **status, "runtime":info.get("node"), "startupExtraCA":info.get("startupExtraCA"),
                "trustStores":info.get("stores"), "tls":tls
            }, ensure_ascii=True, separators=(",", ":")), flush=True)
            require(outcome.get("ok") is True, f"Yandex Cloud {mode} diagnostic did not pass.")
    finally:
        details = call("Verify cleanup target", API + "/functions/" + function_id)
        require(details.get("id") == function_id and details.get("name") == name and details.get("folderId") == FOLDER
                and details.get("labels", {}).get("github-run") == run_id, "Temporary function cleanup target mismatch.")
        delete = urllib.request.Request(API + "/functions/" + function_id, method="DELETE",
                                        headers={"Authorization":"Bearer " + token})
        try:
            with opener.open(delete, timeout=20) as response:
                wait("Remove temporary function", json.load(response))
        except urllib.error.HTTPError as error:
            raise SystemExit(f"Temporary function cleanup HTTP {error.code}: {name}") from None
        print("Temporary diagnostic function removed:", name, flush=True)
