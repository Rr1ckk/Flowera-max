import {readFile,writeFile} from "node:fs/promises";
import {editBatch} from "./catalog-batch-core.mjs";
const path="data/flowera-catalog-draft.json";
const changes=JSON.parse(process.env.FLOWERA_EDIT_BATCH||"[]");
const result=editBatch(JSON.parse(await readFile(path,"utf8")),changes);
console.log(JSON.stringify(result.results,null,2));
console.log("Changed products: "+result.results.length);
if(process.env.FLOWERA_EDIT_MODE==="save"&&result.results.length)await writeFile(path,JSON.stringify(result.catalog,null,2)+"\n","utf8");
else if(process.env.FLOWERA_EDIT_MODE!=="save")console.log("Preview only: nothing saved.");
