// First cloud candidate deliberately supports observation only.
// Event payload cannot enable writes. No secret or database connection.
import {createFallbackRuntime} from "./flowwow-fallback-runtime.mjs";
export async function handler(){
 if(process.env.FLOWWOW_FALLBACK_MODE && process.env.FLOWWOW_FALLBACK_MODE!=="observe"){
  console.log(JSON.stringify({action:"alert",reason:"activation-disabled"}));
  return {action:"alert",reason:"activation-disabled"};
 }
 const outcome=await createFallbackRuntime({mode:"observe"})();
 console.log(JSON.stringify(outcome));
 return outcome;
}
