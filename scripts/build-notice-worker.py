"""Deterministic source ZIP for YC Node.js index.handler. Never reads a cabinet archive."""
from pathlib import Path
import argparse
import zipfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parent
worker = root / "notice-worker"
sources = [worker / name for name in ("index.js", "package.json", "package-lock.json")]
sources += [root / name for name in (
    "notice-queues.mjs", "notice-worker.mjs", "notice-clock.mjs", "ydb-orders.mjs", "ydb-staff.mjs",
    "cloud-orders.mjs", "cloud-cabinet-ui.mjs", "password-auth.mjs", "order-service.mjs",
    "max-order-inbox.mjs", "max-tls.mjs", "max-russiantrustedca.pem",
    "catalog-notices-runtime.mjs", "catalog-notices-core.mjs", "ydb-catalog-notices.mjs",
)]
with zipfile.ZipFile(args.output, "x") as archive:
    for source in sources:
        entry = zipfile.ZipInfo(source.name)
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, source.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
