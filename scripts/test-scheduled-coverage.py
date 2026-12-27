import datetime as dt
import runpy
import unittest

monitor = runpy.run_path("scripts/check-scheduled-coverage.py")
END = dt.datetime(2026, 12, 24, 12, tzinfo=dt.timezone.utc)
START = END - dt.timedelta(hours=48)
iso = monitor["iso"]


def run(i, workflow=1, minutes=0, event="schedule", conclusion="success"):
    created = START + dt.timedelta(minutes=minutes)
    return {"id": i, "workflow_id": workflow, "head_branch": "main",
            "head_repository": {"full_name": "Rr1ckk/Flowera-max"}, "event": event,
            "status": "completed", "conclusion": conclusion, "created_at": iso(created),
            "updated_at": iso(created + dt.timedelta(seconds=1))}


class Tests(unittest.TestCase):
    def test_schedule_gap_despite_all_success(self):
        rows = [run(1, minutes=120), run(2, minutes=540)]
        result, successes = monitor["summary"]("active", rows, 15, START, END)
        self.assertEqual(result["nominal_48h"], 192)
        self.assertEqual(result["observed"], 2)
        self.assertEqual(result["successful"], 2)
        self.assertEqual(result["max_internal_gap_minutes"], 420)
        self.assertEqual(result["status"], "schedule-gap")

    def test_disabled_and_empty(self):
        result, _ = monitor["summary"]("disabled_manually", [], 30, START, END)
        self.assertEqual(result["status"], "disabled")
        self.assertEqual(result["max_unobserved_minutes"], 2880)
        self.assertEqual(result["last_run_utc"], None)

    def test_complete_nominal_report_counts_workflow_runs_not_attempts(self):
        rows = [run(i+1, minutes=15*i) for i in range(192)]
        rows[0]["run_attempt"] = 4
        result, _ = monitor["summary"]("active", rows, 15, START, END)
        self.assertEqual(result["observed"], 192)
        self.assertEqual(result["status"], "counts-observed")

    def test_cancelled_and_skipped_not_success(self):
        result, _ = monitor["summary"]("active", [run(1, conclusion="skipped"), run(2, conclusion="cancelled")], 30, START, END)
        self.assertEqual(result["successful"], 0)

    def test_history_pagination_and_scope(self):
        file = "flowwow-sync.yml"
        rows = [run(i+1, minutes=i) for i in range(105)]
        mutations = [None, "duplicate", "foreign", "incomplete", "unstable"]
        for mutation in mutations:
            calls = []
            def get(path, params=None):
                if params is None:
                    return {"id": 1, "path": ".github/workflows/" + file, "state": "active"}
                self.assertEqual(params["branch"], "main")
                self.assertEqual(params["event"], "schedule")
                calls.append(params["page"])
                first = [dict(r) for r in rows[:100]]
                more = [dict(r) for r in rows[100:]]
                if mutation == "duplicate":
                    more[0] = first[0]
                if mutation == "foreign":
                    more[0]["head_repository"] = {"full_name": "other/repo"}
                if mutation == "incomplete":
                    more.pop()
                if mutation == "unstable" and len(calls) == 3:
                    first[0]["conclusion"] = "failure"
                return {"total_count": 105, "workflow_runs": first if params["page"] == 1 else more}
            if mutation:
                with self.assertRaises(ValueError):
                    monitor["collect"](get, file, "schedule", START, END)
            else:
                state, collected = monitor["collect"](get, file, "schedule", START, END)
                self.assertEqual(len(collected), 105)
                self.assertEqual(calls, [1, 2, 1])

    def test_pages_later_success_does_not_assert_parity(self):
        files = {f: i+1 for i,(f,_) in enumerate(monitor["SPECS"].values())}
        def get(path, params=None):
            file = path.split("/")[0]
            wid = files[file]
            if params is None:
                return {"id":wid,"path":".github/workflows/"+file,"state":"active"}
            event = "workflow_run" if file == "flowera-pages.yml" else "schedule"
            minutes = 1500 if event == "workflow_run" else 1400
            return {"total_count":1,"workflow_runs":[run(wid,wid,minutes,event)]}
        value = monitor["report"](get, END)
        self.assertEqual(value["pages_after_latest_scheduled_sync"], "later-pages-success-observed-not-catalog-parity")
        self.assertIn("does not prove", value["limitations"])


if __name__ == "__main__":
    unittest.main()
