"""Offline safety tests; no real network or cloud credentials."""
import datetime
import importlib.util
import os
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace

sys.modules.setdefault("release_founder_gateway", SimpleNamespace(gateway_spec=lambda *_: "protected"))
spec = importlib.util.spec_from_file_location("hub_release", Path(__file__).with_name("release-hub-brand.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

class Response:
    status = 200
    def __init__(self, state, brand):
        self.headers = {"X-Flowera-Session":state,"Cache-Control":"no-store"}
        self.body = b'<form action="/cabinet/login"><input name="password"></form>'
        if brand:
            self.body += b'<span class="hub-word">HUB</span>'
    def read(self, n): return self.body[:n]
    def __enter__(self): return self
    def __exit__(self, *args): pass

class FakeCloud:
    def __init__(self, drift=False, unhealthy=False, closed=True):
        self.r = {"FID":"function","RUNTIME_ACCOUNT":"account","ORIGIN":"https://example.invalid","FUNCTION":"https://api.invalid","OPERATIONS":"https://ops.invalid","ID":r"[a-z0-9]{20}","oidc":lambda:"fake", "request":self.request, "settings":lambda v:{"runtime":v["runtime"]}, "check_closed_gateway":lambda _:closed,"opener":self}
        self.original = {"id":release.BASELINE,"description":release.DESCRIPTION,"functionId":"function","status":"ACTIVE","runtime":"nodejs22","entrypoint":"index.handler","serviceAccountId":"account","environment":{"CABINET_ORIGIN":self.r["ORIGIN"],"FLOWERA_CATALOG_NOTICES_ENABLED_SINCE":"2026-01-01T00:00:00Z"},"secrets":[{"environmentVariable":k} for k in ["FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS","FLOWERA_ORDER_FLORIST_IDS","FLOWERA_ORDER_RATE_SECRET","YANDEX_ANALYTICS_TOKEN"]]}
        self.current = dict(self.original)
        if drift: self.current["id"]="different"
        self.writes=[]
        self.unhealthy=unhealthy
    def open(self, req, **kwargs):
        if isinstance(req,str):
            raise urllib.error.HTTPError(req,403,"Forbidden",None,None)
        state="unrecognized" if req.has_header("Cookie") else "missing"
        brand="HUB design" in self.current["description"] and not self.unhealthy
        return Response(state,brand)
    def request(self,url,token,data=None):
        if "/versions:byTag" in url: return dict(self.current)
        if url.endswith("/versions/"+release.BASELINE): return dict(self.original)
        if "?integration=raw" in url: return {"statusCode":200,"body":"Catalog notice read-only check passed."}
        if url.endswith("/versions") and data:
            self.writes.append(data)
            new_id=("{:020d}".format(len(self.writes)))
            self.current={**self.original,"id":new_id,"description":data["description"]}
            return {"id":"1"*20,"done":True,"response":{"id":new_id}}
        raise AssertionError("Unexpected request: "+url)
    def fake_run(self,path):
        if path.endswith("build-hub-brand-cloud-candidate.py"): return {"build":lambda p:p.write_bytes(b"fake")}
        if path.endswith("release-orders-oidc.py"): return self.r
        raise AssertionError(path)
    def run(self):
        with patch.object(release,"verified_source"),patch.object(release.runpy,"run_path",self.fake_run),patch.object(release,"gateway_spec",lambda *_:"protected"),patch.dict(os.environ,{"GITHUB_RUN_ID":"123"}):
            release.main()

class ReleaseTests(unittest.TestCase):
    def test_baseline_drift_never_deploys(self):
        cloud=FakeCloud(drift=True)
        with self.assertRaisesRegex(SystemExit,"No deployment"):cloud.run()
        self.assertEqual(cloud.writes,[])
    def test_orders_not_closed_never_deploys(self):
        cloud=FakeCloud(closed=False)
        with self.assertRaisesRegex(SystemExit,"No deployment"):cloud.run()
        self.assertEqual(cloud.writes,[])
    def test_only_one_version_created_on_success(self):
        cloud=FakeCloud()
        cloud.run()
        self.assertEqual(len(cloud.writes),1)
        self.assertIn("content",cloud.writes[0])
        self.assertIn("HUB design",cloud.current["description"])
    def test_unhealthy_hub_rolls_back(self):
        cloud=FakeCloud(unhealthy=True)
        with self.assertRaisesRegex(SystemExit,"Release not confirmed"):cloud.run()
        self.assertEqual(len(cloud.writes),2)
        self.assertEqual(cloud.writes[1]["versionId"],release.BASELINE)
        self.assertIn("HUB rollback",cloud.current["description"])

if __name__=="__main__": unittest.main()
