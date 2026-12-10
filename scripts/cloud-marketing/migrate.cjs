const {readFileSync} = require("node:fs");

async function migrate(session, yql, {create, native, utf8}) {
  const statements = yql.trim().split(/;\s*(?=CREATE TABLE|\$seed)/).map(s => s.trim()).filter(Boolean);
  if (statements.length !== 3 || !statements[0].startsWith("CREATE TABLE IF NOT EXISTS marketing_queue") ||
      !statements[1].startsWith("CREATE TABLE IF NOT EXISTS marketing_media") ||
      !statements[2].startsWith("$seed = SELECT") || !statements[2].includes("INSERT INTO marketing_queue")) throw Error("Unexpected migration");
  for (const [table, fields, key] of [
    ["marketing_queue", ["queue_key","revision","payload"],"queue_key"],
    ["marketing_media", ["digest","jpeg_base64"],"digest"],
  ]) {
    let result;
    try { result = await session.describeTable(table); }
    catch (error) {
      if (!create) throw error;
      // CreateTable cannot replace an existing table. A concurrent creation
      // is accepted only if the subsequent description matches exactly.
      try { await create(session, table, fields, key); } catch {}
      result = await session.describeTable(table);
    }
    if (result.primaryKey?.length !== 1 || result.primaryKey[0] !== key ||
        result.columns?.length !== fields.length || !fields.every(name =>
          result.columns.some(column => column.name === name &&
            (column.type?.typeId === utf8 || column.type?.optionalType?.item?.typeId === utf8))))
      throw Error("Unexpected table structure");
  }
  if (create) await session.executeQuery(statements[2]);
  const result = await session.executeQuery("SELECT revision,payload FROM marketing_queue WHERE queue_key='vk-stories'u;");
  const rows = native(result.resultSets?.[0]);
  if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(JSON.parse(rows[0].payload)))
    throw Error("Marketing seed unavailable");
}

async function main() {
  const {Driver,TokenAuthService,TypedData,Column,TableDescription,Types} = require("ydb-sdk");
  const url = new URL(process.env.STAGING_YDB_CONNECTION_STRING);
  const database = url.searchParams.get("database");
  if (url.protocol !== "grpcs:" || url.username || url.password || url.port ||
      !url.hostname.endsWith(".yandexcloud.net") || !database?.startsWith("/ru-central1/") ||
      database !== process.env.FLOWERA_STAGING_DATABASE || database === process.env.FLOWERA_PRODUCTION_DATABASE ||
      !process.env.FLOWERA_PRODUCTION_DATABASE || !process.env.STAGING_IAM_TOKEN)
    throw Error("Isolated staging database could not be verified");
  const driver = new Driver({endpoint:url.protocol+"//"+url.host,database,
    authService:new TokenAuthService(process.env.STAGING_IAM_TOKEN,database)});
  try {
    if (!await driver.ready(8000)) throw Error("YDB unavailable");
    const create = process.argv.includes("--check") ? null : (session, table, fields, key) =>
      session.createTable(table, new TableDescription(fields.map(name => new Column(name, Types.UTF8)), [key]));
    await driver.tableClient.withSession(session => migrate(session, readFileSync(
      new URL("./schema.yql", require("node:url").pathToFileURL(__filename)), "utf8"),
    {create,native:TypedData.createNativeObjects,utf8:Types.UTF8.typeId}));
  } finally { await driver.destroy(); }
  console.log("Staging YDB schema and queue seed verified.");
}
if (require.main === module) main().catch(() => {
  console.error("Staging YDB migration or verification failed.");
  process.exitCode = 1;
});
module.exports = {migrate};
