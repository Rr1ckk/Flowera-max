"""Offline ZIP for a distinct, private function. No API calls or credentials."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile

ROOT = Path(__file__).resolve().parent
MODULES = ("flowwow-fallback-private", "flowwow-fallback-runtime", "flowwow-fallback-runner",
           "flowwow-fallback-state", "flowwow-fallback-http", "flowwow-fallback-policy",
           "flowwow-fallback-app-auth", "flowwow-fallback-dispatch", "flowwow-fallback-token",
           "flowwow-previous-draft-guard", "catalog-edit-core", "ydb-flowwow-fallback")
ENTRY = b"""'use strict';
const sdk = require('ydb-sdk');
const target = Object.freeze(require('./target.json'));
exports.handler = async (event, context) => {
  const {privateHandler} = await import('./flowwow-fallback-private.mjs');
  const {createOrderQuery:query} = await import('./transaction.mjs');
  const result = await privateHandler({target,sdk,query})(event,context);
  console.log(JSON.stringify({action:result.action,reason:result.reason}));
  return result;
};
"""


def checked(file, digest):
    data = file.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unreviewed source")
    return data


def build(target, notice, output):
    if (set(target) != {"folder","database","trigger","appId","installationId"} or
            not all(isinstance(v, str) for v in target.values()) or
            not all(re.fullmatch("[a-z0-9]{20}", target[k]) for k in ("folder","database","trigger")) or
            target["folder"] == "b1gjt1k44vium5o01gkh" or
            not all(re.fullmatch("[1-9][0-9]{0,19}", target[k]) for k in ("appId","installationId"))):
        raise ValueError("Invalid isolated target")
    files = {name+".mjs": (ROOT/(name+".mjs")).read_bytes() for name in MODULES}
    # Reuse the reviewed transaction helper without shipping any order or staff SQL.
    source = checked(ROOT/"ydb-orders.mjs",
                     "29db542e21398cef0b07645e0752b038a27c8c5b8d93df1cfa08a2b3e7619406")
    transaction, marker, _ = source.partition(b"\nconst principal =")
    if not marker or b"flowera_" in transaction or b"staff_" in transaction:
        raise ValueError("Unexpected transaction module")
    files["transaction.mjs"] = transaction
    files["target.json"] = json.dumps(target,sort_keys=True).encode()
    files["index.js"] = ENTRY
    # PR 82 supplies the same pinned SDK. Never include the notice worker itself.
    files["package.json"] = checked(notice/"package.json",
        "448fe6c67877656000991cbce29cc6e65db3ab5affbe371366dbd31b05393318")
    files["package-lock.json"] = checked(notice/"package-lock.json",
        "99bbe5bbe65edecc3b998646ebcf78a2499156d445091d1483f3407c7f41c438")
    with zipfile.ZipFile(output, "x") as archive:
        for name, data in sorted(files.items()):
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    return hashlib.sha256(output.read_bytes()).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("notice_worker", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(build(json.loads(args.target.read_text()), args.notice_worker, args.output))
