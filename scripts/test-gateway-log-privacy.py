import unittest
import runpy
summarize=runpy.run_path("scripts/check-gateway-log-privacy.py")["summarize"]
class TestSummary(unittest.TestCase):
    def test_matched_entries_only(self):
        self.assertEqual(summarize(["request abc123 clean","other bodysecret cookiesecret"],"abc123","bodysecret","cookiesecret"),(1,False,False))
    def test_detect_markers(self):
        self.assertEqual(summarize(["abc123 bodysecret","abc123 cookiesecret"],"abc123","bodysecret","cookiesecret"),(2,True,True))
    def test_no_match(self):
        self.assertEqual(summarize(["unrelated"],"abc123","bodysecret","cookiesecret"),(0,False,False))
if __name__=="__main__":
    unittest.main()
