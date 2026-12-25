"""Overlay the closed catalog draft editor on an already reviewed HUB package. Offline only."""
import argparse
import hashlib
import hmac
import io
from pathlib import Path
import re
import zipfile

ADDED = ("orders-catalog-draft-entry.mjs", "catalog-draft-api.mjs",
         "catalog-draft-core.mjs", "catalog-edit-core.mjs",
         "ydb-catalog-drafts.mjs", "catalog-draft-page.mjs")
OLD = b"const {routeOrders}=await import('./orders-entry.mjs');"
NEW = b"const {routeOrders}=await import('./orders-catalog-draft-entry.mjs');"

def read_entries(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = [name for name in archive.namelist() if not name.endswith("/")]
        if len(names) != len(set(names)):
            raise SystemExit("Duplicate candidate archive entry.")
        return {name: archive.read(name) for name in names}

def build(baseline, output, baseline_sha256):
    # The caller must establish provenance (approved release or pinned offline rebuild)
    # before supplying the hash; the hash itself does not establish approval.
    baseline_bytes = baseline.read_bytes()
    if not re.fullmatch(r"[a-f0-9]{64}", baseline_sha256) or not hmac.compare_digest(
        hashlib.sha256(baseline_bytes).hexdigest(), baseline_sha256
    ):
        raise SystemExit("Reviewed HUB baseline SHA-256 differs.")
    files = read_entries(baseline_bytes)
    required = {"index.js", "orders-entry.mjs", "cloud-cabinet-ui.mjs",
                "catalog-marketing-reader.mjs", "catalog-marketing-page.mjs"}
    if not required <= files.keys() or set(ADDED) & files.keys():
        raise SystemExit("Expected unmodified HUB marketing baseline.")
    if (files["index.js"].count(OLD) != 1
        or b'hub-lockup' not in files["index.js"]
        or b'hub-word' not in files["cloud-cabinet-ui.mjs"]
        or b'view=marketing' not in files["cloud-cabinet-ui.mjs"]
        or b'catalogMarketingResponse' not in files["orders-entry.mjs"]):
        raise SystemExit("Reviewed HUB or marketing anchors differ.")
    proposed = dict(files)
    proposed["index.js"] = files["index.js"].replace(OLD, NEW, 1)
    scripts = Path(__file__).resolve().parent
    for name in ADDED:
        proposed[name] = (scripts / name).read_bytes()
    if set(proposed) - set(files) != set(ADDED) or {n for n in files if files[n] != proposed[n]} != {"index.js"}:
        raise SystemExit("Unexpected HUB archive changes.")
    with zipfile.ZipFile(output, "x", zipfile.ZIP_DEFLATED) as archive:
        for name, content in proposed.items():
            archive.writestr(name, content)
    if read_entries(output.read_bytes()) != proposed:
        raise SystemExit("Candidate archive verification failed.")
    print("Verified: HUB and marketing preserved byte-for-byte; only index routing and six private draft modules changed.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline-sha256", required=True)
    args = parser.parse_args()
    build(args.baseline, args.output, args.baseline_sha256)
