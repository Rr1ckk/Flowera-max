import assert from "node:assert/strict";
import {validOrigin} from "./mobile.mjs";
const host="d5d00000000000000000.abcdefgh.apigw.yandexcloud.net";
assert.equal(validOrigin("https://"+host),true);
for(const h of [host+".evil",host+".",host+":443","foo."+host,host+"/",host.replace(".abcdefgh",""),"user@"+host])
  assert.equal(validOrigin("https://"+h),false);
assert.equal(validOrigin("http://"+host),false);
