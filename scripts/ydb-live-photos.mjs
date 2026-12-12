// Candidate: private YDB storage; only published and available bouquet images are served.
const principal=`SELECT a.employee_id AS id FROM staff_sessions AS s INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id
 WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp() AND s.auth_method='password'u
 AND a.active=true AND a.password_version=s.password_version AND a.role IN ('owner'u,'manager'u,'florist'u)`;
export function createYdbLivePhotos(run){
 const execute=(sql,values)=>run(Object.keys(values).map(k=>"DECLARE $"+k+" AS Utf8;").join("\n")+"\n"+sql,values);
 return {
  async put(session,key,data){
   const rows=await execute(`
$actor=${principal};
$prior=SELECT photo_key,session_hash FROM flowera_live_photos WHERE photo_key=$key;
$new=SELECT $key AS photo_key,a.id AS created_by FROM $actor AS a WHERE NOT EXISTS(SELECT photo_key FROM $prior);
$replay=SELECT p.photo_key AS photo_key FROM $prior AS p CROSS JOIN $actor AS a WHERE p.session_hash=$session;
SELECT photo_key FROM $new UNION ALL SELECT photo_key FROM $replay;
INSERT INTO flowera_live_photos(photo_key,session_hash,created_by,body,created_at)
 SELECT photo_key,$session AS session_hash,created_by,$data AS body,CurrentUtcTimestamp() AS created_at FROM $new;`,{session,key,data});
   return rows.length===1;
  },
  async verified(session,key){
   const rows=await execute(`
$actor=${principal};
SELECT p.photo_key AS photo_key FROM flowera_live_photos AS p CROSS JOIN $actor AS a
 WHERE p.photo_key=$key AND p.session_hash=$session AND p.created_by=a.id;`,{session,key});
   return rows.length===1;
  },
  async readPublished(key){
   const rows=await execute(`SELECT p.body AS body FROM flowera_live_photos AS p
 INNER JOIN flowera_live_bouquets AS b ON p.photo_key=b.photo_key
 INNER JOIN flowera_order_stock AS s ON b.product_id=s.product_id
 WHERE p.photo_key=$key AND b.state='published'u AND s.available>0ul LIMIT 1;`,{key});
   return rows[0]?.body??null;
  }
 };
}
