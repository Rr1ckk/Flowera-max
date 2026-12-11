import {probeMaxTls, trustStoreInfo} from "./diagnose-max-tls.mjs";

console.log(JSON.stringify(trustStoreInfo()));
const result = await probeMaxTls();
console.log(JSON.stringify(result));
if (!result.trust) process.exitCode = 1;
