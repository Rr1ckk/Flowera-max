// Invoked directly by IAM before gateway invocation is granted. No client input.
import {readFileSync} from "node:fs";
export async function initialize(driver,db,env){
  const text=readFileSync(new URL("../schema.sql",import.meta.url),"utf8");
  await driver.queryClient.do({fn:async session=>{
    const result=await session.execute({text});
    await result.opFinished;
  }});
  await db.seed(env.PILOT_GUEST_HASH,env.PILOT_REVIEW_HASH);
  return {seeded:true};
}
