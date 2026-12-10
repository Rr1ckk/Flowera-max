import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";

export function createOrderQuery(driver, {StatusCode, TypedData, TypedValues}) {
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
$prior=SELECT order_id,fingerprint,status,total FROM flowera_orders WHERE order_id=$id;
$stock=SELECT s.product_id AS product_id,s.available AS available,r.quantity AS quantity
  FROM AS_TABLE($requested) AS r INNER JOIN flowera_order_stock AS s ON r.product_id=s.product_id
  WHERE s.available>=r.quantity;
$ready=SELECT $id AS order_id,$fingerprint AS fingerprint,'received'u AS status,$total AS total
  FROM (SELECT COUNT(*) AS n FROM $stock) AS stock CROSS JOIN (SELECT COUNT(*) AS n FROM $prior) AS prior
  WHERE stock.n=$count AND prior.n=0ul;
SELECT * FROM $prior UNION ALL SELECT * FROM $ready;
INSERT INTO flowera_orders (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after)
  SELECT order_id,fingerprint,$details,$floristDetails,total,status,CurrentUtcTimestamp(),CurrentUtcTimestamp(),false,CurrentUtcTimestamp()
  FROM $ready;
INSERT INTO flowera_order_lines (order_id,product_id,quantity)
  SELECT o.order_id AS order_id,s.product_id AS product_id,s.quantity AS quantity FROM $ready AS o CROSS JOIN $stock AS s;
UPDATE flowera_order_stock ON
  SELECT s.product_id AS product_id,s.available-s.quantity AS available FROM $stock AS s CROSS JOIN $ready AS o;
`, values);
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
ORDER BY o.status NOT IN ('received'u,'confirmed'u), o.status != 'received'u,
  IF(o.status='received'u,o.created_at,NULL), o.updated_at DESC, o.order_id LIMIT 100;`, {session});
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
  CurrentUtcTimestamp() AS updated_at,actor AS updated_by FROM $eligible;
`, {session,id,florist});
      return Number(rows[0]?.n) === 1;
    },
    async transition({session, id, from, to}) {
      const rows = await execute(`
$actor=${principal};
$eligible=SELECT o.order_id AS order_id,a.id AS actor FROM flowera_orders AS o CROSS JOIN $actor AS a
  WHERE o.order_id=$id AND o.status=$from AND
    (a.role!='florist'u OR (a.id=o.assigned_florist_id AND $to IN ('confirmed'u,'completed'u)));
SELECT COUNT(*) AS n FROM $eligible;
UPDATE flowera_orders ON SELECT order_id,$to AS status,CurrentUtcTimestamp() AS updated_at,actor AS updated_by FROM $eligible;
UPDATE flowera_order_stock ON
  SELECT s.product_id AS product_id,s.available+l.quantity AS available
  FROM flowera_order_lines AS l INNER JOIN flowera_order_stock AS s ON l.product_id=s.product_id
  INNER JOIN $eligible AS o ON l.order_id=o.order_id WHERE $to='cancelled'u;
`, {session, id, from, to});
      return Number(rows[0]?.n) === 1;
    },
    async claim() {
      const lease = randomUUID();
      const rows = await execute(`
$pending=SELECT order_id FROM flowera_orders VIEW notification_queue
  WHERE notified=false AND notify_after<=CurrentUtcTimestamp() ORDER BY notify_after LIMIT 1;
SELECT order_id FROM $pending;
UPDATE flowera_orders ON SELECT order_id,$lease AS notify_lease,
  Unwrap(CurrentUtcTimestamp()+Interval('PT2M')) AS notify_after FROM $pending;
`, {lease});
      return rows[0] && {id: rows[0].order_id, lease};
    },
    async markNotified({id, lease}) {
      await execute(`UPDATE flowera_orders SET notified=true WHERE order_id=$id AND notify_lease=$lease;`, {id, lease});
    }
  };
}
