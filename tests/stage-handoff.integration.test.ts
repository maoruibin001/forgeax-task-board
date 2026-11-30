import {afterAll,beforeAll,test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=join(import.meta.dir,'..'),dir=await mkdtemp(join(tmpdir(),'d22-test-'));
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('fixture')});const port=probe.port!;probe.stop(true);
const base=`http://127.0.0.1:${port}`;let child:any;
const auth = 'Basic '+btoa('fixture:fixture-password');
async function call(path:string,body?:any,method='POST'){const r=await fetch(base+path,{method:body?method:'GET',headers:{'content-type':'application/json',authorization:auth},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json() as any};}
async function launch(){child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_REQUIRED_TAG:'',TASK_BOARD_AUTH_USER:'fixture',TASK_BOARD_AUTH_PASSWORD:'fixture-password'},stdout:'ignore',stderr:'pipe'});for(let n=0;n<80;n++){try{if((await fetch(base+'/.well-known/forgeax-task-board')).ok)return;}catch{}await Bun.sleep(25);}throw Error('fixture startup failed');}
beforeAll(launch);
afterAll(async()=>{child?.kill('SIGTERM');await child?.exited;await rm(dir,{recursive:true,force:true});});

test('stage API durable before receipt, two consumers CAS, restart preserves unknown',async()=>{
 const target=(await call('/api/tasks',{title:'test next',projectSlug:'persona',test:true,status:'ready',tags:['iter-current']})).body;
 let source=(await call('/api/tasks',{title:'test source',projectSlug:'persona',test:true,status:'ready',tags:['iter-current']})).body;
 const id=source.id;
 source=(await call('/api/tasks/'+id+'/claim',{agentId:'author',sessionId:'original',process:'test:1',cwd:root})).body;
 source=(await call('/api/tasks/'+id+'/resources',{kind:'acceptance_artifact',title:'test candidate',url:'test:only',actorId:'author'})).body;
 const spec={actorId:'author',operation:'register_stage',expectedRevision:source.blockRevision,expectedClaim:source.claim,stage:{targetTaskId:target.id,responsible:'execution',nextStage:'implementation',candidateSha256:'a'.repeat(64),resourceIds:[source.resources[0].id]}};
 expect((await call('/api/tasks/'+id+'/block-policy',{...spec,expectedRevision:'stale'})).status).toBe(409);
 source=(await call('/api/tasks/'+id+'/block-policy',spec)).body;expect(source.blockPolicy.handoff.state).toBe('waiting_source_terminal');
 source=(await call('/api/tasks/'+id+'/progress',{agentId:'author',status:'blocked',progress:50,note:'test delivered',blockedKind:'unclassified'})).body;
 let stage=(await call('/api/stage-handoffs?test=1')).body.items.find((x:any)=>x.taskId===id);expect(stage.state).toBe('eligible');expect(stage.cause.eventId).toBe(source.history.at(-1).id);
 const req={operation:'claim_stage',actorId:'scheduler:d22-02',consumerId:'canonical-runtime',expectedRevision:stage.blockRevision,handoffId:stage.handoffId};
 const pair=await Promise.all([call('/api/tasks/'+id+'/block-policy',req),call('/api/tasks/'+id+'/block-policy',req)]);expect(pair.map(x=>x.status).sort()).toEqual([200,409]);
 source=(await call('/api/tasks/'+id)).body;
 expect((await call('/api/tasks/'+id+'/block-policy',{operation:'stage_receipt',actorId:'scheduler:d22-02',consumerId:'canonical-runtime',expectedRevision:source.blockRevision,handoffId:stage.handoffId,receipt:{state:'dispatch_unknown',reason:'lost-response-no-replay'}})).status).toBe(200);
 child.kill('SIGTERM');await child.exited;await launch();
 const saved=await Bun.file(join(dir,'tasks.json')).json();expect(saved.find((x:any)=>x.id===id).blockPolicy.handoff.state).toBe('dispatch_unknown');
 expect((await call('/api/tasks/'+id)).body.status).toBe('blocked');expect((await call('/api/stage-handoffs?test=1')).body.items.find((x:any)=>x.taskId===id).exception.responsible).toBe('execution');
});

