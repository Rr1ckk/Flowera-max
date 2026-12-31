import {orderKey} from "../../scripts/order-service.mjs";
import {createOrderQuery} from "../../scripts/ydb-orders.mjs";

// Only use a fresh database in the pinned pilot folder.
export function storage(driver,sdk,id){
  if(typeof id!=="string"||!orderKey.test(id))throw Error("invalid run");
  const run=createOrderQuery(driver,sdk);
  const number="FL-"+id.toUpperCase();
  async function move(action,hash=""){
    const steps={
      pickup:["armed","received","guest=$hash"],
      review:["received","reviewed","reviewer=$hash"],
      dispatch:["reviewed","spent","$hash=''u"]
    };
    const [before,after,proof]=steps[action];
    const match=action==="pickup"?"receipt IS NULL":"receipt=$number AND total=150000ul";
    const rows=await run(`
DECLARE $id AS Utf8;
DECLARE $hash AS Utf8;
DECLARE $number AS Utf8;
$ok=SELECT id,calls FROM pickup77 WHERE id=$id AND phase='${before}'u
 AND ${proof} AND ${match} AND guest!=reviewer AND calls<12ul
 AND started<=CurrentUtcTimestamp()
 AND started+Interval('PT10M')>CurrentUtcTimestamp();
SELECT id FROM $ok;
UPDATE pickup77 ON SELECT id,'${after}'u AS phase,$number AS receipt,
 150000ul AS total,calls+1ul AS calls FROM $ok;`,{id,hash,number});
    return rows.length===1&&rows[0].id===id;
  }
  return {
    async seed(guest,reviewer){
      if(guest===reviewer||![guest,reviewer].every(h=>typeof h==="string"&&/^[a-f0-9]{64}$/.test(h)))
        throw Error("invalid proofs");
      await run(`DECLARE $id AS Utf8; DECLARE $guest AS Utf8; DECLARE $reviewer AS Utf8;
INSERT INTO pickup77 (id,guest,reviewer,started,phase,calls)
VALUES ($id,$guest,$reviewer,CurrentUtcTimestamp(),'armed'u,0ul);`,{id,guest,reviewer});
    },
    receive:hash=>move("pickup",hash),
    review:hash=>move("review",hash),
    spend:()=>move("dispatch")
  };
}
