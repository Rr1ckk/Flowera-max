"""Offline regression checks. Never execute yc."""
import os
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
        self.s = dict(run="pr82-123456abcdef", cloud="a"*20, ids={}, deadline=time.time()+14400)
        self.rows = {}
        self.log = []
        mock = patch.object(p, "yc", self.fake)
        mock.start()
        self.addCleanup(mock.stop)

    def fake(self, s, kind, op, *args):
        self.log.append((kind, op))
        rows = self.rows.setdefault(kind, {})
        if op == "list":
            return list(rows.values())
        if op.startswith("create"):
            obj = dict(id=str(len(self.log)).zfill(20), name=args[1], labels={"pr82": s["run"]},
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
        self.assertEqual(self.log.count((p.TRIGGER, "pause")), 2)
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
        self.assertFalse(self.rows[p.TRIGGER])

    def test_budget(self):
        for extra in ("0", "NaN", "4.34224", "10"):
            with patch("sys.argv", ["pr82", "prepare", "--approved-run", self.s["run"],
                       "--cloud", self.s["cloud"], "--watchdog-confirmed", "--extra-rub", extra]), self.assertRaises(SystemExit):
                p.main()
        self.assertEqual(self.log, [])


if __name__ == "__main__":
    unittest.main()
