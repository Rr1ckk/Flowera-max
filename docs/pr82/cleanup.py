"""One isolated folder. No dynamic target or deadline in the event."""
import json
import os
import time
from urllib.request import Request, urlopen


def api(token, target, method):
    req = Request(target, method=method, headers={"Authorization": "Bearer " + token})
    with urlopen(req, timeout=4) as response:
        return json.load(response)


def handler(event, context):
    cfg = os.environ
    folder, run = cfg["TARGET"], cfg["RUN"]
    start = int(cfg["EXPIRES"])
    now = time.time()
    if now < start or now > start + 1200:
        return {"statusCode": 403}
    messages = event.get("messages", [])
    if len(messages) != 1:
        return {"statusCode": 403}
    meta = messages[0]["event_metadata"]
    if (meta["event_type"] != "yandex.cloud.events.serverless.triggers.TimerMessage"
            or meta["cloud_id"] != cfg["CLOUD"] or meta["folder_id"] != folder
            or messages[0]["details"]["payload"] != run):
        return {"statusCode": 403}
    url = "https://resource-manager.api.cloud.yandex.net/resource-manager/v1/folders/" + folder
    token = context.token["access_token"]
    info = api(token, url, "GET")
    if (info["id"] != folder or info["cloudId"] != cfg["CLOUD"]
            or info["name"] != run + "-folder" or info["labels"]["pr82"] != run
            or info["labels"]["expires"] != str(start)):
        return {"statusCode": 403}
    if info["status"] == "ACTIVE":
        op = api(token, url + "?deleteAfter=1970-01-01T00:00:00Z", "DELETE")
        if not op.get("id") or "error" in op:
            raise RuntimeError("deletion not accepted")
    return {"statusCode": 200}
