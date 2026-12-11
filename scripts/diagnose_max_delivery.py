"""One standalone MAX message from the OIDC runner, with redacted output."""
import json
import os
from pathlib import Path
import re
import urllib.error
from urllib.parse import urlencode
import urllib.request

API = "https://platform-api2.max.ru"
ERROR_CODES = {
    "auth.required", "auth.invalid", "access.denied", "chat.not.found", "chat.denied",
    "user.not.found", "bot.not.found", "bot.blocked", "proto.payload", "request.invalid",
    "rate.limit", "too.many.requests", "internal.error", "service.unavailable",
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def call(url, authorization=None, payload=None):
    headers = {}
    if authorization is not None:
        headers["Authorization"] = authorization
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode()
    request = urllib.request.Request(url, data=data, headers=headers)
    try:
        response = urllib.request.build_opener(NoRedirect()).open(request, timeout=12)
    except urllib.error.HTTPError as error:
        response = error
    except OSError:
        return None, {}
    with response:
        try:
            value = json.loads(response.read(65536))
        except (ValueError, OSError):
            value = {}
        return response.status, value if isinstance(value, dict) else {}


def report(label, status, body):
    code = body.get("code")
    diagnostic = code if isinstance(code, str) and code in ERROR_CODES else (
        "UNRECOGNIZED_ERROR" if status is not None and status >= 400 else "-"
    )
    print(f"{label}: HTTP {status or 'unavailable'}; code {diagnostic}", flush=True)


def diagnose(iam_token, secret_id, secret_version):
    try:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        recipient = event.get("inputs", {}).get("diagnostic_recipient", "")
    except (ValueError, OSError, AttributeError):
        raise SystemExit("Could not read the private diagnostic dispatch input.") from None
    if not isinstance(recipient, str) or not re.fullmatch(r"[1-9][0-9]{0,15}", recipient):
        raise SystemExit("Valid diagnostic recipient required.")

    status, data = call(API + "/me")
    report("MAX from GitHub hosted runner, unauthenticated GET /me", status, data)

    payload_url = "https://payload.lockbox.api.cloud.yandex.net/lockbox/v1/secrets/" + secret_id + "/payload?"
    status, data = call(payload_url + urlencode({"versionId": secret_version}), "Bearer " + iam_token)
    print(f"Order Lockbox payload access: HTTP {status or 'unavailable'}", flush=True)
    if status != 200:
        raise SystemExit("The OIDC identity could not read the order credentials. Authenticated MAX calls were not made.")
    if data.get("versionId") != secret_version:
        raise SystemExit("Lockbox returned an unexpected secret version.")
    values = {entry.get("key"): entry.get("textValue") for entry in data.get("entries", [])}
    token = values.get("FLOWERA_BOT_TOKEN")
    owners = values.get("FLOWERA_ORDER_OWNER_IDS")
    if not isinstance(token, str) or not token or re.search(r"\s", token):
        raise SystemExit("The configured MAX bot credential has an invalid format.")
    if not isinstance(owners, str) or recipient not in {value.strip() for value in owners.split(",")}:
        raise SystemExit("The diagnostic destination is not configured as an order owner.")
    print("The supplied destination matches a configured order owner.")

    status, bot = call(API + "/me", token)
    report("Authenticated MAX GET /me", status, bot)
    labels = [bot.get(field) for field in ("name", "first_name", "username")]
    is_flowera = any(isinstance(label, str) and "flowera" in label.lower() for label in labels)
    if status != 200 or bot.get("is_bot") is not True or not is_flowera:
        raise SystemExit("GET /me did not verify the Flowera bot identity.")
    print("MAX verified the Flowera bot identity.")

    status, result = call(
        API + "/messages?" + urlencode({"user_id": recipient, "disable_link_preview": "true"}),
        token, {"text": "Flowera: проверка доставки уведомлений. Это тестовое сообщение без заказа."})
    report("Standalone MAX POST /messages", status, result)
    message = result.get("message")
    mid = message.get("body", {}).get("mid") if isinstance(message, dict) else None
    if status is None or not 200 <= status < 300 or not isinstance(mid, str) or not mid:
        raise SystemExit("MAX did not acknowledge a standalone message.")
    destination = message.get("recipient", {}).get("user_id")
    if destination is not None and str(destination) != recipient:
        raise SystemExit("MAX returned an unexpected message destination.")
    print("MAX acknowledged the standalone message sent to the verified owner destination.")
