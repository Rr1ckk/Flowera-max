import json, tempfile, unittest, zipfile, subprocess
from pathlib import Path
from unittest.mock import patch
import controller as c

class Stage(unittest.TestCase):
    def test_package(self):
        with tempfile.TemporaryDirectory() as d:
            z=Path(d)/"app.zip"
            c.bundle(z)
            print("zip bytes",z.stat().st_size)
            with zipfile.ZipFile(z) as src:
                self.assertEqual({p for p in src.namelist() if not p.startswith("node_modules/")},
                                 {"index.js",*c.FILES})
                src.extractall(d)
            subprocess.run(["node","-e",'''const sdk=require("ydb-sdk");
              if(typeof sdk.MetadataAuthService!=="function")process.exit(1);
              if(typeof require("@yandex-cloud/nodejs-sdk/dist/token-service/metadata-token-service").MetadataTokenService!=="function")process.exit(1);
              require("./index.js").handler({}).then(r=>{if(r.statusCode!==403)process.exit(1)})'''],
              cwd=d,check=True,env={"PATH":c.os.environ["PATH"]})

    def test_controller(self):
        for fail in (False,True):
            objects={}
            seq=[]
            def fake(cmd,*args):
                seq.append(cmd)
                def val(k):return args[args.index(k)+1]
                if cmd=="resource-manager folder get":
                    return dict(id=c.FOLDER,cloud_id=c.CLOUD,status="ACTIVE")
                if cmd=="resource-manager cloud get":return dict(name="flowera-isolated-test")
                if cmd.endswith("list-access-bindings"):
                    role="resource-manager.clouds.owner" if " cloud " in cmd else "monium.viewer"
                    return [{"subject":{"type":"userAccount"},"role_id":role}]
                service,act=cmd.rsplit(" ",1)
                if act=="invoke":return {"seeded": True}
                if act=="list":return [r for s,r in objects.values() if s==service]
                if act=="delete":
                    self.assertEqual(objects.pop(val("--id"))[0],service)
                    return
                if act=="add-access-binding":
                    self.assertIn(val("--id"),objects)
                    return
                if service.endswith("version"):
                    self.assertIn("--no-logging",args)
                    return dict(function_id=val("--function-id"),log_options={"disabled":True},
                                service_account_id=val("--service-account-id"),status="ACTIVE",
                                runtime="nodejs22",entrypoint="index.handler")
                self.assertEqual(act,"create")
                kind=val("--name").split("-")[-1]
                if fail and kind=="gw":raise RuntimeError("injected")
                row=dict(name=val("--name"),id=kind,folder_id=c.FOLDER,
                         ydb_full_endpoint="grpcs://ydb.serverless.yandexcloud.net:2135/?database=/ru-central1/test/db",
                         domain="d5d00000000000000000.abcdefgh.apigw.yandexcloud.net",log_options={"disabled":True})
                if kind=="gw":
                    row["id"]="d5d00000000000000000"
                    self.assertEqual(set(json.loads(Path(val("--spec")).read_text())["paths"]),{"/pickup","/review"})
                objects[row["id"]]=(service,row)
                return row
            with tempfile.TemporaryDirectory() as d, patch.object(c,"yc",fake), patch.object(c,"watchdog") as timer, patch.object(c,"process",return_value=b"fixture"), patch.object(c.time,"sleep",side_effect=KeyboardInterrupt):
                root=Path(d)
                (root/"ready").touch()
                c.preflight()
                self.assertFalse(any(cmd.endswith("create") for cmd in seq))
                with self.assertRaises(RuntimeError if fail else KeyboardInterrupt):
                    c.launch(root,root)
                self.assertTrue(timer.called)
                if not fail:
                    self.assertLess(seq.index("serverless function invoke"),seq.index("serverless function add-access-binding"))
                self.assertFalse(objects)
                self.assertFalse((root/"guest").exists())
                c.cleanup(root)

    def test_scope_refusal(self):
        with patch.object(c,"yc",return_value={"cloud_id":"wrong"}):
            with self.assertRaises(RuntimeError):
                c.preflight()

    def test_watchdog(self):
        with tempfile.TemporaryDirectory() as d:
            state=Path(d)
            run=dict(mono=c.time.monotonic()+540,until=c.time.time()+540)
            c.save(state,run)
            (state/"parent").touch()
            def tick(_):
                c.guard(state,run)
                (state/"stop").touch()
            with patch.object(c,"scope"),patch.object(c,"cleanup") as stop,patch.object(c.time,"sleep",tick):
                c.watch(state)
                stop.assert_called_once_with(state)
            with self.assertRaises(RuntimeError):
                c.guard(state,run)

    def test_no_ready_no_writes(self):
        with tempfile.TemporaryDirectory() as d,patch.object(c,"watchdog"),patch.object(c,"yc") as yc,patch.object(c,"cleanup"):
            with self.assertRaises(FileNotFoundError):
                c.launch(Path(d),Path(d))
            yc.assert_not_called()

    def test_deadline(self):
        with tempfile.TemporaryDirectory() as d,patch.object(c,"scope"),patch.object(c,"cleanup") as stop:
            state=Path(d)
            c.save(state,dict(mono=0,until=0))
            c.watch(state)
            stop.assert_called_once_with(state)

