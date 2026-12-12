import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";

export function createOrderQuery(driver, {StatusCode, TypedData, TypedValues}, {allResults=false} = {}) {
  return async function run(sql, values = {}) {
    const params = Object.fromEntries(Object.entries(values).map(([key,value]) => [
      key.startsWith("$") ? key : "$" + key,
      typeof value === "number" ? TypedValues.uint64(value) : TypedValues.utf8(value)
    ]));
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await driver.tableClient.withSessionRetry(session => session.executeQuery(sql, params, {
          beginTx: {serializableReadWrite: {}}, commitTx: true
        }));
        if (allResults) return (result.resultSets ?? []).map(set => TypedData.createNativeObjects(set));
        return result.resultSets?.[0] ? TypedData.createNativeObjects(result.resultSets[0]) : [];
      } catch (error) {
        if (error?.constructor.status !== StatusCode.ABORTED || attempt >= 4) throw error;
        await delay(15 * (attempt + 1) + Math.floor(Math.random() * 20));
      }
    }
  };
}

const principal = `
SELECT a.employee_id AS id,a.role AS role FROM staff_sessions AS s
INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id
WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp()
  AND s.auth_method='password'u AND a.active=true AND a.password_version=s.password_version
  AND a.role IN ('owner'u,'manager'u,'florist'u)`;

