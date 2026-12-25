// Experimental private draft entry point. The reviewed legacy entry is unchanged.
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {routeOrders as legacyRouteOrders} from "./orders-entry.mjs";
import {createOrderQuery} from "./ydb-orders.mjs";
import {createYdbCatalogDrafts} from "./ydb-catalog-drafts.mjs";
import {catalogDraftPath,fetchCatalogSnapshot} from "./catalog-draft-api.mjs";
import {catalogPagePath,routeDraftCabinet} from "./catalog-draft-page.mjs";
const require=createRequire(import.meta.url);
const hashToken=value=>value&&createHash("sha256").update(value).digest("hex");
export async function routeOrders(args){
  const {event,driver,origin,tokenOf}=args;
  if(event.version !== "2.0")return legacyRouteOrders(args);
  const isDraft=event.rawPath===catalogDraftPath||event.rawPath===catalogPagePath;
  const isHome=event.rawPath==="/cabinet"&&event.requestContext?.http?.method==="GET";
  if(!isDraft&&!isHome)return legacyRouteOrders(args);
  if (process.env.FLOWERA_CATALOG_DRAFTS_ENABLED !== "1") {
    if(!isDraft)return legacyRouteOrders(args);
    return {statusCode:404,headers:{"Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"},body:"Not found"};
  }
  const session = hashToken(tokenOf(event));
  return routeDraftCabinet({event,origin,session,legacy:()=>legacyRouteOrders(args),
    createStore:()=>{const sdk=require("ydb-sdk");return createYdbCatalogDrafts({run:createOrderQuery(driver,sdk,{allResults:true})})},
    loadSnapshot:()=>fetchCatalogSnapshot({url:process.env.FLOWERA_ORDER_CATALOG_URL||undefined})});
}
