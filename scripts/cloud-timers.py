"""Generate and verify private YC timer rules offline. Never applies a plan."""
from decimal import Decimal as D
import argparse
import json
from pathlib import Path
import re

# UTC minutes, target, memory (MiB), illustrative billed duration per tick.
JOBS = {
    "flowwow": ((9,39), "fallback", 256, 5),
    "catalog": ((2,17,32,47), "notice", 512, 3),
    "max": (tuple(range(0,60,5)), "notice", 512, 1)
}
PROTECTED = {"b1gjt1k44vium5o01gkh", "d4ebrvmkuoghtbka22dc",
             "aje7q4aeuj58p13srq4v", "ajeou16ip4l9s0eck3a0"}


def estimate(*, seconds=None, fallback_memory=256, versions=1, ru=10, gets=1, extra=None):
    """31 days, no free quotas, no retries. Rates in RUB for Russia."""
    seconds = seconds if seconds is not None else {k:v[3] for k,v in JOBS.items()}
    if (set(seconds) != set(JOBS) or fallback_memory not in (256,512) or
            any(type(n) is not int or n < 1 for n in (versions, ru, gets, *seconds.values())) or
            (extra is not None and (not extra.is_finite() or extra < 0))):
        raise ValueError("Invalid budget assumptions")
    hours = 31*24
    count = sum(len(v[0])*hours for v in JOBS.values())
    gbh = sum(D(len(minutes)*hours*seconds[job]*(fallback_memory if job=="flowwow" else memory))
              / (1024*3600) for job,(minutes,_,memory,_) in JOBS.items())
    cost = gbh*D("6.48") + D(count)*D("18.97")/1000000
    cost += D(hours*versions)*D("0.0274") + D(count*gets)*D("3.79")/10000
    cost += D(count*ru)*D("24.64")/1000000
    total = cost + (extra or 0)
    return {"ticks":count, "rub":str(total.quantize(D("0.01"))),
            "budget":"over" if total > 50 else "unknown" if extra is None else "within-model"}


def rules(targets):
    if set(targets) != {"fallback","notice"}:
        raise ValueError("Both isolated functions required")
    seen = set(PROTECTED)
    for target in targets.values():
        if set(target) != {"folder","function","invoker","tag"} or not re.fullmatch(
                r"release-[a-f0-9]{12}",target["tag"]):
            raise ValueError("Use a verified release tag")
        for key in ("folder","function","invoker"):
            value = target[key]
            if not re.fullmatch("[a-z0-9]{20}",value) or value in seen:
                raise ValueError("Refusing shared or production target")
            seen.add(value)
    result = {}
    for job,(minutes,key,_,_) in JOBS.items():
        t = targets[key]
        timer = {"cronExpression":",".join(map(str,minutes))+" * * * ? *", "payload":job,
                 "invokeFunction":{"functionId":t["function"],"functionTag":t["tag"],
                                   "serviceAccountId":t["invoker"]}}
        result[job] = {"name":"flowera-"+job+"-timer", "folderId":t["folder"],"rule":{"timer":timer}}
    return result


def verify(targets, actual):
    expected = rules(targets)
    if set(actual) != set(expected):
        raise ValueError("Unexpected timer set")
    ids = {}
    for job, spec in expected.items():
        current = actual[job]
        tid = current.get("id","")
        if (not re.fullmatch("[a-z0-9]{20}",tid) or tid in ids.values() or
                current.get("status") != "ACTIVE" or any(current.get(k) != v for k,v in spec.items())):
            raise ValueError("Unverified timer, status, retry or target")
        ids[job] = tid
    return ids


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--targets",type=Path)
    parser.add_argument("--actual",type=Path)
    parser.add_argument("--extra-rub",type=D)
    args = parser.parse_args()
    if args.actual and not args.targets:
        parser.error("--actual requires --targets")
    report = {"estimate":estimate(extra=args.extra_rub),"deployment":"disabled"}
    if args.targets:
        targets = json.loads(args.targets.read_text())
        if args.actual:
            verify(targets, json.loads(args.actual.read_text()))
            report["rules_verified"] = True
        else:
            report["proposed"] = rules(targets)
    print(json.dumps(report,indent=2))
