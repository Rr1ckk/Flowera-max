"""Offline regression checks. Never execute yc."""
import os
from copy import deepcopy
import cleanup
from types import SimpleNamespace
import tempfile
import time
import unittest
from unittest.mock import patch
import pr82 as p


class Scaffold(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        old = os.getcwd()
        self.addCleanup(os.chdir, old)
        os.chdir(tmp.name)
        self.s = dict(run="pr82-123456abcdef", cloud="a"*20, ids={}, deadline=time.time()+14400, expires=p.expiry(time.time()))
        self.rows = {}
        self.log = []
        mock = patch.object(p, "yc", self.fake)
        mock.start()
        self.addCleanup(mock.stop)

        rest = patch.object(p, "rest", self.rest)
        rest.start()
        self.addCleanup(rest.stop)
        self.roles = {}
        self.versions = []

    def rest(self, method, url, body=None):
        tid = "t"*20
        rows = self.rows[p.TRIGGER]
        if method == "POST":
            self.assertEqual(set(body["rule"]["timer"]), {"cronExpression", "payload", "invokeFunction"})
            rows[tid] = dict(deepcopy(body), id=tid, status="ACTIVE", folder_id=body["folderId"])
            return {"done": True, "response": {"id": tid}}
        return rows[tid]

    def fake(self, s, kind, op, *args):
        self.log.append((kind, op))
        rows = self.rows.setdefault(kind, {})
        if op == "version list":
            return self.versions
        if op == "version create":
            return dict(function_id=s["ids"]["guard"], service_account_id=s["ids"]["timer"],
                        tags=["expiry"], status="ACTIVE")
        if op == "whoami":
            return {"id": "u"*20, "type": "userAccount"}
        if kind == "resource-manager cloud" and op == "get":
            return {"organization_id": "o"*20}
        if op == "list-access-bindings":
            return self.roles.get(args[1], [])
        if op == "add-access-binding":
            self.roles[args[1]] = [{"subject": {"id": s["ids"]["timer"], "type": "serviceAccount"},
                                    "role_id": args[3]}]
            return {}
        if op == "remove-access-binding":
            self.roles.pop(args[1])
            return {}
        if op == "list":
            return list(rows.values())
        if op.startswith("create"):
            obj = dict(id=str(len(self.log)).zfill(20), name=args[1], labels={"pr82": s["run"], "expires": str(s["expires"])},
                       cloud_id=s["cloud"], folder_id=s["ids"].get("folder"),
                       serverless_database=dict(enable_throttling_rcu_limit=True,
                                                throttling_rcu_limit=10, storage_size_limit=10**9))
            rows[obj["id"]] = obj
            return obj
        if op == "pause":
            rows[args[1]]["status"] = "PAUSED"
        elif op == "delete":
            del rows[args[1]]
        elif op == "get":
            return rows[args[1]]
        else:
            self.fail(op)

    def test_roundtrip(self):
        p.create(self.s)
        self.assertEqual(len(self.rows[p.TRIGGER]), 1)
        p.destroy(self.s)
        self.assertEqual(list(self.s["ids"]), ["folder"])
        self.s["delete_empty_folder"] = True
        p.destroy(self.s)
        self.assertFalse(any(self.rows.values()))

    def test_identity(self):
        p.create(self.s)
        self.rows[p.DB][self.s["ids"]["db"]]["folder_id"] = "b"*20
        with self.assertRaises(RuntimeError):
            p.destroy(self.s)
        self.assertNotIn((p.DB, "delete"), self.log)
        self.assertNotIn((p.FOLDER, "delete"), self.log)

    def test_partial(self):
        original = self.fake
        def fail(s, k, op, *args):
            if k == p.SECRET and op == "create":
                raise TimeoutError
            return original(s, k, op, *args)
        with patch.object(p, "yc", fail), self.assertRaises(TimeoutError):
            p.create(self.s)
        with self.assertRaises(RuntimeError):
            p.destroy(self.s)
        self.assertEqual(self.s["pending"], "marker")
        self.assertTrue(self.rows[p.TRIGGER])

    def test_version_denied(self):
        self.versions = ["unverified"]
        with self.assertRaises(RuntimeError):
            p.create(self.s)
        self.assertNotIn(p.TRIGGER, self.rows)

    def test_public_denied(self):
        self.roles[self.s["cloud"]] = [{"subject": {"id": "allUsers", "type": "system"}}]
        with self.assertRaises(RuntimeError):
            p.create(self.s)
        self.assertNotIn(p.TRIGGER, self.rows)

    def test_rewritten_retry_stops_before_charges(self):
        def changed(method, url, body=None):
            data = self.rest(method, url, body)
            if method == "GET":
                data["rule"]["timer"]["invokeFunctionWithRetry"] = {}
            return data
        with patch.object(p, "rest", changed), self.assertRaises(RuntimeError):
            p.create(self.s)
        self.assertNotIn((p.DB, "create"), self.log)
        self.assertNotIn((p.SECRET, "create"), self.log)

    def test_ttl(self):
        for minute in range(1440):
            now = 1767139200 + minute*60
            start = p.expiry(now)
            self.assertTrue(now + 12000 <= start <= now + 12660)
            self.assertLessEqual(start + 1200, now + 14400)
            self.assertNotIn("*", p.schedule(start))
            self.assertLessEqual(int(p.schedule(start).split()[0].split(",")[-1]), 59)

    def test_guard(self):
        s = self.s
        folder = "f"*20
        expires = str(s["expires"])
        info = dict(id=folder, cloudId=s["cloud"], status="ACTIVE", name=s["run"]+"-folder",
                    labels={"pr82": s["run"], "expires": expires})
        meta = dict(event_type="yandex.cloud.events.serverless.triggers.TimerMessage",
                    folder_id=folder, cloud_id=s["cloud"])
        event = {"messages": [{"event_metadata": meta, "details": {"payload": s["run"]}}]}
        ctx = SimpleNamespace(token={"access_token": "offline"})
        with patch.dict(os.environ, TARGET=folder, CLOUD=s["cloud"], RUN=s["run"], EXPIRES=expires), \
                patch.object(cleanup, "api", return_value=info) as api, patch("time.time") as clock:
            clock.return_value = int(expires)-1
            self.assertEqual(cleanup.handler(event, ctx)["statusCode"], 403)
            api.assert_not_called()
            clock.return_value += 1
            info["labels"]["pr82"] = "foreign"
            self.assertEqual(cleanup.handler(event, ctx)["statusCode"], 403)
            self.assertEqual(api.call_count, 1)
            info["labels"]["pr82"] = s["run"]
            self.assertEqual(cleanup.handler(event, ctx)["statusCode"], 200)
            self.assertEqual(api.call_args.args[-1], "DELETE")
            self.assertIn("/"+folder+"?", api.call_args.args[1])
            info["status"] = "DELETING"
            cleanup.handler(event, ctx)
            self.assertEqual(api.call_args.args[-1], "GET")

    def test_budget(self):
        for extra in ("0", "NaN", "0.05144", "10"):
            with patch("sys.argv", ["pr82", "prepare", "--approved-run", self.s["run"],
                       "--cloud", self.s["cloud"], "--approve-folder-cleanup-iam", "--extra-rub", extra]), self.assertRaises(SystemExit):
                p.main()
        self.assertEqual(self.log, [])


if __name__ == "__main__":
    unittest.main()
