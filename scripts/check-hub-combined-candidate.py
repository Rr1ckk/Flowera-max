"""Offline composition of the previously checked editor and order-guard deltas.
Never use this script as a release or as evidence of live Gateway privacy.
"""
import argparse
import hashlib
from pathlib import Path
import runpy
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parent.parent
EDITOR = runpy.run_path(str(ROOT / "scripts/build-hub-editor-release-candidate.py"))
ORDER_HEAD = "ff8e94f23aa31c9640875c42b9ce030826ad7e83"
HUB_HEAD = "7c25720877ead5451cfaf9728b8ac98b631119cb"
LIVE_ICON_SHA = "4ba7633c2d9f3774b6196f4be71ff1a3ad9974a4baee2ad03f5a5a34638fe0bb"
EDITOR_SHA = "b5fc15651a41799f60969461f87556b3d587938c1a46003e768d4db60c3bcbbf"

def checked_head(path, expected):
    actual = subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"], text=True).strip()
    if actual != expected:
        raise ValueError("Pinned worktree differs")

def write_archive(path, mapping):
    with zipfile.ZipFile(path, "x", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name in sorted(mapping):
            meta = zipfile.ZipInfo(name, (2026, 12, 27, 0, 0, 0))
            meta.compress_type = zipfile.ZIP_DEFLATED
            meta.create_system = 3
            meta.external_attr = 0o100644 << 16
            z.writestr(meta, mapping[name], compresslevel=9)

def extract(mapping, target):
    target.mkdir()
    for name, contents in mapping.items():
        dest = target / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(contents)

def main(work):
    historical, draft = work / "hub-release", work / "order-review"
    checked_head(historical, HUB_HEAD)
    checked_head(draft, ORDER_HEAD)
    baseline, editor = work / "baseline.zip", work / "editor.zip"
    subprocess.run(["python3", str(historical / "scripts/build-hub-brand-cloud-candidate.py"),
                    str(baseline)], cwd=historical, check=True)
    digest = hashlib.sha256(baseline.read_bytes()).hexdigest()
    EDITOR["build"](baseline, editor, digest)
    if hashlib.sha256(editor.read_bytes()).hexdigest() != EDITOR_SHA:
        raise ValueError("Previously reviewed editor package differs; independent review required")
    base, before = (EDITOR["entries"](p.read_bytes()) for p in (baseline, editor))
    order = runpy.run_path(str(draft / "scripts/check-order-transition-hub-package.py"))
    order["CHECK"]["self_test"]()
    modules = set(order["EXPECTED"])
    if modules != {"cloud-orders.mjs", "order-service.mjs", "ydb-orders.mjs", "ydb-staff.mjs"}:
        raise ValueError("Unexpected order guard module set")
    proposed = order["overlay"](before, {name: (draft / "scripts" / name).read_bytes() for name in modules})
    if (set(proposed) - set(base) != EDITOR["ADDED"]
        or not set(base) <= set(proposed)
        or {name for name in base if base[name] != proposed[name]} != modules | {"index.js"}):
        raise ValueError("Combined archive changed outside independently reviewed deltas")
    # Release #147 made the icon-only ZIP the active baseline. Reconstruct the exact
    # artifact digest recorded by successful run 52281479780, not a guessed overlay.
    live_zip = work / "released-icon-baseline.zip"
    runpy.run_path(str(ROOT / "scripts/build-hub-icon-only-candidate.py"))["build"](baseline, live_zip, digest)
    if hashlib.sha256(live_zip.read_bytes()).hexdigest() != LIVE_ICON_SHA:
        raise ValueError("Released icon-only archive digest differs")
    live = EDITOR["entries"](live_zip.read_bytes())
    additions = EDITOR["ADDED"] - {"hub-icon-response.cjs", EDITOR["ICON"]}
    editor_overlay = runpy.run_path(str(ROOT / "scripts/build-orders-draft-candidate.py"))
    if (set(proposed) - set(live) != additions
        or not set(live) <= set(proposed)
        or {name for name in live if live[name] != proposed[name]} != modules | {"index.js"}
        or proposed["index.js"] != live["index.js"].replace(editor_overlay["OLD"], editor_overlay["NEW"], 1)
        or live["index.js"].count(editor_overlay["OLD"]) != 1):
        raise ValueError("Combined package differs unexpectedly from released icon baseline")
    print("PASS exact released icon baseline digest; icon bytes and decorator preserved, only reviewed editor/order deltas.")
    first, second = work / "combined-a.zip", work / "combined-b.zip"
    write_archive(first, proposed)
    write_archive(second, proposed)
    if first.read_bytes() != second.read_bytes() or EDITOR["entries"](first.read_bytes()) != proposed:
        raise ValueError("Combined archive reproducibility mismatch")
    print("Combined SHA256:", hashlib.sha256(first.read_bytes()).hexdigest())
    package = work / "package-test"
    extract(live, work / "baseline-test")
    extract(proposed, package)
    tests = {"made-to-order.test.mjs": draft, "catalog-marketing.test.mjs": draft,
             "ydb-staff.test.mjs": draft, "verify-hub-editor-release-candidate.mjs": ROOT,
             "ydb-catalog-drafts.integration.mjs": ROOT}
    for name, source in tests.items():
        (package / name).write_bytes((source / "scripts" / name).read_bytes())
    for name in ["check-order-version-compatibility.mjs", "check-hub-ydb-compatibility.mjs"]:
        (work / name).write_bytes((draft / "scripts" / name).read_bytes())
    subprocess.run(["node", "--test", "check-order-version-compatibility.mjs"], cwd=work, check=True)
    subprocess.run(["node", "--test", "made-to-order.test.mjs", "catalog-marketing.test.mjs"], cwd=package, check=True)
    subprocess.run(["node", "--test", "--test-name-pattern=only an empty recipient lookup",
                    "ydb-staff.test.mjs"], cwd=package, check=True)
    subprocess.run(["node", "verify-hub-editor-release-candidate.mjs"], cwd=package, check=True)
    print("Offline composition passed; test files are outside the candidate ZIP.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    main(parser.parse_args().work.resolve())
