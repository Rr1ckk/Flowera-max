import copy
import datetime as dt
import json
import runpy
import unittest
from unittest.mock import Mock
from pathlib import Path

a=runpy.run_path(str(Path(__file__).with_name("audit-hub-release-consistency.py")))
NOW=dt.datetime(2026,12,24,16,tzinfo=dt.timezone.utc)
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
    return {"paths":{p:{m:{"x-yc-apigateway-integration":{"function_id":R["FID"],"payload_format_version":"2.0"}}
                        for m in methods} for p,methods in a["ROUTES"].items()}}

class Checks(unittest.TestCase):
    def test_gateway_exact_closed_contract(self):
        spec=gateway()
        self.assertTrue(a["gateway_check"](spec,R["FID"]))
        for bad in ("/api/orders","/{proxy+}","/unexpected"):
            altered=copy.deepcopy(spec);altered["paths"][bad]={"post":{}}
            self.assertFalse(a["gateway_check"](altered,R["FID"]))
        altered=copy.deepcopy(spec);del altered["paths"]["/cabinet/orders"]
        self.assertFalse(a["gateway_check"](altered,R["FID"]))
    def test_gateway_wrong_function_or_tag(self):
        for key,value in (("function_id","other"),("tag","old"),("payload_format_version","1.0")):
            spec=gateway();spec["paths"]["/cabinet"]["get"]["x-yc-apigateway-integration"][key]=value
            self.assertFalse(a["gateway_check"](spec,R["FID"]))
    def test_metadata_pins_and_bad_cutoff(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"])
        self.assertTrue(a["metadata_ok"](v,R,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],NOW))
        for key,value in (("id","other"),("description","other"),("status","ERROR"),("runtime","other")):
            self.assertFalse(a["metadata_ok"]({**v,key:value},R,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],NOW))
        v["environment"]["FLOWERA_CATALOG_NOTICES_ENABLED_SINCE"]="2030-01-01T00:00:00Z"
        self.assertFalse(a["metadata_ok"](v,R,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],NOW))
    def test_duplicate_reference_blocks(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"]);v["secrets"].append(v["secrets"][0])
        self.assertFalse(a["metadata_ok"](v,R,a["ACTIVE"],a["ACTIVE_DESCRIPTION"],NOW))
    def test_snapshot_matches_and_detects_enabled_public_order(self):
        b={"index.html":b'const DIRECT_ORDER_ENABLED=false; "./data/flowera-catalog-draft.json"',
           "manager.html":b'"./data/flowera-catalog-draft.json"',
           "data/flowera-catalog-draft.json":b'{"products":[],"syncedAt":"2026-12-24T00:00:00Z"}'}
        generated=b["index.html"]+b'<script type="application/ld+json">{}</script>'
        published={**b,"index.html":generated}
        self.assertTrue(all(a["snapshot_check"](published,b,generated).values()))
        self.assertFalse(a["snapshot_check"](b,b,generated)["storefrontMatchesGenerated"])
        changed={**published,"index.html":generated.replace(b"false",b"true")}
        result=a["snapshot_check"](changed,b,generated)
        self.assertFalse(result["storefrontMatchesGenerated"]);self.assertFalse(result["directOrderFlagDisabled"])
        self.assertTrue(result["bothReferenceCatalog"])
    def test_cloud_only_reads_and_rollback_settings_match(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"]);p=version(a["PREVIOUS"],a["PREVIOUS_DESCRIPTION"])
        spec={"openapiSpec":json.dumps(gateway())}
        request=Mock(side_effect=[v,v,p,spec,v,spec])
        result=a["cloud_check"]({**R,"request":request},"https://example.invalid/gateway",NOW)
        self.assertTrue(all(result.values()))
        self.assertEqual(request.call_count,6)
        for call in request.call_args_list:self.assertEqual(len(call.args),2)
    def test_cloud_detects_previous_settings_drift_and_concurrent_release(self):
        v=version(a["ACTIVE"],a["ACTIVE_DESCRIPTION"]);p=version(a["PREVIOUS"],a["PREVIOUS_DESCRIPTION"])
        p["environment"]["other"]="synthetic"
        spec={"openapiSpec":json.dumps(gateway())}
        request=Mock(side_effect=[v,v,p,spec,{**v,"id":"other"},spec])
        result=a["cloud_check"]({**R,"request":request},"https://example.invalid/gateway",NOW)
        self.assertTrue(result["previousPreHubSourceReadable"]);self.assertFalse(result["previousSettingsMatchActive"])
        self.assertFalse(result["cloudMetadataStable"])

if __name__=="__main__":unittest.main()
