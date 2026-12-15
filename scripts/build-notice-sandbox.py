"""Offline-only transformation of the reviewed 59819a4 source ZIP. Never deploys."""
import argparse
import hashlib
import io
from pathlib import Path
import re
import zipfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("source",type=Path)
parser.add_argument("output",type=Path)
parser.add_argument("--folder",required=True)
parser.add_argument("--database",required=True)
args = parser.parse_args()
if (not all(re.fullmatch(r"[a-z0-9]{20}",v) for v in (args.folder,args.database))
        or args.folder == "b1gjt1k44vium5o01gkh"):
    parser.error("Use an isolated test folder and database")
raw = args.source.read_bytes()
if hashlib.sha256(raw).hexdigest() != "9e8914038fd64aa0f95b1942b37a29a67e9d28d8740a1750bd4543b0fdde6f6c":
    raise SystemExit("Unreviewed source archive")
with zipfile.ZipFile(io.BytesIO(raw)) as z:
    files = {n:z.read(n).decode() for n in z.namelist() if not n.startswith("max-")
             and n != "catalog-notices-runtime.mjs"}
files["notice-sandbox.mjs"] = Path(__file__).with_name("notice-sandbox.mjs").read_text()
files["cloud-orders.mjs"] = files["cloud-orders.mjs"].replace("./max-order-inbox.mjs","./notice-sandbox.mjs")
worker = files["notice-worker.mjs"].replace("./catalog-notices-runtime.mjs","./notice-sandbox.mjs")
worker = worker.replace('import {createMaxSender} from "./max-order-inbox.mjs";',
                        'import {createMaxSender,snapshot} from "./notice-sandbox.mjs";')
worker = worker.replace("env,fetchImpl=fetch","env").replace(
    "token=>createMaxSender({token,fetchImpl})","()=>createMaxSender({mode:env.SIMULATION})")
worker = worker.replace("makeSender(env.FLOWERA_BOT_TOKEN)","makeSender()")
worker = worker[:worker.index("      const response =")] + worker[worker.index("      const result ="):]
files["notice-worker.mjs"] = worker.replace("await response.json()","snapshot()")
entry = files["index.js"]
entry = entry.replace("const env = process.env;", """const source = process.env;
  if (source.YDB_ENDPOINT || source.NOTICE_YDB_ENDPOINT || source.NOTICE_YDB_DATABASE ||
      source.TIMER_FOLDER_ID !== "FOLDER_ID" || source.SANDBOX_MARKER !== "synthetic-only" ||
      Object.keys(source).some(k=>k.startsWith("FLOWERA_"))) return {statusCode:403,body:"Denied"};
  const env = {
    TIMER_FOLDER_ID:"FOLDER_ID",MAX_TRIGGER_ID:source.MAX_TRIGGER_ID,CATALOG_TRIGGER_ID:source.CATALOG_TRIGGER_ID,
    SIMULATION:source.SIMULATION,FLOWERA_NOTICE_CLOCK:"approved",
    FLOWERA_CATALOG_NOTICES_ENABLED_SINCE:"2020-01-01T00:00:00Z",
    CABINET_ORIGIN:"https://example.invalid",NOTICE_YDB_ENDPOINT:"grpcs://ydb.serverless.yandexcloud.net:2135",
    NOTICE_YDB_DATABASE:"/ru-central1/FOLDER_ID/DB_ID"
  };""".replace('"FOLDER_ID"', '"'+args.folder+'"').replace('/FOLDER_ID/DB_ID','/'+args.folder+'/'+args.database))
entry = entry[:entry.index("    if (env.YDB_ENDPOINT")] + entry[entry.index("    const {processTick}"):]
files["index.js"] = entry
files["catalog-notices-core.mjs"] = files["catalog-notices-core.mjs"].replace(
    "https://rr1ckk.github.io/Flowera-max/manager.html","https://example.invalid/")
for name, text in files.items():
    if name.endswith((".js",".mjs")) and re.search(
            r"max\.ru|github\.io|max-order-inbox|max-tls|FLOWERA_BOT_TOKEN|\bfetch\w*|node:(?:http|net|tls|child_process)",text.replace('import {isIP} from "node:net";',""),re.I):
        raise SystemExit("Forbidden transport or configuration in "+name)
with zipfile.ZipFile(args.output,"x") as archive:
    for name,text in files.items():
        item = zipfile.ZipInfo(name)
        item.external_attr = 0o100644 << 16
        archive.writestr(item,text.encode(),compress_type=zipfile.ZIP_DEFLATED)
