// Private process only. No event payload, routing parameters, queue or retries.
import {orderKey,digestOrder} from "../../scripts/order-service.mjs";
import {createMaxSender} from "../../scripts/max-order-inbox.mjs";

export function preflight(meta){
  // Require independently reviewed metadata, never accept browser input.
  return meta?.isolatedFolder===true && meta.noProductionRoles===true &&
    meta.privateFunctions===true && meta.noTriggers===true && meta.logsDisabled===true &&
    meta.cleanupArmed===true && meta.noPayloadRead===true &&
    meta.onlyPinnedBindings===true && meta.senderNotRoutable===true &&
    meta.closedStorefront===true && meta.currentOwnerBindings===true;
}

export async function dispatch({meta,db,id,env,pins,deadline,transport}){
  try{
    if(!preflight(meta)||typeof id!=="string"||!orderKey.test(id)||
       env.APPROVED_PICKUP!=="FL-"+id.toUpperCase()||
       !Number.isSafeInteger(deadline)||deadline<=Date.now()||deadline>Date.now()+600000||
       !Array.isArray(pins)||pins.length!==2||pins[0]===pins[1])return "closed";
    const ids=env.FLOWERA_ORDER_OWNER_IDS.split(",").map(s=>s.trim()).sort();
    if(ids.length!==2||ids[0]===ids[1]||!ids.every((v,i)=>/^[1-9]\d*$/.test(v)&&
       Number.isSafeInteger(Number(v))&&digestOrder(id+":"+v)===pins[i]))return "closed";
    const send=createMaxSender({token:env.FLOWERA_BOT_TOKEN,
      fetchImpl:(url,options)=>(transport??fetch)(url,options)});
    // Irrevocably spend BOTH attempts in the same transaction before I/O.
    if(await db.spend()!==true)return "closed";
    for(const recipient of ids){
      if(Date.now()>=deadline)return "unknown";
      await send(Number(recipient),"ТЕСТ · Самовывоз · FL-"+id.toUpperCase());
    }
    return "acknowledged";
  }catch{return "unknown"}
}
