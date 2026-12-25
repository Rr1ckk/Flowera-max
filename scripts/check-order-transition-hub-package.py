"""Offline-only four-module overlay of the last known successful HUB release.

Run 50584842470 checkout 716c6be (20 Dec 2026). Never deploys, writes production YDB,
queries cloud metadata, sends notices or retains an archive. Optional isolated
integration targets ONLY a disposable localhost database. Historical source
provenance is not live version parity or approval to launch.
"""
import os
from pathlib import Path, PurePosixPath
import runpy
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
HUB_RELEASE_SOURCE = "716c6beb1058f67ae602fa3a92449f57ff36bb19"
EXPECTED = {
    "cloud-orders.mjs": (
        "560c42790876e8be1c4dc96860d19c553d7545d5b057df812451451921ace5a7",
        "30b816d8650ebcc488b4a55e9be893cef4417ea0c2867597388cc4510c18a19e",
    ),
    "order-service.mjs": (
        "307429fc020a27db388e1c56178e55c07431f8f6b9d9c3789eb67866402e1059",
        "1b6cfeae8122fff82a955179f1e88bcbc1b8d6cfefa10bec9c6c2858e59687b9",
    ),
    "ydb-orders.mjs": (
        "29db542e21398cef0b07645e0752b038a27c8c5b8d93df1cfa08a2b3e7619406",
        "365a8c938559a75fe36c62f230897dc975bbc60e7ce9afd90364b7b04da4c173",
    ),
    "ydb-staff.mjs": (
        "72595ba0321eca81e3f6b66b9682ad6133132e4cc41e0a3eaa55795f0a3b5327",
        "ff0d4a302589f5c5bf39437cfc36b2d5e99de8187bddfda4b48a87548b16c801",
    ),
}
PRESERVE = {
    "index.js", "orders-entry.mjs", "cloud-cabinet-ui.mjs",
    "catalog-marketing-reader.mjs", "catalog-marketing-page.mjs",
    "catalog-notices-runtime.mjs", "catalog-notices-core.mjs", "ydb-catalog-notices.mjs",
}
CHECK = runpy.run_path(str(ROOT / "scripts/check-order-transition-package.py"))
read_archive = CHECK["read_archive"]
verify_delta = CHECK["verify_delta"]
export_source = CHECK["export_source"]


# Human-reviewed transformations from the actual historical HUB archive modules.
# The pinned digests above remain mandatory. These independent, narrow anchors
# also prove that no unrelated changes (including pickup contact handling,
# recipient validation, database queries or login) are hidden in new digests.
REVIEWED_REPLACEMENTS = (
    ("order-service.mjs", "export function catalogOffers(catalog) {", "// The cabinet and persistence adapter share the same closed state machine.\n// In particular, terminal orders cannot release their reservation a second time.\nexport const orderTransitions = Object.freeze({\n  received: Object.freeze([\"confirmed\", \"cancelled\"]),\n  confirmed: Object.freeze([\"ready\", \"cancelled\"]),\n  ready: Object.freeze([\"courier\", \"delivered\", \"cancelled\"]),\n  courier: Object.freeze([\"delivered\", \"cancelled\"])\n});\nexport function canTransitionOrder(from, to) {\n  return typeof from === \"string\" && typeof to === \"string\" &&\n    Object.hasOwn(orderTransitions, from) && orderTransitions[from].includes(to);\n}\n\nexport function catalogOffers(catalog) {"),
    ("cloud-orders.mjs", "import {createOrderService, digestOrder, orderKey} from \"./order-service.mjs\";", "import {createOrderService, digestOrder, orderKey, orderTransitions as transitions, canTransitionOrder} from \"./order-service.mjs\";"),
    ("cloud-orders.mjs", "const transitions = {received:[\"confirmed\", \"cancelled\"], confirmed:[\"ready\", \"cancelled\"], ready:[\"courier\", \"delivered\", \"cancelled\"], courier:[\"delivered\", \"cancelled\"]};\n", ""),
    ("cloud-orders.mjs", "    const florist = configuredFlorist ?? notifications.florists?.[pending.employee];", "    // A confirmed empty lookup permits the existing legacy route, if any.\n    // An ambiguous/invalid identity (null) must remain unresolved, not silently\n    // select a potentially stale recipient. A positive database route wins.\n    const legacyFlorist = pending.employee ? notifications.florists?.[pending.employee] : undefined;\n    const florist = configuredFlorist === null ? undefined :\n      configuredFlorist === false ? legacyFlorist : configuredFlorist ?? legacyFlorist;"),
    ("cloud-orders.mjs", "    if (failures.length || (pending.employee && !florist) || new Set(notifications.owners.filter(Boolean)).size < 2) throw Error(\"Pending delivery\");", "    if (failures.length || (pending.employee && configuredFlorist !== false && !florist) || new Set(notifications.owners.filter(Boolean)).size < 2) throw Error(\"Pending delivery\");"),
    ("cloud-orders.mjs", "    if (!Object.hasOwn(transitions, from) || !transitions[from].includes(to)) return html(400, \"Недопустимый статус.\");", "    if (!canTransitionOrder(from, to)) return html(400, \"Недопустимый статус.\");"),
    ("ydb-orders.mjs", "import {randomUUID} from \"node:crypto\";", "import {randomUUID} from \"node:crypto\";\nimport {canTransitionOrder} from \"./order-service.mjs\";"),
    ("ydb-orders.mjs", "    async transition({session, id, from, to}) {", "    async transition({session, id, from, to}) {\n      if (!canTransitionOrder(from, to)) return false;"),
    ("ydb-staff.mjs", "  if(rows.length!==1||typeof rows[0].identity!=='string'||!rows[0].identity.startsWith(noticePrefix))return null;", "  // A successful empty lookup means browser-only. Keep ambiguous routes pending.\n  if(rows.length===0)return false;\n  if(rows.length!==1||typeof rows[0].identity!=='string'||!rows[0].identity.startsWith(noticePrefix))return null;"),
)


