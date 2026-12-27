"""Synthetic, offline gateway regression tests."""
import copy
import unittest
import hashlib,json,subprocess,sys,tempfile
from pathlib import Path
from prepare_catalog_draft_gateway import prepare, ROUTES, TEMPLATES, INTEGRATION

FUNCTION="f"*20
ACCOUNT="s"*20

def baseline():
    integration={"type":"cloud_functions","function_id":FUNCTION,"tag":"$latest",
                 "payload_format_version":"2.0","service_account_id":ACCOUNT}
    spec={"openapi":"3.0.0","info":{"title":"Synthetic HUB","version":"1"},"paths":{}}
    for path,method in TEMPLATES:
        spec["paths"].setdefault(path,{})[method]={
            INTEGRATION:copy.deepcopy(integration),"responses":{"default":{"description":"Existing"}}}
    spec["paths"]["/cabinet/logout"]={"post":{"keep":"unchanged"}}
    return spec

class GatewayTests(unittest.TestCase):
    def test_only_editor_paths_and_methods_added(self):
        old=baseline()
        before=copy.deepcopy(old)
        new=prepare(old,FUNCTION)
        self.assertEqual(old,before)
        self.assertEqual({k:v for k,v in new["paths"].items() if k not in ROUTES},old["paths"])
        self.assertEqual(set(new["paths"])-set(old["paths"]),set(ROUTES))
        for path,methods in ROUTES.items():
            self.assertEqual(set(new["paths"][path]),set(methods))
            for op in new["paths"][path].values():
                self.assertEqual(op[INTEGRATION],old["paths"]["/cabinet"]["get"][INTEGRATION])
                self.assertEqual(set(op),{INTEGRATION,"responses"})
        self.assertNotIn("/api/orders",new["paths"])
    def test_refuses_open_or_ambiguous_routes(self):
        for path in ["/api/orders","/api","/{proxy+}","/cabinet/{any}","/cabinet/catalog","/cabinet/api/catalog-draft"]:
            with self.subTest(path=path):
                spec=baseline();spec["paths"][path]={}
                with self.assertRaises(ValueError):prepare(spec,FUNCTION)
    def test_refuses_wrong_function_tag_account_or_transport(self):
        for key,value in [("function_id","g"*20),("tag","old"),("service_account_id","t"*20),
                          ("payload_format_version","1.0"),("type","http"),("headers",{"Origin":"injected"})]:
            with self.subTest(key=key):
                spec=baseline();spec["paths"]["/cabinet/staff"]["get"][INTEGRATION][key]=value
                with self.assertRaises(ValueError):prepare(spec,FUNCTION)
    def test_refuses_missing_route_or_global_cors(self):
        spec=baseline();del spec["paths"]["/cabinet/login"]
        with self.assertRaises(ValueError):prepare(spec,FUNCTION)
        spec=baseline();spec["x-yc-apigateway-cors"]={}
        with self.assertRaises(ValueError):prepare(spec,FUNCTION)
        spec=baseline();spec["x-yc-apigateway"]={"cors":{}}
        with self.assertRaises(ValueError):prepare(spec,FUNCTION)
    def test_cli_hash_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/"baseline.json";out=Path(temp)/"candidate.json"
            path.write_text(json.dumps(baseline()))
            script=Path(__file__).with_name("prepare_catalog_draft_gateway.py")
            def run(digest):
                return subprocess.run([sys.executable,str(script),str(path),str(out),
                    "--baseline-sha256",digest,"--function-id",FUNCTION],capture_output=True)
            self.assertNotEqual(run("0"*64).returncode,0)
            self.assertFalse(out.exists())
            digest=hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(run(digest).returncode,0)
            candidate=out.read_bytes()
            self.assertNotEqual(run(digest).returncode,0)
            self.assertEqual(out.read_bytes(),candidate)
            out.unlink();path.write_text('{"paths":{},"paths":{}}')
            self.assertNotEqual(run(hashlib.sha256(path.read_bytes()).hexdigest()).returncode,0)
            self.assertFalse(out.exists())

if __name__=="__main__":
    unittest.main()
