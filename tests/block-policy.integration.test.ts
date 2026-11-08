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
test('normal CAS recovery request and receipt stay source-reported and do not change task acceptance',async()=>{
 const a=await call('/api/tasks',{title:'c982 synthetic requested recovery',test:true,status:'blocked',blockedReason:'software failure',projectSlug:'persona'}),id=a.body.id;
 await Bun.sleep(5); // New evidence must actually be later than the blocked episode.
 const author=await call('/api/tasks/'+id+'/resources',{actorId:'original',kind:'acceptance_artifact',title:'original identity',url:'test://original',note:JSON.stringify({taskId:id,author:{sessionId:'original-session'}})});
 const authorId=author.body.resources.at(-1).id;
 const proof=await call('/api/tasks/'+id+'/resources',{actorId:'original',kind:'acceptance_artifact',title:'new source',url:'test://new-source'});
 const body={operation:'request_recovery',actorId:'coordinator',expectedRevision:proof.body.blockRevision,
   recovery:{authorResourceId:authorId,evidenceResourceIds:[proof.body.resources.at(-1).id],condition:'new software source verified'}};
 const requested=await call('/api/tasks/'+id+'/block-policy',body);expect(requested.status).toBe(200);expect(requested.body.status).toBe('blocked');
 const r=requested.body.blockPolicy.recoveryRequest;expect(r.state).toBe('pending');expect(r.authorSessionId).toBe('original-session');
 const page=await call('/api/tasks?view=workbench&projectSlug=persona&limit=100');expect(page.body.items.find((t:any)=>t.id===id).recoveryRequest.basis).toBe(r.basis);
 const repeat=await call('/api/tasks/'+id+'/block-policy',{...body,expectedRevision:requested.body.blockRevision});expect(repeat.body.history).toEqual(requested.body.history);
 const identity={agentId:'original',sessionId:'original-session',process:'fixture',cwd:root};
 const claim=await call('/api/tasks/'+id+'/claim',identity);expect(claim.status).toBe(200);
 const receipt={basis:r.basis,operationKey:'c'.repeat(64),status:'accepted',expectedClaim:identity};
 const accepted=await call('/api/tasks/'+id+'/block-policy',{operation:'recovery_receipt',actorId:'original',expectedRevision:claim.body.blockRevision,receipt});
 expect(accepted.body.blockPolicy.recoveryRequest.state).toBe('sent_awaiting_first_action');expect(accepted.body.status).toBe('claimed');expect(accepted.body.progress).toBe(0);
 const observed=await call('/api/tasks/'+id+'/block-policy',{operation:'recovery_receipt',actorId:'original',expectedRevision:accepted.body.blockRevision,
  receipt:{...receipt,status:'observed',observerRef:'d19_follow_tracks:'+receipt.operationKey,firstAction:{turnId:'native-fixture',eventId:'fixture-item',at:1}}});
 expect(observed.body.blockPolicy.recoveryRequest.state).toBe('first_action_reported');expect(observed.body.blockPolicy.recoveryRequest.receipt.taskBoardNativeVerified).toBe(false);
 expect(observed.body.status).toBe('claimed');expect(observed.body.acceptanceCriteria).toEqual(a.body.acceptanceCriteria);
});
test('blocked recovery: no lease theft, atomic release, CAS review and original same-task reclaim',async()=>{
 const a=await call('/api/tasks',{title:'c982 synthetic recovery',test:true,status:'blocked',blockedReason:'software condition still unresolved',projectSlug:'persona'});
 const id=a.body.id,identity={agentId:'original-fixture',sessionId:'original-session',process:'fixture-process',cwd:root};
 const owned=await call('/api/tasks/'+id+'/claim',identity);expect(owned.status).toBe(200);
 const blocked=await call('/api/tasks/'+id+'/progress',{agentId:identity.agentId,status:'blocked',progress:10,note:'software condition still unresolved'});
 const stolen=await call('/api/tasks/'+id+'/claim',{...identity,agentId:'other',sessionId:'other'});expect(stolen.status).toBe(409);
 expect((await call('/api/tasks/'+id)).body.claim).toEqual(blocked.body.claim);
 const released=await call('/api/tasks/'+id+'/release',{agentId:identity.agentId,note:'preserve actual blocker'});
 expect(released.body.status).toBe('blocked');expect(released.body.claim).toBeNull();expect(released.body.blockedReason).toBe('software condition still unresolved');
 const before=released.body.blockRevision;
 const reviewed=await call('/api/tasks/'+id+'/block-policy',{operation:'review_recovery',actorId:'scheduler:d22-01',expectedRevision:before});
 expect(reviewed.body.blockPolicy.recoveryReview.state).toBe('needs_recovery_evidence');
 expect(reviewed.body.blockPolicy.recoveryReview.nextResponsible.recordedContactSessionId).toBe(identity.sessionId);
 expect((await call('/api/tasks/'+id+'/block-policy',{operation:'review_recovery',actorId:'scheduler:d22-01',expectedRevision:before})).status).toBe(409);
 const repeat=await call('/api/tasks/'+id+'/block-policy',{operation:'review_recovery',actorId:'scheduler:d22-01',expectedRevision:reviewed.body.blockRevision});
 expect(repeat.body.history).toEqual(reviewed.body.history);
 const reclaimed=await call('/api/tasks/'+id+'/claim',identity);expect(reclaimed.status).toBe(200);
 expect(reclaimed.body.claim.sessionId).toBe(identity.sessionId);expect(reclaimed.body.progress).toBe(10);
 const action=await call('/api/tasks/'+id+'/progress',{agentId:identity.agentId,progress:15,note:'first substantive fixture action, not a real native turn'});
 expect(action.body.history.at(-1).type).toBe('progress');expect(action.body.history.at(-1).note).toContain('fixture');
});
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
test('handle and record_handler operations are revision guarded and audited; blockedOn validated',async()=>{
 const dep=await call('/api/tasks',{title:'D22 synthetic dep',test:true});
 expect((await call('/api/tasks',{title:'bad',test:true,status:'blocked',blockedOn:['nope']})).status).toBe(400);
 const a=await call('/api/tasks',{title:'D22 synthetic waits',test:true,status:'blocked',blockedKind:'dependency',blockedOn:[dep.body.id]});
 expect(a.body.blockPolicy.dependsOn).toEqual([dep.body.id]);
 const open=await call('/api/tasks/'+a.body.id+'/block-policy',{operation:'handle',actorId:'scheduler:d22-01',expectedRevision:a.body.blockRevision});expect(open.body.handlerOutcome).toBe('dependency_open');expect(open.body.status).toBe('blocked');
 await call('/api/tasks/'+dep.body.id,{status:'done'},'PATCH');
 const stale=await call('/api/tasks/'+a.body.id+'/block-policy',{operation:'handle',actorId:'scheduler:d22-01',expectedRevision:'old'});expect(stale.status).toBe(409);
 const ok=await call('/api/tasks/'+a.body.id+'/block-policy',{operation:'handle',actorId:'scheduler:d22-01',expectedRevision:open.body.blockRevision});
 expect(ok.body.handlerOutcome).toBe('dependency_satisfied');expect(ok.body.status).toBe('ready');expect(ok.body.history.at(-1).blockHandler.outcome).toBe('dependency_satisfied');expect(ok.body.history.at(-1).blockBefore.status).toBe('blocked');
 const g=await call('/api/tasks',{title:'D22 synthetic gate',test:true,status:'blocked',blockedKind:'gate_conflict'});
 const rec=await call('/api/tasks/'+g.body.id+'/block-policy',{operation:'record_handler',actorId:'scheduler:d22-01',expectedRevision:g.body.blockRevision,handler:{kind:'gate_conflict',status:'queued',ref:'communications:k'}});
 expect(rec.body.blockPolicy.handler.status).toBe('queued');
 const wrong=await call('/api/tasks/'+g.body.id+'/block-policy',{operation:'record_handler',actorId:'x',expectedRevision:rec.body.blockRevision,handler:{kind:'owner_decision',status:'queued'}});expect(wrong.status).toBe(409);
 const c=await call('/api/tasks/'+g.body.id+'/claim',{agentId:'d22-fixture',sessionId:'fixture',process:'fixture',cwd:root});expect(c.body.blockPolicy.resolvedAt).not.toBeNull();
});