class ScopeFix(unittest.TestCase):
    def test_exact_roles(self):
        def binding(role, subject="userAccount"):
            return {"role_id":role,"subject":{"type":subject}}
        cloud=binding("resource-manager.clouds.owner")
        folder=binding("monium.viewer")
        with patch.object(c,"scope"),patch.object(c,"inventory",return_value={}):
            with patch.object(c,"yc",side_effect=[[cloud],[folder]]):
                c.preflight()
            for rows,code in [
                ([[binding("owner")]],"CLOUD_ROLE"),
                ([[folder]],"CLOUD_ROLE"),
                ([[cloud],[cloud]],"FOLDER_ROLE"),
                ([[cloud],[binding("owner")]],"FOLDER_ROLE"),
                ([[cloud],[]],"FOLDER_COUNT"),
                ([[cloud,cloud]],"CLOUD_COUNT"),
                ([[cloud],[binding("monium.viewer","serviceAccount")]],"FOLDER_SUBJECT")]:
                with patch.object(c,"yc",side_effect=rows),self.assertRaisesRegex(c.Stop,"^IAM_"+code+"$"):
                    c.preflight()

    def test_safe_reasons(self):
        with patch.object(c,"process",return_value=b"private-marker"),self.assertRaisesRegex(c.Stop,"^YC_SERVERLESS_FUNCTION_CREATE_JSON$"):
            c.yc("serverless function create","--name","private-marker")
        with patch.object(c,"process",side_effect=c.Stop("private-marker")),self.assertRaisesRegex(c.Stop,"^YC_YDB_DATABASE_CREATE_FAILED$"):
            c.yc("ydb database create")
        with patch.object(c.sys,"argv",["controller.py","launch","private-marker"]),self.assertRaisesRegex(c.Stop,"^LAUNCH_APPROVAL$"):
            c.main()

class DatabasePathFix(unittest.TestCase):
    def test_cli_endpoint_and_compatibility(self):
        path="/ru-central1/testcloud/etntest"
        uri="grpcs://ydb.serverless.yandexcloud.net:2135/?database="+path
        for row in [{"endpoint":uri},{"endpoint":uri.replace(path,path.replace("/","%2F"))},
                    {"database_path":path},{"ydb_full_endpoint":uri}]:
            self.assertEqual(c.database_path(row,"etntest"),path)

    def test_rejection_codes(self):
        base="grpcs://ydb.serverless.yandexcloud.net:2135/?database=/ru-central1/testcloud/etntest"
        for row,code in [
            ({},"DB_ENDPOINT_MISSING"),
            ({"endpoint":None},"DB_ENDPOINT_FORMAT"),
            ({"endpoint":base.replace("grpcs","grpc")},"DB_ENDPOINT_TARGET"),
            ({"endpoint":base.replace("database=","other=")},"DB_ENDPOINT_DATABASE"),
            ({"endpoint":base+"&database=private-marker"},"DB_ENDPOINT_DATABASE"),
            ({"endpoint":base+"different"},"DB_PATH"),
            ({"endpoint":base,"database_path":"/ru-central1/other/etntest"},"DB_PATH_CONFLICT")]:
            with self.assertRaisesRegex(c.Stop,"^"+code+"$"):
                c.database_path(row,"etntest")

class RemainingContracts(unittest.TestCase):
    def test_gateway(self):
        gid="d5d"+"0"*17
        host=gid+".abcdefgh.apigw.yandexcloud.net"
        gw=dict(domain=host,log_options={"disabled":True})
        self.assertEqual(c.gateway_host(gw,gid),host)
        for bad in (host+".invalid",host.replace(".abcdefgh",""),host+".",
                    "https://"+host,"a."+host,host.replace("abc","a-c"),"z"+host[1:]):
            with self.assertRaises(c.Stop):
                c.gateway_host(dict(gw,domain=bad),gid)
        for value in (None,{},{"disabled":"true"},{"disabled":False}):
            with self.assertRaisesRegex(c.Stop,"GATEWAY_LOGGING"):
                c.gateway_host(dict(gw,log_options=value),gid)

    def test_version_and_seed(self):
        run=dict(fn="fn",runtime="sa")
        v=dict(function_id="fn",service_account_id="sa",runtime="nodejs22",
               entrypoint="index.handler",status="ACTIVE",log_options={"disabled":True})
        c.verify_version(v,run)
        for key in v:
            with self.assertRaises(c.Stop):
                c.verify_version(dict(v,**{key:None}),run)
        with self.assertRaisesRegex(c.Stop,"VERSION_SECRETS"):
            c.verify_version(dict(v,secrets=[{}]),run)
        c.verify_seed({"seeded":True})
        c.verify_seed('{"seeded":true}')
        for bad in ({"seeded":1},{"seeded":True,"error":True},{"body":"ok"},None,"private-marker"):
            with self.assertRaisesRegex(c.Stop,"^SEED_(JSON|RESPONSE)$"):
                c.verify_seed(bad)
