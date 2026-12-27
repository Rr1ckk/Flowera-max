import contextlib
import copy
import datetime as dt
import io
import runpy
import unittest
from unittest.mock import Mock

module = runpy.run_path("scripts/run-catalog-notices.py")
NOW = dt.datetime(2026, 12, 24, 12, tzinfo=dt.timezone.utc)
PRIVATE = "SYNTHETIC_PRIVATE_MARKER"
RELEASE = {"FID": "synthetic-fid", "RUNTIME_ACCOUNT": "synthetic-account",
           "ORIGIN": "https://example.invalid", "FUNCTION": "https://api.example.invalid"}


def active():
    return {"id": module["HUB_RELEASE_ID"], "description": module["HUB_RELEASE_DESCRIPTION"],
            "functionId": RELEASE["FID"], "status": "ACTIVE", "runtime": "nodejs22",
            "entrypoint": "index.handler", "serviceAccountId": RELEASE["RUNTIME_ACCOUNT"],
            "environment": {"CABINET_ORIGIN": RELEASE["ORIGIN"],
                            "FLOWERA_CATALOG_NOTICES_ENABLED_SINCE": "2026-12-14T00:00:00Z",
                            "unrelated": PRIVATE},
            "secrets": [{"environmentVariable": key, "secretId": PRIVATE}
                        for key in ("FLOWERA_BOT_TOKEN", "FLOWERA_ORDER_OWNER_IDS")]}


def execute(version, metadata_only=False, result=None):
    request = Mock(side_effect=[version, result or {"statusCode": 200, "body": "Catalog notice run acknowledged."}])
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        code = module["main"](metadata_only=metadata_only, now=NOW,
                              release={**RELEASE, "oidc": lambda: PRIVATE, "request": request})
    return code, output.getvalue(), request


class Tests(unittest.TestCase):
    def test_exact_reviewed_hub_release_and_metadata_only(self):
        code, output, request = execute(active(), True)
        self.assertEqual(code, 0)
        self.assertIn("No handler invoked", output)
        self.assertNotIn(PRIVATE, output)
        request.assert_called_once()
        self.assertEqual(len(request.call_args.args), 2)

    def test_hub_description_must_match_exact_version(self):
        for patch in [{"id": "a"*20}, {"description": "Flowera orders 50584842470 catalog active HUB rollback"},
                      {"description": "Flowera orders 50584842470 catalog active"},
                      {"description": "Flowera orders 1 catalog active HUB design"}]:
            version = {**active(), **patch}
            code, output, request = execute(version, True)
            self.assertEqual(code, 1)
            self.assertIn("release-description", output)
            request.assert_called_once()

    def test_legacy_activation_contract_preserved(self):
        version = {**active(), "id": "a"*20, "description": "Flowera orders 123 catalog active"}
        code, _, request = execute(version, True)
        self.assertEqual(code, 0)
        request.assert_called_once()

    def test_all_blockers_prevent_handler_call(self):
        cases = []
        for key, value in [("functionId", "other"), ("status", "ERROR"), ("runtime", "other"),
                           ("entrypoint", "other"), ("serviceAccountId", "other")]:
            cases.append({**active(), key: value})
        for key, value in [("CABINET_ORIGIN", PRIVATE), ("FLOWERA_ORDER_CATALOG_URL", ""),
                           ("FLOWERA_ORDER_CONTROL_OWNER_PIN", None),
                           ("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE", "invalid"),
                           ("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE", "2030-01-01T00:00:00Z"),
                           ("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE", "2026-12-14T00:00:00")]:
            version = active()
            version["environment"][key] = value
            cases.append(version)
        cases.append({**active(), "secrets": []})
        version = active()
        version["secrets"].append(copy.deepcopy(version["secrets"][0]))
        cases.append(version)
        for version in [None, [], *cases]:
            for metadata_only in (True, False):
                code, output, request = execute(version, metadata_only)
                self.assertEqual(code, 1 if metadata_only else 0)
                self.assertIn("skipped", output)
                self.assertNotIn(PRIVATE, output)
                request.assert_called_once()

    def test_scheduled_invocation_is_fixed_and_acknowledgement_required(self):
        code, output, request = execute(active())
        self.assertEqual(code, 0)
        self.assertEqual(request.call_count, 2)
        self.assertEqual(request.call_args.args[2], {"action": "flowera-catalog-notices-run"})
        code, output, request = execute(active(), result={"statusCode": 503, "body": PRIVATE})
        self.assertEqual(code, 1)
        self.assertNotIn(PRIVATE, output)


if __name__ == "__main__":
    unittest.main()
