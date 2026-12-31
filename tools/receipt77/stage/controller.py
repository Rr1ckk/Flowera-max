"""Stage A. Linux operator console only. No production configuration imports."""
import argparse, hashlib, json, os, re, secrets, subprocess, sys, time, uuid, zipfile
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CLOUD = "b1gq8379gi3npgqt8kd0"
FOLDER = "b1ge29f741u5e2f711ri"
KINDS = {"gw":"serverless api-gateway", "fn":"serverless function",
         "db":"ydb database", "invoke":"iam service-account", "runtime":"iam service-account"}
FILES = ["tools/receipt77/"+f+".mjs" for f in ("entry","store","mobile","budget")] + [
    "scripts/"+f+".mjs" for f in ("order-service","ydb-orders","cloud-cabinet-ui")]

def check(ok):
    if not ok:
        raise RuntimeError("guard failed")

def process(argv, data=None, timeout=90):
    p = subprocess.run(argv, input=data, capture_output=True, timeout=timeout, check=False)
    check(p.returncode == 0)
    return p.stdout

def yc(cmd, *args):
    raw = process(["yc", *cmd.split(), *args, "--cloud-id", CLOUD, "--folder-id", FOLDER,
                   "--format","json"])
    return json.loads(raw or b"null")

def inventory():
    result = {}
    for service in dict.fromkeys(KINDS.values()):
        rows = yc(service+" list")
        check(isinstance(rows,list))
        result[service] = rows
    return result

def scope():
    f = yc("resource-manager folder get","--id",FOLDER)
    check(f["cloud_id"]==CLOUD and f["id"]==FOLDER and f["status"]=="ACTIVE")
    check(yc("resource-manager cloud get","--id",CLOUD)["name"]=="flowera-isolated-test")

def preflight():
    scope()
    check(not any(inventory().values()))
    for kind, key in [("cloud",CLOUD),("folder",FOLDER)]:
        bindings = yc("resource-manager "+kind+" list-access-bindings","--id",key)
        check(isinstance(bindings,list))
        for b in bindings:
            check(b["subject"]["type"]=="userAccount" and b["role_id"] in ("owner","monium.viewer"))
    check("const DIRECT_ORDER_ENABLED=false;" in (ROOT/"index.html").read_text())

def bundle(path):
    deps = HERE/"node_modules"
    check(json.loads((deps/"ydb-sdk/package.json").read_text())["version"]=="5.11.1")
    with zipfile.ZipFile(path,"x",zipfile.ZIP_DEFLATED) as z:
        z.writestr("index.js",'exports.handler=async e=>(await import("./tools/receipt77/entry.mjs")).handler(e);')
        for name in FILES:
            z.write(ROOT/name,name)
        for item in deps.rglob("*"):
            if item.is_file() and ".bin" not in item.parts:
                check(not item.is_symlink())
                z.write(item,item.relative_to(HERE))

def spec(fn, invoker):
    integration = dict(type="cloud_functions", function_id=fn, service_account_id=invoker,
                       payload_format_version="2.0")
    op = {"x-yc-apigateway-integration":integration,"responses":{"default":{"description":"pilot"}}}
    return {"openapi":"3.0.0","info":{"version":"1","title":"Pickup"},
            "paths":{p:{"post":op,"get":op} for p in ["/pickup","/review"]}}

def save(state, run):
    tmp = state/"tmp"
    tmp.write_text(json.dumps(run))
    tmp.replace(state/"manifest")

def cleanup(state):
    run=json.loads((state/"manifest").read_text())
    prefix=run["prefix"]
    check(re.fullmatch("p77-[a-f0-9]{16}",prefix) and run["folder"]==FOLDER)
    for file in ["guest","reviewer"]:
        (state/file).unlink(missing_ok=True)
    scope()
    failed=False
    for kind,service in KINDS.items():
        try:
            for row in yc(service+" list"):
                if row["name"]!=prefix+"-"+kind:
                    continue
                check(row["folder_id"]==FOLDER and run.get(kind)==row["id"])
                yc(service+" delete","--id",row["id"])
        except Exception:
            failed=True
    check(not any(inventory().values()) and not failed)
    print("EMPTY: gateway, function, database, service accounts")

