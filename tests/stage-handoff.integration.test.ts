import {afterAll,beforeAll,test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=join(import.meta.dir,'..'),dir=await mkdtemp(join(tmpdir(),'d22-test-'));
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('fixture')});const port=probe.port!;probe.stop(true);
const base=`http://127.0.0.1:${port}`;let child:any;
async function call(path:string,body?:any,method='POST'){const r=await fetch(base+path,{method:body?method:'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json() as any};}
async function launch(){child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_REQUIRED_TAG:'',TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:''},stdout:'ignore',stderr:'pipe'});for(let n=0;n<80;n++){try{if((await fetch(base+'/api/summary')).ok)return;}catch{}await Bun.sleep(25);}throw Error('fixture startup failed');}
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
