"""Offline candidate for the closed, catalog-active cabinet. Never deploys."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

ACTIVATION_COMMIT = "ff88cf4e2264d3f8148220f6f0369018c03f920e"
ACTIVATION_RUN = "49143585748"
ACTIVE_VERSION = "d4ekh4hc5637gh46126e"
ROOT = Path(__file__).resolve().parent.parent

def read_archive(path):
    with zipfile.ZipFile(path) as z:
        names = [x for x in z.namelist() if not x.endswith("/")]
        if len(names) != len(set(names)):
            raise SystemExit("Duplicate archive entry.")
        return {name: z.read(name) for name in names}

def verify_delta(old, new):
    if set(old) != set(new):
        raise SystemExit("Package entries changed.")
    if {name for name in old if old[name] != new[name]} != {"order-service.mjs"}:
        raise SystemExit("Expected only the reviewed order-service change.")
    before = '      customer: text("customer", 100), recipient: text("recipient", 100),\n      recipientphone: phone("recipientphone"), date: text("date", 10), time: text("time", 5),'.encode("utf-8")
    after = '      customer: text("customer", 100), recipient: method === "Доставка" ? text("recipient", 100) : "",\n      recipientphone: method === "Доставка" ? phone("recipientphone") : "", date: text("date", 10), time: text("time", 5),'.encode("utf-8")
    if old["order-service.mjs"].count(before) != 1 or old["order-service.mjs"].replace(before, after) != new["order-service.mjs"]:
        raise SystemExit("Unexpected order-service modifications.")

def build(output=None):
    git_dir = subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=ROOT, text=True).strip()
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        historical = work / "historical"
        historical.mkdir()
        tar = work / "historical.tar"
        with tar.open("wb") as f:
            subprocess.run(["git", "archive", "--format=tar", ACTIVATION_COMMIT, "scripts", "deploy"], cwd=ROOT, stdout=f, check=True)
        subprocess.run(["tar", "-xf", str(tar), "-C", str(historical)], check=True)
        env = {**os.environ, "GIT_DIR": git_dir, "GIT_WORK_TREE": str(historical)}
        previous = work / "active-source.zip"
        # Execute the exact reviewed historical offline builder, not today's
        # catalog checker (which intentionally rejects unrelated changes).
        subprocess.run([sys.executable, "-c",
                        "import sys; sys.path.insert(0,'scripts'); from check_catalog_notice_support import build; build(sys.argv[1])",
                        str(previous)], cwd=historical, env=env, check=True)
        baseline = work / "baseline.zip"
        subprocess.run([sys.executable, "scripts/rebuild-orders-baseline.py", str(baseline)], cwd=ROOT, check=True)
        proposed = work / "proposed.zip"
        subprocess.run([sys.executable, "scripts/build-orders-cloud-candidate.py", str(baseline), str(proposed)], cwd=ROOT, check=True)
        verify_delta(read_archive(previous), read_archive(proposed))
        if output:
            with Path(output).open("xb") as f:
                f.write(proposed.read_bytes())
    print("Offline comparison passed: only order-service.mjs changed; all other entries identical.")
    print("Historical source reconstruction, not a live cloud archive or deployment verification.")

if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) == 2 else None)
