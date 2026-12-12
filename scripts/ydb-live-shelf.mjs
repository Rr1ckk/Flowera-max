// Candidate adapter. All mutation statements require an active password session
// and execute as one serializable transaction using createOrderQuery.
const principal=`SELECT a.employee_id AS id FROM staff_sessions AS s
INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id
WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp()
 AND s.auth_method='password'u AND a.active=true AND a.password_version=s.password_version
 AND a.role IN ('owner'u,'manager'u,'florist'u)`;
export function createYdbLiveShelf(run){
 function execute(sql,values={}){
  const declarations=Object.entries(values).map(([k,v])=>`DECLARE $${k} AS ${typeof v==="number"?"Uint64":"Utf8"};`).join("\n");
  return run(declarations+"\n"+sql,values);
 }
 return {
  async publish(session,{id,key,name,price,quantity,photoKey}){
   const rows=await execute(`
$actor=${principal};
$old=SELECT product_id,publish_key,name,price,initial_quantity,photo_key,created_by FROM flowera_live_bouquets WHERE product_id=$id;
$photo=SELECT created_by FROM flowera_live_photos WHERE photo_key=$photoKey AND session_hash=$session;
$new=SELECT $id AS product_id,a.id AS created_by FROM $actor AS a INNER JOIN $photo AS p ON a.id=p.created_by
 WHERE NOT EXISTS(SELECT product_id FROM $old)
 AND NOT EXISTS(SELECT product_id FROM flowera_order_stock WHERE product_id=$id);
$replay=SELECT o.product_id AS product_id FROM $old AS o CROSS JOIN $actor AS a
 WHERE o.publish_key=$key AND o.name=$name AND o.price=$price AND o.initial_quantity=$quantity AND o.photo_key=$photoKey AND o.created_by=a.id;
SELECT product_id FROM $new UNION ALL SELECT product_id FROM $replay;
INSERT INTO flowera_live_bouquets (product_id,publish_key,name,price,initial_quantity,photo_key,state,created_by,created_at,updated_at)
 SELECT product_id,$key AS publish_key,$name AS name,$price AS price,$quantity AS initial_quantity,$photoKey AS photo_key,'published'u AS state,created_by,CurrentUtcTimestamp() AS created_at,CurrentUtcTimestamp() AS updated_at FROM $new;
INSERT INTO flowera_order_stock (product_id,available,flowwow_debt)
 SELECT product_id,$quantity AS available,0ul AS flowwow_debt FROM $new;
`,{session,id,key,name,price,quantity,photoKey});
   return rows.length===1;
  },
  async withdraw(session,id){
   const rows=await execute(`
$actor=${principal};
$eligible=SELECT b.product_id AS product_id FROM flowera_live_bouquets AS b CROSS JOIN $actor AS a WHERE b.product_id=$id;
SELECT product_id FROM $eligible;
UPDATE flowera_live_bouquets ON SELECT product_id,'withdrawn'u AS state,CurrentUtcTimestamp() AS updated_at FROM $eligible;
UPDATE flowera_order_stock ON SELECT product_id,0ul AS available FROM $eligible;
`,{session,id});
   return rows.length===1;
  },
  async sale(session,id,key,quantity){
   const rows=await execute(`
$actor=${principal};
$prior=SELECT product_id,quantity,recorded_by FROM flowera_live_sales WHERE sale_id=$key;
$replay=SELECT p.product_id AS product_id FROM $prior AS p CROSS JOIN $actor AS a
 WHERE p.product_id=$id AND p.quantity=$quantity AND p.recorded_by=a.id;
$eligible=SELECT b.product_id AS product_id,s.available AS available,a.id AS recorded_by
 FROM flowera_live_bouquets AS b INNER JOIN flowera_order_stock AS s ON b.product_id=s.product_id CROSS JOIN $actor AS a
 WHERE b.product_id=$id AND b.state='published'u AND s.available>=$quantity
 AND NOT EXISTS(SELECT product_id FROM $prior);
SELECT product_id FROM $eligible UNION ALL SELECT product_id FROM $replay;
INSERT INTO flowera_live_sales (sale_id,product_id,quantity,recorded_by,recorded_at)
 SELECT $key AS sale_id,product_id,$quantity AS quantity,recorded_by,CurrentUtcTimestamp() AS recorded_at FROM $eligible;
UPDATE flowera_order_stock ON SELECT product_id,available-$quantity AS available FROM $eligible;
`,{session,id,key,quantity});
   return rows.length===1;
  },
  list(){
   return execute(`SELECT b.product_id AS id,b.name AS name,b.price AS price,b.photo_key AS photoKey,b.state AS state,s.available AS available
 FROM flowera_live_bouquets AS b INNER JOIN flowera_order_stock AS s ON b.product_id=s.product_id
 WHERE b.state='published'u AND s.available>0ul ORDER BY b.created_at DESC LIMIT 50;`);
  }
 };
}
