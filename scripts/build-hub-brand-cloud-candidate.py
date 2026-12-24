"""Offline visual overlay of the verified catalog-marketing cabinet, never deploys."""
import json
import re
import runpy
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MARKETING_COMMIT = "ee8b217915e38f368fc1933a1c14ba57bace054a"
MARKETING_SOURCES = ("scripts/build-catalog-marketing-cloud-candidate.py",
                     "scripts/catalog-marketing-reader.mjs", "scripts/catalog-marketing-page.mjs")
SHARED_CSS = (
    ".fl-brand .hub-lockup,.hub-lockup{display:inline-flex;align-items:center;gap:9px;max-width:100%;min-width:0;color:inherit}"
    ".fl-brand .hub-lockup svg,.hub-lockup svg{width:145px;height:auto;display:block;flex-shrink:1;min-width:0}"
    ".hub-word{font:800 21px/1 system-ui,sans-serif;letter-spacing:.025em;color:#995a34;white-space:nowrap}"
    "@media(prefers-color-scheme:dark){.hub-word{color:#edb480}}"
    "@media(max-width:340px){.fl-brand .hub-lockup svg{width:126px}}"
)
LOGIN_CSS = SHARED_CSS + (
    "main.login .hub-lockup{margin:0 0 12px;gap:10px}"
    "main.login .hub-lockup svg{width:190px;max-width:calc(100% - 62px)}"
    "main.login .hub-word{font-size:25px}"
    "main.workspace .hub-lockup{margin:0 0 8px}"
    "main.login>small,main.workspace>small{display:block;margin-bottom:14px}"
)

def once(text, before, after):
    if text.count(before) != 1:
        raise SystemExit("Reviewed branding anchor differs: " + before[:100])
    return text.replace(before, after, 1)

def svg_from_ui(ui):
    # Use exactly the existing approved vector path, without redrawing it.
    found = re.search(r'^const logo=("(?:[^"\\]|\\.)*");$', ui, re.M)
    if not found:
        raise SystemExit("Original cabinet logo missing.")
    svg = json.loads(found.group(1))
    if not svg.startswith('<svg xmlns=') or not svg.endswith("</svg>") or "`" in svg or "${" in svg:
        raise SystemExit("Unexpected original cabinet logo.")
    return svg

def patch_ui(text):
    svg_from_ui(text)
    text = once(text, 'export const cabinetCss=', 'const baseCabinetCss=')
    text = once(text, 'export const cabinetStyleHash=', 
                'export const cabinetCss=baseCabinetCss+' + json.dumps(SHARED_CSS) + ';\nexport const cabinetStyleHash=')
    text = once(text, 'export const cabinetBrand=()=>\'<div class="fl-brand">\'+logo+\'<small>Рабочий кабинет</small></div>\';',
                'export const cabinetBrand=()=>\'<div class="fl-brand"><span class="hub-lockup">\'+logo+\'<span class="hub-word">HUB</span></span><small>Рабочий кабинет</small></div>\';')
    text = once(text, "' · Flowera</title>", "' · Flowera HUB</title>")
    text = once(text, 'Flowera · цветы рядом</footer>', 'Flowera HUB</footer>')
    return text

def patch_login(text, svg):
    text = once(text, '<title>Flowera — кабинет</title>', '<title>Flowera HUB — вход и рабочий кабинет</title>')
    text = once(text, '<h1>flowera</h1><small>цветы рядом · рабочий кабинет</small>',
        '<div class="hub-lockup">'+svg+'<span class="hub-word">HUB</span></div><small>Рабочий кабинет</small>')
    return once(text, '</style></head><body><main class="${auth?', LOGIN_CSS+'</style></head><body><main class="${auth?')

def entries(path):
    with zipfile.ZipFile(path) as archive:
        names = [n for n in archive.namelist() if not n.endswith("/")]
        if len(names) != len(set(names)):
            raise SystemExit("Duplicate ZIP entries.")
        return {n: archive.read(n) for n in names}

def verify_marketing_sources():
    for path in MARKETING_SOURCES:
        previous = subprocess.check_output(["git","show",MARKETING_COMMIT+":"+path], cwd=ROOT)
        if previous != (ROOT / path).read_bytes():
            raise SystemExit("Approved marketing source changed: "+path)

def build(output):
    verify_marketing_sources()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        old_zip = work / "marketing.zip"
        # Existing reviewed builder reconstructs the current released package offline.
        runpy.run_path(str(ROOT / MARKETING_SOURCES[0]))["build"](old_zip)
        before = entries(old_zip)
        proposed = dict(before)
        ui = before["cloud-cabinet-ui.mjs"].decode()
        proposed["cloud-cabinet-ui.mjs"] = patch_ui(ui).encode()
        proposed["index.js"] = patch_login(before["index.js"].decode(), svg_from_ui(ui)).encode()
        if set(before) != set(proposed) or {n for n in before if before[n]!=proposed[n]} != {"cloud-cabinet-ui.mjs","index.js"}:
            raise SystemExit("Unexpected cabinet package change.")
        for name,data in proposed.items():
            path=work/name; path.parent.mkdir(parents=True,exist_ok=True); path.write_bytes(data)
        subprocess.run(["node","--check",str(work/"index.js")],check=True)
        subprocess.run(["node","--check",str(work/"cloud-cabinet-ui.mjs")],check=True)
        subprocess.run(["node","--input-type=module","-e", r"""
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {homeResponse,cabinetStyleHash} from './cloud-cabinet-ui.mjs';
import {catalogMarketingResponse} from './catalog-marketing-page.mjs';
const {route}=createRequire(import.meta.url)('./index.js');
const guest=await route({version:'2.0',rawPath:'/cabinet',requestContext:{http:{method:'GET'}}},{session:async()=>false},'https://example.invalid');
assert.equal(guest.statusCode,200);
assert.match(guest.body,/class="hub-word">HUB</);
assert.match(guest.body,/action="\/cabinet\/login" method="post"/);
assert.match(guest.body,/name="password" type="password"/);
assert.doesNotMatch(guest.body,/action="\/cabinet\/logout"|id="marketing"/);
assert.equal(guest.headers['Cache-Control'],'no-store');
for(const actor of [{id:'owner',role:'owner'},{id:'founder',role:'owner'},{id:'florist',role:'florist'}]){
 const r=homeResponse(actor);
 assert.match(r.body,/class="hub-word">HUB</);
 assert.ok(r.headers['Content-Security-Policy'].includes(cabinetStyleHash));
 const authorized=actor.role==='owner';
 assert.equal(r.body.includes('href="/cabinet?view=marketing"'),authorized);
 const m=await catalogMarketingResponse({actor,query:'view=marketing&days=1',read:async()=>null});
 assert.equal(m.statusCode,authorized?200:403);
 if(authorized)assert.match(m.body,/class="hub-word">HUB</);
}
"""],cwd=work,check=True)
        with zipfile.ZipFile(output,"x",zipfile.ZIP_DEFLATED) as archive:
            for name,data in proposed.items(): archive.writestr(name,data)
        if entries(output)!=proposed: raise SystemExit("Archive verification failed.")
    print("Verified offline: only the two existing presentation modules changed; no cloud calls.")

if __name__ == "__main__":
    if len(sys.argv)!=2: raise SystemExit("Usage: build-hub-brand-cloud-candidate.py OUTPUT.zip")
    build(Path(sys.argv[1]).resolve())
