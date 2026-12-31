// In-process Playwright fixture only. Never mount these capabilities on a server.
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {createCloudOrders} from "./cloud-orders.mjs";
import {digestOrder,orderKey} from "./order-service.mjs";

export const origin="https://pickup.example.invalid";
const productId="98000000000000000001";
export const catalog={syncedAt:new Date().toISOString(),hiddenProductIds:[],products:[
  {productId,name:"Контрольный букет",description:"Тест",floweraPrice:1500,
   floweraCategory:"Монобукеты",isActive:true,isArchived:false,reviewStatus:"price_approved",
   images:[origin+"/image.png"]}
]};
const fixed={items:[{id:productId,quantity:1,price:150000}],customer:"ТЕСТ",phone:"+70000000000",
  method:"Самовывоз",address:"",recipient:"",recipientphone:"",date:"",time:"",comment:"",surprise:false,postcard:false};
const reject=statusCode=>({statusCode,headers:{"Cache-Control":"no-store"},body:"Closed"});
export function pilot(clock=Date.now){
  const expires=clock()+600000;
  const token=randomUUID(), messages=[];
  let row, claimed=false, attempts=0;
  const empty=()=>[];
  const store={
    limit:()=>++attempts<=8,
    find:id=>row?.order_id===id?row:null,
    create({key,fingerprint,contact,items,total}){
      if(row)return row.order_id===key?row:null;
      row={order_id:key,fingerprint,details:JSON.stringify({contact,items}),total,status:"received",notified:false};
      return row;
    },
    list:()=>row?[row]:[],florists:empty,duty:()=>null,stock:empty,
    claim(id){
      if(claimed||!row||id!==row.order_id)return null;
      claimed=true;
      return {id};
    },
    noticeReceipts:empty,recordNotice(){},markNotified(){row.notified=true}
  };
  const api=createCloudOrders({store,catalog,cabinetOrigin:origin,storefrontOrigin:origin,
    rateSecret:randomUUID(),tokenOf:event=>event.cookies[0],
    staff:{session:hash=>hash===digestOrder(token)?{id:"fixture",role:"owner"}:null},
    notifications:{owners:[1,2],send:(to,text)=>messages.push({to,text})}});
  // Only the test runner holds the owner capability. Ignore browser cookies.
  const handle=owner=>async (path,method,headers={},body=null)=>{
    if(clock()>=expires)return reject(410);
    if(owner){
      if(path!=="/cabinet/orders"||method!=="GET")return reject(403);
    }else{
      if(path!=="/api/orders"||method!=="POST"||headers.origin!==origin)return reject(403);
      if(typeof body!=="string"||body.length>1024)return reject(400);
      let input;
      try{input=JSON.parse(body)}catch{return reject(400)}
      if(typeof input?.key!=="string"||!orderKey.test(input.key)||
         !isDeepStrictEqual(input,{...fixed,key:input.key}))return reject(400);
      if(row&&row.order_id!==input.key)return reject(409);
    }
    return api.route({version:"2.0",rawPath:path,headers,body,cookies:owner?[token]:[],
      requestContext:{http:{method,sourceIp:"192.0.2.1"}}});
  };
  return {owner:handle(true),guest:handle(false),messages};
}
