// Privileged controller only. Bind the exact immutable creation manifest outside the pilot.
export async function teardown({manifest,approvedFolder,approvedRun,read,removeAndWait,empty}){
  if(!approvedFolder||!approvedRun||manifest.folder!==approvedFolder||manifest.run!==approvedRun)
    throw Error("wrong scope");
  const order=["gateway","sender","mobile","database"];
  const seen=new Set();
  for(const item of manifest.items){
    if(!order.includes(item.kind)||seen.has(item.kind)||!item.id)throw Error("bad inventory");
    seen.add(item.kind);
  }
  for(const kind of order){
    const item=manifest.items.find(x=>x.kind===kind);
    if(!item)continue;
    const live=await read(kind,item.id);
    if(live===null)continue;
    if(live?.id!==item.id||live.folder!==approvedFolder||live.run!==approvedRun||live.kind!==kind)
      throw Error("unverified ownership");
    await removeAndWait(kind,item.id);
    if(await read(kind,item.id)!==null)throw Error("not deleted");
  }
  if(await empty(approvedFolder)!==true)throw Error("residual resources");
}
