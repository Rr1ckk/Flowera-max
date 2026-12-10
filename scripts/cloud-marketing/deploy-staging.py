"""Deploy a verified package to a pre-existing, isolated Yandex staging function."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

API = "https://serverless-functions.api.cloud.yandex.net/functions/v1"
BRANCH = "refs/heads/automation/flowera-marketing"
PRODUCTION_FUNCTION = "d4ebrvmkuoghtbka22dc"
PRODUCTION_ORIGIN = "https://d5d8n30de6866saefqi9.trruwy79.apigw.yandexcloud.net"
ID = re.compile(r"[a-z0-9]{20}")
ORIGIN = re.compile(r"https://[a-z0-9.-]+\.apigw\.yandexcloud\.net")
SETTINGS = ("runtime", "entrypoint", "resources", "executionTimeout", "serviceAccountId",
            "environment", "secrets", "concurrency", "connectivity", "logOptions", "metadataOptions")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url, *, token=None, payload=None, form=None, expected=(200,)):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    body = None
    if payload is not None:
        body = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    if form is not None:
        body = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    try:
        opener = urllib.request.build_opener(NoRedirect())
        with opener.open(urllib.request.Request(url, headers=headers, data=body), timeout=20) as response:
            if response.status not in expected:
                raise RuntimeError("Unexpected service status")
            return response.read(4 * 1024 * 1024)
    except urllib.error.HTTPError as error:
        if error.code in expected:
            return error.read(65536)
        raise RuntimeError("Cloud request failed with HTTP " + str(error.code)) from None
    except (ValueError, OSError):
        raise RuntimeError("Cloud request outcome is unconfirmed") from None


def require(condition, error):
    if not condition:
        raise RuntimeError(error)


def config(env):
    origin = env.get("FLOWERA_STAGING_ORIGIN", "")
    fid = env.get("FLOWERA_STAGING_FUNCTION", "")
    folder = env.get("FLOWERA_STAGING_FOLDER", "")
    account = env.get("FLOWERA_STAGING_DEPLOY_ACCOUNT", "")
    require(env.get("GITHUB_REPOSITORY") == "Rr1ckk/Flowera-max" and env.get("GITHUB_REF") == BRANCH,
            "This deployment only supports the Flowera marketing branch")
    require(all(ID.fullmatch(value) for value in (fid, folder, account)) and fid != PRODUCTION_FUNCTION and
            ORIGIN.fullmatch(origin) and origin != PRODUCTION_ORIGIN,
            "A dedicated staging function, folder, account and gateway are required")
    database = env.get("FLOWERA_STAGING_DATABASE", "")
    production = env.get("FLOWERA_PRODUCTION_DATABASE", "")
    require(database.startswith("/ru-central1/") and production.startswith("/ru-central1/") and database != production,
            "Staging and production YDB paths must be known and different")
    return fid, folder, account, origin, database


def exchange(account, env):
    audience = "https://github.com/Rr1ckk"
    url = env["ACTIONS_ID_TOKEN_REQUEST_URL"]
    require(url.startswith("https://"), "Invalid GitHub OIDC endpoint")
    url += ("&" if "?" in url else "?") + urllib.parse.urlencode({"audience": audience})
    jwt = json.loads(request(url, token=env["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]))["value"]
    piece = jwt.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(piece + "=" * (-len(piece) % 4)))
    require(claims.get("iss") == "https://token.actions.githubusercontent.com" and
            claims.get("aud") in (audience, [audience]) and claims.get("ref") == BRANCH and
            claims.get("sub") == "repo:Rr1ckk@160657872/Flowera-max@1476055789:ref:" + BRANCH,
            "Unexpected staging OIDC identity")
    return json.loads(request("https://auth.yandex.cloud/oauth/token", form={
        "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "audience": account, "subject_token": jwt,
        "subject_token_type": "urn:ietf:params:oauth:token-type:id_token",
    }))["access_token"]


def deploy(package, env, send=request, migrate=None, sleep=time.sleep, token=None):
    fid, folder, account, origin, database = config(env)
    with zipfile.ZipFile(package) as archive:
        require(b"export const stagingOnly = true;" in archive.read("cloud-marketing/cabinet.mjs"),
                "Package does not disable VK")
    token = token or exchange(account, env)

    def cloud(path, payload=None):
        return json.loads(send(path, token=token, payload=payload))

    def latest():
        return cloud(API + "/versions:byTag?" + urllib.parse.urlencode({"functionId": fid, "tag": "$latest"}))

    def wait(operation):
        oid = operation.get("id", "")
        require(ID.fullmatch(oid), "Invalid version operation")
        for _ in range(45):
            if operation.get("done"):
                require("error" not in operation, "Version operation failed")
                return operation.get("response", {})
            sleep(2)
            operation = cloud("https://operation.api.cloud.yandex.net/operations/" + oid)
        raise RuntimeError("Version operation unconfirmed. Check staging before retrying.")

    function = cloud(API + "/functions/" + fid)
    current = latest()
    old = current.get("id", "")
    require(function.get("name") == "flowera-cabinet-staging" and function.get("folderId") == folder and
            current.get("functionId") == fid and ID.fullmatch(old) and current.get("status") == "ACTIVE" and
            current.get("runtime") == "nodejs22" and current.get("entrypoint") == "index.handler" and
            not any(current.get(key) for key in ("namedServiceAccounts", "mounts", "storageMounts", "asyncInvocationConfig")),
            "Unexpected staging baseline")
    settings = {key: current[key] for key in SETTINGS if key in current}
    runtime_env = settings.get("environment", {})
    connection = urllib.parse.urlsplit(runtime_env.get("YDB_CONNECTION_STRING", ""))
    require(set(runtime_env) == {"CABINET_ORIGIN", "YDB_CONNECTION_STRING"} and
            runtime_env.get("CABINET_ORIGIN") == origin and connection.scheme == "grpcs" and
            (connection.hostname or "").endswith(".yandexcloud.net") and not connection.username and
            urllib.parse.parse_qs(connection.query).get("database") == [database],
            "Staging function points to an unexpected gateway or database")
    require(all(ref.get("environmentVariable") == "YANDEX_ANALYTICS_TOKEN"
                for ref in settings.get("secrets", [])), "Unexpected staging secret reference")

    if migrate is None:
        stage_env = {**env, "STAGING_IAM_TOKEN": token, "STAGING_YDB_CONNECTION_STRING": runtime_env["YDB_CONNECTION_STRING"]}
        subprocess.run(["node", "scripts/cloud-marketing/migrate.cjs"], env=stage_env, check=True)
    else:
        migrate()
    require(latest().get("id") == old, "Staging baseline changed concurrently")
    run = env.get("GITHUB_RUN_ID", "local")
    base = {**settings, "functionId": fid}
    version = wait(cloud(API + "/versions", {**base, "description": "Flowera staging " + run,
                         "content": base64.b64encode(Path(package).read_bytes()).decode()}))
    new = version.get("id", "")
    require(ID.fullmatch(new) and new != old, "New staging version was not confirmed")

    healthy = False
    for _ in range(5):
        live = latest()
        require(live.get("id") == new, "Concurrent update detected. Automatic rollback stopped.")
        try:
            preserved = live.get("status") == "ACTIVE" and all(live.get(key) == value for key, value in settings.items())
            denied = json.loads(send(origin + "/cabinet/marketing/api", expected=(401,)))
            cabinet = send(origin + "/cabinet?marketing=7")
            healthy = preserved and "error" in denied and b'id="marketing"' not in cabinet
        except (RuntimeError, ValueError):
            healthy = False
        if healthy:
            print("Staging version verified:", new)
            return new
        sleep(3)

    require(latest().get("id") == new, "Concurrent update detected. Automatic rollback stopped.")
    restored = wait(cloud(API + "/versions", {**base, "versionId": old, "description": "Flowera staging rollback " + run}))
    require(ID.fullmatch(restored.get("id", "")) and latest().get("id") == restored["id"],
            "Rollback not confirmed. Check staging before retrying.")
    raise RuntimeError("Staging verification failed. Previous version restored; YDB data retained.")


if __name__ == "__main__":
    try:
        deploy(sys.argv[1], os.environ)
    except RuntimeError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Staging deployment stopped. Check its configuration and operation state.", file=sys.stderr)
        sys.exit(1)
