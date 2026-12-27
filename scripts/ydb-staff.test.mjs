import test from 'node:test';
import assert from 'node:assert/strict';
import {createYdbStaff} from './ydb-staff.mjs';
import {hashPassword} from './password-auth.mjs';
const session='a'.repeat(64);
const owner={id:'owner',name:'Test owner',role:'owner',active:true};
const employee={id:'test-id',name:'Test employee',role:'florist',active:true};
const input={name:"Test ' employee",role:'florist',login:'TEST.FLOWER',password:'synthetic-password-123'};
const mock=(answers)=>{const calls=[];return {calls,adapter:createYdbStaff({attempt:async()=>true,run:async(q,p)=>{calls.push({q,p});if(!answers.length)throw Error('unexpected query');return answers.shift()}})}};
test('bad session hash never queries DB',async()=>{const {adapter,calls}=mock([]);assert.equal(await adapter.session('bad'),null);assert.equal(calls.length,0)});
test('session verifies role and owner identity',async()=>{const {adapter}=mock([[employee],[{...employee,role:'owner'}],[{...owner,active:false}]]);assert.deepEqual(await adapter.session(session),employee);assert.equal(await adapter.session(session),null);assert.equal(await adapter.session(session),null)});
test('employee cannot create or read staff list',async()=>{const {adapter,calls}=mock([[employee],[]]);await assert.rejects(adapter.create(session,input),{code:'FORBIDDEN'});await assert.rejects(adapter.list(session),{code:'FORBIDDEN'});assert.equal(calls.length,2);assert.ok(!calls.some(x=>x.q.includes('INSERT INTO')))});
test('owner cannot create another owner or inject role/fields',async()=>{const {adapter,calls}=mock([[owner],[owner],[owner]]);for(const x of [{...input,role:'owner'},{...input,role:"florist' OR true"},{...input,id:'owner'}])await assert.rejects(adapter.create(session,x),{code:'BAD_REQUEST'});assert.equal(calls.length,3)});
test('create is parameterized and atomic with quota, identity and audit guard',async()=>{const {adapter,calls}=mock([[owner],[{n:1}]]);const out=await adapter.create(session,input);assert.equal(out.role,'florist');assert.equal(out.name,input.name);assert.equal(calls.length,2);const {q,p}=calls[1];assert.ok(q.includes('a.role=\'owner\'u'));assert.ok(q.includes('c.n<2ul'));assert.ok(q.includes('t.total<5ul'));for(const table of ['staff_accounts','staff_identities','staff_audit'])assert.ok(q.includes('INSERT INTO '+table));assert.equal(p.$login,'test.flower');assert.equal(p.$name,input.name);assert.ok(!q.includes(input.name));assert.ok(!JSON.stringify(p).includes(input.password));assert.match(p.$passwordHash,/^scrypt-v1:/);assert.ok(!Object.hasOwn(out,'passwordHash'))});
test('failed transaction guard does not return account',async()=>{const {adapter}=mock([[owner],[{n:0}]]);await assert.rejects(adapter.create(session,input),{code:'CONFLICT'})});
test('employee password login creates only a matching current session',async()=>{const passwordHash=await hashPassword(input.password);const {adapter,calls}=mock([[{...employee,passwordHash}],[{n:1}]]);const r=await adapter.login(input.login,input.password);assert.match(r.token,/^[A-Za-z0-9_-]{43}$/);assert.equal(calls[1].p.$role,'florist');assert.ok(calls[1].q.includes('a.password_hash=$passwordHash'));assert.ok(calls[1].q.includes('a.active=true'));assert.ok(!JSON.stringify(calls).includes(r.token))});
test('wrong password never creates a session',async()=>{const {adapter,calls}=mock([[]]);await assert.rejects(adapter.login(input.login,input.password),{code:'UNAUTHORIZED'});assert.equal(calls.length,1)});
test('rate limit is enforced before DB lookup',async()=>{const adapter=createYdbStaff({attempt:async()=>false,run:async()=>{throw Error('must not query')}});await assert.rejects(adapter.login(input.login,input.password),{code:'RATE_LIMIT'})});

