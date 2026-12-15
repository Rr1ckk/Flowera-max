// Worker-only claims. Keep the cabinet's SQL and release archive untouched.
import {randomUUID} from "node:crypto";
import {createCatalogNoticeQueue} from "./ydb-catalog-notices.mjs";
import {createYdbOrders} from "./ydb-orders.mjs";

const retryFields = `
  COALESCE(retry_count,0ul)+1ul AS retry_count,
  IF(COALESCE(retry_count,0ul)>=4ul,Timestamp("2099-01-01T00:00:00Z"),
    Unwrap(CurrentUtcTimestamp()+Interval('PT2M'))) AS notify_after`;

export function workerOrders(run) {
  return {...createYdbOrders(run), async claim(orderId) {
    const lease = randomUUID();
    const [row] = await run(`
      DECLARE $lease AS Utf8;
      ${orderId ? "DECLARE $orderId AS Utf8;" : ""}
      $pending=SELECT order_id,assigned_florist_id,retry_count FROM flowera_orders VIEW notification_queue
        WHERE notified=false AND COALESCE(retry_count,0ul)<5ul ${orderId ? "AND order_id=$orderId" : ""}
          AND notify_after<=CurrentUtcTimestamp() ORDER BY notify_after LIMIT 1;
      SELECT p.order_id AS order_id,a.employee_id AS assigned_florist_id FROM $pending AS p
        LEFT JOIN (SELECT employee_id FROM staff_accounts WHERE active=true AND role='florist'u) AS a
        ON p.assigned_florist_id=a.employee_id;
      UPDATE flowera_orders ON SELECT order_id,$lease AS notify_lease,${retryFields} FROM $pending;
    `,orderId ? {lease,orderId} : {lease});
    return row && {id:row.order_id,employee:row.assigned_florist_id,lease};
  }};
}

export function workerCatalog(run) {
  return {...createCatalogNoticeQueue(run),async claim(recipient) {
    const lease = randomUUID();
    const [row] = await run(`
      DECLARE $lease AS Utf8;
      DECLARE $recipient AS Utf8;
      $pending=SELECT notice_id,recipient,body,retry_count FROM flowera_catalog_notices
        WHERE recipient=$recipient AND delivered=false AND COALESCE(retry_count,0ul)<5ul
          AND notify_after<=CurrentUtcTimestamp() AND notice_id!='catalog-control-v1'u
        ORDER BY created_at,notice_id LIMIT 1;
      SELECT notice_id,body FROM $pending;
      UPDATE flowera_catalog_notices ON SELECT notice_id,recipient,$lease AS lease,${retryFields} FROM $pending;
    `,{lease,recipient});
    return row ? {id:row.notice_id,recipient,text:row.body,lease} : null;
  }};
}
