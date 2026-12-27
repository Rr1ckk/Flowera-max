import {createRequire} from "node:module";
import {createOrderQuery} from "./ydb-orders.mjs";
import {summarizeReadiness} from "./order-readiness-core.mjs";

const sdk = createRequire(import.meta.url)("ydb-sdk");
const url = new URL(process.env.YDB_CONNECTION_STRING);
const database = url.searchParams.get("database");
const driver = new sdk.Driver({endpoint:url.protocol+"//"+url.host,database,
  authService:new sdk.TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
try {
  if (!await driver.ready(10000)) throw Error("Database connection unavailable");
  const response = await fetch("https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json",
    {cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw Error("Published catalog unavailable");
  const catalog = await response.json();
  if (!Array.isArray(catalog?.products)) throw Error("Invalid catalog");
  const run = createOrderQuery(driver,sdk,{allResults:true});
  const [stock, queue, duty, staff, linked] = await run(`
SELECT product_id,available,flowwow_debt FROM flowera_order_stock;
SELECT COUNT(*) AS pending FROM flowera_orders WHERE notified=false;
SELECT COUNT(*) AS active FROM flowera_order_duty AS d INNER JOIN staff_accounts AS a ON d.employee_id=a.employee_id WHERE d.slot='current'u AND a.active=true AND a.role='florist'u;
SELECT COUNT(*) AS active FROM staff_accounts WHERE active=true AND role='florist'u;
SELECT COUNT(DISTINCT a.employee_id) AS linked FROM staff_accounts AS a INNER JOIN staff_identities AS i ON a.employee_id=i.employee_id WHERE a.active=true AND a.role='florist'u AND i.identity_key LIKE 'notice:max:%'u;
`);
  const report = summarizeReadiness(catalog,stock,{madeToOrder:true});
  for (const [key,value] of Object.entries(report)) console.log("Stock audit "+key+":",value);
  console.log("Pending notification count:",Number(queue[0].pending));
  console.log("Duty slot occupied by active florist:",Number(duty[0].active)>0);
  console.log("Active florist accounts:",Number(staff[0].active));
  console.log("Active florist accounts with MAX notification identity:",Number(linked[0].linked));
  console.log("Read-only stock data; physical stock and privacy policy still require owner review.");
} catch(error) {
  console.error("Read-only readiness audit failed ("+(sdk.StatusCode[error.constructor?.status] ?? "UNCONFIRMED")+")");
  process.exitCode=1;
} finally {await driver.destroy();}
