"""Load the existing, tested preflight without executing its CLI."""
import importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location("catalog_preflight",Path(__file__).with_name("check-catalog-notice-release.py"))
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
build=module.build
cloud_check=module.cloud_check
