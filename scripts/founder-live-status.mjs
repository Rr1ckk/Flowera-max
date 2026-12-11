import {createRequire} from "node:module";
import {createYdbStaff} from "./ydb-staff.mjs";
import {hashPassword} from "./password-auth.mjs";

const {Driver, TokenAuthService, StatusCode, TypedData} = createRequire(import.meta.url)("ydb-sdk");
const url = new URL(process.env.YDB_CONNECTION_STRING);
const database = url.searchParams.get("database");
const driver = new Driver({endpoint:url.protocol+"//"+url.host,database,
  authService:new TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
try {
  if (!await driver.ready(10000)) throw Error("Database connection unavailable");
  await driver.tableClient.withSession(async session => {
    // Metadata only; do not read account rows for schema inspection.
    for (const table of ["staff_accounts", "staff_identities", "staff_audit", "staff_sessions"]) {
      const schema = await session.describeTable(table);
      const types = (schema.columns ?? []).filter(column => /^[a-z_]{1,60}$/.test(column.name)).map(column => {
        const defined = column.type ?? {};
        const optional = Boolean(defined.optionalType);
        const primitive = (defined.optionalType?.item ?? defined).typeId;
        return column.name + "=" + (optional ? "optional-" : "") + (typeof primitive === "number" ? primitive : "other");
      });
      console.log("Staff schema types", table + ":", types.join(","));
    }
    // Capture real adapter statements against synthetic fixtures, never execute
    // them. EXPLAIN receives only SQL, not runtime parameter values.
    const statements = [];
    const capture = (label, answers) => createYdbStaff({attempt:async () => true, run:async sql => {
      statements.push({label: label + "/" + (statements.filter(x=>x.label.startsWith(label+"/")).length+1), statement:sql});
      if (!answers.length) throw Error("Unexpected captured query");
      return answers.shift();
    }});
    await capture("invite", [[{n:1}]]).provisionFounder(async () => {});
    await capture("activate", [[{id:"founder"}],[{n:1}]]).activateFounder(
      (Math.floor(Date.now()/1000)+3600) + "." + "A".repeat(43), "Synthetic fixture password 123");
    const password = "Synthetic fixture password 123";
    const passwordHash = await hashPassword(password);
    await capture("login", [[{id:"founder",role:"owner",active:true,passwordHash}],[{n:1}]]).login("anna",password);
    let invalid = false;
    for (const {label, statement} of statements) {
      try {
        await session.explainQuery(statement);
        console.log("Founder YQL explain",label+": OK");
      } catch(error) {
        invalid = true;
        console.log("Founder YQL explain",label+":", StatusCode[error.constructor?.status] ?? "UNCONFIRMED");
        // EXPLAIN receives only the fixed source query, never invitation/password
        // values or account rows. Report the compiler's type diagnostics, with
        // paths, endpoints and long opaque identifiers removed.
        const pending = [...(error.issues ?? [])];
        for (let count = 0; pending.length && count < 40; count++) {
          const issue = pending.shift();
          pending.push(...(issue.issues ?? []));
          const message = String(issue.message ?? "");
          const safe = message
            .replace(/(?:https?|grpcs?):\/\/[^\s"'<>]+/gi, "[endpoint]")
            .replace(/\/ru-central1\/[^\s"'<>]+/gi, "[database]")
            .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[redacted]")
            .replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 1000);
          console.log("Founder EXPLAIN compiler detail:", safe);
          const columns = ["employee_id","name","role","active","login","max_id","password_hash","password_version","version"]
            .filter(name => new RegExp("\\b"+name+"\\b","i").test(message));
          const kinds = [/not null|null or optional/i, /collision|duplicate/i, /type|cast/i, /denied|permission/i];
          const flags = kinds.map(pattern => pattern.test(message)).map(Number).join("");
          console.log("Founder YQL issue",Number.isInteger(issue.issueCode)?issue.issueCode:0,
                      "row",Number.isInteger(issue.position?.row)?issue.position.row:0,"columns",columns.join(",")||"-","flags",flags);
        }
      }
    }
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
    if (invalid) process.exitCode = 1;
  });
} catch(error) {
  console.error("Founder status query failed:", StatusCode[error.constructor?.status] ?? "UNCONFIRMED");
  process.exitCode=1;
} finally { await driver.destroy(); }
