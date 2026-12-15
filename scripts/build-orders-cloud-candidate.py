"""Add orders to an existing Flowera cabinet package. Offline build."""
import argparse
import pathlib
import re
import zipfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("baseline", type=pathlib.Path, help="Verified existing cabinet function ZIP")
parser.add_argument("output", type=pathlib.Path, help="New ZIP path")
parser.add_argument("--notice-worker", action="store_true", help="Build private timer-only entry point")
args = parser.parse_args()

root = pathlib.Path(__file__).resolve().parent.parent
with zipfile.ZipFile(args.baseline) as archive:
    files = {name: archive.read(name) for name in archive.namelist() if not name.endswith("/")}

source = files["index.js"].decode()
if not all(re.search(pattern, source) for pattern in (
    r"function tokenOf\(", r"function makeStore\(", r"const redirect=",
    r"async attempt\(", r"exports\.handler=async\(event,context\)",
)):
    raise SystemExit("Unrecognized cabinet package. No archive created.")

old = "return await route(event,makeStore(q=>driver.tableClient.withSession(s=>s.executeQuery(q)),s=>TypedData.createNativeObjects(s)),origin);"
if source.count(old) != 1:
    raise SystemExit("Cabinet YDB entry point changed. No archive created.")

source = source.replace(old, """const query=q=>driver.tableClient.withSession(s=>s.executeQuery(q));
 const baseStore=makeStore(query,s=>TypedData.createNativeObjects(s));
 const {routeOrders}=await import('./orders-entry.mjs');
 return await routeOrders({event,driver,baseStore,origin,tokenOf,route,reply,redirect,cookie});""")
if args.notice_worker:
    source = source.replace("routeOrders({event,driver,", "routeOrders({noticeWorker:true,event,driver,")
    if source.count("noticeWorker:true") != 1:
        raise SystemExit("Missing worker gate")
files["index.js"] = source.encode()
for name in ("orders-entry.mjs", "notice-clock.mjs", "cloud-cabinet-ui.mjs", "order-service.mjs", "cloud-orders.mjs", "ydb-orders.mjs",
             "ydb-staff.mjs", "password-auth.mjs", "cloud-staff-page.mjs", "cloud-founder-setup.mjs", "finance-page.mjs", "finance-core.mjs", "access-policy.mjs", "ydb-finance.mjs", "max-order-inbox.mjs", "max-tls.mjs", "max-russiantrustedca.pem",
             "catalog-notices-runtime.mjs", "catalog-notices-core.mjs", "ydb-catalog-notices.mjs"):
    files[name] = (root / "scripts" / name).read_bytes()

with zipfile.ZipFile(args.output, "x", zipfile.ZIP_DEFLATED) as archive:
    for name, content in files.items():
        archive.writestr(name, content)
