#!/usr/bin/env python3
"""Build a deterministic, explicitly allowlisted observation-only ZIP."""
import argparse
import hashlib
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    "flowwow-fallback-cloud.mjs",
    "flowwow-fallback-http.mjs",
    "flowwow-fallback-state.mjs",
    "flowwow-fallback-policy.mjs",
    "flowwow-previous-draft-guard.mjs",
    "catalog-edit-core.mjs",
)
def build(output):
    output = Path(output)
    if output.suffix != ".zip":
        raise ValueError("Expected ZIP output")
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        for name in sorted(FILES):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, (ROOT / "scripts" / name).read_bytes())
    return hashlib.sha256(output.read_bytes()).hexdigest()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    print("SHA256:", build(args.output))
