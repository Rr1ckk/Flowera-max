import datetime as dt
import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock

m=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-diff.py")))
a=m["a"];NOW=dt.datetime(2026,12,24,16,tzinfo=dt.timezone.utc)
R={"FID":"synthetic-fid","RUNTIME_ACCOUNT":"synthetic-account","ORIGIN":"https://example.invalid","FUNCTION":"https://api.example.invalid",
   "settings":lambda v:{k:v[k] for k in ("runtime","environment","secrets")}, "oidc":lambda:"synthetic"}
def version(vid,desc):
    return {"id":vid,"description":desc,"functionId":R["FID"],"status":"ACTIVE","runtime":"nodejs22",
            "entrypoint":"index.handler","serviceAccountId":R["RUNTIME_ACCOUNT"],"environment":{
             "CABINET_ORIGIN":R["ORIGIN"],"FLOWERA_CATALOG_NOTICES_ENABLED_SINCE":"2026-12-14T00:00:00Z",
             "YDB_CONNECTION_STRING":"grpcs://synthetic.yandexcloud.net?database=/ru-central1/"+("a"*20)+"/"+("b"*20)},
            "secrets":[{"environmentVariable":k,"id":"SYNTHETIC"} for k in ("FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS",
              "FLOWERA_ORDER_FLORIST_IDS","FLOWERA_ORDER_RATE_SECRET","YANDEX_ANALYTICS_TOKEN")]}
def gateway():
    return {"paths":{p:{method:{"x-yc-apigateway-integration":{"function_id":R["FID"],"payload_format_version":"2.0"}}
                        for method in methods} for p,methods in a["ROUTES"].items()}}

class Checks(unittest.TestCase):
    def test_exact_history_and_current(self):
        current=b'const DIRECT_ORDER_ENABLED=false; "./data/flowera-catalog-draft.json"'
        old=current+b'\nold';sha="a"*40
        result=m["page_report"](old,current,[(sha,old)])
        self.assertFalse(result["matchesCheckout"]);self.assertEqual(result["matchingRecentIndexRevision"],sha)
        self.assertTrue(result["directOrderFlagDisabled"])
        self.assertTrue(m["page_report"](current,current,[])["matchesCheckout"])
    def test_line_endings_not_content(self):
        self.assertTrue(m["page_report"](b"a\r\nb\r\n",b"a\nb\n",[])["matchesAfterLineEndingNormalization"])
        self.assertFalse(m["page_report"](b"a\r\nc\r\n",b"a\nb\n",[])["matchesAfterLineEndingNormalization"])
    def test_metadata_categories_no_private_values(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"]);p=version(a["PREVIOUS"],"SYNTHETIC_PRIVATE")
        p["status"]="SYNTHETIC_PRIVATE";p["environment"]["private"]="SYNTHETIC_PRIVATE"
        result=m["previous_report"](p,v,R,NOW)
        self.assertFalse(result["descriptionMatches"]);self.assertEqual(result["status"],"UNKNOWN")
        self.assertEqual(result["changedSettingGroups"],["environment"])
        self.assertNotIn("SYNTHETIC_PRIVATE",json.dumps(result))
    def test_gateway_known_extra_methods_and_unknown_route_count(self):
        spec=gateway()
        spec["paths"]["/cabinet"]["post"]=spec["paths"]["/cabinet"]["get"]
        spec["paths"]["/SYNTHETIC_PRIVATE"]={"get":{}}
        spec["paths"]["/api/orders"]={"post":{}}
        spec["paths"]["/{proxy+}"]={"get":{}}
        result=m["gateway_report"](spec,R["FID"])
        self.assertEqual(result["knownMethodDifferences"]["/cabinet"]["extra"],["post"])
        self.assertEqual(result["extraRouteCount"],3);self.assertEqual(result["dynamicRouteCount"],1)
        self.assertTrue(result["explicitApiOrdersRoute"]);self.assertNotIn("SYNTHETIC_PRIVATE",json.dumps(result))
    def test_gateway_wrong_integration_and_metadata_key(self):
        spec=gateway()
        op=spec["paths"]["/cabinet"]["get"]["x-yc-apigateway-integration"]
        op.update(function_id="other",tag="other",payload_format_version="1.0")
        spec["paths"]["/cabinet"]["summary"]="SYNTHETIC_PRIVATE"
        result=m["gateway_report"](spec,R["FID"])
        self.assertEqual([result[k] for k in ("functionMismatch","tagMismatch","payloadMismatch","unknownOperationKeys")],[1,1,1,1])
        self.assertNotIn("SYNTHETIC_PRIVATE",json.dumps(result))
    def test_stable_cloud_read_only(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"]);p=version(a["PREVIOUS"],a["PREVIOUS_DESCRIPTION"])
        spec={"openapiSpec":json.dumps(gateway())};request=Mock(side_effect=[v,p,spec,v,spec])
        previous,routes=m["cloud"]({**R,"request":request},"https://example.invalid/gateway",NOW)
        self.assertTrue(previous["matchesPriorContract"]);self.assertTrue(routes["matchesPriorExactRouteContract"])
        self.assertEqual(request.call_count,5)
        for call in request.call_args_list:self.assertEqual(len(call.args),2)
    def test_concurrent_cloud_change_blocks(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"]);p=version(a["PREVIOUS"],a["PREVIOUS_DESCRIPTION"])
        spec={"openapiSpec":json.dumps(gateway())};request=Mock(side_effect=[v,p,spec,{**v,"id":"other"},spec])
        with self.assertRaises(ValueError):m["cloud"]({**R,"request":request},"https://example.invalid/gateway",NOW)

if __name__=="__main__":unittest.main()
