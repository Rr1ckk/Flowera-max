import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("stage",Path(__file__).with_name("stage-catalog-notices.py"))
stage=importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)
class StageTests(unittest.TestCase):
    def test_check_and_disabled_exactly(self):
        events=[]
        def invoke(event):
            events.append(event["action"])
            return {"statusCode":200,"body":"Catalog notice read-only check passed."} if event["action"].endswith("-check") else {"statusCode":409,"body":"Catalog notifications disabled."}
        self.assertTrue(stage.verify_disabled(invoke))
        self.assertEqual(events,["flowera-catalog-notices-check","flowera-catalog-notices-run"])
    def test_never_accept_enabled_or_missing_table(self):
        for status in (200,401,503):
            self.assertFalse(stage.verify_disabled(lambda event: {"statusCode":200,"body":"Catalog notice read-only check passed."} if event["action"].endswith("-check") else {"statusCode":status,"body":"unexpected"}))
        self.assertFalse(stage.verify_disabled(lambda event: {"statusCode":503,"body":"unavailable"}))
if __name__=="__main__":
    unittest.main()
