"""Bounded Gateway log test using only synthetic unauthenticated request data."""
import datetime
import re
import runpy
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from release_founder_gateway import GATEWAY, GATEWAY_URL, gateway_spec

BASELINE = "d4eeh1cam7u0ke8g6i6l"
DESCRIPTION = "Flowera orders 49372518107 catalog active"

def summarize(entries, request_id, body_marker, cookie_marker):
    # Never emit entry content, headers, IDs, destination or real data.
    related = [str(entry) for entry in entries if request_id in str(entry)]
    return len(related), any(body_marker in s for s in related), any(cookie_marker in s for s in related)

def main():
    import grpc
    from google.protobuf.timestamp_pb2 import Timestamp
    from yandex.cloud.logging.v1.log_reading_service_pb2 import Criteria, ReadRequest
    from yandex.cloud.logging.v1.log_reading_service_pb2_grpc import LogReadingServiceStub
    r = runpy.run_path("scripts/release-orders-oidc.py")
    token = r["oidc"]()
    request = r["request"]
    def latest():
        return request(r["FUNCTION"]+"/versions:byTag?"+urllib.parse.urlencode({"functionId":r["FID"],"tag":"$latest"}),token)
    def closed():
        v=latest()
        return v.get("id")==BASELINE and v.get("description")==DESCRIPTION and r["check_closed_gateway"]("protected")
    if not closed():
        raise SystemExit("Current protected release differs; test stopped.")
    original = gateway_spec(token,request)
    gateway = request(GATEWAY_URL,token)
    if gateway.get("id") != GATEWAY or gateway.get("status") != "ACTIVE":
        raise SystemExit("Gateway metadata unavailable.")
    opts=gateway.get("logOptions") or {}
    if opts.get("disabled") is True:
        print("Gateway logging disabled; no log probe needed. Historical logs not reviewed.")
        return
    group=opts.get("logGroupId")
    if not group:
        folder=opts.get("folderId") or gateway.get("folderId")
        if not re.fullmatch(r["ID"],folder or ""):
            raise SystemExit("Log destination unresolved.")
        result=request("https://logging.api.cloud.yandex.net/logging/v1/logGroups?"+urllib.parse.urlencode({"folderId":folder,"filter":'name = "default"'}),token)
        groups=[x.get("id") for x in result.get("groups",result.get("logGroups",[])) if x.get("name")=="default"]
        if len(groups)!=1:
            raise SystemExit("Default log destination unresolved.")
        group=groups[0]
    if not re.fullmatch(r["ID"],group or ""):
        raise SystemExit("Invalid log destination.")
    since=Timestamp()
    since.FromDatetime(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(seconds=3))
    body_marker="flowera_synthetic_body_"+uuid.uuid4().hex
    cookie_marker="flowera_synthetic_cookie_"+uuid.uuid4().hex
    # An unrecognized cookie, no session and no credentials. Existing protected
    # staff endpoint rejects before any staff writes. No customer data or order.
    probe=urllib.request.Request(r["ORIGIN"]+"/cabinet/staff",
        data=urllib.parse.urlencode({"probe":body_marker}).encode(),method="POST",
        headers={"Content-Type":"application/x-www-form-urlencoded","Cookie":"flowera_probe="+cookie_marker,"Origin":r["ORIGIN"]})
    try:
        with r["opener"].open(probe,timeout=10):
            raise SystemExit("Unexpected authorized response.")
    except urllib.error.HTTPError as e:
        if e.code!=401:
            raise SystemExit("Unexpected protected route response.")
        request_id=e.headers.get("x-request-id") or e.headers.get("x-yc-request-id")
    print("Synthetic unauthenticated POST rejected: HTTP 401.")
    if not request_id or not re.fullmatch(r"[A-Za-z0-9._:-]{8,160}",request_id):
        raise SystemExit("No usable response request ID; log test inconclusive.")
    # Read a narrowly scoped time window, Gateway resource only, exact
    # request-ID filter. All values remain in runner memory.
    with grpc.secure_channel("reader.logging.yandexcloud.net:443",grpc.ssl_channel_credentials()) as channel:
        stub=LogReadingServiceStub(channel)
        for _ in range(6):
            until=Timestamp()
            until.FromDatetime(datetime.datetime.now(datetime.timezone.utc))
            criteria=Criteria(log_group_id=group,resource_ids=[GATEWAY],
                since=since,until=until,page_size=100,filter='request_id = "'+request_id+'"')
            try:
                result=stub.Read(ReadRequest(criteria=criteria),metadata=(("authorization","Bearer "+token),),timeout=10)
            except grpc.RpcError as e:
                raise SystemExit("Log read unavailable: "+e.code().name+". No log contents emitted.") from None
            count,body,cookie=summarize(result.entries,request_id,body_marker,cookie_marker)
            if result.next_page_token:
                raise SystemExit("Log response not complete; test inconclusive.")
            if count:
                if not closed() or gateway_spec(token,request)!=original:
                    raise SystemExit("Protected release changed during probe.")
                print("Matched synthetic request log entries:",count)
                print("Synthetic body marker present:",body)
                print("Synthetic cookie marker present:",cookie)
                if body or cookie:
                    raise SystemExit("Synthetic sensitive fields found. Review logging before launch.")
                print("Markers not found in matching entries for rejected request only.")
                print("Successful order route and historical records remain unverified.")
                return
            time.sleep(8)
    raise SystemExit("No matching log entries; test inconclusive, not a pass.")

if __name__=="__main__":
    try:
        main()
    except urllib.error.HTTPError as e:
        raise SystemExit("Cloud metadata request HTTP "+str(e.code)+".") from None
