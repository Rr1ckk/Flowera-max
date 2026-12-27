// Local presentation only. Never fetches or sends anything, and leaves every
// non-HTML response, redirect, API and public route byte-for-byte untouched.
const {readFileSync}=require("node:fs");
const {createHash}=require("node:crypto");
const {join}=require("node:path");
const pngHash="2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d";
const paths=new Set(["/cabinet","/cabinet/login","/cabinet/orders","/cabinet/finance","/cabinet/staff","/cabinet/catalog"]);
let icon=null;
try{
 const raw=readFileSync(join(__dirname,"hub-assets","flowera-hub-icon-v1.png"));
 if(raw.length===10675&&createHash("sha256").update(raw).digest("hex")===pngHash)
  icon='<link rel="icon" type="image/png" sizes="192x192" href="data:image/png;base64,'+raw.toString("base64")+'">';
}catch{/* Missing asset must not interrupt the working cabinet. */}

const headerName=(headers,name)=>{
 const keys=Object.keys(headers).filter(key=>key.toLowerCase()===name);
 return keys.length===1?keys[0]:null;
};
function decorateHubIcon(event,response){
 if(!icon||event?.version!=="2.0"||!paths.has(event.rawPath)||
    response?.statusCode!==200||response.isBase64Encoded===true||
    typeof response.body!=="string"||!response.headers||typeof response.headers!=="object")return response;
 const h=response.headers,ct=headerName(h,"content-type"),cp=headerName(h,"content-security-policy");
 if(!ct||!cp||typeof h[ct]!=="string"||!/^text\/html(?:\s*;|$)/i.test(h[ct])||typeof h[cp]!=="string")return response;
 // Never overwrite an existing image policy or add a second CSP header.
 const directives=h[cp].split(";").map(s=>s.trim()).filter(Boolean);
 if(directives.filter(x=>/^default-src(?:\s|$)/i.test(x)).length!==1||
    !directives.includes("default-src 'none'")||
    directives.some(x=>/^img-src(?:\s|$)/i.test(x))||
    /<link\b[^>]*\brel\s*=\s*["'][^"']*\bicon\b/i.test(response.body)||
    response.body.split("</head>").length!==2||
    headerName(h,"content-length")||
    Object.keys(h).some(x=>x.toLowerCase()==="content-length"))return response;
 // Data-only image access, no network origin, script, style or form changes.
 return {...response,headers:{...h,[cp]:h[cp].replace(/;\s*$/,"")+"; img-src data:"},
  body:response.body.replace("</head>",icon+"</head>")};
}
function wrapHubIcon(handler){
 if(typeof handler!=="function")throw TypeError("Expected cabinet handler");
 return async function(...args){return decorateHubIcon(args[0],await Reflect.apply(handler,this,args))};
}
module.exports={decorateHubIcon,wrapHubIcon};
