"""New release orchestration tests only; fake API, no credentials or network."""
import hashlib
import json
import os
import tempfile
import unittest
import urllib.error
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
import runpy

class StageATest(unittest.TestCase):
    def execute(self, mode):
        m=runpy.run_path("scripts/release-hub-stage-a.py")
        actual=m["main"].__globals__
        cfg={"runtime":"nodejs22","environment":{},"secrets":[]}
        fid="f"*20
        def version(vid,desc,tags):
            return {"id":vid,"functionId":fid,"description":desc,"tags":tags,"status":"ACTIVE",
                    "resources":{"memory":"268435456"},"executionTimeout":"30s","logOptions":{"disabled":True},
                    **deepcopy(cfg)}
        baseline=version(m["BASELINE"],m["BASE_DESC"],[m["TAG"],"$latest"])
        old=version(m["OLDER"],"old",[m["OLDER_TAG"]])
        latest=baseline
        writes=[]
        class DenyingOpener:
            def open(self,request,**kwargs):
                url=request if isinstance(request,str) else request.full_url
                status=403 if "functions.yandexcloud.net" in url else (
                    303 if url.endswith("/cabinet/orders") else
                    401 if url.endswith(("/cabinet/finance","/cabinet/staff")) else 404)
                raise urllib.error.HTTPError(url,status,"synthetic",{},None)
        def req(url,token,data=None):
            nonlocal latest
            if data is not None:
                self.assertEqual(url,"https://fake/functions/versions")
                writes.append(data)
                if mode=="unknown":return {}
                new_id=("n" if len(writes)==1 else "r")*20
                baseline["tags"]=[m["TAG"]]
                latest=version(new_id,data["description"],["$latest"])
                return {"id":"o"*20,"done":True,"response":{"id":new_id}}
            if "versions:byTag" in url:
                if "tag=%24latest" in url:return latest
                if m["TAG"] in url:return baseline
                if m["OLDER_TAG"] in url:return old
            if url.endswith(":spec?format=JSON"):return {"openapiSpec":"{}"}
            if url==m["GATEWAY_URL"]:return {"status":"ACTIVE","folderId":"folder","logOptions":{"folderId":"folder"}}
            if url.endswith("/functions/"+fid):return {"name":"flowera-cabinet","folderId":"folder"}
            raise AssertionError("unexpected fake request")
        r={"FID":fid,"FOLDER":"folder","FUNCTION":"https://fake/functions","OPERATIONS":"https://fake/ops",
           "ORIGIN":"https://example.invalid","ID":"[a-z0-9]{20}","request":req,"oidc":lambda:"fake",
           "settings":lambda v:{k:v[k] for k in cfg},"opener":DenyingOpener()}
        maps={"scripts/release-orders-oidc.py":r,
              "scripts/audit-hub-release-consistency.py":{
                  "metadata_ok":lambda v,r,vid,desc,now:v["id"]==vid and v["description"]==desc,
                  "read_public":lambda *a:b"const DIRECT_ORDER_ENABLED = false;"},
              "scripts/audit-hub-rollback-retention.py":{"root_report":lambda *a:{}},
              "scripts/release-hub-icon-only.py":{
                  "gateway_ok":lambda *a:True,
                  "guest":lambda *a:not(mode=="rollback" and latest["id"]=="n"*20)}}
        if mode=="enabled":
            baseline["environment"]={m["FLAG"]:"1"}
        with tempfile.TemporaryDirectory() as tmp:
            archive=Path(tmp)/"fake.zip";archive.write_bytes(b"synthetic payload")
            actual["DIGEST"]=hashlib.sha256(archive.read_bytes()).hexdigest()
            if mode=="wrong-digest":archive.write_bytes(b"wrong")
            with patch.dict(os.environ,{"GITHUB_EVENT_NAME":"push","GITHUB_REF":"refs/heads/main",
                                         "GITHUB_REPOSITORY":"Rr1ckk/Flowera-max","GITHUB_RUN_ATTEMPT":"1",
                                         "GITHUB_RUN_ID":"123"}), patch("runpy.run_path",side_effect=lambda p:maps[p]):
                if mode=="success":m["main"](archive)
                else:
                    with self.assertRaises(m["GateError"]):m["main"](archive)
        expected={"success":1,"rollback":2,"unknown":1,"enabled":0,"wrong-digest":0}[mode]
        self.assertEqual(len(writes),expected)
        if writes:
            self.assertIn("content",writes[0]);self.assertNotIn("versionId",writes[0])
            self.assertEqual(writes[0]["environment"],{})
        if mode=="rollback":
            self.assertEqual(writes[1]["versionId"],m["BASELINE"])
            self.assertNotIn("content",writes[1])
    def test_success(self):self.execute("success")
    def test_rollback(self):self.execute("rollback")
    def test_unknown_never_retry(self):self.execute("unknown")
    def test_enabled_rejected(self):self.execute("enabled")
    def test_wrong_digest_rejected(self):self.execute("wrong-digest")

if __name__=="__main__":unittest.main()