test('dispatcher reads and stage writes verify explicit project and current bounded eligibility',async()=>{
 const project = '?projectSlug=dispatcher';
 const source = (await call('/api/tasks',{title:'dispatcher source',projectSlug:'dispatcher',tags:['Iter-Current'],people:['Owner']})).body;
 const target = (await call('/api/tasks',{title:'dispatcher target',projectSlug:'dispatcher',tags:['iter-current'],people:['Owner']})).body;
 const persona = (await call('/api/tasks',{title:'persona target',projectSlug:'persona',tags:['iter-current']})).body;
 const dependency = (await call('/api/tasks',{title:'dispatcher dependency',projectSlug:'dispatcher',status:'ready',people:['Owner']})).body;
 for (const tags of [['Archived-20261130'],['Expired-by-Owner'],['Test=True']]) {
  await call('/api/tasks',{title:'excluded stock',projectSlug:'dispatcher',status:'blocked',tags});
 }
 await call('/api/tasks',{title:'boolean test stock',projectSlug:'dispatcher',status:'blocked',test:true});
 await call('/api/tasks',{title:'persona stock',projectSlug:'persona',status:'blocked'});
 expect((await fetch(base+'/api/block-metrics'+project)).status).toBe(401);
 expect((await call('/api/agent-guide')).body.blockPolicy.projectScope.supported).toEqual(['persona','dispatcher']);
 expect((await call('/api/block-metrics?projectSlug=hellforge')).status).toBe(400);
 expect((await call('/api/stage-handoffs?projectSlug=persona&projectSlug=dispatcher')).status).toBe(400);

 const sourcePath = '/api/tasks/'+source.id;
 const targetPath = '/api/tasks/'+target.id;
 const policyPath = sourcePath+'/block-policy';
 const author = {agentId:'dispatcher-author',sessionId:'dispatch-original',process:'test:1',cwd:root};
 let original = (await call(sourcePath+'/claim',author)).body;
 original = (await call(sourcePath+'/resources',{kind:'acceptance_artifact',title:'dispatcher candidate',url:'test:dispatcher',actorId:author.agentId})).body;
 const spec = {actorId:author.agentId,operation:'register_stage',expectedRevision:original.blockRevision,expectedClaim:original.claim,
  stage:{targetTaskId:target.id,responsible:'execution',nextStage:'implementation',candidateSha256:'b'.repeat(64),resourceIds:[original.resources[0].id]}};
 expect((await call(policyPath,spec)).body.error).toBe('stage_source_outside_project_scope');
 expect((await call(policyPath+project,{...spec,stage:{...spec.stage,targetTaskId:persona.id}})).body.error).toBe('stage_target_unavailable');
 expect((await call(policyPath+project,{...spec,expectedClaim:{...spec.expectedClaim,claimedAt:'old'}})).body.error).toBe('fresh_author_claim_required');
 expect((await call(policyPath+project,spec)).status).toBe(200);
 original = (await call(sourcePath+'/progress',{agentId:author.agentId,status:'blocked',progress:50,note:'dispatcher candidate ready',blockedKind:'unclassified'})).body;
 const stage = async () => (await call('/api/stage-handoffs'+project)).body.items.find((row:any)=>row.taskId===source.id);
 expect((await stage()).state).toBe('waiting_prerequisites');
 original = (await call(sourcePath+'/release',{agentId:author.agentId})).body;

 expect((await call('/api/block-metrics')).body.stock).toBe(1);
 expect((await call('/api/block-metrics'+project)).body.stock).toBe(1);
 expect((await call('/api/stage-handoffs')).body.items.some((row:any)=>row.taskId===source.id)).toBe(false);
 expect((await call('/api/stage-handoffs'+project+'&test=1')).body.items).toEqual([]);
 expect((await call('/api/stage-handoffs'+project+'&person=Other')).body.items).toEqual([]);
 let current = await stage();
 expect(current).toMatchObject({projectSlug:'dispatcher',state:'eligible',currentGate:'eligible',targetTaskId:target.id,
  cause:{taskId:source.id,eventId:original.history.at(-1).id,kind:'released'},executionAuthorized:false});
 const dispatcherOperationKey = 'dispatcher-stage:'+current.handoffId;
 const claim = {actorId:'scheduler',operation:'claim_stage',consumerId:'canonical-runtime',handoffId:current.handoffId,
  expectedRevision:current.blockRevision,dispatcherOperationKey};
 expect((await call(policyPath+project,{...claim,dispatcherOperationKey:''})).body.error).toBe('dispatcher_operation_key_required');
 await call(targetPath,{status:'blocked',blockedKind:'dependency',blockedOn:[dependency.id]},'PATCH');
 await call(targetPath,{status:'ready'},'PATCH');
 expect((await stage()).currentGate).toBe('waiting_prerequisites');
 expect((await call(policyPath+project,claim)).body.error).toBe('stage_not_eligible');
 await call('/api/tasks/'+dependency.id+'/complete',{agentId:'owner'});
 await call(targetPath,{projectSlug:'persona'},'PATCH');
 expect(await stage()).toMatchObject({currentGate:'target_unavailable',targetTaskId:null});
 expect((await call(policyPath+project,claim)).body.error).toBe('stage_not_eligible');
 await call(targetPath,{projectSlug:'dispatcher'},'PATCH');
 const pair=await Promise.all([call(policyPath+project,claim),call(policyPath+project,claim)]);
 expect(pair.map(row=>row.status).sort()).toEqual([200,409]);
 current=await stage();
 expect(current).toMatchObject({state:'handling',dispatcherOperationKey,currentGate:'eligible'});
 const receipt={actorId:'scheduler',operation:'stage_receipt',consumerId:'canonical-runtime',handoffId:current.handoffId,
  expectedRevision:current.blockRevision,dispatcherOperationKey,receipt:{state:'dispatch_unknown',operationKey:dispatcherOperationKey}};
 expect((await call(policyPath+project,{...receipt,receipt:{...receipt.receipt,operationKey:'other'}})).body.error).toBe('dispatcher_operation_key_mismatch');
 await call(targetPath,{people:['Other']},'PATCH');
 expect((await call(policyPath+project+'&person=Owner',receipt)).body.error).toBe('stage_target_unavailable');
 await call(targetPath,{people:['Owner']},'PATCH');
 await call(targetPath,{tags:['iter-next']},'PATCH');
 expect(await stage()).toMatchObject({state:'handling',currentGate:'blocked_target_gate'});
 const recorded = await call(policyPath+project,receipt);
 expect(recorded.status).toBe(200);
 const repeated = await call(policyPath+project,{...receipt,expectedRevision:recorded.body.blockRevision});
 expect(repeated.status).toBe(200);
 expect(repeated.body.blockRevision).toBe(recorded.body.blockRevision);
 child.kill('SIGTERM');await child.exited;await launch();
 expect(await stage()).toMatchObject({state:'dispatch_unknown',dispatcherOperationKey,currentGate:'blocked_target_gate'});
 expect((await call(policyPath+project,{...claim,expectedRevision:(await stage()).blockRevision})).body.error).toBe('stage_not_eligible');
});

