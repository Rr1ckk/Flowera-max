const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {decorateHubIcon,wrapHubIcon}=require("./hub-icon-response.cjs");
const event={version:"2.0",rawPath:"/cabinet"};
const csp="default-src 'none'; style-src 'sha256-example'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const response={statusCode:200,headers:{"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":csp,"Cache-Control":"no-store","Referrer-Policy":"same-origin"},body:"<!doctype html><html><head><title>Flowera HUB</title></head><body>Cabinet</body></html>",isBase64Encoded:false};
test("adds the exact approved PNG only to successful cabinet HTML",()=>{
 for(const rawPath of ["/cabinet","/cabinet/login","/cabinet/orders","/cabinet/finance","/cabinet/staff","/cabinet/catalog"]){
  const r=decorateHubIcon({...event,rawPath},response);
  const match=r.body.match(/<link rel="icon" type="image\/png" sizes="192x192" href="data:image\/png;base64,([A-Za-z0-9+/=]+)">/);
  assert.ok(match);
  const png=Buffer.from(match[1],"base64");
  assert.equal(png.length,10675);
  assert.equal(createHash("sha256").update(png).digest("hex"),"2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d");
  assert.equal(r.body.replace(match[0],""),response.body);
  assert.deepEqual(r.headers,{...response.headers,"Content-Security-Policy":csp+"; img-src data:"});
  assert.equal(decorateHubIcon({...event,rawPath},r),r);
 }
 assert.equal(response.headers["Content-Security-Policy"],csp);
});
test("JSON, public routes, redirects, errors, ambiguous CSP and existing icons remain untouched",()=>{
 for(const path of ["/","/api/orders","/cabinet/api/catalog-draft","/cabinet/logout"])
  assert.equal(decorateHubIcon({...event,rawPath:path},response),response);
 for(const r of [
  {...response,statusCode:303},{...response,statusCode:403},{...response,isBase64Encoded:true},
  {...response,headers:{...response.headers,"Content-Type":"application/json"}},
  {...response,headers:{...response.headers,"Content-Security-Policy":csp+"; img-src 'self'"}},
  {...response,headers:{...response.headers,"content-security-policy":csp}},
  {...response,headers:{...response.headers,"Content-Security-Policy":"default-src 'self'"}},
  {...response,headers:{...response.headers,"Content-Length":"200"}},
  {...response,body:response.body.replace("</head>","<link rel='shortcut icon' href='/existing.ico'></head>")},
  {...response,body:"not a page"},
 ])assert.equal(decorateHubIcon(event,r),r);
 assert.equal(decorateHubIcon({version:"1.0",rawPath:"/cabinet"},response),response);
});
test("wrapper preserves receiver, context, status, cookies and thrown errors",async()=>{
 const receiver={name:"fixture"},context={id:1},cookies=["synthetic"];
 let n=0;
 const wrapped=wrapHubIcon(async function(e,c){assert.equal(this,receiver);assert.equal(e,event);assert.equal(c,context);n++;return {...response,cookies}});
 const result=await wrapped.call(receiver,event,context);
 assert.equal(n,1);assert.equal(result.cookies,cookies);assert.equal(result.statusCode,200);
 assert.match(result.body,/data:image\/png;base64,/);
 await assert.rejects(wrapHubIcon(async()=>{throw Error("fixture")})(event),/fixture/);
});
