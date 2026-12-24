"""Offline-only overlay on the reviewed #115 HUB branding package. No cloud calls."""
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
APPROVED = "ee8b217915e38f368fc1933a1c14ba57bace054a"
OLD_SOURCES = (
    "scripts/build-catalog-marketing-cloud-candidate.py",
    "scripts/catalog-marketing-reader.mjs",
    "scripts/catalog-marketing-page.mjs",
)
BRAND_APPROVED = "7c25720877ead5451cfaf9728b8ac98b631119cb"
BRAND_SOURCES = ("scripts/build-hub-brand-cloud-candidate.py", "scripts/cloud-cabinet-ui.mjs")
ADDED = {"google-search-console-reader.mjs", "google-search-console-panel.mjs"}
ANCHOR = 'import {catalogMarketingResponse} from "./catalog-marketing-page.mjs";'
REPLACEMENT = 'import {googleMarketingResponse as catalogMarketingResponse} from "./google-search-console-panel.mjs";'


def entries(path):
    with zipfile.ZipFile(path) as archive:
        names = [n for n in archive.namelist() if not n.endswith("/")]
        if len(names) != len(set(names)):
            raise SystemExit("Duplicate ZIP entries.")
        return {n: archive.read(n) for n in names}


def overlay(files):
    if not {"orders-entry.mjs", "catalog-marketing-page.mjs",
            "catalog-marketing-reader.mjs", "marketing-reader.mjs",
            "cloud-cabinet-ui.mjs"} <= files.keys() or ADDED & files.keys():
        raise SystemExit("Unexpected baseline archive.")
    text = files["orders-entry.mjs"].decode("utf-8")
    if text.count(ANCHOR) != 1:
        raise SystemExit("Reviewed routing anchor differs.")
    proposed = dict(files)
    proposed["orders-entry.mjs"] = text.replace(ANCHOR, REPLACEMENT).encode("utf-8")
    for name in ADDED:
        proposed[name] = (ROOT / "scripts" / name).read_bytes()
    if (set(proposed) - set(files) != ADDED
        or {n for n in files if files[n] != proposed[n]} != {"orders-entry.mjs"}):
        raise SystemExit("Unexpected candidate changes.")
    return proposed


def build(output=None):
    # Do not accidentally use a later unreviewed marketing source or change the
    # existing pinned release manifest. Future baseline changes need a new review.
    for name in OLD_SOURCES:
        previous = subprocess.check_output(["git", "show", APPROVED + ":" + name], cwd=ROOT)
        if previous != (ROOT / name).read_bytes():
            raise SystemExit("Reviewed marketing source changed; rebase a new candidate explicitly.")
    for name in BRAND_SOURCES:
        previous = subprocess.check_output(["git", "show", BRAND_APPROVED + ":" + name], cwd=ROOT)
        if previous != (ROOT / name).read_bytes():
            raise SystemExit("Reviewed HUB branding source changed; rebase explicitly.")
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        baseline = work / "hub-brand.zip"
        runpy.run_path(str(ROOT / BRAND_SOURCES[0]))["build"](baseline)
        proposed = overlay(entries(baseline))
        check = work / "check"
        check.mkdir()
        required = ADDED | {"orders-entry.mjs", "catalog-marketing-page.mjs",
                            "catalog-marketing-reader.mjs", "marketing-reader.mjs",
                            "cloud-cabinet-ui.mjs"}
        for name in required:
            (check / name).write_bytes(proposed[name])
            subprocess.run(["node", "--check", name], cwd=check, check=True)
        tests = ["google-search-console-reader.test.mjs", "google-search-console-panel.test.mjs"]
        for name in tests:
            (check / name).write_bytes((ROOT / "scripts" / name).read_bytes())
        subprocess.run(["node", "--test", *tests], cwd=check, check=True)
        subprocess.run(["node", "--input-type=module", "-e", """
import assert from 'node:assert/strict';
import {googleMarketingResponse} from './google-search-console-panel.mjs';
for(const id of ['owner','founder']) {
 const r=await googleMarketingResponse({actor:{id,role:'owner'},query:'days=7',read:async()=>null,readGoogle:async()=>({state:'no_data'})});
 assert.equal(r.statusCode,200);assert.match(r.body,/class="hub-word">HUB/);assert.match(r.body,/Google Поиск/);assert.match(r.body,/<footer class="fl-footer">Flowera HUB<\\/footer>/);
}
"""], cwd=check, check=True)
        target = Path(output).resolve() if output else work / "candidate.zip"
        with zipfile.ZipFile(target, "x", zipfile.ZIP_DEFLATED) as archive:
            for name, content in proposed.items():
                archive.writestr(name, content)
        if entries(target) != proposed:
            raise SystemExit("Candidate ZIP verification failed.")
    print("Offline only: two Google modules added; one route import changed; remaining package files unchanged.")


if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) == 2 else None)
