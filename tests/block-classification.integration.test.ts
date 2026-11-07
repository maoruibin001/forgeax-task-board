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
test('classification CAS is metadata only and cannot unblock pending M2 even with all children done',async()=>{
 const t=(await call('/api/tasks',{title:'test CAS classification',test:true,projectSlug:'persona',status:'blocked',blockedReason:'M2 owner evidence pending',acceptanceCriteria:[{id:'M2',criterion:'real owner gate',status:'pending',evidence:''}]})).body;
 await call('/api/tasks',{title:'test done child',test:true,projectSlug:'persona',parentTaskId:t.id,status:'done'});
 const before=(await call('/api/tasks/'+t.id)).body;
 const payload={operation:'classify',expectedRevision:before.blockRevision,actorId:'test-cas',blockedKind:'dependency',sourceRef:'test:metadata-review'};
 const stale=await call('/api/tasks/'+t.id+'/block-policy',{...payload,expectedRevision:'stale'});expect(stale.status).toBe(409);expect((await call('/api/tasks/'+t.id)).body).toEqual(before);
 const result=await call('/api/tasks/'+t.id+'/block-policy',payload);expect(result.status).toBe(200);const after=result.body;
 expect(after.blockedKind).toBe('dependency');expect(after.status).toBe('blocked');expect(after.claim).toBeNull();expect(after.blockedReason).toBe(before.blockedReason);expect(after.acceptanceCriteria).toEqual(before.acceptanceCriteria);
 for(const key of ['episode','since','sinceBasis','resolvedAt'])expect(after.blockPolicy[key]).toEqual(before.blockPolicy[key]);
 expect(after.blockPolicy.classificationHold.active).toBe(true);
 const handled=await call('/api/tasks/'+t.id+'/block-policy',{operation:'handle',expectedRevision:after.blockRevision,actorId:'test-worker'});expect(handled.body.handlerOutcome).toBe('classification_gate_review_required');expect(handled.body.status).toBe('blocked');expect(handled.body.blockRevision).toBe(after.blockRevision);
 expect((await call('/api/tasks/'+t.id+'/block-policy',payload)).status).toBe(409);
});
test('classification refuses effect fields, missing evidence and live target claim without mutations',async()=>{
 const t=(await call('/api/tasks',{title:'test restricted classification',test:true,status:'blocked'})).body;
 const payload={operation:'classify',expectedRevision:t.blockRevision,actorId:'test-cas',blockedKind:'author_unknown',sourceRef:'test:proof'};
 expect((await call('/api/tasks/'+t.id+'/block-policy',{...payload,status:'ready'})).status).toBe(409);
 expect((await call('/api/tasks/'+t.id+'/block-policy',{...payload,sourceRef:''})).status).toBe(409);
 expect((await call('/api/tasks/'+t.id)).body).toEqual(t);
 await call('/api/tasks/'+t.id+'/claim',{agentId:'test-holder',sessionId:'test-holder-session',process:'fixture',cwd:root});
 const held=(await call('/api/tasks/'+t.id+'/progress',{agentId:'test-holder',progress:0,status:'blocked',note:'held block'})).body;
 const refused=await call('/api/tasks/'+t.id+'/block-policy',{...payload,expectedRevision:held.blockRevision});expect(refused.status).toBe(409);expect(refused.body.error).toBe('classification_target_has_claim');
 expect((await call('/api/tasks/'+t.id)).body).toEqual(held);
});

test('B1 CAS barrier has exactly one winner and survives real restart; no hold after effect admission',async()=>{
 for(const kind of ['owner_decision','gate_conflict','management_required']){
  const t=(await call('/api/tasks',{title:'test barrier '+kind,test:true,status:'blocked',blockedKind:kind})).body;
  const classify={operation:'classify',actorId:'test-classifier',blockedKind:'dependency',sourceRef:'test:barrier',expectedRevision:t.blockRevision};
  const reserve={operation:'reserve_classification_effect',actorId:'test-worker',kind,episode:t.blockPolicy.episode,expectedRevision:t.blockRevision};
  const replies=await Promise.all([call('/api/tasks/'+t.id+'/block-policy',classify),call('/api/tasks/'+t.id+'/block-policy',reserve)]);
  expect(replies.map(r=>r.status).sort()).toEqual([200,409]);
  const now=(await call('/api/tasks/'+t.id)).body;
  if(now.blockPolicy.classificationHold?.active){
   expect(now.classificationEffectAdmission).toBeUndefined();
   expect((await call('/api/tasks/'+t.id+'/block-policy',{...reserve,expectedRevision:now.blockRevision})).status).toBe(409);
  }else{
   expect(now.classificationEffectAdmission.state).toBe('reserved');
   expect((await call('/api/tasks/'+t.id+'/block-policy',{...classify,expectedRevision:now.blockRevision})).status).toBe(409);
  }
 }
 const t=(await call('/api/tasks',{title:'test admission crash',test:true,status:'blocked',blockedKind:'owner_decision'})).body;
 const payload={operation:'reserve_classification_effect',actorId:'test-worker',kind:t.blockedKind,episode:t.blockPolicy.episode,expectedRevision:t.blockRevision};
 const admitted=(await call('/api/tasks/'+t.id+'/block-policy',payload)).body;
 expect(admitted.classificationEffectAdmission.state).toBe('reserved');
 child.kill('SIGTERM');await child.exited;await launch();
 const restored=(await call('/api/tasks/'+t.id)).body;
 expect(restored.classificationEffectAdmission).toEqual(admitted.classificationEffectAdmission);
 expect((await call('/api/tasks/'+t.id+'/block-policy',{...payload,expectedRevision:restored.blockRevision})).status).toBe(409);
 expect((await call('/api/tasks/'+t.id+'/block-policy',{operation:'classify',actorId:'test-c',blockedKind:'dependency',sourceRef:'test:after-crash',expectedRevision:restored.blockRevision})).status).toBe(409);
 await call('/api/tasks/'+t.id+'/claim',{agentId:'test-holder',sessionId:'test-episode',process:'fixture',cwd:root});
 await call('/api/tasks/'+t.id+'/release',{agentId:'test-holder'});
 const rebound=(await call('/api/tasks/'+t.id,{status:'blocked',actorId:'test-holder'},'PATCH')).body;
 expect(rebound.blockPolicy.episode).not.toBe(t.blockPolicy.episode);
 expect(rebound.classificationEffectAdmission).toEqual(restored.classificationEffectAdmission);
 expect((await call('/api/tasks/'+t.id+'/block-policy',{operation:'classify',actorId:'test-c',blockedKind:'dependency',sourceRef:'test:new-episode',expectedRevision:rebound.blockRevision})).body.error).toBe('classification_effect_already_admitted');

});
