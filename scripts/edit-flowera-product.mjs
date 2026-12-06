import { readFile,writeFile } from "node:fs/promises";
import { editProduct } from "./catalog-edit-core.mjs";
const path="data/flowera-catalog-draft.json";
const result=editProduct(JSON.parse(await readFile(path,"utf8")),{id:process.env.FLOWERA_EDIT_ID,price:process.env.FLOWERA_EDIT_PRICE,category:process.env.FLOWERA_EDIT_CATEGORY});
console.log(JSON.stringify({id:result.after.productId,name:result.after.name,oldPrice:result.before.floweraPrice,newPrice:result.after.floweraPrice,oldCategory:result.before.floweraCategory,newCategory:result.after.floweraCategory,changed:result.changed},null,2));
if(process.env.FLOWERA_EDIT_MODE==="save"&&result.changed)await writeFile(path,JSON.stringify(result.catalog,null,2)+"\n","utf8");
else if(process.env.FLOWERA_EDIT_MODE!=="save")console.log("Preview only: catalog not modified.");
