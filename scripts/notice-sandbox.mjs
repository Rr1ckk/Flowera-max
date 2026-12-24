// Test archive only. No imports, HTTP transport, fallback or configurable destinations.
export class MaxDeliveryError extends Error {
  code = "SIMULATED";
}
export function catalogOwners() { return [11,22]; }
export function createMaxSender({mode}) {
  if (!["ack","reject","lost"].includes(mode)) throw Error("Invalid simulation");
  return async recipient => {
    if (![11,22].includes(recipient)) throw Error("Unknown synthetic recipient");
    if (mode === "reject") throw new MaxDeliveryError("Simulated rejection");
    if (mode === "lost" && recipient === 22) throw Error("Simulated lost receipt");
  };
}
export function snapshot() {
  const stamp = new Date(Date.now()-60000).toISOString();
  return {syncedAt:stamp,products:[{
    name:"Synthetic",productId:"123",isActive:true,isArchived:false,reviewStatus:"price_approved",
    floweraCategory:"Test",floweraPrice:100,images:["https://example.invalid/test"],
    firstPublishedAt:new Date(Math.floor(Date.now()/86400000)*86400000-60000).toISOString()
  }]};
}
