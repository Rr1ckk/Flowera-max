import {readFile,writeFile} from "node:fs/promises";
import {prepareSeason} from "./season-settings-core.mjs";
const path="assets/seasonal/settings.json";
const result=prepareSeason(JSON.parse(await readFile(path,"utf8")),JSON.parse(process.env.FLOWERA_SEASON_PATCH||"null"));
console.log(JSON.stringify(result,null,2));
if(process.env.FLOWERA_EDIT_MODE==="save"&&result.changed)await writeFile(path,JSON.stringify(result.after,null,2)+"\n","utf8");
else if(process.env.FLOWERA_EDIT_MODE!=="save")console.log("Preview only: settings unchanged.");
