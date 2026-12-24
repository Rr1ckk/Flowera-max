import {readFileSync} from "node:fs";

// No endpoint or credentials here. Caller supplies a driver and serializable query helper.
export async function migrateClock(driver, run) {
  const sql = readFileSync(new URL("./notice-clock.sql",import.meta.url),"utf8")
    .replace(/^--.*$/gm,"").split(";").map(s=>s.trim()).filter(Boolean);
  for (const statement of sql) {
    if (statement.startsWith("INSERT")) {
      await run(statement+";");
      continue;
    }
    const alter = statement.match(/^ALTER TABLE (\w+) ADD COLUMN retry_count Uint64$/);
    if (alter) {
      const table = await driver.tableClient.withSession(s=>s.describeTable(alter[1]));
      const field = table.columns.find(c=>c.name==="retry_count");
      if (field) {
        // YDB Type.UINT64 = 4. Reject incompatible pre-existing columns.
        if (field.type.optionalType?.item?.typeId !== 4) throw Error("Incompatible retry_count");
        continue;
      }
    }
    await driver.queryClient.do({fn:async session=>{
      const result = await session.execute({text:statement+";"});
      await result.opFinished;
    }});
  }
}
