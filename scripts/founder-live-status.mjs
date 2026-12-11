import {createRequire} from "node:module";

const {Driver, TokenAuthService, StatusCode, TypedData} = createRequire(import.meta.url)("ydb-sdk");
const url = new URL(process.env.YDB_CONNECTION_STRING);
const database = url.searchParams.get("database");
const driver = new Driver({endpoint:url.protocol+"//"+url.host,database,
  authService:new TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
try {
  if (!await driver.ready(10000)) throw Error("Database connection unavailable");
  await driver.tableClient.withSession(async session => {
    const schema = await session.describeTable("staff_accounts");
    const required = (schema.columns ?? []).filter(column => column.notNull === true)
      .map(column => column.name).filter(name => /^[a-z_]{1,60}$/.test(name));
    console.log("Required staff columns:", required.join(",") || "unreported");
    const result = await session.executeQuery(`
$a=SELECT active FROM staff_accounts WHERE employee_id='owner'u AND role='owner'u AND active=true;
$f=SELECT active FROM staff_accounts WHERE employee_id='founder'u AND role='owner'u;
$p=SELECT identity_key FROM staff_identities WHERE employee_id='founder'u AND identity_key LIKE 'founder-invite:%'u;
SELECT a.n=1ul AS primary_active, f.n=1ul AS founder_present, x.n=1ul AS founder_active, p.n=1ul AS invitation_pending
FROM (SELECT COUNT(*) AS n FROM $a) AS a CROSS JOIN (SELECT COUNT(*) AS n FROM $f) AS f
CROSS JOIN (SELECT COUNT(*) AS n FROM $f WHERE active=true) AS x CROSS JOIN (SELECT COUNT(*) AS n FROM $p) AS p;`);
    const [row] = TypedData.createNativeObjects(result.resultSets[0]);
    for (const name of ["primary_active","founder_present","founder_active","invitation_pending"]) {
      console.log("Account check",name,row?.[name] === true);
    }
  });
} catch(error) {
  console.error("Founder status query failed:", StatusCode[error.constructor?.status] ?? "UNCONFIRMED");
  process.exitCode=1;
} finally { await driver.destroy(); }
