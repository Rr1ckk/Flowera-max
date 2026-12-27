import io
import runpy
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

probe = runpy.run_path("scripts/check-gateway-log-privacy.py")


def failure(code):
    return HTTPError("synthetic", code, "private marker", {}, None)


class TestMetadata(unittest.TestCase):
    @patch("time.sleep")
    def test_bounded_get(self, sleep):
        request = Mock(side_effect=[failure(503), failure(502), {}])
        self.assertEqual(probe["metadata"]("Gateway", request, "url", "token"), {})
        self.assertEqual(sleep.call_count, 2)
        for code, count in [(503, 3), (403, 1)]:
            request = Mock(side_effect=failure(code))
            with self.assertRaisesRegex(SystemExit, f"^Gateway: HTTP {code}. Inconclusive.$"):
                probe["metadata"]("Gateway", request, "url", "token")
            self.assertEqual(request.call_count, count)

    def test_no_retry_of_authentication(self):
        auth = Mock(side_effect=failure(503))
        with patch("runpy.run_path", return_value={"oidc": auth}):
            with self.assertRaisesRegex(SystemExit, "^Authentication: HTTP 503. Inconclusive.$"):
                probe["main"]()
        auth.assert_called_once()

    def test_no_probe_or_pass_even_when_disabled(self):
        for options in [{}, {"disabled": True}]:
            request = Mock(side_effect=[
                {"id": probe["BASELINE"], "description": probe["DESCRIPTION"], "functionId": "test", "status": "ACTIVE"},
                {"id": probe["GATEWAY"], "status": "ACTIVE", "logOptions": options},
            ])
            config = dict(oidc=lambda: "token", request=request, FUNCTION="url", FID="test")
            with patch("runpy.run_path", return_value=config):
                with self.assertRaisesRegex(SystemExit, "unverified"):
                    probe["main"]()
            self.assertEqual(request.call_count, 2)
            self.assertTrue(all(len(c.args) == 2 for c in request.call_args_list))

    def test_logging_states_are_closed_labels(self):
        for options, expected in [(None, "unspecified"), ({}, "unspecified"),
                                  ({"disabled": True}, "disabled"),
                                  ({"disabled": False}, "enabled"),
                                  ({"disabled": "false"}, "invalid"),
                                  ([], "invalid")]:
            self.assertEqual(probe["logging_state"]({"logOptions": options}), expected)

    def test_incomplete_or_wrong_release_stops_before_gateway(self):
        for update in [{"status": "ERROR"}, {"functionId": "different"}, {"id": None}]:
            version = {"id": probe["BASELINE"], "description": probe["DESCRIPTION"],
                       "functionId": "test", "status": "ACTIVE", **update}
            request = Mock(return_value=version)
            config = dict(oidc=lambda: "token", request=request, FUNCTION="url", FID="test")
            with patch("runpy.run_path", return_value=config):
                with self.assertRaisesRegex(SystemExit, "Release differs"):
                    probe["main"]()
            request.assert_called_once()

    def test_non_object_and_denied_responses_are_inconclusive(self):
        for response in [None, [], "private marker"]:
            request = Mock(return_value=response)
            with self.assertRaisesRegex(SystemExit, "invalid metadata response"):
                probe["metadata"]("Gateway", request, "url", "token")
            request.assert_called_once()

    def test_successful_metadata_never_emits_payload_or_privacy_pass(self):
        secret = "PRIVATE_SYNTHETIC_MARKER"
        request = Mock(side_effect=[
            {"id": probe["BASELINE"], "description": probe["DESCRIPTION"], "functionId": "test",
             "status": "ACTIVE", "environment": {"private": secret}, "logOptions": {"disabled": True, "logGroupId": secret}},
            {"id": probe["GATEWAY"], "status": "ACTIVE", "logOptions": {"disabled": False, "logGroupId": secret}},
        ])
        config = dict(oidc=lambda: secret, request=request, FUNCTION="url", FID="test")
        output = io.StringIO()
        with patch("runpy.run_path", return_value=config), patch("sys.stdout", output):
            with self.assertRaisesRegex(SystemExit, "Privacy unverified") as error:
                probe["main"]()
        self.assertNotIn(secret, output.getvalue() + str(error.exception))
        self.assertIn("Function logging: disabled", output.getvalue())
        self.assertIn("Gateway logging: enabled", output.getvalue())
        self.assertEqual(request.call_count, 2)
        self.assertTrue(all(len(c.args) == 2 for c in request.call_args_list))


if __name__ == "__main__":
    unittest.main()