def watchdog(state, seconds):
    unit="flowera-"+state.name+"-"+secrets.token_hex(5)
    process(["systemd-run","--user","--unit",unit,"--on-active="+str(seconds)+"s",
             "--timer-property=AccuracySec=1s",sys.executable,str(Path(__file__).resolve()),
             "cleanup",str(state)])
    process(["systemctl","--user","is-active",unit+".timer"])

def launch(state, work):
    run={"folder":FOLDER,"prefix":"p77-"+secrets.token_hex(8)}
    save(state,run)
    deadline=time.monotonic()+1200
    watchdog(state,1210)
    def create(kind,*args):
        check(time.monotonic()<deadline)
        name=run["prefix"]+"-"+kind
        row=yc(KINDS[kind]+" create","--name",name,*args)
        check(row["folder_id"]==FOLDER and row["name"]==name and re.fullmatch("[a-z0-9]+",row["id"]))
        run[kind]=row["id"]
        save(state,run)
        return row
    try:
        create("runtime")
        create("invoke")
        db=create("db","--serverless")
        path=db.get("database_path")
        if not path:
            endpoint=urlsplit(db["ydb_full_endpoint"])
            path=parse_qs(endpoint.query)["database"][0]
        check(re.fullmatch("/ru-central1/[a-z0-9]+/"+run["db"],path))
        create("fn")
        for kind,who,role in [("db","runtime","ydb.editor"),("fn","invoke","functions.functionInvoker")]:
            yc(KINDS[kind]+" add-access-binding","--id",run[kind],"--role",role,
               "--subject","serviceAccount:"+run[who])
        (work/"spec.json").write_text(json.dumps(spec(run["fn"],run["invoke"])))
        gw=create("gw","--spec",str(work/"spec.json"),"--no-logging")
        host=gw["domain"]
        check(re.fullmatch("[a-z0-9-]+[.]apigw[.]yandexcloud[.]net",host))
        check(gw["log_options"]["disabled"] is True)
        check(time.monotonic()<deadline)
        key=str(uuid.uuid4())
        data={"id":key,"database":path}
        for role in ("guest","reviewer"):
            code=secrets.token_hex(32)
            (state/role).write_text(code)
            data[role]=hashlib.sha256(code.encode()).hexdigest()
        data["token"]=process(["yc","iam","create-token"]).decode().strip()
        process(["node",str(HERE/"init.mjs")],json.dumps(data).encode(),45)
        start=int(time.time()*1000)
        deadline=min(deadline,time.monotonic()+600)
        watchdog(state,610)
        check(time.monotonic()<deadline)
        env=dict(PILOT_ENABLED="1",PILOT_START=str(start),PILOT_DB=path,
                 PILOT_ORIGIN="https://"+host,PILOT_UUID=key)
        v=yc("serverless function version create","--function-id",run["fn"],"--runtime","nodejs22",
             "--entrypoint","index.handler","--memory","256m","--execution-timeout","5s",
             "--service-account-id",run["runtime"],"--no-logging","--source-path",str(work/"app.zip"),
             "--environment",",".join(k+"="+v for k,v in env.items()))
        check(v["function_id"]==run["fn"] and v["log_options"]["disabled"] is True and not v.get("secrets"))
        check(time.monotonic()<deadline)
        print("https://"+host+"/pickup","https://"+host+"/review",flush=True)
        print("Private codes in operator directory. Ctrl-C closes early.",flush=True)
        while time.monotonic()<deadline:
            time.sleep(2)
    finally:
        cleanup(state)

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["preflight","launch","cleanup"])
    parser.add_argument("directory",nargs="?")
    parser.add_argument("--approve")
    a=parser.parse_args()
    if a.mode=="preflight":
        preflight()
        print("Empty isolated scope verified")
        return
    state=Path(a.directory).resolve()
    if a.mode=="cleanup":
        check(state.stat().st_uid==os.getuid() and state.stat().st_mode&0o077==0)
        cleanup(state)
        return
    check(a.approve=="STAGE-A-ONLY-"+FOLDER and not state.exists())
    check(process(["loginctl","show-user",str(os.getuid()),"-p","Linger","--value"]).strip()==b"yes")
    preflight()
    with TemporaryDirectory() as temp:
        work=Path(temp)
        bundle(work/"app.zip")
        state.mkdir(mode=0o700)
        launch(state,work)

if __name__=="__main__":
    try:
        main()
    except Exception:
        sys.exit("STOP: verify inventory and cleanup manifest privately")
