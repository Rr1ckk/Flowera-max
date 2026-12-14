import importlib.util
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("release_orders", Path(__file__).with_name("release-orders-oidc.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class Response:
    def __init__(self, status):
        self.status = status
        self.headers = {}
    def __enter__(self):
        return self
    def __exit__(self, *_):
        return False


class FakeGateway:
    def __init__(self, statuses, cors=404):
        self.statuses = statuses
        self.cors = cors
    def open(self, request, timeout=10):
        path = urllib.parse.urlsplit(request.full_url).path
        method = request.get_method()
        code = self.cors if path == "/api/orders" and method == "OPTIONS" and request.get_header("Origin") else self.statuses.get((path, method), 404)
        if code >= 300:
            raise urllib.error.HTTPError(request.full_url, code, "test", {}, None)
        return Response(code)


class ClosedGatewayTests(unittest.TestCase):
    def setUp(self):
        self.legacy = {("/cabinet", "GET"): 200}
        self.protected = {**self.legacy,
                          ("/cabinet/orders", "GET"): 303,
                          ("/cabinet/finance", "GET"): 401,
                          ("/cabinet/staff", "GET"): 401,
                          ("/cabinet/founder-setup", "GET"): 200,
                          ("/cabinet/finance", "POST"): 401,
                          ("/cabinet/staff", "POST"): 401}

    def mode(self, statuses, cors=404):
        with patch.object(release, "opener", FakeGateway(statuses, cors)):
            return release.closed_gateway_mode()

    def test_known_layouts(self):
        self.assertEqual(self.mode(self.legacy), "legacy")
        self.assertEqual(self.mode(self.protected), "protected")

    def test_public_intake_must_be_closed(self):
        for layout in (self.legacy, self.protected):
            for method in ("GET", "POST", "OPTIONS"):
                with self.subTest(method=method):
                    self.assertIsNone(self.mode({**layout, ("/api/orders", method): 200}))
            self.assertIsNone(self.mode(layout, cors=204))

    def test_staff_and_finance_protection(self):
        for path in ("/cabinet/finance", "/cabinet/staff"):
            for method in ("GET", "POST"):
                self.assertIsNone(self.mode({**self.protected, (path, method): 200}))

    def test_cannot_switch_layout_after_selection(self):
        with patch.object(release, "opener", FakeGateway(self.legacy)):
            self.assertFalse(release.check_closed_gateway("protected"))
        with patch.object(release, "opener", FakeGateway(self.protected)):
            self.assertFalse(release.check_closed_gateway("legacy"))


class FounderControlTests(unittest.TestCase):
    def test_mixed_release_requires_exact_version_and_protected_routes(self):
        expected = "d4eqseflc16255ut4gtc"
        baseline = "d4e7s3e25j3tutrjcq6b"
        current = {"id": expected, "description": "Flowera orders 49040254529"}
        allowed = release.reviewed_mixed_control
        self.assertTrue(allowed(current, expected, baseline, baseline, "protected"))
        self.assertFalse(allowed(current, expected, baseline, baseline, "legacy"))
        self.assertFalse(allowed(current, expected, expected, baseline, "protected"))
        for changes in ({"id": baseline}, {"description": "Flowera orders 49033084571"},
                        {"environment": {"FLOWERA_ORDER_CATALOG_URL": "test"}},
                        {"environment": {"FLOWERA_ORDER_CONTROL_OWNER_PIN": "test"}}):
            self.assertFalse(allowed({**current, **changes}, expected, baseline, baseline, "protected"))

    def test_only_reviewed_founder_version_is_accepted(self):
        expected = "d4e2tq41cqj7gj7suqr3"
        baseline = "d4e7s3e25j3tutrjcq6b"
        current = {"id": expected, "description": "Flowera orders founder cabinet 48982440775",
                   "environment": {"FLOWERA_FOUNDER_RECIPIENT_PIN": "a" * 32 + ":" + "b" * 64}}
        allowed = release.reviewed_founder_control
        self.assertTrue(allowed(current, expected, baseline, baseline, "protected"))
        self.assertFalse(allowed(current, expected, baseline, baseline, "legacy"))
        self.assertFalse(allowed(current, expected, expected, baseline, "protected"))
        self.assertFalse(allowed({**current, "description": "unreviewed"}, expected, baseline, baseline, "protected"))
        self.assertFalse(allowed({**current, "environment": {}}, expected, baseline, baseline, "protected"))
        for name in ("FLOWERA_ORDER_CONTROL_OWNER_PIN", "FLOWERA_ORDER_CATALOG_URL"):
            self.assertFalse(allowed({**current, "environment": {**current["environment"], name: "test"}},
                                     expected, baseline, baseline, "protected"))


class LaunchAuditTests(unittest.TestCase):
    def test_only_latest_reviewed_closed_release_without_control_overrides(self):
        expected = "d4eeh1cam7u0ke8g6i6l"
        current = {"id": expected, "description": "Flowera orders 49372518107 catalog active"}
        allowed = release.reviewed_launch_audit
        self.assertTrue(allowed(current, expected, "protected"))
        self.assertFalse(allowed(current, expected, "legacy"))
        self.assertFalse(allowed(current, "d4eqseflc16255ut4gtc", "protected"))
        self.assertFalse(allowed({"id": "d4eg9iufhkgrlrdccod4", "description": "Flowera orders 49048442615"},
                                 "d4eg9iufhkgrlrdccod4", "protected"))
        self.assertFalse(allowed({"id": "d4ekh4hc5637gh46126e", "description": "Flowera orders 49143585748 catalog active"},
                                 "d4ekh4hc5637gh46126e", "protected"))
        for changes in ({"id": "d4eqseflc16255ut4gtc"},
                        {"description": "Flowera orders 49040254529"},
                        {"description": "Flowera orders 49143585748 catalog disabled"},
                        {"environment": {"FLOWERA_ORDER_CATALOG_URL": "test"}},
                        {"environment": {"FLOWERA_ORDER_CONTROL_OWNER_PIN": "test"}}):
            self.assertFalse(allowed({**current, **changes}, expected, "protected"))


class LoggingMetadataTests(unittest.TestCase):
    def test_only_safe_metadata_is_reported(self):
        self.assertEqual(release.logging_summary({"logOptions":{"disabled":True,"logGroupId":"private"}}), ("disabled","not applicable"))
        self.assertEqual(release.logging_summary({"logOptions":{"disabled":False,"minLevel":"INFO"}}), ("enabled","INFO"))
        self.assertEqual(release.logging_summary({"logOptions":{"minLevel":"unexpected private value"}}), ("default/unspecified","unspecified"))
        self.assertEqual(release.logging_summary({}), ("default/unspecified","unspecified"))
        self.assertEqual(release.logging_summary({"logOptions":"unexpected"}), ("unknown","unknown"))


class PublicIntakeCandidateTests(unittest.TestCase):
    def fixture(self):
        from release_founder_gateway import FUNCTION, PRIVATE_PATHS
        from copy import deepcopy
        integration = {"function_id": FUNCTION, "payload_format_version": "2.0",
                       "service_account_id": "test-service-account"}
        operation = {"x-yc-apigateway-integration": integration, "responses": {"default": {"description": "test"}}}
        paths = {"/cabinet": {"get": deepcopy(operation)}, "/cabinet/login": {"post": deepcopy(operation)}}
        for path in PRIVATE_PATHS:
            paths[path] = {"get": deepcopy(operation), "post": deepcopy(operation)}
        return {"openapi": "3.0.0", "paths": paths}

    def test_only_public_options_and_post_added_without_mutating_baseline(self):
        from copy import deepcopy
        from prepare_public_orders_gateway import build_public_orders_spec
        original = self.fixture()
        snapshot = deepcopy(original)
        candidate = build_public_orders_spec(original)
        self.assertEqual(original, snapshot)
        self.assertEqual(set(candidate["paths"]["/api/orders"]), {"options", "post"})
        self.assertEqual({k:v for k,v in candidate["paths"].items() if k != "/api/orders"}, snapshot["paths"])

    def test_refuses_unknown_existing_routes_and_missing_private_routes(self):
        from prepare_public_orders_gateway import build_public_orders_spec
        for path in ("/api/orders", "/api/{proxy+}"):
            original = self.fixture()
            original["paths"][path] = {}
            with self.assertRaises(SystemExit):
                build_public_orders_spec(original)
        original = self.fixture()
        del original["paths"]["/cabinet/staff"]
        with self.assertRaises(SystemExit):
            build_public_orders_spec(original)

    def test_refuses_wrong_runtime_integration_or_missing_identity(self):
        from prepare_public_orders_gateway import build_public_orders_spec
        for key, value in (("function_id", "wrong"), ("payload_format_version", "1.0"),
                           ("tag", "other"), ("service_account_id", "")):
            original = self.fixture()
            original["paths"]["/cabinet/login"]["post"]["x-yc-apigateway-integration"][key] = value
            with self.assertRaises(SystemExit):
                build_public_orders_spec(original)


if __name__ == "__main__":
    unittest.main()
