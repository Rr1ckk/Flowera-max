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
                if cmd.endswith("list-access-bindings"):return []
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
                    return dict(function_id=val("--function-id"),log_options={"disabled":True})
                self.assertEqual(act,"create")
                kind=val("--name").split("-")[-1]
                if fail and kind=="gw":raise RuntimeError("injected")
                row=dict(name=val("--name"),id=kind,folder_id=c.FOLDER,
                         ydb_full_endpoint="grpcs://ydb.serverless.yandexcloud.net:2135/?database=/ru-central1/test/db",
                         domain="fixture.apigw.yandexcloud.net",log_options={"disabled":True})
                if kind=="gw":
                    self.assertEqual(set(json.loads(Path(val("--spec")).read_text())["paths"]),{"/pickup","/review"})
                objects[kind]=(service,row)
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
