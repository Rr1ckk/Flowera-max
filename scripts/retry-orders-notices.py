"""Invoke the existing private, leased MAX retry handler without opening an order route."""
from pathlib import Path
import runpy
import urllib.error
from urllib.parse import urlencode

release = runpy.run_path(str(Path(__file__).with_name("release-orders-oidc.py")))
token = release["oidc"]()
fid = release["FID"]
request = release["request"]
try:
    query = urlencode({"functionId": fid, "tag": "$latest"})
    active = request(release["FUNCTION"] + "/versions:byTag?" + query, token)
    description = active.get("description", "")
    refs = {ref.get("environmentVariable") for ref in active.get("secrets", [])}
    standard = description.startswith("Flowera orders ") and not description.endswith("rollback")
    verified_order_restore = active.get("id") in {"d4eup5a5mdio8jcpr8r6", "d4ev96u3kag68mk5ludj"}
    if (active.get("functionId") != fid or active.get("status") != "ACTIVE" or
            not (standard or verified_order_restore) or
            "FLOWERA_ORDER_CONTROL_OWNER_PIN" in active.get("environment", {}) or
            not {"FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS"} <= refs):
        print("Skipped retry: no verified active order handler.")
        raise SystemExit(0)
    result = request("https://functions.yandexcloud.net/" + fid + "?integration=raw", token, {
        "messages": [{"event_metadata": {"event_type": "yandex.cloud.events.serverless.triggers.TimerMessage"}}]
    })
except urllib.error.HTTPError as error:
    raise SystemExit(f"Private retry invocation HTTP {error.code}.") from None
if result.get("statusCode") != 200 or result.get("body") != "OK":
    raise SystemExit("Private retry handler did not acknowledge the invocation.")
print("Private retry handler acknowledged; order and recipient data were not logged.")
