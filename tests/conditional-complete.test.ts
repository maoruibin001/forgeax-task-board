import {afterAll,beforeAll,expect,test} from 'bun:test';
import {chmod,mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
const root=join(import.meta.dir,'..'), data=await mkdtemp(join(tmpdir(),'r2-board-expected-'));
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('probe')});const port=probe.port!;probe.stop(true);const base=`http://127.0.0.1:${port}`;let child:ReturnType<typeof Bun.spawn>;
async function req(path:string,method='GET',input?:unknown){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:input===undefined?undefined:JSON.stringify(input)});return {status:r.status,data:await r.json() as any};}
async function create(extra:any={}){return (await req('/api/tasks','POST',{title:'TEST synthetic conditional task',test:true,tags:['test=true'],...extra})).data;}
async function claim(t:any,agent='test-owner'){return (await req(`/api/tasks/${t.id}/claim`,'POST',{agentId:agent,sessionId:'test-session',process:'test-process',cwd:'/test'})).data;}
function expected(t:any){return {taskId:t.id,claimEventId:t.history.filter((e:any)=>e.type==='claimed').at(-1).id,...Object.fromEntries(['agentId','sessionId','process','cwd','claimedAt'].map(k=>[k,t.claim[k]]))};}
async function complete(t:any,e:any,result='TEST verified result'){return req(`/api/tasks/${t.id}/complete-if-claim`,'POST',{agentId:e?.agentId??'test-owner',result,expectedClaim:e});}
beforeAll(async()=>{child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:data,TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:'',TASK_BOARD_REQUIRED_TAG:''},stdout:'ignore',stderr:'pipe'});for(let n=0;n<100;n++){try{if((await fetch(base+'/api/summary')).ok)return;}catch{}await Bun.sleep(20);}throw Error('isolated board unavailable');});
afterAll(async()=>{child?.kill('SIGTERM');await child?.exited;await rm(data,{recursive:true,force:true});});
test('advertises capability; own exact active claim completes with result and history',async()=>{
 expect((await req('/api/agent-guide')).data.completion.conditionalClaimComplete).toBe(1);const t=await claim(await create());const e=expected(t);const r=await complete(t,e);expect(r.status).toBe(200);expect(r.data.status).toBe('done');expect(r.data.result).toBe('TEST verified result');expect(r.data.claim).toBeNull();expect(r.data.completedBy).toBe(e.agentId);expect(r.data.conditionalComplete).toEqual({version:1,taskId:t.id,claimEventId:e.claimEventId,claimedAt:e.claimedAt,saveCompleted:true});expect(r.data.history.at(-1).type).toBe('completed');
});
test('missing/null/malformed claim and expired or unzoned lease fail closed',async()=>{
 const t=await claim(await create());for(const e of [null,{}, {...expected(t),sessionId:''}, {...expected(t),taskId:'different'}])expect((await complete(t,e)).status).toBe(409);
 const c={agentId:'test-owner',sessionId:'test-session',process:'test-process',cwd:'/test',claimedAt:'2025-01-01T00:00:00Z',leaseUntil:'2025-01-01T00:30:00Z'};
 for(const leaseUntil of ['2025-01-01T00:30:00Z','unknown','2099-01-01T00:00:00']){const t2=await create({status:'claimed',claim:{...c,leaseUntil}});expect((await complete(t2,{taskId:t2.id,...c})).status).toBe(409);}
});
test('another owner and same owner with a new claim episode reject old expected',async()=>{
 const t=await claim(await create());const old=expected(t);await req(`/api/tasks/${t.id}/release`,'POST',{agentId:old.agentId});const again=await claim(t);expect(expected(again).claimEventId).not.toBe(old.claimEventId);expect((await complete(again,old)).status).toBe(409);await req(`/api/tasks/${t.id}/release`,'POST',{agentId:old.agentId});const other=await claim(t,'another');expect((await complete(other,old)).status).toBe(409);expect((await req(`/api/tasks/${t.id}`)).data.status).toBe('claimed');
});
test('pending original acceptance still rejects; ordinary legacy completion remains unchanged',async()=>{
 const pending=[{id:'one',criterion:'TEST real criterion',status:'pending',evidence:''}];const t=await claim(await create({acceptanceCriteria:pending}));const before=(await req(`/api/tasks/${t.id}`)).data;expect((await complete(t,expected(t))).status).toBe(409);const after=(await req(`/api/tasks/${t.id}`)).data;expect(after.history).toEqual(before.history);expect(after.claim).toEqual(before.claim);const old=await create();const result=await req(`/api/tasks/${old.id}/complete`,'POST',{agentId:'legacy-agent',result:'TEST legacy'});expect(result.status).toBe(200);expect(result.data.status).toBe('done');
});