def verify_reviewed_delta(before, after):
    expected = {name: before[name].decode("utf-8") for name in EXPECTED}
    for name, old, new in REVIEWED_REPLACEMENTS:
        if expected[name].count(old) != 1:
            raise ValueError("Reviewed HUB change anchor differs: " + name)
        expected[name] = expected[name].replace(old, new, 1)
    for name, content in expected.items():
        if content.encode("utf-8") != after[name]:
            raise ValueError("Unexpected change outside reviewed HUB edits: " + name)


def overlay(before, source):
    if not PRESERVE <= set(before) or not set(EXPECTED) <= set(before):
        raise ValueError("Reviewed HUB archive lacks required modules")
    if set(source) != set(EXPECTED):
        raise ValueError("Overlay must contain exactly the four approved candidates")
    proposed = {**before, **source}
    verify_delta(before, proposed, EXPECTED)
    verify_reviewed_delta(before, proposed)
    return proposed


def build(*, isolated_ydb=False):
    subprocess.run(["git", "merge-base", "--is-ancestor", HUB_RELEASE_SOURCE, "HEAD"], cwd=ROOT, check=True)
    git_dir = subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=ROOT, text=True).strip()
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        historical = export_source(HUB_RELEASE_SOURCE, work, "hub-release")
        env = {**os.environ, "GIT_DIR": git_dir, "GIT_WORK_TREE": str(historical)}
        baseline = work / "hub-recorded.zip"
        subprocess.run([sys.executable, "scripts/build-hub-brand-cloud-candidate.py", str(baseline)],
                       cwd=historical, env=env, check=True)
        before = read_archive(baseline)
        proposed = overlay(before, {name: (ROOT / "scripts" / name).read_bytes() for name in EXPECTED})
        candidate = work / "candidate.zip"
        with zipfile.ZipFile(candidate, "x", zipfile.ZIP_DEFLATED) as archive:
            for name, contents in proposed.items():
                archive.writestr(name, contents)
        if read_archive(candidate) != proposed:
            raise ValueError("Candidate archive read-back mismatch")
        verify_delta(before, read_archive(candidate), EXPECTED)
        print("Exact HUB-based delta verified: four changed modules; no added or removed entries.")
        print("Nine reviewed source edits match; all remaining bytes in four modules unchanged.")
        print("Login/HUB UI, marketing entrypoint and analytics modules, and notice runtime/queue unchanged byte-for-byte.")

        # Run existing synthetic tests against the extracted candidate, rather
        # than the repository's pre-overlay modules. Test files are not packaged.
        package = work / "package-test"
        baseline_package = work / "baseline-test"
        for target_dir, entries in ((baseline_package, before), (package, proposed)):
            target_dir.mkdir()
            for name, contents in entries.items():
                path = PurePosixPath(name)
                if path.is_absolute() or ".." in path.parts or "\\" in name:
                    raise ValueError("Unexpected archive path")
                target = target_dir / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(contents)
        # Compare both extracted archives; test harness never enters the ZIP.
        compatibility = work / "order-version-compatibility.test.mjs"
        compatibility.write_bytes((ROOT / "scripts/check-order-version-compatibility.mjs").read_bytes())
        subprocess.run(["node", "--test", compatibility.name], cwd=work, check=True)
        for test in ("made-to-order.test.mjs", "catalog-marketing.test.mjs", "ydb-staff.test.mjs"):
            (package / test).write_bytes((ROOT / "scripts" / test).read_bytes())
        subprocess.run(["node", "--test", "made-to-order.test.mjs", "catalog-marketing.test.mjs"],
                       cwd=package, check=True)
        # Source-only staff UI tests assert the obsolete overview link; the
        # actual historical HUB builder already verifies marketed role links.
        # Run the recipient semantics test specifically on the candidate YDB adapter.
        subprocess.run(["node", "--test", "--test-name-pattern=only an empty recipient lookup",
                        "ydb-staff.test.mjs"], cwd=package, check=True)
        print("Candidate package synthetic tests passed; no database, MAX or analytics API called.")
        if isolated_ydb:
            # The integration test uses the historical migration definitions;
            # prevent unreviewed changes to order schema in the draft.
            for ddl in ("flowera-orders.yql", "flowera-orders-launch.yql"):
                path = Path("deploy") / ddl
                if (historical / path).read_bytes() != (ROOT / path).read_bytes():
                    raise ValueError("Unexpected order schema change: " + ddl)
            harness = work / "check-hub-ydb-compatibility.mjs"
            harness.write_bytes((ROOT / "scripts" / harness.name).read_bytes())
            local_env = {key: os.environ[key] for key in ("PATH", "HOME", "NODE_PATH") if key in os.environ}
            subprocess.run(["node", harness.name], cwd=work, env=local_env, timeout=180, check=True)
    print("Source reconstruction only. Live metadata/rollback and Gateway privacy unverified. No archive retained.")


if __name__ == "__main__":
    CHECK["self_test"]()
    if sys.argv[1:] not in ([], ["--isolated-ydb"]):
        raise SystemExit("Expected no arguments or --isolated-ydb")
    build(isolated_ydb=sys.argv[1:] == ["--isolated-ydb"])
