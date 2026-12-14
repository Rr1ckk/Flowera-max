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
                {"id": probe["BASELINE"], "description": probe["DESCRIPTION"]},
                {"id": probe["GATEWAY"], "status": "ACTIVE", "logOptions": options},
            ])
            config = dict(oidc=lambda: "token", request=request, FUNCTION="url", FID="test")
            with patch("runpy.run_path", return_value=config):
                with self.assertRaisesRegex(SystemExit, "unverified"):
                    probe["main"]()
            self.assertEqual(request.call_count, 2)
            self.assertTrue(all(len(c.args) == 2 for c in request.call_args_list))


if __name__ == "__main__":
    unittest.main()