test('only primary owner can provision separate founder account',async()=>{
 const second={...owner,id:'founder'};
 const {adapter,calls}=mock([[owner],[{n:1}],[second]]);
 const created=await adapter.create(session,{...input,role:'owner',login:'fixture.founder'},{founder:true});
 assert.equal(created.id,'founder');
 assert.equal(calls[1].p.$id,'founder');
 assert.ok(calls[1].q.includes("actor.id='owner'u"));
 await assert.rejects(adapter.create(session,{...input,role:'owner'},{founder:true}),{code:'FORBIDDEN'});
});

test('founder form preserves same-origin POST and rejects foreign or null origin',async()=>{
 const {founderSetup}=await import('./cloud-founder-setup.mjs');
 const origin='https://cabinet.example.invalid';
 const calls=[];
 const staff={activateFounder:async(...args)=>calls.push(args)};
 const get=await founderSetup({method:'GET',origin,incoming:{},staff});
 assert.equal(get.headers['Referrer-Policy'],'same-origin');
 assert.match(get.headers['Content-Security-Policy'],/form-action 'self'/);
 const body=new URLSearchParams({token:'synthetic-fixture',password:'synthetic-password',confirm:'synthetic-password'}).toString();
 for(const source of ['null','https://other.example.invalid',undefined]){
   const response=await founderSetup({method:'POST',origin,incoming:{origin:source,'content-type':'application/x-www-form-urlencoded'},body,staff});
   assert.equal(response.statusCode,403);
 }
 assert.equal(calls.length,0);
 const response=await founderSetup({method:'POST',origin,incoming:{origin,'content-type':'application/x-www-form-urlencoded'},body,staff});
 assert.equal(response.statusCode,303);
 assert.equal(response.headers.Location,'/cabinet');
 assert.equal(calls.length,1);
});

test('mobile cabinet uses role-specific links and preserves owner overview',async()=>{
 const {homeResponse,cabinetCss,cabinetStyleHash}=await import('./cloud-cabinet-ui.mjs');
 const founder=homeResponse({id:'founder',role:'owner',name:'<script>test</script>'});
 assert.equal(founder.statusCode,200);
 assert.match(founder.body,/Основатель/);
 assert.ok(founder.body.includes('name="viewport"'));
 assert.ok(founder.body.includes('prefers-color-scheme:dark'));
 assert.ok(founder.body.includes('Привет, Аня!'));
 assert.ok(homeResponse({id:'florist-escape',role:'florist',name:'<script>test</script>'}).body.includes('&lt;script&gt;test&lt;/script&gt;'));
 assert.ok(!founder.body.includes('<script>test</script>'));
 assert.ok(founder.body.includes('href="/cabinet/finance"'));
 assert.ok(founder.body.includes('href="/cabinet/staff"'));
 assert.ok(founder.body.includes('action="/cabinet/logout"'));
 assert.ok(founder.headers['Content-Security-Policy'].includes('style-src '+cabinetStyleHash));
 assert.ok(founder.body.includes('<style>'+cabinetCss+'</style>'));
 assert.equal(founder.headers['Cache-Control'],'no-store');
 assert.ok(!founder.body.includes('view=overview'));
 const ownerHome=homeResponse(owner);
 assert.ok(ownerHome.body.includes('href="/cabinet?view=overview"'));
 const florist=homeResponse(employee);
 assert.ok(florist.body.includes('href="/cabinet/orders"'));
 assert.ok(!florist.body.includes('href="/cabinet/finance"'));
 assert.ok(!florist.body.includes('href="/cabinet/staff"'));
});

test('only an empty recipient lookup signals browser-only mode',async()=>{
 const {adapter}=mock([[],[{identity:'notice:max:invalid'}],[{identity:'notice:max:1'},{identity:'notice:max:2'}]]);
 assert.equal(await adapter.floristRecipient('browser'),false);
 assert.equal(await adapter.floristRecipient('broken'),null);
 assert.equal(await adapter.floristRecipient('ambiguous'),null);
 await assert.rejects(adapter.floristRecipient('offline'),/unexpected query/);
});
