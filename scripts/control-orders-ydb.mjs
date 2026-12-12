import {createRequire} from "node:module";
import {createOrderQuery} from "./ydb-orders.mjs";

const sdk = createRequire(import.meta.url)("ydb-sdk");
const connection = new URL(process.env.YDB_CONNECTION_STRING);
const database = connection.searchParams.get("database");
const [mode, id, product, workshop = ""] = process.argv.slice(2);
if (!["prepare", "check", "clean"].includes(mode) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
    !/^99[0-9]{18}$/.test(product) || (workshop && !/^98[0-9]{18}$/.test(workshop))) throw Error("Invalid control fixture.");

const driver = new sdk.Driver({
  endpoint: connection.protocol + "//" + connection.host,
  database,
  authService: new sdk.TokenAuthService(process.env.YDB_IAM_TOKEN, database)
});
const run = createOrderQuery(driver, sdk);
const declarations = "DECLARE $id AS Utf8; DECLARE $product AS Utf8; DECLARE $workshop AS Utf8;\n";

try {
  if (!await driver.ready(10000)) throw Error("Control database unavailable.");
  if (mode === "prepare") {
    const [state] = await run(declarations + `
$pending=SELECT order_id FROM flowera_orders WHERE notified=false LIMIT 1;
$duty=SELECT slot FROM flowera_order_duty WHERE slot='current'u AND employee_id IS NOT NULL LIMIT 1;
$stock=SELECT product_id FROM flowera_order_stock WHERE product_id=$product OR product_id=$workshop;
$order=SELECT order_id FROM flowera_orders WHERE order_id=$id;
$ready=SELECT $product AS product_id,1ul AS available
FROM (SELECT COUNT(*) AS n FROM $pending) AS p CROSS JOIN (SELECT COUNT(*) AS n FROM $duty) AS d
CROSS JOIN (SELECT COUNT(*) AS n FROM $stock) AS s CROSS JOIN (SELECT COUNT(*) AS n FROM $order) AS o
WHERE p.n=0ul AND d.n=0ul AND s.n=0ul AND o.n=0ul;
SELECT COUNT(*)=1ul AS seeded FROM $ready;
INSERT INTO flowera_order_stock (product_id,available) SELECT product_id,available FROM $ready;
`, {id, product, workshop});
    if (state?.seeded !== true) throw Error("Control isolation conditions failed.");
    console.log("Isolated synthetic stock row inserted. No duty or pending notices.");
  } else if (mode === "check") {
    const expected = (process.env.FLOWERA_EXPECTED_CONTROL_OWNERS ?? "").split(",").filter(Boolean);
    const [state] = await run(declarations + `
$o=SELECT order_id,notified,details FROM flowera_orders WHERE order_id=$id AND assigned_florist_id IS NULL;
$s=SELECT product_id FROM flowera_order_stock WHERE product_id=$product AND available=0ul;
$l=SELECT order_id FROM flowera_order_lines WHERE order_id=$id AND product_id=$product AND quantity=1ul;
$r=SELECT recipient FROM flowera_order_notice_receipts WHERE order_id=$id;
$w=SELECT product_id FROM flowera_order_stock WHERE product_id=$workshop;
$wl=SELECT product_id FROM flowera_order_lines WHERE order_id=$id AND product_id=$workshop;
SELECT o.n=1ul AS stored, s.n=1ul AND l.n=1ul AS reserved, r.n>=1ul AS acknowledged, n.n=1ul AS notified, w.n=0ul AND wl.n=0ul AS workshopUnreserved
FROM (SELECT COUNT(*) AS n FROM $o) AS o CROSS JOIN (SELECT COUNT(*) AS n FROM $s) AS s
CROSS JOIN (SELECT COUNT(*) AS n FROM $l) AS l CROSS JOIN (SELECT COUNT(*) AS n FROM $r) AS r
CROSS JOIN (SELECT COUNT(*) AS n FROM $o WHERE notified=true) AS n
CROSS JOIN (SELECT COUNT(*) AS n FROM $w) AS w CROSS JOIN (SELECT COUNT(*) AS n FROM $wl) AS wl;
`, {id, product, workshop});
    if (workshop) {
      const [row] = await run("DECLARE $id AS Utf8; SELECT details FROM flowera_orders WHERE order_id=$id;", {id});
      const items = JSON.parse(row?.details ?? "{}").items ?? [];
      const valid = state?.workshopUnreserved === true && items.length === 2 && items.some(x=>x.id===workshop && x.quantity===1) && items.some(x=>x.id===product && x.quantity===1);
      console.log("Workshop item stored without stock reservation:",valid);
      if(!valid) throw Error("Workshop control failed.");
    }
    console.log("Control order stored:", state?.stored === true);
    console.log("Single reservation verified:", state?.reserved === true);
    const delivered = expected.length ? (await run("DECLARE $id AS Utf8; SELECT recipient FROM flowera_order_notice_receipts WHERE order_id=$id;", {id}))
      .map(row => row.recipient) : [];
    const ownerReceipts = expected.length ? delivered.length === expected.length && expected.every(id => delivered.includes(id)) :
      state?.acknowledged === true;
    console.log("Expected owner MAX acknowledgements verified:", ownerReceipts);
    console.log("Order marked notified:", state?.notified === true);
    if (![state?.stored, state?.reserved, ownerReceipts, state?.notified].every(value => value === true)) {
      throw Error("Control order or MAX acknowledgement not verified.");
    }
  } else {
    await run(declarations + `
DELETE FROM flowera_order_notice_receipts WHERE order_id=$id;
DELETE FROM flowera_order_lines WHERE order_id=$id AND (product_id=$product OR product_id=$workshop);
DELETE FROM flowera_orders WHERE order_id=$id;
DELETE FROM flowera_order_stock WHERE product_id=$product;
`, {id, product, workshop});
    console.log("Synthetic order, stock and notification receipt removed.");
  }
} catch (error) {
  console.error("YDB control " + mode + " failed (" + (sdk.StatusCode[error.constructor?.status] ?? "UNCONFIRMED") + ").");
  process.exitCode = 1;
} finally {
  await driver.destroy();
}
