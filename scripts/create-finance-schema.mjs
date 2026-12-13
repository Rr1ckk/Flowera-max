import {createRequire} from "node:module";
import {financeSchema} from "./ydb-finance.mjs";

const {Driver, StatusCode, TokenAuthService} = createRequire(import.meta.url)("ydb-sdk");
const url = new URL(process.env.YDB_CONNECTION_STRING);
const database = url.searchParams.get("database");
const driver = new Driver({
  endpoint:url.protocol + "//" + url.host, database,
  authService:new TokenAuthService(process.env.YDB_IAM_TOKEN, database)
});
const tables = ["finance_days", "finance_audit", "finance_plan_months"];
let step = "connect";
try {
  if (!await driver.ready(10000)) throw Error("Database connection unavailable");
  for (const [index, table] of tables.entries()) {
    step = "create " + table;
    const ddl = financeSchema[index];
    if (!ddl.startsWith("CREATE TABLE IF NOT EXISTS " + table + " (")) throw Error("Unexpected finance schema");
    await driver.queryClient.do({fn:async session => {
      const result = await session.execute({text:ddl});
      await result.opFinished;
    }});
    step = "verify " + table;
    await driver.tableClient.withSession(async session => session.describeTable(table));
    console.log("Finance table present:", table);
  }
} catch (error) {
  console.error("Finance schema " + step + " failed (" + (StatusCode[error.constructor?.status] ?? "UNCONFIRMED") + ").");
  process.exitCode = 1;
} finally {
  await driver.destroy();
}
