// Experimental private draft entry point. The reviewed legacy entry is unchanged.
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {routeOrders as legacyRouteOrders} from "./orders-entry.mjs";
import {createOrderQuery} from "./ydb-orders.mjs";
import {createYdbCatalogDrafts} from "./ydb-catalog-drafts.mjs";
import {catalogDraftApi,catalogDraftPath,fetchCatalogSnapshot} from "./catalog-draft-api.mjs";
const require=createRequire(import.meta.url);
const hashToken=value=>value&&createHash("sha256").update(value).digest("hex");
export async function routeOrders(args){
  const {event,driver,origin,tokenOf}=args;
  if (event.version !== "2.0" || event.rawPath !== catalogDraftPath) return legacyRouteOrders(args);
  if (process.env.FLOWERA_CATALOG_DRAFTS_ENABLED !== "1") {
    return {statusCode:404,headers:{"Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"},body:"Not found"};
  }
  const sdk=require("ydb-sdk");
  const session = hashToken(tokenOf(event));
  const store = createYdbCatalogDrafts({run:createOrderQuery(driver,sdk,{allResults:true})});
  return catalogDraftApi({event,origin,session,store,
    loadSnapshot:()=>fetchCatalogSnapshot({url:process.env.FLOWERA_ORDER_CATALOG_URL||undefined})});
}
