"""Stage A. Linux operator console only. No production configuration imports."""
import fcntl, argparse, hashlib, json, os, re, secrets, subprocess, sys, time, uuid, zipfile
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CLOUD = "b1gq8379gi3npgqt8kd0"
FOLDER = "b1ge29f741u5e2f711ri"
KINDS = {"gw":"serverless api-gateway", "fn":"serverless function",
         "db":"ydb database", "invoke":"iam service-account", "runtime":"iam service-account"}
FILES = ["tools/receipt77/stage/init.mjs","tools/receipt77/schema.sql"] + ["tools/receipt77/"+f+".mjs" for f in ("entry","store","mobile","budget")] + [
    "scripts/"+f+".mjs" for f in ("order-service","ydb-orders","cloud-cabinet-ui")]

class Stop(RuntimeError):
    """Only controller-defined codes, never provider output."""

def check(ok, code="GUARD"):
    if not ok:
        raise Stop(code)

def process(argv, data=None, timeout=90):
    p = subprocess.run(argv, input=data, capture_output=True, timeout=timeout, check=False)
    check(p.returncode == 0)
    return p.stdout

def yc(cmd, *args):
    # cmd is a static operation name. Never include args, output or exceptions.
    operation = "YC_" + cmd.upper().replace(" ", "_").replace("-", "_")
    try:
        raw = process(["yc", *cmd.split(), *args, "--cloud-id", CLOUD, "--folder-id", FOLDER,
                       "--format","json"], timeout=35 if cmd.endswith(" delete") else 5 if cmd.endswith((" list"," get")) else 90)
        return json.loads(raw or b"null")
    except subprocess.TimeoutExpired:
        raise Stop(operation+"_TIMEOUT") from None
    except OSError:
        raise Stop("YC_UNAVAILABLE") from None
    except ValueError:
        raise Stop(operation+"_JSON") from None
    except Stop:
        raise Stop(operation+"_FAILED") from None

def inventory():
    result = {}
    for service in dict.fromkeys(KINDS.values()):
        rows = yc(service+" list")
        check(isinstance(rows,list),"INVENTORY_FORMAT")
        result[service] = rows
    return result

def scope():
    f = yc("resource-manager folder get","--id",FOLDER)
    check(f["cloud_id"]==CLOUD and f["id"]==FOLDER and f["status"]=="ACTIVE","FOLDER_SCOPE")
    check(yc("resource-manager cloud get","--id",CLOUD)["name"]=="flowera-isolated-test","CLOUD_SCOPE")

def preflight():
    scope()
    for service, rows in inventory().items():
        check(not rows, "NONEMPTY_"+service.upper().replace(" ","_").replace("-","_"))
    for kind,key,role in [("cloud",CLOUD,"resource-manager.clouds.owner"),
                          ("folder",FOLDER,"monium.viewer")]:
        bindings = yc("resource-manager "+kind+" list-access-bindings","--id",key)
        code = "IAM_"+kind.upper()
        check(isinstance(bindings,list) and len(bindings)==1, code+"_COUNT")
        binding = bindings[0]
        check(isinstance(binding,dict) and isinstance(binding.get("subject"),dict)
              and binding["subject"].get("type")=="userAccount", code+"_SUBJECT")
        check(binding.get("role_id")==role, code+"_ROLE")
    check("const DIRECT_ORDER_ENABLED=false;" in (ROOT/"index.html").read_text(),"INTAKE_FLAG")


