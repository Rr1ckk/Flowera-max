"""Read-only Actions schedule coverage report; never dispatch or retry workflows."""
import datetime as dt
import json
import os
import urllib.parse
import urllib.request

REPO = "Rr1ckk/Flowera-max"
API = "https://api.github.com/repos/" + REPO + "/actions/workflows/"
SPECS = {
    "sync": ("flowwow-sync.yml", 360),
    "catalog_notices": ("flowera-catalog-notifications.yml", 30),
    "max_retries": ("flowera-notice-retries.yml", 15),
    "pages": ("flowera-pages.yml", None),
}
WINDOW = dt.timedelta(hours=48)


def instant(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("Invalid run timestamp")
    parsed = dt.datetime.fromisoformat(value[:-1] + "+00:00")
    return parsed


def iso(value):
    return value.isoformat(timespec="seconds").replace("+00:00", "Z")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def make_get(token):
    opener = urllib.request.build_opener(NoRedirect())
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "flowera-readonly-schedule-check",
               "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        headers["Authorization"] = "Bearer " + token

    def get(path, params=None):
        # The caller only uses the four exact workflow names from SPECS.
        allowed = {name for name, _ in SPECS.values()}
        if path not in allowed and path not in {name + "/runs" for name in allowed}:
            raise ValueError("Unexpected endpoint")
        uri = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
        with opener.open(urllib.request.Request(uri, headers=headers, method="GET"), timeout=15) as result:
            if result.status != 200:
                raise ValueError("Unexpected response status")
            data = result.read(8 * 1024 * 1024 + 1)
        if len(data) > 8 * 1024 * 1024:
            raise ValueError("Response exceeds size limit")
        return json.loads(data)
    return get


def collect(get, file, event, start, end):
    info = get(file)
    workflow_id = info.get("id")
    if (type(workflow_id) is not int or workflow_id <= 0 or
            info.get("path") != ".github/workflows/" + file or
            info.get("state") not in {"active", "disabled_manually", "disabled_inactivity", "disabled_fork", "deleted"}):
        raise ValueError("Unverified workflow metadata")
    params = {"branch": "main", "created": iso(start) + ".." + iso(end), "per_page": 100}
    if event:
        params["event"] = event

    def page(number):
        value = get(file + "/runs", {**params, "page": number})
        total, runs = value.get("total_count"), value.get("workflow_runs")
        if type(total) is not int or not 0 <= total <= 1000 or not isinstance(runs, list):
            raise ValueError("Unverified history count")
        if len(runs) != min(100, max(0, total - (number - 1) * 100)):
            raise ValueError("Incomplete history page")
        for run in runs:
            if (type(run.get("id")) is not int or run["id"] <= 0 or run.get("workflow_id") != workflow_id
                    or run.get("head_branch") != "main" or run.get("head_repository", {}).get("full_name") != REPO
                    or (event and run.get("event") != event)
                    or not start <= instant(run.get("created_at")) <= end
                    or instant(run.get("updated_at")) < instant(run.get("created_at"))
                    or not isinstance(run.get("status"), str)):
                raise ValueError("Unverified run metadata")
        return total, runs

    total, first = page(1)
    runs = list(first)
    for i in range(2, (total + 99) // 100 + 1):
        next_total, more = page(i)
        if next_total != total:
            raise ValueError("History changed while reading")
        runs.extend(more)
    if len({r["id"] for r in runs}) != total:
        raise ValueError("Duplicate or incomplete history")
    final_total, final = page(1)
    signature = lambda items: [(r["id"], r["status"], r.get("conclusion"), r["updated_at"]) for r in items]
    if final_total != total or signature(first) != signature(final):
        raise ValueError("History changed while reading")
    return info["state"], runs


def summary(state, runs, cadence, start, end):
    times = sorted(instant(r["created_at"]) for r in runs)
    successes = sorted((r for r in runs if r["status"] == "completed" and r.get("conclusion") == "success"),
                       key=lambda r: instant(r["created_at"]))
    gaps = [(b - a).total_seconds() / 60 for a, b in zip(times, times[1:])]
    # Boundary gaps show the unobserved part of the window as well.
    covered = [start, *times, end]
    max_unobserved = max((b - a).total_seconds() / 60 for a, b in zip(covered, covered[1:]))
    expected = int((end - start).total_seconds() / 60 / cadence) if cadence else None
    status = "disabled" if state != "active" else "event-driven" if cadence is None else (
        "schedule-gap" if len(times) < expected or max_unobserved > 2 * cadence else "counts-observed")
    return {"state": state, "status": status, "nominal_48h": expected, "observed": len(runs),
            "successful": len(successes), "max_internal_gap_minutes": round(max(gaps)) if gaps else None,
            "max_unobserved_minutes": round(max_unobserved),
            "last_run_utc": iso(times[-1]) if times else None,
            "last_success_utc": successes[-1]["created_at"] if successes else None}, successes


def report(get, end):
    start = end - WINDOW
    output = {"from_utc": iso(start), "to_utc": iso(end), "workflows": {},
              "limitations": "Run metadata only; success does not prove a handler ran, a message arrived, or Pages matches main."}
    successes = {}
    for key, (file, cadence) in SPECS.items():
        state, runs = collect(get, file, "schedule" if cadence else None, start, end)
        output["workflows"][key], successes[key] = summary(state, runs, cadence, start, end)
    sync = successes["sync"][-1] if successes["sync"] else None
    if sync is None:
        relation = "no-successful-scheduled-sync-observed"
    elif any(instant(p["created_at"]) >= instant(sync["updated_at"]) for p in successes["pages"]):
        relation = "later-pages-success-observed-not-catalog-parity"
    elif end - instant(sync["updated_at"]) <= dt.timedelta(minutes=30):
        relation = "waiting-or-unverified"
    else:
        relation = "no-later-pages-success-observed"
    output["pages_after_latest_scheduled_sync"] = relation
    return output


def main():
    try:
        now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
        data = report(make_get(os.environ.get("FLOWERA_ACTIONS_READ_TOKEN")), now)
    except Exception:
        # Never print an upstream exception, URL, response body, or token.
        print("Schedule coverage inconclusive: metadata unavailable or incomplete.")
        return 1
    print(json.dumps(data, ensure_ascii=False, indent=2))
    # A metadata gap is recorded as a finding, not a workflow error or auto-dispatch.
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
