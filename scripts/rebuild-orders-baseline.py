"""Recreate the exact previously deployed cabinet ZIP from its recorded Git commit."""
import datetime
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

manifest = json.loads(Path("deploy/orders-baseline.json").read_text())
output = Path(sys.argv[1]).resolve()
source_files = ("scripts/build-marketing-cloud-candidate.py", "scripts/marketing-reader.mjs")
with tempfile.TemporaryDirectory() as temporary:
    root = Path(temporary)
    for name in source_files:
        destination = root / name
        destination.parent.mkdir(exist_ok=True)
        destination.write_bytes(subprocess.check_output(["git", "show", manifest["commit"] + ":" + name]))
    process = subprocess.run([sys.executable, "-c",
        "import pathlib,runpy; built=runpy.run_path('scripts/build-marketing-cloud-candidate.py');"
        "pathlib.Path('generated.zip').write_bytes(built['buf'].getvalue())"], cwd=root, capture_output=True)
    if process.returncode != 0:
        raise SystemExit("Archived cabinet builder did not pass its offline checks.")
    stamp = datetime.datetime.fromisoformat(manifest["zipTimestampUtc"]).timetuple()[:6]
    raw = io.BytesIO()
    with zipfile.ZipFile(root / "generated.zip") as original, zipfile.ZipFile(raw, "w") as rebuilt:
        for entry in original.infolist():
            entry.date_time = stamp
            rebuilt.writestr(entry, original.read(entry))
    if hashlib.sha256(raw.getvalue()).hexdigest() != manifest["sha256"]:
        raise SystemExit("Rebuilt cabinet ZIP differs from recorded deployment digest.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as archive:
        archive.write(raw.getvalue())
print("Exact baseline ZIP verified against deployed SHA256.")
