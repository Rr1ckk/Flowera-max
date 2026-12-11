"""Read-only OIDC diagnostics for the Flowera release incident."""
import re
import urllib.error
from urllib.parse import urlencode

FUNCTION_ID = "d4ebrvmkuoghtbka22dc"
FOLDER = "b1gjt1k44vium5o01gkh"
TEST_VERSION = "d4e2egcp0meg5ljm6c14"
BASELINE = "d4e7s3e25j3tutrjcq6b"
ID = r"[a-z0-9]{20}"


def inspect(label, call):
    try:
        return call()
    except urllib.error.HTTPError as error:
        print(f"{label}: HTTP {error.code}")
    except (OSError, ValueError):
        print(f"{label}: response unavailable")
    return {}


def operation_reason(operation):
    error = operation.get("error", {})
    code = error.get("code")
    message = (str(error.get("message", "")) + " " + str(error.get("details", ""))).lower()
    reasons = [label for keyword, label in (("quota", "quota"), ("rate limit", "rate limit"),
               ("throttl", "throttling"), ("too many", "too many requests"),
               ("concurrent", "concurrent operation"), ("exhausted", "resource exhausted"))
               if keyword in message]
    return f"code={code if isinstance(code, int) else '-'}; reason categories={', '.join(reasons) or '-'}"


def diagnose(token, current, cloud, request):
    test = inspect("Test version metadata", lambda: cloud("/versions/" + TEST_VERSION))
    if test.get("functionId") != FUNCTION_ID or test.get("status") != "ACTIVE":
        test = {}
    control_tags = [tag for tag in test.get("tags", [])
                    if isinstance(tag, str) and re.fullmatch(r"[a-zA-Z0-9_$-]{1,64}", tag)]
    print(f"Test version active and belongs to cabinet: {bool(test)}; invokable tags={len(control_tags)}")
    print("Test version is latest:", current.get("id") == TEST_VERSION)
    for label, data in (("current", current), ("test", test)):
        size = str(data.get("imageSize", ""))
        if size.isdigit():
            print(f"{label} version imageSize={size}")
    versions = inspect("Version inventory", lambda: cloud("/versions?" + urlencode(
        {"functionId": FUNCTION_ID, "pageSize": 100})))
    if "versions" in versions:
        print(f"Versions listed: {len(versions['versions'])}; more pages={bool(versions.get('nextPageToken'))}")

    operations = inspect("Function operations", lambda: cloud(
        f"/functions/{FUNCTION_ID}/operations?pageSize=100"))
    if "operations" in operations:
        items = operations["operations"]
        print(f"Function operations listed={len(items)}; pending={sum(not op.get('done') for op in items)}")
        for op in items:
            stamp = op.get("createdAt", "")
            if isinstance(stamp, str) and re.fullmatch(r"2026-12-11T11:[0-5][0-9]:[0-5][0-9](?:\.[0-9]+)?Z", stamp):
                names = ("create", "tag", "delete", "update")
                description = str(op.get("description", "")).lower()
                action = next((name for name in names if name in description), "unspecified")
                print(f"Function operation at {stamp}: {action}; done={bool(op.get('done'))}; {operation_reason(op)}")

    folder = inspect("Folder metadata", lambda: request(
        "https://resource-manager.api.cloud.yandex.net/resource-manager/v1/folders/" + FOLDER, token))
    cloud_id = folder.get("cloudId", "")
    if re.fullmatch(ID, cloud_id):
        quota_api = "https://quota-manager.api.cloud.yandex.net/quota-manager/v1/quotaLimits"
        services = inspect("Quota service discovery", lambda: request(
            quota_api + "/services?resourceType=resource-manager.cloud&pageSize=100", token))
        service_names = [item.get("id", "") for item in services.get("services", [])
                         if re.fullmatch(r"(?:serverless[.-])?functions", item.get("id", ""))]
        service = service_names[0] if len(service_names) == 1 else "serverless.functions"
        quota_url = quota_api + "?" + urlencode(
            {"resource.id": cloud_id, "resource.type": "resource-manager.cloud", "service": service,
             "pageSize": 100})
        quota = inspect("Cloud Functions quota list", lambda: request(quota_url, token))
        limits = quota.get("quotaLimits", [])
        print(f"Cloud Functions quota entries visible: {len(limits)}")
        for item in limits:
            name = item.get("quotaId", "")
            if re.fullmatch(r"[a-z0-9._-]{1,120}", name):
                values = [str(item.get(key, "-")) for key in ("usage", "limit")]
                values = [value if re.fullmatch(r"-|[0-9]+(?:\.[0-9]+)?", value) else "-" for value in values]
                print(f"Cloud Functions quota {name}: usage={values[0]} limit={values[1]}")
    else:
        print("Cloud identifier unavailable for quota query.")

    for target, tag in [("current", None), *[("test", tag) for tag in control_tags]]:
        url = f"https://functions.yandexcloud.net/{FUNCTION_ID}?integration=raw"
        if tag is not None:
            url += "&" + urlencode({"tag": tag})
        for method, path in (("GET", "/cabinet"), ("GET", "/cabinet/orders"), ("OPTIONS", "/api/orders")):
            event = {"version": "2.0", "rawPath": path,
                     "requestContext": {"http": {"method": method, "sourceIp": "192.0.2.42"}},
                     "headers": {"origin": "https://rr1ckk.github.io"}}
            label = f"Private {target} {method} {path}"
            response = inspect(label, lambda: request(url, token, event))
            status = response.get("statusCode")
            if isinstance(status, int):
                print(f"{label}: application HTTP {status}; legacy route fallback={response.get('body') == 'Not found'}")

    log_options = test.get("logOptions", {})
    if test and not log_options.get("disabled"):
        destination = log_options.get("logGroupId", "")
        if not re.fullmatch(ID, destination):
            groups = inspect("Cabinet log-group metadata", lambda: request(
                "https://logging.api.cloud.yandex.net/logging/v1/logGroups?" +
                urlencode({"folderId": FOLDER, "filter": 'name = "default"'}), token))
            defaults = [item.get("id", "") for item in groups.get("groups", groups.get("logGroups", []))
                        if item.get("name") == "default"]
            destination = defaults[0] if len(defaults) == 1 else ""
        if re.fullmatch(ID, destination):
            read_incident_logs(token, destination, current.get("id", ""))
        else:
            print("Incident log group unavailable.")
    print("Read-only diagnosis complete.")


