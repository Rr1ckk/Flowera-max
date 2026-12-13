"""Explicit, disabled-only catalog notice release. No MAX sends or Gateway writes."""
import base64
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
from pathlib import Path

from check_catalog_notice_support import build, cloud_check
from release_founder_gateway import gateway_spec

def verify_disabled(invoke):
    checked = invoke({"action":"flowera-catalog-notices-check"})
    disabled = invoke({"action":"flowera-catalog-notices-run"})
    return (checked.get("statusCode")==200 and checked.get("body")=="Catalog notice read-only check passed."
            and disabled.get("statusCode")==409 and disabled.get("body")=="Catalog notifications disabled.")

def main():
    if os.environ.get("APPROVAL")!="FLOWERA CATALOG STAGE APPROVED":
        raise SystemExit("Explicit stage approval required.")
    with tempfile.TemporaryDirectory() as temp:
        package=Path(temp)/"catalog-stage.zip"
        build(package)
        release,token,current=cloud_check()
        request=release["request"]
        fid=release["FID"]
        api=release["FUNCTION"]
        expected=current["id"]
        settings=release["settings"](current)
        original=gateway_spec(token,request)
        def latest():
            return request(api+"/versions:byTag?"+urllib.parse.urlencode({"functionId":fid,"tag":"$latest"}),token)
        def assert_baseline():
            if latest().get("id")!=expected or gateway_spec(token,request)!=original or not release["check_closed_gateway"]("protected"):
                raise SystemExit("Working cabinet or Gateway changed. Stop before release.")
        # Verify the same database as the active function. No escalation of permissions.
        connection=current.get("environment",{}).get("YDB_CONNECTION_STRING","")
        endpoint=urllib.parse.urlsplit(connection)
        path=urllib.parse.parse_qs(endpoint.query).get("database",[])
        if (endpoint.scheme!="grpcs" or not endpoint.hostname or not endpoint.hostname.endswith(".yandexcloud.net")
            or endpoint.username or endpoint.password or len(path)!=1 or not re.fullmatch(r"/ru-central1/[a-z0-9]{20}/[a-z0-9]{20}",path[0])):
            raise SystemExit("Unexpected cabinet database.")
        database_id=path[0].rsplit("/",1)[-1]
        db=request("https://ydb.api.cloud.yandex.net/ydb/v1/databases/"+database_id,token)
        if db.get("id")!=database_id or db.get("name","").rsplit("/",1)[-1]!="flowera-db" or db.get("status")!="RUNNING":
            raise SystemExit("Database is not the reviewed running Flowera database.")
        assert_baseline()
        child={k:os.environ[k] for k in ("PATH","HOME","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE") if k in os.environ}
        child.update({"NODE_PATH":os.environ["RUNNER_TEMP"]+"/flowera-ydb/node_modules","YDB_CONNECTION_STRING":connection,"YDB_IAM_TOKEN":token})
        if subprocess.run(["node","scripts/create-catalog-notice-schema.mjs"],env=child,timeout=75).returncode:
            raise SystemExit("Schema migration not confirmed; cabinet unchanged. Do not grant broad permissions.")
        assert_baseline()
        runid=os.environ["GITHUB_RUN_ID"]
        if not re.fullmatch(r"\d+",runid):
            raise SystemExit("Invalid run identifier.")
        description="Flowera orders "+runid+" catalog disabled"
        def create(content,description):
            op=request(api+"/versions",token,{**settings,**content,"functionId":fid,"description":description})
            opid=op.get("id","")
            if not re.fullmatch(release["ID"],opid):
                raise SystemExit("Missing operation ID. Inspect cloud state before repeating.")
            for _ in range(45):
                if op.get("done"):
                    if "error" in op:
                        raise SystemExit("Cloud version operation failed. Inspect state before repeating.")
                    version=op.get("response",{}).get("id","")
                    if not re.fullmatch(release["ID"],version):
                        raise SystemExit("Version ID not confirmed.")
                    return version
                time.sleep(2)
                op=request(release["OPERATIONS"]+"/"+opid,token)
            raise SystemExit("Cloud version creation not confirmed; inspect state before repeating.")
        new=create({"content":base64.b64encode(package.read_bytes()).decode()},description)
        print("Candidate version created:",new,flush=True)
        def invoke(event):
            return request("https://functions.yandexcloud.net/"+fid+"?integration=raw",token,event)
        try:
            for _ in range(5):
                if latest().get("id")==new:
                    break
                time.sleep(2)
            live=latest()
            if live.get("id")!=new or release["settings"](live)!=settings or live.get("description")!=description:
                raise SystemExit("New active version or configuration differs.")
            if gateway_spec(token,request)!=original or not release["check_closed_gateway"]("protected"):
                raise SystemExit("Protected Gateway no longer verified.")
            try:
                with release["opener"].open("https://functions.yandexcloud.net/"+fid,timeout=10):
                    raise SystemExit("Anonymous direct invocation not denied.")
            except urllib.error.HTTPError as error:
                if error.code not in (401,403):
                    raise SystemExit("Anonymous direct invocation not confirmed.") from None
            if not verify_disabled(invoke) or latest().get("id")!=new:
                raise SystemExit("Disabled catalog handler checks failed.")
            print("Disabled catalog stage verified:",new)
            print("Existing order handler preserved; catalog sends disabled. No MAX messages sent by this release.")
        except (Exception,SystemExit):
            if latest().get("id")==new:
                # Preserve the exact prior immutable package and settings. Never delete versions.
                restored=create({"versionId":expected},"Flowera orders "+runid+" catalog restore")
                if latest().get("id")!=restored or gateway_spec(token,request)!=original or not release["check_closed_gateway"]("protected"):
                    raise SystemExit("Rollback created but health not confirmed. Inspect immediately.")
                print("Prior cabinet restored as:",restored,flush=True)
            raise SystemExit("Stage not verified. Check reported cloud state before repeating.") from None

if __name__=="__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        raise SystemExit("Cloud request failed with HTTP "+str(error.code)+". Inspect state before repeating.") from None