const oldSource=process.env.R2_OLD_BOARD_SOURCE;
const oldCompatibility=oldSource ? test : test.skip;
oldCompatibility('old fixed server rejects the new endpoint without changing the task',async()=>{
 expect(new Bun.CryptoHasher('sha256').update(await Bun.file(oldSource!).arrayBuffer()).digest('hex')).toBe('50e32f5f34099e681db760ccfaf2b57f328e2f68b628be68781f00f383b4dca8');
 const dir=await mkdtemp(join(tmpdir(),'r2-old-board-'));const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('probe')});const oldport=probe.port!;probe.stop(true);const oldbase=`http://127.0.0.1:${oldport}`;const old=Bun.spawn([process.execPath,oldSource!],{cwd:root,env:{...process.env,PORT:String(oldport),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:'',TASK_BOARD_REQUIRED_TAG:''},stdout:'ignore',stderr:'pipe'});
 try {for(let n=0;n<100;n++){try{if((await fetch(oldbase+'/api/summary')).ok)break;}catch{}await Bun.sleep(20);}const call=async(path:string,method='GET',data?:unknown)=>{const r=await fetch(oldbase+path,{method,headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,data:await r.json() as any};};const task=(await call('/api/tasks','POST',{title:'TEST old server',test:true})).data;const held=(await call(`/api/tasks/${task.id}/claim`,'POST',{agentId:'test-owner',sessionId:'test-session',process:'test-process',cwd:'/test'})).data;const before=await call(`/api/tasks/${task.id}`);const result=await call(`/api/tasks/${task.id}/complete-if-claim`,'POST',{agentId:'test-owner',result:'TEST',expectedClaim:expected(held)});expect(result.status).toBe(405);const after=await call(`/api/tasks/${task.id}`);expect(after.data.status).toBe('claimed');expect(after.data.claim).toEqual(before.data.claim);expect(after.data.history).toEqual(before.data.history);
 } finally {old.kill('SIGTERM');await old.exited;await rm(dir,{recursive:true,force:true});}
});

test('conditional completion requires a real nonblank result even without AC',async()=>{
 const t=await claim(await create());const e=expected(t);const before=(await req(`/api/tasks/${t.id}`)).data;
 for(const result of [undefined,'','   ',null,1]){const r=await req(`/api/tasks/${t.id}/complete-if-claim`,'POST',{agentId:e.agentId,expectedClaim:e,result});expect(r.status).toBe(409);}
 const after=(await req(`/api/tasks/${t.id}`)).data;expect(after.claim).toEqual(before.claim);expect(after.history).toEqual(before.history);
});
test('successful conditional save survives immediate process kill and restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'r2-board-restart-'));const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('probe')});const p=probe.port!;probe.stop(true);const url=`http://127.0.0.1:${p}`;let proc:ReturnType<typeof Bun.spawn>;
 const env={...process.env,PORT:String(p),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:'',TASK_BOARD_REQUIRED_TAG:''};
 const start=async()=>{proc=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env,stdout:'ignore',stderr:'pipe'});for(let i=0;i<100;i++){try{if((await fetch(url+'/api/summary')).ok)return;}catch{}await Bun.sleep(20);}throw Error('restart board unavailable');};
 const call=async(path:string,method='GET',body?:unknown)=>{const r=await fetch(url+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};};
 try {await start();const t=(await call('/api/tasks','POST',{title:'TEST restart',test:true})).data;const claimed=(await call(`/api/tasks/${t.id}/claim`,'POST',{agentId:'test-owner',sessionId:'test-session',process:'test-process',cwd:'/test'})).data;const e=expected(claimed);const result=await call(`/api/tasks/${t.id}/complete-if-claim`,'POST',{agentId:e.agentId,expectedClaim:e,result:'TEST persisted'});expect(result.status).toBe(200);expect(result.data.conditionalComplete.saveCompleted).toBeTrue();proc!.kill('SIGKILL');await proc!.exited;await start();const read=await call(`/api/tasks/${t.id}`);expect(read.data.status).toBe('done');expect(read.data.result).toBe('TEST persisted');expect(read.data.history.at(-1).type).toBe('completed');
 } finally {proc!?.kill('SIGTERM');await proc!?.exited;await rm(dir,{recursive:true,force:true});}
});