def read_incident_logs(token, group, restored):
    import grpc
    from google.protobuf.timestamp_pb2 import Timestamp
    from yandex.cloud.logging.v1.log_reading_service_pb2 import Criteria, ReadRequest
    from yandex.cloud.logging.v1.log_reading_service_pb2_grpc import LogReadingServiceStub

    since, until = Timestamp(), Timestamp()
    since.FromJsonString("2026-12-11T11:13:00Z")
    until.FromJsonString("2026-12-11T11:14:00Z")
    criteria = Criteria(log_group_id=group, resource_ids=[FUNCTION_ID],
                        since=since, until=until, page_size=200)
    try:
        with grpc.secure_channel("reader.logging.yandexcloud.net:443", grpc.ssl_channel_credentials()) as channel:
            result = LogReadingServiceStub(channel).Read(
                ReadRequest(criteria=criteria), metadata=(("authorization", "Bearer " + token),), timeout=10)
    except grpc.RpcError as error:
        print("Incident function logs: " + error.code().name)
        return

    print(f"Incident function logs: {len(result.entries)} entries; more pages={bool(result.next_page_token)}")
    for label, version_id in (("baseline", BASELINE), ("test", TEST_VERSION), ("restored", restored)):
        if not version_id:
            continue
        hits = [entry for entry in result.entries if version_id in str(entry.json_payload)]
        print(f"Incident log records referencing {label} version: {len(hits)}")
        for entry in hits[:10]:
            print(f"Incident {label} version log timestamp: {entry.timestamp.ToJsonString()}")
