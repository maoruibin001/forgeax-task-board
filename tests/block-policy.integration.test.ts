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
test('normal create, patch and progress blocked paths all assign kind and owner; invalid input has no mutation',async()=>{
 const guide=await call('/api/agent-guide');expect(guide.body.blockPolicy.schemaVersion).toBe(1);
 const a=await call('/api/tasks',{title:'D22 synthetic create',test:true,status:'blocked',projectSlug:'persona'});expect(a.body.blockedKind).toBe('unclassified');expect(a.body.blockPolicy.owner).toBe('scheduler');
 const id=a.body.id;const before=a.body.blockRevision;
 const bad=await call('/api/tasks/'+id,{blockedKind:'execute-anything'},'PATCH');expect(bad.status).toBe(400);expect((await call('/api/tasks/'+id)).body.blockRevision).toBe(before);
 const b=await call('/api/tasks/'+id,{status:'blocked',blockedKind:'gate_conflict'},'PATCH');expect(b.body.blockPolicy.alert.level).toBe(1);
 const c=await call('/api/tasks/'+id+'/claim',{agentId:'d22-fixture',sessionId:'fixture',process:'fixture',cwd:root});expect(c.status).toBe(200);
 const d=await call('/api/tasks/'+id+'/progress',{agentId:'d22-fixture',progress:10,status:'blocked',note:'synthetic dependency',blockedKind:'dependency'});expect(d.body.blockedKind).toBe('dependency');expect(d.body.blockPolicy.owner).toBe('scheduler');
 const stale=await call('/api/tasks/'+id+'/block-policy',{operation:'reconcile',actorId:'scheduler',expectedRevision:before});expect(stale.status).toBe(409);
 const board=(await call('/api/board')).body;const row=board.tasks.find((t:any)=>t.id===id);expect(row.blockRevision).toBe(d.body.blockRevision);expect(row.blockedKind).toBe('dependency');
 const metrics=(await call('/api/block-metrics')).body;expect(metrics.stock).toBe(0); // test records excluded
});
test('migration endpoint guards identity and revision, retains unknown author and does not reopen done',async()=>{
 const a=await call('/api/tasks',{title:'D22 synthetic migration',test:true,status:'blocked'}),id=a.body.id;
 // New records already classified; backfill does not overwrite their episode.
 const m=await call('/api/tasks/'+id+'/block-policy',{operation:'migrate',actorId:'fixture',expectedRevision:a.body.blockRevision,row:{taskId:id,category:'explicit_pause'}});expect(m.body.blockedKind).toBe('unclassified');
 const bad=await call('/api/tasks/'+id+'/block-policy',{operation:'migrate',actorId:'fixture',expectedRevision:m.body.blockRevision,row:{taskId:'foreign'}});expect(bad.status).toBe(400);
 const done=await call('/api/tasks',{title:'D22 synthetic done',test:true,status:'done'});
 const resolved=await call('/api/tasks/'+done.body.id+'/block-policy',{operation:'migrate',actorId:'fixture',expectedRevision:done.body.blockRevision,row:{taskId:done.body.id,category:'recorded_done',recordedAuthorSession:'unknown'}});
 expect(resolved.body.status).toBe('done');expect(resolved.body.blockCohort.originalAuthorSession).toBe('unknown');expect(resolved.body.blockCohort.outcome).toBe('already_resolved');
});
