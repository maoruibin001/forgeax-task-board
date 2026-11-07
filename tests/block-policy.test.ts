import {test,expect} from 'bun:test';
import {policies,syncBlock,backfill,reconcileBlock,blockMetrics,blockRevision} from '../block-policy';
const at='2026-11-02T01:00:00Z';
const task=(status='blocked'):any=>({id:'fixture',status,blockedReason:'fixture',history:[],updatedAt:at});
test('all kinds have deterministic roles; prose does not classify or authorize',()=>{
 for(const k of Object.keys(policies)){const t=task();syncBlock(t,{},at,k as any);expect(t.blockedKind).toBe(k);expect(t.blockPolicy.owner).toBe(policies[k as keyof typeof policies].owner);}
 const t=task();syncBlock(t,{},at);expect(t.blockedKind).toBe('unclassified');
});
test('administrative sync preserves episode age; resolution and reblock get distinct episodes and retain durations',()=>{
 const t=task();syncBlock(t,{},at,'dependency');const first=structuredClone(t);
 t.updatedAt='2026-11-02T02:00:00Z';syncBlock(t,first,t.updatedAt);expect(t.blockPolicy.since).toBe(at);expect(t.blockPolicy.episode).toBe(first.blockPolicy.episode);
 t.status='done';syncBlock(t,first,'2026-11-02T03:00:00Z');expect(blockMetrics([t],at).medianHours.dependency).toBe(2);
 const before=structuredClone(t);t.status='blocked';syncBlock(t,before,'2026-11-02T04:00:00Z','gate_conflict');expect(t.blockPolicy.episode).not.toBe(first.blockPolicy.episode);
});
test('SLA thresholds, once per episode, no claimed execution or delivery',()=>{
 for(const [kind,p] of Object.entries(policies))if(p.slaHours!==null){
  const t=task();syncBlock(t,{},at,kind as any);if(kind==='author_unknown')t.claim={leaseUntil:at};
  expect(reconcileBlock(t,new Date(Date.parse(at)+p.slaHours*3600000-1).toISOString())).toBe(false);
  expect(reconcileBlock(t,new Date(Date.parse(at)+p.slaHours*3600000).toISOString())).toBe(true);
  expect(reconcileBlock(t,'2026-12-02T01:00:00Z')).toBe(false);expect(t.blockPolicy.escalation.deliveryVerified).toBe(false);
 }
});
test('owner pause and next iteration do not escalate; management counts only 09-21 Shanghai',()=>{
 for(const k of ['explicit_pause','next_iteration']){const t=task();syncBlock(t,{},at,k as any);expect(reconcileBlock(t,'2026-12-02T01:00:00Z')).toBe(false);}
 const t=task();syncBlock(t,{},'2026-11-01T13:00:00Z','management_required');
 expect(reconcileBlock(t,'2026-11-02T01:29:59Z')).toBe(false);expect(reconcileBlock(t,'2026-11-02T01:30:00Z')).toBe(true);
});
test('gate alert has stable identity independent of SLA escalation',()=>{
 const t=task();syncBlock(t,{},at,'gate_conflict');expect(t.blockPolicy.alert.level).toBe(1);
 const before=structuredClone(t);syncBlock(t,before,'2026-11-02T02:00:00Z');expect(t.blockPolicy.alert.key).toBe(before.blockPolicy.alert.key);
});
test('migration accounts for done member without reopening, preserves unknown age and author, and is idempotent',()=>{
 const t=task();const row={taskId:t.id,category:'specific_blocker',recordedAuthorSession:'unknown'};
 expect(backfill(t,row,at)).toBe(true);expect(t.blockedKind).toBe('unclassified');expect(t.blockPolicy.since).toBeNull();expect(t.blockCohort.originalAuthorSession).toBe('unknown');expect(backfill(t,row,at)).toBe(false);
 const done=task('done');backfill(done,row,at);expect(done.status).toBe('done');expect(done.blockPolicy).toBeUndefined();expect(done.blockCohort.outcome).toBe('already_resolved');
 expect(()=>backfill(task(),{taskId:'foreign'},at)).toThrow();
});
test('unknown age never becomes overdue or zero median; revision changes with real source',()=>{
 const t=task();backfill(t,{taskId:t.id},at);expect(reconcileBlock(t,'2026-12-02T01:00:00Z')).toBe(false);const m=blockMetrics([t],at);expect(m.unknownAge).toBe(1);expect(m.medianHours.unclassified).toBeNull();
 const rev=blockRevision(t);t.blockedReason='changed';expect(blockRevision(t)).not.toBe(rev);
});
import {handleBlock,recordHandler,activeBlock} from '../block-policy';
const blocked=(kind:any,extra:any={}):any=>{const t={...task(),id:crypto.randomUUID(),...extra};syncBlock(t,{},at,kind);return t;};
test('stale blockedReason on a non-blocked row is not stock; legacy block keeps its history age',()=>{
 expect(activeBlock({status:'claimed',blockedReason:'old'})).toBe(false);
 const legacy:any={id:'l',status:'blocked',blockedReason:'x',history:[{type:'blocked',at:'2026-10-01T00:00:00Z'}]};
 const t=structuredClone(legacy);syncBlock(t,legacy,at,'dependency');expect(t.blockPolicy.since).toBe('2026-10-01T00:00:00Z');expect(t.blockPolicy.sinceBasis).toBe('history_blocked_event');
 const u:any={id:'u',status:'blocked',blockedReason:'x',history:[]};const v=structuredClone(u);syncBlock(v,u,at);expect(v.blockPolicy.since).toBeNull();expect(v.blockPolicy.sinceBasis).toBe('unknown');
});
test('dependency: ready only when every structured dependency is done; unknown source never unblocks',()=>{
 const dep={id:crypto.randomUUID(),status:'claimed'};
 const t=blocked('dependency');t.blockPolicy.dependsOn=[dep.id];
 expect(handleBlock(t,[t,dep],at).outcome).toBe('dependency_open');expect(t.status).toBe('blocked');
 expect(handleBlock(t,[t],at).outcome).toBe('dependency_source_unknown');
 dep.status='cancelled';expect(handleBlock(t,[t,dep],at).changed).toBe(false);
 dep.status='done';const r=handleBlock(t,[t,dep],at);expect(r.outcome).toBe('dependency_satisfied');expect(t.status).toBe('ready');expect(t.blockPolicy.resolvedAt).toBe(at);expect(t.blockResolutions.at(-1).handler).toBe('dependency_satisfied');
 const parent=blocked('dependency');expect(handleBlock(parent,[parent],at).outcome).toBe('dependency_source_unknown');
 const child={id:crypto.randomUUID(),status:'done',parentTaskId:parent.id};expect(handleBlock(parent,[parent,child],at).outcome).toBe('dependency_satisfied');
});
test('author_unknown/needs_judgment: re-dispatch at most twice, then escalate to owner_decision; live lease untouched',()=>{
 for(const kind of ['author_unknown','needs_judgment']){
  const t=blocked(kind,{blockedReason:'old reason',claim:{agentId:'a',sessionId:'s',leaseUntil:'2026-11-02T00:30:00Z'}});
  expect(handleBlock(t,[t],at).outcome).toBe(kind==='author_unknown'?'claim_live':'redispatched');
  if(kind==='author_unknown'){t.claim.leaseUntil='2026-10-31T00:00:00Z';expect(handleBlock(t,[t],at).outcome).toBe('redispatched');}
  expect(t.status).toBe('ready');expect(t.claim).toBeNull();expect(t.blockedReason??null).toBeNull();expect(t.blockPolicy.previousReasons.at(-1).reason).toBe('old reason');expect(t.blockRedispatch.count).toBe(1);expect(t.blockRedispatch.events[0].previousClaim.sessionId).toBe('s');
  let b=structuredClone(t);t.status='blocked';syncBlock(t,b,at,kind as any);expect(handleBlock(t,[t],at).outcome).toBe('redispatched');expect(t.blockRedispatch.count).toBe(2);
  b=structuredClone(t);t.status='blocked';syncBlock(t,b,at,kind as any);
  const r=handleBlock(t,[t],at);expect(r.outcome).toBe('escalated_owner_decision');expect(t.status).toBe('blocked');expect(t.blockedKind).toBe('owner_decision');expect(t.blockRedispatch.escalatedFrom).toBe(kind);
 }
});
test('owner-only kinds and recorded handlers are never changed by board handlers',()=>{
 for(const k of ['explicit_pause','next_iteration','owner_decision','gate_conflict','management_required','unclassified']){const t=blocked(k);expect(handleBlock(t,[t],at).changed).toBe(false);expect(t.status).toBe('blocked');}
 const t=blocked('gate_conflict');expect(recordHandler(t,{kind:'owner_decision',status:'queued'},at)).not.toBeNull();
 expect(recordHandler(t,{kind:'gate_conflict',status:'queued',ref:'communications:x'},at)).toBeNull();expect(t.blockPolicy.handler.episode).toBe(t.blockPolicy.episode);expect(t.blockPolicy.handler.executionAuthorized).toBe(false);
 const b=structuredClone(t);syncBlock(t,b,'2026-11-02T02:00:00Z');expect(t.blockPolicy.handler.ref).toBe('communications:x');
 const c=structuredClone(t);t.status='done';syncBlock(t,c,at);const d=structuredClone(t);t.status='blocked';syncBlock(t,d,at,'gate_conflict');expect(t.blockPolicy.handler).toBeUndefined();
});
