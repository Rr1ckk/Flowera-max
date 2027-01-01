import assert from "node:assert/strict";
import {admit} from "../budget.mjs";
let result=[];
const sdk={TypedValues:{utf8:String},TypedData:{createNativeObjects:x=>x}};
const driver={tableClient:{withSessionRetry:fn=>fn({executeQuery:async(sql,params,tx)=>{
 assert.match(sql,/calls<12ul/);
 assert.match(sql,/calls\+1ul/);
 assert.match(sql,/PT10M/);
 assert.equal(params.$id,"one");
 assert.equal(tx.commitTx,true);
 assert.ok(tx.beginTx.serializableReadWrite);
 return {resultSets:[result]};
}})}};
assert.equal(await admit(driver,sdk,"one"),false);
result=[{id:"other"}];
assert.equal(await admit(driver,sdk,"one"),false);
result=[{id:"one"}];
assert.equal(await admit(driver,sdk,"one"),true);