def bundle(path):
    deps = HERE/"node_modules"
    check(json.loads((deps/"ydb-sdk/package.json").read_text())["version"]=="5.11.1","SDK_VERSION")
    with zipfile.ZipFile(path,"x",zipfile.ZIP_DEFLATED) as z:
        z.writestr("index.js",'exports.handler=async e=>(await import("./tools/receipt77/entry.mjs")).handler(e);')
        for name in FILES:
            z.write(ROOT/name,name)
        for item in deps.rglob("*"):
            if item.is_file() and ".bin" not in item.parts:
                check(not item.is_symlink(),"PACKAGE_SYMLINK")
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
    with (state/"lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        (state/"stop").touch()
        _cleanup(state)
        (state/"empty").touch()
        (state/"attention").unlink(missing_ok=True)

def _cleanup(state):
    run=json.loads((state/"manifest").read_text())
    prefix=run["prefix"]
    check(re.fullmatch("p77-[a-f0-9]{16}",prefix) and run["folder"]==FOLDER,"MANIFEST_SCOPE")
    for file in ["guest","reviewer"]:
        (state/file).unlink(missing_ok=True)
    scope()
    failed=False
    for kind,service in KINDS.items():
        try:
            for row in yc(service+" list"):
                if row["name"]!=prefix+"-"+kind:
                    continue
                check(row["folder_id"]==FOLDER and run.get(kind)==row["id"],"RESOURCE_SCOPE")
                yc(service+" delete","--id",row["id"])
        except Exception:
            failed=True
    check(not any(inventory().values()) and not failed,"CLEANUP_INCOMPLETE")
    print("EMPTY: gateway, function, database, service accounts")

def watch(state):
    run=json.loads((state/"manifest").read_text())
    scope()  # verify inherited authorization before acknowledging readiness
    while time.time()<run["until"] and time.monotonic()<run["mono"]:
        if (state/"empty").exists():
            return
        if (state/"stop").exists() or time.time()-(state/"parent").stat().st_mtime>110:
            break
        (state/"ready").touch()
        time.sleep(2)
    for attempt in range(2):
        if attempt and time.time()>run["until"]+60:
            break
        try:
            cleanup(state)
            return
        except Exception:
            (state/"attention").touch()
            time.sleep(5)

def watchdog(state):
    (state/"parent").touch()
    with open(os.devnull,"rb") as null:
        child=subprocess.Popen(["nohup","setsid","-w",sys.executable,str(Path(__file__).resolve()),
                                "watch",str(state)],stdin=null,stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL,close_fds=True)
    for _ in range(60):
        check(child.poll() is None,"WATCHDOG_EXIT")
        if (state/"ready").exists():
            return
        time.sleep(.5)
    raise Stop("WATCHDOG_TIMEOUT")

def guard(state,run,margin=0):
    check(time.monotonic()+margin<run["mono"] and time.time()+margin<run["until"],"DEADLINE")
    check(not (state/"stop").exists() and time.time()-(state/"ready").stat().st_mtime<10,"HEARTBEAT")
    (state/"parent").touch()

def database_path(db, db_id):
    # yc ydb database create --serverless returns a connection URI in endpoint.
    # Only extract a path. Never use a response-supplied host for authentication.
    paths=[]
    if db.get("database_path"):
        paths.append(db["database_path"])
    for field in ("endpoint", "ydb_full_endpoint"):
        if field not in db:
            continue
        raw=db[field]
        check(isinstance(raw,str) and raw.isascii() and raw.isprintable(),"DB_ENDPOINT_FORMAT")
        try:
            uri=urlsplit(raw)
        except ValueError:
            raise Stop("DB_ENDPOINT_FORMAT") from None
        check(uri.scheme=="grpcs" and uri.netloc=="ydb.serverless.yandexcloud.net:2135"
              and uri.path in ("","/") and not uri.fragment,"DB_ENDPOINT_TARGET")
        values=parse_qs(uri.query,keep_blank_values=True).get("database",[])
        check(len(values)==1 and values[0],"DB_ENDPOINT_DATABASE")
        paths.append(values[0])
    check(paths,"DB_ENDPOINT_MISSING")
    for path in paths:
        check(isinstance(path,str) and re.fullmatch("/ru-central1/[a-z0-9]+/"+re.escape(db_id),path),
              "DB_PATH")
    check(len(set(paths))==1,"DB_PATH_CONFLICT")
    return paths[0]

def disabled_logging(resource,code):
    options=resource.get("log_options")
    check(isinstance(options,dict) and options.get("disabled") is True,code)

def gateway_host(gateway,expected_id):
    host=gateway.get("domain")
    check(isinstance(host,str) and re.fullmatch(
        r"[a-z0-9]{20}[.][a-z0-9]{8}[.]apigw[.]yandexcloud[.]net",host),"GATEWAY_HOST")
    check(host.split(".",1)[0]==expected_id,"GATEWAY_DOMAIN_ID")
    disabled_logging(gateway,"GATEWAY_LOGGING")
    return host

def verify_version(version,run):
    check(isinstance(version,dict) and version.get("function_id")==run["fn"],"VERSION_FUNCTION")
    check(version.get("service_account_id")==run["runtime"],"VERSION_ACCOUNT")
    check(version.get("status")=="ACTIVE" and version.get("entrypoint")=="index.handler"
          and version.get("runtime")=="nodejs22","VERSION_RUNTIME")
    check(version.get("secrets",[])==[],"VERSION_SECRETS")
    disabled_logging(version,"VERSION_LOGGING")

def verify_seed(result):
    if isinstance(result,str):
        try:
            result=json.loads(result)
        except ValueError:
            raise Stop("SEED_JSON") from None
    check(isinstance(result,dict) and set(result)=={"seeded"} and result["seeded"] is True,
          "SEED_RESPONSE")

def launch(state, work):
    run={"until":int(time.time())+540,"mono":time.monotonic()+540,"folder":FOLDER,"prefix":"p77-"+secrets.token_hex(8)}
    save(state,run)
    watchdog(state)
    def create(kind,*args):
        guard(state,run,95)
        name=run["prefix"]+"-"+kind
        row=yc(KINDS[kind]+" create","--name",name,*args)
        check(row["folder_id"]==FOLDER and row["name"]==name and re.fullmatch("[a-z0-9]+",row["id"]),"CREATED_RESOURCE")
        run[kind]=row["id"]
        save(state,run)
        return row
    try:
        create("runtime")
        create("invoke")
        db=create("db","--serverless")
        path=database_path(db,run["db"])
        create("fn")
        guard(state,run,95)
        yc("ydb database add-access-binding","--id",run["db"],"--role","ydb.editor",
           "--subject","serviceAccount:"+run["runtime"])
        (work/"spec.json").write_text(json.dumps(spec(run["fn"],run["invoke"])))
        gw=create("gw","--spec",str(work/"spec.json"),"--no-logging")
        host=gateway_host(gw,run["gw"])
        guard(state,run,95)
        key=str(uuid.uuid4())
        data={"id":key,"database":path}
        for role in ("guest","reviewer"):
            code=secrets.token_hex(32)
            (state/role).write_text(code)
            data[role]=hashlib.sha256(code.encode()).hexdigest()
        start=(run["until"]-600)*1000
        env=dict(PILOT_ENABLED="1",PILOT_START=str(start),PILOT_DB=path,
                 PILOT_ORIGIN="https://"+host,PILOT_UUID=key,
                 PILOT_GUEST_HASH=data["guest"],PILOT_REVIEW_HASH=data["reviewer"])
        v=yc("serverless function version create","--function-id",run["fn"],"--runtime","nodejs22",
             "--entrypoint","index.handler","--memory","256m","--execution-timeout","30s",
             "--service-account-id",run["runtime"],"--no-logging","--source-path",str(work/"app.zip"),
             "--environment",",".join(k+"="+v for k,v in env.items()))
        verify_version(v,run)
        guard(state,run,95)
        result=yc("serverless function invoke","--id",run["fn"],"--data",'{"stageA":"initialize"}')
        verify_seed(result)
        guard(state,run,95)
        yc("serverless function add-access-binding","--id",run["fn"],"--role",
           "functions.functionInvoker","--subject","serviceAccount:"+run["invoke"])
        guard(state,run,30)
        print("https://"+host+"/pickup","https://"+host+"/review",flush=True)
        print("Private codes in operator directory. Ctrl-C closes early.",flush=True)
        while time.monotonic()<run["mono"]-3:
            guard(state,run)
            time.sleep(2)
    finally:
        cleanup(state)

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["preflight","launch","cleanup","watch"])
    parser.add_argument("directory",nargs="?")
    parser.add_argument("--approve")
    a=parser.parse_args()
    if a.mode=="preflight":
        preflight()
        print("Empty isolated scope verified")
        return
    check(a.directory,"STATE_DIRECTORY_REQUIRED")
    state=Path(a.directory).resolve()
    if a.mode in ("watch","cleanup"):
        check(state.stat().st_uid==os.getuid() and state.stat().st_mode&0o077==0,"STATE_PERMISSIONS")
        (watch if a.mode=="watch" else cleanup)(state)
        return
    check(a.approve=="STAGE-A-ONLY-"+FOLDER,"LAUNCH_APPROVAL")
    check(not state.exists(),"STATE_EXISTS")
    preflight()
    with TemporaryDirectory() as temp:
        work=Path(temp)
        bundle(work/"app.zip")
        state.mkdir(mode=0o700)
        launch(state,work)

if __name__=="__main__":
    try:
        main()
    except Stop as error:
        sys.exit("STOP "+str(error))
    except (KeyError, TypeError, AttributeError, ValueError):
        sys.exit("STOP RESPONSE_OR_CONFIG_FORMAT")
    except OSError:
        sys.exit("STOP LOCAL_IO")
    except Exception:
        sys.exit("STOP UNEXPECTED")