test('dispatcher test partition survives source lease expiry without exposing fixtures in production',async()=>{
 const tags = ['iter-current','test=true'];
 const baseTask = {projectSlug:'dispatcher',tags};
 const target = (await call('/api/tasks',{...baseTask,title:'test next from expired source'})).body;
 const source = (await call('/api/tasks',{...baseTask,title:'test expiry source'})).body;
 const path = '/api/tasks/'+source.id;
 const author = {agentId:'expiry-author',sessionId:'expiry-session',process:'test:2',cwd:root};
 let original = (await call(path+'/claim',author)).body;
 original = (await call(path+'/resources',{kind:'acceptance_artifact',title:'expiry candidate',url:'test:expiry',actorId:author.agentId})).body;
 expect((await call(path+'/block-policy?projectSlug=dispatcher',{actorId:author.agentId,operation:'register_stage',
  expectedRevision:original.blockRevision,expectedClaim:original.claim,stage:{targetTaskId:target.id,
   responsible:'execution',nextStage:'implementation',candidateSha256:'c'.repeat(64),resourceIds:[original.resources[0].id]}})).status).toBe(200);
 child.kill('SIGTERM');await child.exited;
 const file = join(dir,'tasks.json');
 const rows = await Bun.file(file).json();
 rows.find((row:any)=>row.id===source.id).claim.leaseUntil = new Date(Date.now()-1).toISOString();
 await Bun.write(file,JSON.stringify(rows));
 await launch();
 const production = (await call('/api/stage-handoffs?projectSlug=dispatcher')).body.items;
 expect(production.some((row:any)=>row.taskId===source.id)).toBe(false);
 const test = (await call('/api/stage-handoffs?projectSlug=dispatcher&test=1')).body.items;
 expect(test.find((row:any)=>row.taskId===source.id)).toMatchObject({state:'eligible',test:true,cause:{kind:'lease_expired'}});
 const expired = (await call(path)).body;
 expect(expired.history.at(-1)).toMatchObject({type:'lease_expired',actor:author.agentId,sessionId:author.sessionId});
});
