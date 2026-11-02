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
  const t=task();syncBlock(t,{},at,kind as any);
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
