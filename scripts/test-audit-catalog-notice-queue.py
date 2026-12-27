import datetime as dt
import runpy
import unittest

m=runpy.run_path("scripts/audit-catalog-notice-queue.py")
r={"FID":"f","RUNTIME_ACCOUNT":"a","ORIGIN":"https://example.invalid"}
now=dt.datetime(2026,12,24,tzinfo=dt.timezone.utc)

def fixture():
    return {"id":m["VERSION"],"description":m["DESCRIPTION"],"functionId":"f","status":"ACTIVE",
            "runtime":"nodejs22","entrypoint":"index.handler","serviceAccountId":"a",
            "environment":{"CABINET_ORIGIN":r["ORIGIN"],"FLOWERA_CATALOG_NOTICES_ENABLED_SINCE":"2026-12-14T00:00:00Z",
                           "YDB_CONNECTION_STRING":"grpcs://example.yandexcloud.net:2135?database=/ru-central1/"+"a"*20+"/"+"b"*20},
            "secrets":[{"environmentVariable":"FLOWERA_BOT_TOKEN"},{"environmentVariable":"FLOWERA_ORDER_OWNER_IDS"}]}

class Tests(unittest.TestCase):
    def test_exact_release_and_connection(self):
        self.assertEqual(m["connection_for"](fixture(),r,now)[1],"b"*20)
        for key,value in [("id","c"*20),("description","other"),("status","ERROR"),("runtime","other")]:
            with self.assertRaises(ValueError):
                m["connection_for"]({**fixture(),key:value},r,now)

    def test_control_and_wrong_database_block(self):
        for key,value in [("FLOWERA_ORDER_CONTROL_OWNER_PIN",""),("FLOWERA_ORDER_CATALOG_URL",""),
                          ("YDB_CONNECTION_STRING","https://external.invalid"),
                          ("FLOWERA_CATALOG_NOTICES_ENABLED_SINCE","2030-01-01T00:00:00Z")]:
            v=fixture();v["environment"][key]=value
            with self.assertRaises(ValueError):
                m["connection_for"](v,r,now)

    def test_aggregate_shape_no_extra_fields(self):
        data={"pending":3,"due":2,"notDueOrUnknown":1,"acknowledged":4,"controlAckRows":2}
        self.assertEqual(m["validate_counts"](data),data)
        for patch in [{"recipient":"synthetic"},{"pending":4},{"pending":True},{"acknowledged":-1}]:
            with self.assertRaises(ValueError):
                m["validate_counts"]({**data,**patch})

    def test_forecast_aggregate_and_conditional_bounds(self):
        data={"events":3,"arrivalEvents":2,"staleEvents":1,"neverQueued":1,"eventsWithTwoAck":2,
              "storedRows":4,"acknowledgedRows":4,"conditionalNewRowsLower":2,"conditionalNewRowsUpper":6}
        self.assertEqual(m["validate_forecast"](data),data)
        for patch in [{"recipient":"synthetic"},{"arrivalEvents":1},{"staleEvents":2},
                      {"eventsWithTwoAck":3},{"acknowledgedRows":5},{"conditionalNewRowsLower":0},{"events":65}]:
            with self.assertRaises(ValueError):
                m["validate_forecast"]({**data,**patch})

if __name__=="__main__":
    unittest.main()
