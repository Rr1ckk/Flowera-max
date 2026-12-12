import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeReadiness} from "./order-readiness-core.mjs";
const product = (id, overrides={}) => ({productId:id,isActive:true,reviewStatus:"price_approved",name:"Букет",floweraPrice:2000,floweraCategory:"mono",images:["https://example.com/p.jpg"],...overrides});
test("only approved visible products with valid free stock count as ready",()=>{
 const catalog={hiddenProductIds:["8"],products:[1,2,3,4,5,6,7,8,9,10].map(id=>product(id,id===9?{isActive:false}:id===10?{reviewStatus:"pending"}:{}))};
 const rows=[{product_id:"1",available:3,flowwow_debt:0},{product_id:"2",available:0},{product_id:"3",available:4,flowwow_debt:1},{product_id:"4",available:null},{product_id:"5",available:-1},{product_id:"6",available:0,flowwow_debt:1},{product_id:"8",available:3}];
 assert.deepEqual(summarizeReadiness(catalog,rows),{approved:7,missing:1,available:1,zero:2,debt:2,invalid:2,outsideCatalog:1});
});
test("absence of stock never becomes availability",()=>{
 assert.deepEqual(summarizeReadiness({products:[product(1)]},[]),{approved:1,missing:1,available:0,zero:0,debt:0,invalid:0,outsideCatalog:0});
});

test("mixed audit counts workshop offers separately from ready shelf shortages", () => {
  const ready = "9000000000000000001", missing = "9000000000000000002";
  const catalog = {products:[ready, missing, "123", "456"].map(id => product(id))};
  const rows = [{product_id:ready, available:1}, {product_id:"123", available:5}];
  assert.deepEqual(summarizeReadiness(catalog, rows, {madeToOrder:true}), {
    approved:4, workshop:2, missing:1, available:1, zero:0, debt:0, invalid:0, outsideCatalog:0
  });
});
