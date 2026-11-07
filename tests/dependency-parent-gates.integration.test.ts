import {afterAll,beforeAll,test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=join(import.meta.dir,'..'),dir=await mkdtemp(join(tmpdir(),'d22-test-'));
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('fixture')});const port=probe.port!;probe.stop(true);
const base=`http://127.0.0.1:${port}`;let child:any;
async function call(path:string,body?:any,method='POST'){const r=await fetch(base+path,{method:body?method:'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json() as any};}
beforeAll(async()=>{child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_REQUIRED_TAG:'',TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:''},stdout:'ignore',stderr:'pipe'});for(let n=0;n<80;n++){try{if((await fetch(base+'/api/summary')).ok)return;}catch{}await Bun.sleep(25);}throw Error('fixture startup failed');});
afterAll(async()=>{child?.kill('SIGTERM');await child?.exited;await rm(dir,{recursive:true,force:true});});
test('normal handle API never emits ready when parent M2 is pending; no revision/history changes',async()=>{
 const p=(await call('/api/tasks',{title:'test R1 independent parent gate',test:true,projectSlug:'persona',status:'blocked',blockedKind:'dependency',blockedReason:'independent M2 pending',acceptanceCriteria:[{id:'M1',criterion:'children done',status:'passed',evidence:'fixture evidence'},{id:'M2',criterion:'real independent acceptance',status:'pending',evidence:''}]})).body;
 for(let i=0;i<9;i++)await call('/api/tasks',{title:'test R1 child '+i,test:true,projectSlug:'persona',parentTaskId:p.id,status:'done'});
 const before=(await call('/api/tasks/'+p.id)).body;
 for(let i=0;i<2;i++){const r=await call('/api/tasks/'+p.id+'/block-policy',{operation:'handle',expectedRevision:before.blockRevision,actorId:'test-worker'});expect(r.status).toBe(200);expect(r.body.handlerOutcome).toBe('dependency_acceptance_not_satisfied');expect(r.body.status).toBe('blocked');expect(r.body.blockRevision).toBe(before.blockRevision);expect(r.body.history).toEqual(before.history);expect(r.body.acceptanceCriteria).toEqual(before.acceptanceCriteria);}
});

test('ordinary implementation AC pending does not prevent starting after an explicit dependency completes',async()=>{
 const dep=(await call('/api/tasks',{title:'test upstream done',test:true,status:'done'})).body;
 const t=(await call('/api/tasks',{title:'test ordinary implementation pending',test:true,status:'blocked',blockedKind:'dependency',blockedOn:[dep.id],acceptanceCriteria:[{id:'F1',criterion:'implement after work starts',status:'pending',evidence:''}]})).body;
 const r=await call('/api/tasks/'+t.id+'/block-policy',{operation:'handle',expectedRevision:t.blockRevision,actorId:'test-worker'});
 expect(r.status).toBe(200);expect(r.body.handlerOutcome).toBe('dependency_satisfied');expect(r.body.status).toBe('ready');expect(r.body.acceptanceCriteria).toEqual(t.acceptanceCriteria);expect(r.body.completedAt).toBeNull();
});
