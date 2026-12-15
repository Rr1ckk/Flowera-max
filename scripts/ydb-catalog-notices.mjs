import {randomUUID} from "node:crypto";
// Uses createOrderQuery's serializable transaction helper, but independent tables.
// Run migration and verify privileges on an isolated YDB before connecting to timer.
export function createCatalogNoticeQueue(run){
 return {
  async enqueue({id,recipient,text}){
   await run("DECLARE $id AS Utf8; DECLARE $recipient AS Utf8; DECLARE $text AS Utf8;\n$existing=SELECT notice_id FROM flowera_catalog_notices WHERE notice_id=$id AND recipient=$recipient;\nINSERT INTO flowera_catalog_notices (notice_id,recipient,body,delivered,notify_after,created_at)\nSELECT $id AS notice_id,$recipient AS recipient,$text AS body,false AS delivered,CurrentUtcTimestamp() AS notify_after,CurrentUtcTimestamp() AS created_at\nFROM (SELECT 1 AS marker) AS candidate\nWHERE NOT EXISTS (SELECT notice_id FROM $existing);",{id,recipient,text});
  },
  async claim(recipient,id){
   const lease=randomUUID();
   const rows=await run("DECLARE $recipient AS Utf8; DECLARE $lease AS Utf8;"+(id?" DECLARE $id AS Utf8;":"")+"\n$pending=SELECT notice_id,recipient,body FROM flowera_catalog_notices WHERE recipient=$recipient AND delivered=false AND notify_after<=CurrentUtcTimestamp()"+(id?" AND notice_id=$id":" AND notice_id!='catalog-control-v1'u")+" ORDER BY created_at,notice_id LIMIT 1;\nSELECT notice_id,body FROM $pending;\nUPDATE flowera_catalog_notices ON SELECT notice_id,recipient,$lease AS lease,Unwrap(CurrentUtcTimestamp()+Interval('PT2M')) AS notify_after FROM $pending;",id?{recipient,lease,id}:{recipient,lease});
   const item=rows[0];return item?{id:item.notice_id,recipient,text:item.body,lease}:null;
  },
  async complete({id,recipient,lease}){
   await run("DECLARE $id AS Utf8; DECLARE $recipient AS Utf8; DECLARE $lease AS Utf8;\nUPDATE flowera_catalog_notices SET delivered=true WHERE notice_id=$id AND recipient=$recipient AND lease=$lease;",{id,recipient,lease});
  }
 };
}
