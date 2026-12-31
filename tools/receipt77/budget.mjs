import {createOrderQuery} from "../../scripts/ydb-orders.mjs";

// Counts admitted application requests, including invalid codes. Gateway billing
// is upstream and is not capped by this guard.
export async function admit(driver,sdk,id){
  const rows=await createOrderQuery(driver,sdk)(`
DECLARE $id AS Utf8;
$allowed=SELECT id,calls FROM pickup77 WHERE id=$id AND calls<12ul
 AND phase IN ('armed'u,'received'u)
 AND started<=CurrentUtcTimestamp() AND started+Interval('PT10M')>CurrentUtcTimestamp();
SELECT id FROM $allowed;
UPDATE pickup77 ON SELECT id,calls+1ul AS calls FROM $allowed;`,{id});
  return rows.length===1&&rows[0].id===id;
}
