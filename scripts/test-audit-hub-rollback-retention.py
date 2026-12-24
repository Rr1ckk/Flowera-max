import datetime as dt
import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock

m=runpy.run_path(str(Path(__file__).with_name("audit-hub-rollback-retention.py")))
a=m["a"];NOW=dt.datetime(2026,12,24,16,tzinfo=dt.timezone.utc)
R={"FID":"synthetic-fid","RUNTIME_ACCOUNT":"synthetic-account","ORIGIN":"https://example.invalid","FUNCTION":"https://api.example.invalid",
   "settings":lambda v:{k:v[k] for k in ("runtime","environment","secrets")}, "oidc":lambda:"synthetic"}
def version(vid,desc,status="ACTIVE",tags=None):
    return {"id":vid,"description":desc,"functionId":R["FID"],"status":status,"tags":tags or [],
            "runtime":"nodejs22","entrypoint":"index.handler","serviceAccountId":R["RUNTIME_ACCOUNT"],"environment":{
             "CABINET_ORIGIN":R["ORIGIN"],"FLOWERA_CATALOG_NOTICES_ENABLED_SINCE":"2026-12-14T00:00:00Z",
             "YDB_CONNECTION_STRING":"grpcs://synthetic.yandexcloud.net?database=/ru-central1/"+("a"*20)+"/"+("b"*20)},
            "secrets":[{"environmentVariable":k,"id":"SYNTHETIC"} for k in ("FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS",
              "FLOWERA_ORDER_FLORIST_IDS","FLOWERA_ORDER_RATE_SECRET","YANDEX_ANALYTICS_TOKEN")]}
def active():return version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"],tags=["$latest"])
def old(status="OBSOLETE"):return version(a["PREVIOUS"],a["PREVIOUS_DESCRIPTION"],status)
def gateway():
    routes={p:{method:{"x-yc-apigateway-integration":{"function_id":R["FID"],"payload_format_version":"2.0"}}
                        for method in methods} for p,methods in a["ROUTES"].items()}
    routes["/"]={"get":{"x-yc-apigateway-integration":{"type":"dummy","http_code":302,
            "http_headers":{"Location":"/cabinet"},"content":{"text/plain":"SYNTHETIC_PRIVATE"}}}}
    return {"paths":routes}

class Checks(unittest.TestCase):
    def test_obsolete_is_documented_not_eligible(self):
        r=m["retention"](active(),active(),old(),R,NOW)
        self.assertEqual(r["previousStatus"],"OBSOLETE")
        self.assertTrue(r["oldVersionAtRiskOfRemoval"]);self.assertFalse(r["previousEligibleUnderExistingActiveGuard"])
        self.assertTrue(r["currentHasLatestTag"]);self.assertFalse(r["currentHasOtherTag"])
    def test_active_with_configuration_change_not_eligible(self):
        p=old("ACTIVE");p["environment"]["private"]="SYNTHETIC_PRIVATE"
        r=m["retention"](active(),active(),p,R,NOW)
        self.assertFalse(r["previousEligibleUnderExistingActiveGuard"])
        self.assertNotIn("SYNTHETIC_PRIVATE",json.dumps(r))
    def test_current_tags_drift_and_wrong_previous_id_block(self):
        v=active();changed=active();changed["tags"].append("synthetic")
        with self.assertRaises(ValueError):m["retention"](v,changed,old(),R,NOW)
        with self.assertRaises(ValueError):m["retention"](v,v,{**old(),"id":"other"},R,NOW)
    def test_root_static_redirect_matches_only_known_destination(self):
        r=m["root_report"](gateway(),R["FID"],R["ORIGIN"])
        self.assertTrue(r["knownCabinetRoutesMatch"]);self.assertTrue(r["rootOnlyReadMethods"])
        self.assertTrue(r["rootAllStaticResponses"]);self.assertEqual(r["rootIntegrations"][0]["dummyStatusCode"],302)
        self.assertTrue(r["rootIntegrations"][0]["locationMatchesKnownDestination"])
        self.assertNotIn("SYNTHETIC_PRIVATE",json.dumps(r))
    def test_root_post_or_dynamic_order_route_is_not_safe_contract(self):
        spec=gateway()
        spec["paths"]["/"]["post"]={"x-yc-apigateway-integration":{"type":"http","url":"https://example.invalid/private"}}
        spec["paths"]["/api/orders"]={"post":{}}
        r=m["root_report"](spec,R["FID"],R["ORIGIN"])
        self.assertFalse(r["knownCabinetRoutesMatch"]);self.assertFalse(r["rootOnlyReadMethods"])
        self.assertFalse(r["rootAllStaticResponses"]);self.assertTrue(r["explicitApiOrdersRoute"])
        self.assertNotIn("https://example.invalid/private",json.dumps(r))
    def test_read_only_and_repeat_stability(self):
        v=active();p=old();s={"openapiSpec":json.dumps(gateway())}
        request=Mock(side_effect=[v,v,p,s,v,p,s])
        r,_=m["audit"]({**R,"request":request},"https://example.invalid/gateway",NOW)
        self.assertEqual(r["previousStatus"],"OBSOLETE");self.assertEqual(request.call_count,7)
        for call in request.call_args_list:self.assertEqual(len(call.args),2)
        request=Mock(side_effect=[v,v,p,s,v,{**p,"status":"DELETING"},s])
        with self.assertRaises(ValueError):m["audit"]({**R,"request":request},"https://example.invalid/gateway",NOW)

if __name__=="__main__":unittest.main()
