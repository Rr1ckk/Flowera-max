"""One-shot YDB metadata only; no row reads, backups created, or restoration."""
import datetime as dt
import json
import os
import re
import runpy
import subprocess
import sys
import urllib.error
import urllib.parse
from pathlib import Path

BASE="https://ydb.api.cloud.yandex.net/ydb/v1"
MANIFEST={"purpose":"hub-ydb-schema-retention-readonly","activeVersion":"d4etiqdbqomspldfkv4t","requestDate":"2026-12-25"}
MAX_PAGES=4

def pages(request,url,params,key,token):
    result=[];seen=set()
    for _ in range(MAX_PAGES):
        response=request(url+"?"+urllib.parse.urlencode({**params,"pageSize":100}),token)
        values=response.get(key,[])
        if not isinstance(values,list):raise ValueError("invalid result list")
        result.extend(values)
        next_token=response.get("nextPageToken")
        if not next_token:return result,True
        if not isinstance(next_token,str) or len(next_token)>100 or next_token in seen:raise ValueError("invalid cursor")
        seen.add(next_token);params={**params,"pageToken":next_token}
    return result,False

def timestamp(value):
    v=dt.datetime.fromisoformat(value.replace("Z","+00:00"))
    if v.tzinfo is None:raise ValueError("no timezone")
    return v

def covered(paths,database,names):
    # Recognize only exact known table paths; a root/directory entry alone is
    # not proof all its tables were included. Never print returned paths.
    if not all(isinstance(p,str) for p in paths):raise ValueError("invalid paths")
    seen=set(paths)
    return sum(any(p in seen for p in (name,"/"+name,database+"/"+name)) for name in names)

def schedule_config(db):
    value=db.get("backupConfig",{}).get("backupSettings",[])
    if not isinstance(value,list):raise ValueError("invalid config")
    return sum(1 for x in value if isinstance(x,dict) and isinstance(x.get("backupSchedule"),dict)
               and any(x["backupSchedule"].get(k) for k in ("dailyBackupSchedule","weeklyBackupSchedule","recurringBackupSchedule")))

