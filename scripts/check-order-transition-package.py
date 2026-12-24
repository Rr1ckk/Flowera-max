"""Offline comparison for PR #122 only; does not authorize or perform release."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
BASE = "7706793af62efb3ec178b63e431d1e6931d5013b"
# Reconstructed historical source, not a fresh observation of the running cloud.
ACTIVATION = "ff88cf4e2264d3f8148220f6f0369018c03f920e"
# Checkout SHA recorded in successful closed release run 49372518107.
# This is source provenance only; there is no fresh cloud version observation.
LAST_RELEASE_SOURCE = "b591c51d853cd7202b05668a8bbb1d5607f33e10"
EXPECTED = {
    "order-service.mjs": (
        "307429fc020a27db388e1c56178e55c07431f8f6b9d9c3789eb67866402e1059",
        "1b6cfeae8122fff82a955179f1e88bcbc1b8d6cfefa10bec9c6c2858e59687b9",
    ),
    "cloud-orders.mjs": (
        "e0a986b299c3c17af44c8399d6d24da99db42e9184d5c6a7239e871d737cdc07",
        "30b816d8650ebcc488b4a55e9be893cef4417ea0c2867597388cc4510c18a19e",
    ),
    "ydb-orders.mjs": (
        "29db542e21398cef0b07645e0752b038a27c8c5b8d93df1cfa08a2b3e7619406",
        "365a8c938559a75fe36c62f230897dc975bbc60e7ce9afd90364b7b04da4c173",
    ),
}
RELEASE_EXPECTED = {
    "cloud-cabinet-ui.mjs": (
        "1d27150ca510a3103f94a365c93fceeb8cf56778e01694445f0f01260dc5c0e1",
        "d51ef2788469aeee87c13c3d77c1b8f57c1f43070d2860ed8d730eaabe66c396",
    ),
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

BUILD_INPUTS = (
    "deploy/orders-baseline.json",
    "scripts/rebuild-orders-baseline.py",
    "scripts/build-orders-cloud-candidate.py",
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_archive(path):
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if not name.endswith("/")]
        if len(names) != len(set(names)):
            raise ValueError("Duplicate archive entry")
        return {name: archive.read(name) for name in names}


def verify_delta(before, after, expected):
    if set(before) != set(after):
        raise ValueError("Package entry set changed")
    changed = {name for name in before if before[name] != after[name]}
    if changed != set(expected):
        raise ValueError("Unexpected changed modules")
    for name, pair in expected.items():
        if (sha(before[name]), sha(after[name])) != pair:
            raise ValueError("Unexpected module digest: " + name)


def self_test():
    before = {"a": b"old", "b": b"same"}
    after = {"a": b"new", "b": b"same"}
    expected = {"a": (sha(b"old"), sha(b"new"))}
    verify_delta(before, after, expected)
    for old, new in [
        (before, {"a": b"new", "b": b"other"}),
        (before, {"a": b"new", "b": b"same", "extra": b"x"}),
        (before, {"a": b"new"}),
        (before, {"a": b"unreviewed", "b": b"same"}),
        ({"a": b"wrong baseline", "b": b"same"}, after),
        (before, before),
    ]:
        try:
            verify_delta(old, new, expected)
        except ValueError:
            pass
        else:
            raise AssertionError("Unexpected package was accepted")
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / "duplicate.zip"
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("a", "1")
                archive.writestr("a", "2")
        try:
            read_archive(path)
        except ValueError:
            pass
        else:
            raise AssertionError("Duplicate ZIP entry was accepted")
    print("Negative checks passed: extra/missing entry, unreviewed content, wrong baseline, empty delta, duplicate entry.")


def export_source(commit, work, name):
    destination = work / name
    destination.mkdir()
    tar = work / (name + ".tar")
    with tar.open("wb") as stream:
        subprocess.run(["git", "archive", "--format=tar", commit, "scripts", "deploy"],
                       cwd=ROOT, stdout=stream, check=True)
    subprocess.run(["tar", "-xf", str(tar), "-C", str(destination)], check=True)
    return destination


def show_delta(label, old, new):
    added = sorted(set(new) - set(old))
    removed = sorted(set(old) - set(new))
    changed = sorted(name for name in set(old) & set(new) if old[name] != new[name])
    print(label + ":")
    print("  added: " + (", ".join(added) or "none"))
    print("  removed: " + (", ".join(removed) or "none"))
    print("  changed: " + (", ".join(changed) or "none"))


def build():
    subprocess.run(["git", "merge-base", "--is-ancestor", BASE, "HEAD"], cwd=ROOT, check=True)
    subprocess.run(["git", "merge-base", "--is-ancestor", LAST_RELEASE_SOURCE, BASE], cwd=ROOT, check=True)
    git_dir = subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=ROOT, text=True).strip()
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        previous = export_source(BASE, work, "base")
        historical = export_source(ACTIVATION, work, "activation")
        released = export_source(LAST_RELEASE_SOURCE, work, "last-closed-release")
        for path in BUILD_INPUTS:
            if (previous / path).read_bytes() != (ROOT / path).read_bytes():
                raise SystemExit("Package builder or baseline manifest changed: " + path)
        baseline = work / "verified-old.zip"
        env = {**os.environ, "GIT_DIR": git_dir, "GIT_WORK_TREE": str(previous)}
        subprocess.run([sys.executable, "scripts/rebuild-orders-baseline.py", str(baseline)],
                       cwd=previous, env=env, check=True)
        old_zip, new_zip = work / "main.zip", work / "candidate.zip"
        subprocess.run([sys.executable, str(previous / "scripts/build-orders-cloud-candidate.py"),
                        str(baseline), str(old_zip)], check=True)
        subprocess.run([sys.executable, str(ROOT / "scripts/build-orders-cloud-candidate.py"),
                        str(baseline), str(new_zip)], check=True)
        old, new = read_archive(old_zip), read_archive(new_zip)
        verify_delta(old, new, EXPECTED)
        print("Exact PR #122 package delta verified: three expected module digests; every other entry identical.")
        # Historical comparison is diagnostic only. It never approves accumulated
        # drift and does not replace the original pickup-privacy release gate.
        source_zip = work / "activation.zip"
        hist_env = {**os.environ, "GIT_DIR": git_dir, "GIT_WORK_TREE": str(historical)}
        subprocess.run([sys.executable, "-c",
                        "import sys; sys.path.insert(0,'scripts'); from check_catalog_notice_support import build; build(sys.argv[1])",
                        str(source_zip)], cwd=historical, env=hist_env, check=True)
        active_source = read_archive(source_zip)
        show_delta("Cumulative source drift before this PR", active_source, old)
        show_delta("Cumulative source drift including this PR", active_source, new)
        # Re-run the exact historical pickup-privacy builder from the successful
        # closed release's checkout. It enforces its original exact delta gate.
        # Compare *every* entry against this reconstructed release, with separate
        # pinned before/after hashes for the complete five-module candidate delta.
        released_zip = work / "last-closed-release.zip"
        release_env = {**os.environ, "GIT_DIR": git_dir, "GIT_WORK_TREE": str(released)}
        subprocess.run([sys.executable, "scripts/check-pickup-privacy-package.py", str(released_zip)],
                       cwd=released, env=release_env, check=True)
        released_source = read_archive(released_zip)
        verify_delta(released_source, new, RELEASE_EXPECTED)
        show_delta("Pending changes since last successful closed-release source", released_source, new)
        print("Exact cumulative delta verified against recorded release checkout: five module digests; every other entry identical.")
        print("Source provenance only. No live version check or rollback performed. Original release gate remains unchanged; no ZIP retained or uploaded.")


if __name__ == "__main__":
    self_test()
    build()