// run executes the complete statement in one serializable read-write transaction.
export function createYdbOrders(run) {
  function execute(sql, values) {
    const declarations = Object.entries(values).map(([key, value]) =>
      `DECLARE $${key} AS ${typeof value === "number" ? "Uint64" : "Utf8"};`).join("\n");
    return run(declarations + "\n" + sql, values);
  }

  return {
    async find(id) {
      const rows = await execute(
        "SELECT order_id,fingerprint,status,total FROM flowera_orders WHERE order_id=$id;", {id});
      return rows[0];
    },
    async create({key: id, fingerprint, contact, items, total}) {
      const floristDetails = JSON.stringify({
        contact: {date: contact.date, time: contact.time},
        items: items.map(({id, name, quantity}) => ({id, name, quantity}))
      });
      const values = {id, fingerprint, details: JSON.stringify({contact, items}), floristDetails, total, count: items.length};
      const requested = items.map((item, i) => {
        values["product" + i] = item.id;
        values["quantity" + i] = item.quantity;
        return `AsStruct($product${i} AS product_id,$quantity${i} AS quantity)`;
      }).join(",");
      const rows = await execute(`
$requested=AsList(${requested});
$duty=SELECT d.employee_id AS employee_id,d.slot AS slot FROM flowera_order_duty AS d
 INNER JOIN staff_accounts AS a ON d.employee_id=a.employee_id
 WHERE d.slot='current'u AND a.active=true AND a.role='florist'u;
$prior=SELECT order_id,fingerprint,status,total FROM flowera_orders WHERE order_id=$id;
$stock=SELECT s.product_id AS product_id,s.available AS available,r.quantity AS quantity
  FROM AS_TABLE($requested) AS r INNER JOIN flowera_order_stock AS s ON r.product_id=s.product_id
  WHERE s.available>=r.quantity;
$ready=SELECT $id AS order_id,$fingerprint AS fingerprint,'received'u AS status,$total AS total
  FROM (SELECT COUNT(*) AS n FROM $stock) AS stock CROSS JOIN (SELECT COUNT(*) AS n FROM $prior) AS prior
  WHERE stock.n=$count AND prior.n=0ul;
SELECT * FROM $prior UNION ALL SELECT * FROM $ready;
INSERT INTO flowera_orders (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after,assigned_florist_id)
  SELECT r.order_id AS order_id,r.fingerprint AS fingerprint,$details AS details,$floristDetails AS florist_details,
    r.total AS total,r.status AS status,CurrentUtcTimestamp() AS created_at,CurrentUtcTimestamp() AS updated_at,
    false AS notified,CurrentUtcTimestamp() AS notify_after,d.employee_id AS assigned_florist_id
  FROM (SELECT q.*, 'current'u AS slot FROM $ready AS q) AS r LEFT JOIN $duty AS d ON r.slot=d.slot;
INSERT INTO flowera_order_lines (order_id,product_id,quantity)
  SELECT o.order_id AS order_id,s.product_id AS product_id,s.quantity AS quantity FROM $ready AS o CROSS JOIN $stock AS s;
UPDATE flowera_order_stock ON
  SELECT s.product_id AS product_id,s.available-s.quantity AS available FROM $stock AS s CROSS JOIN $ready AS o;
`, values);
      return rows[0];
    },
    async createTrust({key:id,fingerprint,contact,trust,total}){
      const details=JSON.stringify({contact,items:[],trust});
      const floristDetails=JSON.stringify({contact:{date:contact.date,time:contact.time},items:[],trust});
      const rows=await execute(`
$duty=SELECT d.employee_id AS employee_id,d.slot AS slot FROM flowera_order_duty AS d
 INNER JOIN staff_accounts AS a ON d.employee_id=a.employee_id WHERE d.slot='current'u AND a.active=true AND a.role='florist'u;
$prior=SELECT order_id,fingerprint,status,total FROM flowera_orders WHERE order_id=$id;
$ready=SELECT $id AS order_id,$fingerprint AS fingerprint,'received'u AS status,$total AS total
 FROM (SELECT COUNT(*) AS n FROM $prior) AS p WHERE p.n=0ul;
SELECT * FROM $prior UNION ALL SELECT * FROM $ready;
INSERT INTO flowera_orders (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after,assigned_florist_id)
 SELECT r.order_id AS order_id,r.fingerprint AS fingerprint,$details AS details,$floristDetails AS florist_details,
 r.total AS total,r.status AS status,CurrentUtcTimestamp() AS created_at,CurrentUtcTimestamp() AS updated_at,
 false AS notified,CurrentUtcTimestamp() AS notify_after,d.employee_id AS assigned_florist_id
 FROM (SELECT q.*, 'current'u AS slot FROM $ready AS q) AS r LEFT JOIN $duty AS d ON r.slot=d.slot;
`,{id,fingerprint,details,floristDetails,total});
      return rows[0];
    },
    list(session) {
      return execute(`
$actor=${principal};
SELECT o.order_id AS order_id,IF(a.role='florist'u,o.florist_details,o.details) AS details,
  IF(a.role='florist'u,NULL,o.total) AS total,o.status AS status,o.notified AS notified,
  o.assigned_florist_id AS assigned_florist_id
FROM flowera_orders AS o CROSS JOIN $actor AS a
WHERE a.role!='florist'u OR o.assigned_florist_id=a.id
ORDER BY o.status IN ('delivered'u,'completed'u,'cancelled'u), o.status != 'received'u,
  IF(o.status='received'u,o.created_at,NULL), o.updated_at DESC, o.order_id LIMIT 100;`, {session});
    },
    async duty(session) {
      const rows = await execute(`
$actor=${principal};
SELECT d.employee_id AS employee_id,d.shift_id AS shift_id
FROM flowera_order_duty AS d CROSS JOIN $actor AS me INNER JOIN staff_accounts AS a ON d.employee_id=a.employee_id
WHERE d.slot='current'u AND a.active=true AND a.role='florist'u;`, {session});
      return rows[0];
    },
    async changeDuty({session, employee, shift, action}) {
      const opening = action === "open";
      const shiftId = opening ? randomUUID() : shift;
      const condition = opening
        ? "NOT EXISTS(SELECT d.employee_id FROM flowera_order_duty AS d INNER JOIN staff_accounts AS a ON d.employee_id=a.employee_id WHERE d.slot='current'u AND a.active=true AND a.role='florist'u)"
        : "EXISTS(SELECT employee_id FROM flowera_order_duty WHERE slot='current'u AND shift_id=$shiftId AND employee_id=$employee)";
      const change = opening ? `
UPSERT INTO flowera_order_duty (slot,employee_id,shift_id,changed_at)
 SELECT 'current'u,$employee,$shiftId,CurrentUtcTimestamp() FROM $eligible;
UPDATE flowera_orders ON
 SELECT o.order_id AS order_id,$employee AS assigned_florist_id,false AS notified,CAST(NULL AS Utf8?) AS notify_lease,
   CurrentUtcTimestamp() AS notify_after
 FROM flowera_orders AS o CROSS JOIN $eligible AS a
 WHERE o.status='received'u AND o.assigned_florist_id IS NULL;`
      : "DELETE FROM flowera_order_duty ON SELECT 'current'u AS slot FROM $eligible;";
      const rows = await execute(`
$actor=${principal};
$eligible=SELECT me.id AS id FROM $actor AS me CROSS JOIN staff_accounts AS a
 WHERE a.employee_id=$employee AND a.role='florist'u ${opening ? "AND a.active=true" : ""}
 AND (me.id=$employee OR me.role!='florist'u) AND ${condition};
SELECT COUNT(*) AS n FROM $eligible;
${change}`, {session, employee, shiftId});
      return Number(rows[0]?.n) === 1;
    },
    async limit({source, global}) {
      const rows = await execute(`
$limits=AsList(AsStruct($source AS bucket,8ul AS cap),AsStruct($global AS bucket,120ul AS cap));
$counts=SELECT r.bucket AS bucket,r.cap AS cap,COALESCE(b.hits,0ul) AS hits
 FROM AS_TABLE($limits) AS r LEFT JOIN flowera_order_rate AS b ON r.bucket=b.bucket;
$allowed=SELECT COUNT(*) AS n FROM $counts WHERE hits<cap;
SELECT n FROM $allowed;
UPSERT INTO flowera_order_rate (bucket,hits,expires_at)
 SELECT c.bucket AS bucket,c.hits+1ul AS hits,Unwrap(CurrentUtcTimestamp()+Interval('PT10M')) AS expires_at
 FROM $counts AS c CROSS JOIN $allowed AS a WHERE a.n=2ul;`, {source, global});
      return Number(rows[0]?.n) === 2;
    },
    async recordFlowwowSale({session, sale, product, quantity}) {
      const rows = await execute(`
$actor=${principal};
$state=SELECT product_id,available,COALESCE(flowwow_debt,0ul) AS debt FROM flowera_order_stock WHERE product_id=$product;
$prior=SELECT sale_id,quantity,recorded_by FROM flowera_order_flowwow_sales WHERE sale_id=$sale AND product_id=$product;
$eligible=SELECT s.*,a.id AS actor FROM $state AS s CROSS JOIN $actor AS a
 WHERE a.role!='florist'u AND NOT EXISTS(SELECT sale_id FROM $prior);
SELECT p.quantity AS quantity FROM $prior AS p CROSS JOIN $actor AS a WHERE a.role!='florist'u
 UNION ALL SELECT $quantity AS quantity FROM $eligible;
INSERT INTO flowera_order_flowwow_sales (sale_id,product_id,quantity,recorded_by,recorded_at)
 SELECT $sale,$product,$quantity,Unwrap(actor) AS recorded_by,CurrentUtcTimestamp() FROM $eligible;
UPDATE flowera_order_stock ON SELECT product_id,
 IF(available>=$quantity,available-$quantity,0ul) AS available,
 debt+IF(available>=$quantity,0ul,$quantity-available) AS flowwow_debt FROM $eligible;`,
      {session, sale, product, quantity});
      return Number(rows[0]?.quantity) === quantity;
    },
    async reconcileStock({session, product, expected, debt, available}) {
      const rows = await execute(`
$actor=${principal};
$eligible=SELECT s.product_id AS product_id FROM flowera_order_stock AS s CROSS JOIN $actor AS a
 WHERE s.product_id=$product AND s.available=$expected AND COALESCE(s.flowwow_debt,0ul)=$debt AND a.role!='florist'u;
SELECT COUNT(*) AS n FROM $eligible;
UPDATE flowera_order_stock ON SELECT product_id,$available AS available,0ul AS flowwow_debt FROM $eligible;`,
      {session, product, expected, debt, available});
      return Number(rows[0]?.n) === 1;
    },
    stock(session) {
      return execute(`
$actor=${principal};
SELECT s.product_id AS product_id,s.available AS available,s.flowwow_debt AS flowwow_debt
 FROM flowera_order_stock AS s CROSS JOIN $actor AS a WHERE a.role!='florist'u
 ORDER BY s.product_id LIMIT 200;`, {session});
    },
    florists(session) {
      return execute(`
$actor=${principal};
SELECT f.employee_id AS id,f.name AS name FROM staff_accounts AS f CROSS JOIN $actor AS a
  WHERE f.role='florist'u AND f.active=true AND a.role!='florist'u LIMIT 10;`, {session});
    },
    async assign({session, id, florist}) {
      const rows = await execute(`
$actor=${principal};
$eligible=SELECT o.order_id AS order_id,a.id AS actor FROM flowera_orders AS o CROSS JOIN $actor AS a
  CROSS JOIN (SELECT employee_id FROM staff_accounts WHERE employee_id=$florist AND role='florist'u AND active=true) AS f
  WHERE o.order_id=$id AND o.status='received'u AND a.role!='florist'u;
SELECT COUNT(*) AS n FROM $eligible;
UPDATE flowera_orders ON SELECT order_id,$florist AS assigned_florist_id,
  CurrentUtcTimestamp() AS updated_at,actor AS updated_by,false AS notified,CAST(NULL AS Utf8?) AS notify_lease,
  CurrentUtcTimestamp() AS notify_after FROM $eligible;
`, {session,id,florist});
      return Number(rows[0]?.n) === 1;
    },
    async transition({session, id, from, to}) {
      const rows = await execute(`
$actor=${principal};
$eligible=SELECT o.order_id AS order_id,a.id AS actor FROM flowera_orders AS o CROSS JOIN $actor AS a
  WHERE o.order_id=$id AND o.status=$from
  AND ($to!='courier'u OR JSON_VALUE(CAST(o.details AS Json), '$.contact.method') = 'Доставка'u)
  AND ($to!='delivered'u OR $from='courier'u OR JSON_VALUE(CAST(o.details AS Json), '$.contact.method') = 'Самовывоз'u) AND
    (a.role!='florist'u OR (a.id=o.assigned_florist_id AND $to IN ('confirmed'u,'ready'u)));
SELECT COUNT(*) AS n FROM $eligible;
UPDATE flowera_orders ON SELECT order_id,$to AS status,CurrentUtcTimestamp() AS updated_at,actor AS updated_by FROM $eligible;
UPDATE flowera_order_stock ON
  SELECT s.product_id AS product_id,
    s.available+IF(l.quantity>=COALESCE(s.flowwow_debt,0ul),l.quantity-COALESCE(s.flowwow_debt,0ul),0ul) AS available,
    IF(l.quantity>=COALESCE(s.flowwow_debt,0ul),0ul,COALESCE(s.flowwow_debt,0ul)-l.quantity) AS flowwow_debt
  FROM flowera_order_lines AS l INNER JOIN flowera_order_stock AS s ON l.product_id=s.product_id
  INNER JOIN $eligible AS o ON l.order_id=o.order_id WHERE $to='cancelled'u;
`, {session, id, from, to});
      return Number(rows[0]?.n) === 1;
    },
    async claim() {
      const lease = randomUUID();
      const rows = await execute(`
$pending=SELECT order_id,assigned_florist_id FROM flowera_orders VIEW notification_queue
  WHERE notified=false AND notify_after<=CurrentUtcTimestamp() ORDER BY notify_after LIMIT 1;
SELECT p.order_id AS order_id,a.employee_id AS assigned_florist_id FROM $pending AS p
 LEFT JOIN (SELECT employee_id FROM staff_accounts WHERE active=true AND role='florist'u) AS a
 ON p.assigned_florist_id=a.employee_id;
UPDATE flowera_orders ON SELECT order_id,$lease AS notify_lease,
  Unwrap(CurrentUtcTimestamp()+Interval('PT2M')) AS notify_after FROM $pending;
`, {lease});
      return rows[0] && {id: rows[0].order_id, employee: rows[0].assigned_florist_id, lease};
    },
    noticeReceipts(id) {
      return execute("SELECT recipient FROM flowera_order_notice_receipts WHERE order_id=$id;", {id});
    },
    async recordNotice({id, recipient}) {
      await execute("UPSERT INTO flowera_order_notice_receipts (order_id,recipient) VALUES ($id,$recipient);", {id, recipient});
    },
    async markNotified({id, lease}) {
      await execute(`UPDATE flowera_orders SET notified=true WHERE order_id=$id AND notify_lease=$lease;`, {id, lease});
    }
  };
}
