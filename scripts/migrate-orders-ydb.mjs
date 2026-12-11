import {createRequire} from "node:module";
import {readFileSync} from "node:fs";

const {Driver, StatusCode, TokenAuthService} = createRequire(import.meta.url)("ydb-sdk");
const connection = new URL(process.env.YDB_CONNECTION_STRING);
const database = connection.searchParams.get("database");
const driver = new Driver({
  endpoint: connection.protocol + "//" + connection.host,
  database,
  authService: new TokenAuthService(process.env.YDB_IAM_TOKEN, database)
});

const tables = new Map();
for (const file of ["flowera-orders.yql", "flowera-orders-launch.yql"]) {
  const script = readFileSync(new URL("../deploy/" + file, import.meta.url), "utf8");
  for (const fragment of script.split(";").map(value => value.trim()).filter(Boolean)) {
    const create = fragment.match(/^CREATE TABLE (flowera_orders?|flowera_order_[a-z_]+) \(\n([\s\S]+)\n\)(?: WITH \(TTL = Interval\("PT1H"\) ON expires_at\))?$/);
    if (!create) {
      if (fragment !== "ALTER TABLE flowera_order_stock ADD COLUMN flowwow_debt Uint64") {
        throw Error("Unexpected migration statement.");
      }
      continue;
    }
    const [, name, fields] = create;
    const columns = [...fields.matchAll(/^    ([a-z_]+) (?:Utf8|Uint64|Timestamp|Bool)\b/gm)].map(match => match[1]);
    const indexes = [...fields.matchAll(/^    INDEX ([a-z_]+) GLOBAL ON /gm)].map(match => match[1]);
    const primaryKey = fields.match(/^    PRIMARY KEY \(([a-z_, ]+)\)$/m)?.[1];
    if (!columns.length || !primaryKey || tables.has(name)) throw Error("Unexpected migration schema.");
    tables.set(name, {create: fragment, columns, indexes, primaryKey});
  }
}
if (tables.size !== 7) throw Error("Expected seven order tables.");

async function describe(session, name) {
  try {
    return await session.describeTable(name);
  } catch (error) {
    if (error.constructor?.status !== StatusCode.SCHEME_ERROR) throw error;
    return null;
  }
}

function verify(schema, expected) {
  const columns = schema?.columns ?? [];
  const indexes = schema?.indexes ?? [];
  return schema?.primaryKey?.join(", ") === expected.primaryKey &&
    expected.columns.every(name => columns.some(column => column.name === name)) &&
    expected.indexes.every(name => indexes.some(index => index.name === name));
}

async function applyDdl(text) {
  await driver.queryClient.do({fn: async session => {
    const result = await session.execute({text});
    await result.opFinished;
  }});
}

let operation = "connect";
try {
  if (!await driver.ready(10000)) throw Error("Connection unavailable.");
  await driver.tableClient.withSession(async session => {
    operation = "verify existing staff schema";
    for (const name of ["staff_accounts", "staff_sessions"]) {
      if (!await describe(session, name)) throw Error("Staff table unavailable.");
    }
    const missing = [];
    for (const [name, expected] of tables) {
      operation = "describe " + name;
      const schema = await describe(session, name);
      if (!schema) missing.push(name);
      else if (!verify(schema, expected)) throw Error("Existing schema differs.");
    }

    for (const name of missing) {
      operation = "create " + name;
      await applyDdl(tables.get(name).create + ";");
      console.log("Created order table " + name);
    }
    operation = "verify stock schema";
    const stock = await describe(session, "flowera_order_stock");
    if (!stock) throw Error("Stock table unavailable.");
    if (!stock.columns.some(column => column.name === "flowwow_debt")) {
      operation = "add flowera_order_stock.flowwow_debt";
      await applyDdl("ALTER TABLE flowera_order_stock ADD COLUMN flowwow_debt Uint64;");
      console.log("Added nullable stock column flowwow_debt");
    }

    for (const [name, expected] of tables) {
      operation = "verify " + name;
      const schema = await describe(session, name);
      if (!verify(schema, expected) ||
          (name === "flowera_order_stock" && !schema.columns.some(column => column.name === "flowwow_debt"))) {
        throw Error("Required schema missing after migration.");
      }
    }
  });
  console.log("Verified seven order tables. No data manipulation statements executed.");
} catch (error) {
  const status = StatusCode[error.constructor?.status] ?? "UNCONFIRMED";
  console.error("YDB operation failed: " + operation + " (" + status + ")");
  process.exitCode = 1;
} finally {
  await driver.destroy();
}