test('matching genuine claim episode rejects only expired, malformed or unzoned lease',async()=>{
 const claimedAt='2025-01-01T00:00:00Z';const event={id:'TEST-event-id',type:'claimed',at:claimedAt,actor:'test-owner',sessionId:'test-session',note:'fixture'};
 for(const leaseUntil of ['2025-01-01T00:30:00Z','invalid','2099-01-01T00:00:00']){
  const c={agentId:'test-owner',sessionId:'test-session',process:'test-process',cwd:'/test',claimedAt,leaseUntil};const t=await create({status:'claimed',claim:c,history:[event]});
  const e={taskId:t.id,agentId:c.agentId,sessionId:c.sessionId,process:c.process,cwd:c.cwd,claimedAt,claimEventId:event.id};
  const before=(await req(`/api/tasks/${t.id}`)).data;expect((await complete(t,e)).status).toBe(409);const after=(await req(`/api/tasks/${t.id}`)).data;expect(after.status).toBe(before.status);expect(after.claim).toEqual(before.claim);expect(after.history).toEqual(before.history);
 }
 const c={agentId:'test-owner',sessionId:'test-session',process:'test-process',cwd:'/test',claimedAt,leaseUntil:'2099-01-01T00:00:00Z'};const t=await create({status:'claimed',claim:c,history:[event]});const e={taskId:t.id,agentId:c.agentId,sessionId:c.sessionId,process:c.process,cwd:c.cwd,claimedAt,claimEventId:event.id};expect((await complete(t,e)).status).toBe(200);
});

test('save failure responds unknown and is never retried by the client',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'r2-board-save-failure-'));const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('probe')});const p=probe.port!;probe.stop(true);const url=`http://127.0.0.1:${p}`;const proc=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(p),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:'',TASK_BOARD_REQUIRED_TAG:''},stdout:'ignore',stderr:'pipe'});
 const call=async(path:string,method='GET',body?:unknown)=>{const r=await fetch(url+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json() as any};};
 try {for(let i=0;i<100;i++){try{if((await fetch(url+'/api/summary')).ok)break;}catch{}await Bun.sleep(20);}const t=(await call('/api/tasks','POST',{title:'TEST save failure',test:true})).data;const held=(await call(`/api/tasks/${t.id}/claim`,'POST',{agentId:'test-owner',sessionId:'test-session',process:'test-process',cwd:'/test'})).data;await Bun.sleep(80);await chmod(dir,0o500);const e=expected(held);const result=await call(`/api/tasks/${t.id}/complete-if-claim`,'POST',{agentId:e.agentId,expectedClaim:e,result:'TEST result'});expect(result.status).toBe(503);expect(result.data.error).toBe('conditional_complete_persistence_unknown');const memory=await call(`/api/tasks/${t.id}`);expect(memory.data.status).toBe('done');expect(memory.data.history.filter((x:any)=>x.type==='completed')).toHaveLength(1);
 } finally {await chmod(dir,0o700);proc.kill('SIGKILL');await proc.exited;await rm(dir,{recursive:true,force:true});}
});