def backup_report(request,token,folder,dbid,database,names,now):
    rows,complete=pages(request,BASE+"/backups",{"folderId":folder},"backups",token)
    ours=[b for b in rows if isinstance(b,dict) and b.get("databaseId")==dbid]
    ready=[]
    for b in ours:
        if b.get("status")!="READY":continue
        try:
            finished=timestamp(b["completedAt"])
            if finished<=now:ready.append((finished,b))
        except (ValueError,TypeError,KeyError,AttributeError):continue
    report={"listComplete":complete,"matchingListed":len(ours),"readyListed":sum(b.get("status")=="READY" for b in ours),
            "latestReadyTimestampVerified":bool(ready),"latestReadyAgeHours":None,
            "pathsComplete":False,"knownTablesCovered":None,"knownTablesExpected":len(names)}
    if not ready:return report
    finished,b=max(ready,key=lambda v:v[0]);report["latestReadyAgeHours"]=int((now-finished).total_seconds()//3600)
    bid=b.get("id")
    if not isinstance(bid,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,50}",bid):return report
    try:
        paths,done=pages(request,BASE+"/backups/"+bid+"/paths",{},"paths",token)
        report.update(pathsComplete=done,knownTablesCovered=covered(paths,database,names))
    except urllib.error.HTTPError as error:
        report["pathsHttpStatus"]=error.code
    except Exception:
        report["pathsUnconfirmed"]=True
    return report

def self_test():
    now=dt.datetime(2026,12,25,12,tzinfo=dt.timezone.utc)
    names=["flowera_orders","finance_days"]
    db="/local"
    calls=[]
    def mock(url,token):
        calls.append(url)
        if "/paths?" in url:return {"paths":[db+"/flowera_orders","finance_days","unknown"]}
        if "pageToken=" in url:return {"backups":[{"id":"ok","databaseId":"correct","status":"READY","completedAt":"2026-12-25T10:00:00Z"}]}
        return {"backups":[{"id":"wrong","databaseId":"other","status":"READY","completedAt":"2026-12-25T11:00:00Z"},
                           {"databaseId":"correct","status":"CREATING"}],"nextPageToken":"next"}
    r=backup_report(mock,"synthetic","folder","correct",db,names,now)
    assert r=={"listComplete":True,"matchingListed":2,"readyListed":1,"latestReadyTimestampVerified":True,
               "latestReadyAgeHours":2,"pathsComplete":True,"knownTablesCovered":2,"knownTablesExpected":2}
    assert len(calls)==3 and "/ok/paths?" in calls[-1]
    assert covered([db,"other/flowera_orders"],db,names)==0
    assert covered([db+"/flowera_orders","finance_days","finance_days"],db,names)==2
    assert backup_report(lambda *a:{"backups":[]},"t","f","d",db,names,now)["latestReadyAgeHours"] is None
    def repeat(*a):return {"x":[],"nextPageToken":"same"}
    try:pages(repeat,"test",{},"x","t")
    except ValueError:pass
    else:raise AssertionError("cursor loop accepted")
    assert schedule_config({"backupConfig":{"backupSettings":[{"backupSchedule":{"dailyBackupSchedule":{"executeTime":{}}}},{"backupSchedule":{}}]}})==1
    print("Backup filters, exact path coverage, pagination and schedule assertions passed.")

def live():
    if json.loads(Path("deploy/hub-ydb-schema-retention-audit.json").read_text())!=MANIFEST:raise ValueError("manifest mismatch")
    a=runpy.run_path("scripts/audit-hub-release-consistency.py")
    r=runpy.run_path("scripts/release-orders-oidc.py")
    script="scripts/audit-hub-ydb-schema.mjs"
    names=json.loads(subprocess.check_output(["node",script,"--names"],text=True,timeout=10))
    if len(names)!=14 or len(set(names))!=14 or not all(re.fullmatch(r"[a-z_]+",n) for n in names):raise ValueError("unexpected allowlist")
    token=r["oidc"]();request=r["request"]
    def latest():
        return request(r["FUNCTION"]+"/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}),token)
    now=dt.datetime.now(dt.timezone.utc);active=latest()
    if not a["metadata_ok"](active,r,MANIFEST["activeVersion"],a["ACTIVE_DESCRIPTION"],now):raise ValueError("active version mismatch")
    connection=active["environment"]["YDB_CONNECTION_STRING"]
    database=urllib.parse.parse_qs(urllib.parse.urlsplit(connection).query)["database"][0];dbid=database.rsplit("/",1)[1]
    db=request(BASE+"/databases/"+dbid,token)
    if db.get("id")!=dbid or db.get("name","").rsplit("/",1)[-1]!="flowera-db" or db.get("status")!="RUNNING":raise ValueError("database mismatch")
    if db.get("folderId") not in (None,r["FOLDER"]):raise ValueError("folder mismatch")
    print("Verified active HUB references the running database; no connection details printed.",flush=True)
    try:
        print("BACKUP_SCHEDULE "+json.dumps({"configuredSchedules":schedule_config(db)}),flush=True)
    except Exception:print("BACKUP_SCHEDULE unconfirmed.",flush=True)
    backup_ok=False
    try:
        b=backup_report(request,token,r["FOLDER"],dbid,database,names,now)
        print("BACKUP_METADATA "+json.dumps(b,sort_keys=True),flush=True)
        backup_ok=b["listComplete"] and b["latestReadyTimestampVerified"] and b["pathsComplete"] and b["knownTablesCovered"]==len(names)
    except urllib.error.HTTPError as error:print("BACKUP_METADATA blocked: HTTP "+str(error.code)+".",flush=True)
    except Exception:print("BACKUP_METADATA inconclusive.",flush=True)
    child={k:os.environ[k] for k in ("PATH","HOME","NODE_PATH","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE") if k in os.environ}
    child.update({"YDB_IAM_TOKEN":token,"YDB_CONNECTION_STRING":connection})
    # Child receives only the short-lived IAM token, fixed connection, and basic runtime settings.
    # No SDK/driver errors, customer rows or arbitrary metadata printed.
    code=subprocess.run(["node",script,"--describe"],env=child,timeout=120,check=False).returncode
    after=latest()
    stable=a["metadata_ok"](after,r,MANIFEST["activeVersion"],a["ACTIVE_DESCRIPTION"],dt.datetime.now(dt.timezone.utc)) and r["settings"](active)==r["settings"](after)
    print("ACTIVE_METADATA_STABLE "+str(bool(stable)).lower(),flush=True)
    print("No data reads, DDL, backup creation, restoration, release, IAM or tag changes.",flush=True)
    return 0 if code==0 and stable and backup_ok else 1

if __name__=="__main__":
    try:
        if sys.argv[1:]==["--self-test"]:self_test()
        elif sys.argv[1:]==["--live"]:raise SystemExit(live())
        else:raise ValueError("mode required")
    except urllib.error.HTTPError as error:
        print("YDB metadata audit blocked: HTTP "+str(error.code)+".");raise SystemExit(1)
    except Exception:
        print("YDB metadata audit inconclusive.");raise SystemExit(1)
