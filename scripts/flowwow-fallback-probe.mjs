// Live read-only diagnostic: cannot dispatch or modify the repository.
import {createReadOnlyCatalogAdapters} from "./flowwow-fallback-http.mjs";
import {createCatalogStateReader} from "./flowwow-fallback-state.mjs";
import {runCatalogFallback} from "./flowwow-fallback-runner.mjs";
const readState=createCatalogStateReader(createReadOnlyCatalogAdapters());
const outcome=await runCatalogFallback({readState});
console.log(JSON.stringify(outcome));
if(outcome.action==="alert")process.exitCode=1;
