"""Reconstruct the last reviewed cabinet release and overlay only marketing modules. No cloud calls."""
import pathlib
import os
import subprocess
import sys
import tempfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
RELEASE_COMMIT = "b591c51d853cd7202b05668a8bbb1d5607f33e10"
UPDATED = {"orders-entry.mjs", "cloud-cabinet-ui.mjs"}
ADDED = {"catalog-marketing-reader.mjs", "catalog-marketing-page.mjs"}

def entries(path):
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if not name.endswith("/")]
        if len(names) != len(set(names)):
            raise SystemExit("Duplicate ZIP entries.")
        return {name: archive.read(name) for name in names}

def build(output=None):
    if output is not None:
        output = pathlib.Path(output).resolve()
    git_dir = subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=ROOT, text=True).strip()
    with tempfile.TemporaryDirectory() as tmp:
        work = pathlib.Path(tmp)
        historical = work / "historical"
        historical.mkdir()
        tar = work / "historical.tar"
        with tar.open("wb") as stream:
            subprocess.run(["git", "archive", "--format=tar", RELEASE_COMMIT, "scripts", "deploy"], cwd=ROOT, stdout=stream, check=True)
        subprocess.run(["tar", "-xf", str(tar), "-C", str(historical)], check=True)
        old = work / "reviewed.zip"
        env = {**os.environ, "GIT_DIR": git_dir, "GIT_WORK_TREE": str(historical)}
        subprocess.run([sys.executable, "scripts/check-pickup-privacy-package.py", str(old)], cwd=historical, env=env, check=True)
        files = entries(old)
        if not UPDATED <= files.keys() or ADDED & files.keys():
            raise SystemExit("Unexpected reviewed cabinet archive.")
        for name in UPDATED:
            if files[name] != (historical / "scripts" / name).read_bytes():
                raise SystemExit("Historical cabinet file differs from source.")
        proposed = dict(files)
        for name in UPDATED | ADDED:
            proposed[name] = (ROOT / "scripts" / name).read_bytes()
        if set(proposed) - set(files) != ADDED or {n for n in files if proposed[n] != files[n]} != UPDATED:
            raise SystemExit("Unexpected candidate package changes.")
        target = output or work / "candidate.zip"
        with zipfile.ZipFile(target, "x", zipfile.ZIP_DEFLATED) as archive:
            for name, content in proposed.items():
                archive.writestr(name, content)
        if entries(target) != proposed:
            raise SystemExit("Candidate ZIP verification failed.")
    print("Offline package verified: two cabinet modules updated, two analytics modules added; every other entry unchanged.")

if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) == 2 else None)
