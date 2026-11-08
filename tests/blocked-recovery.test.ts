import {test,expect} from 'bun:test';
import {claimHeld,endClaim,reviewRecovery} from '../blocked-recovery';
import {handleBlock,syncBlock} from '../block-policy';
const at='2026-11-08T03:00:00Z';
function task(kind='unclassified') {
 const t:any={id:'test',test:true,status:'blocked',blockedReason:'original unmet condition',tags:[],resources:[],acceptanceCriteria:[],history:[]};
 syncBlock(t,{},at,kind as any);return t;
}
test('release retains block and episode; ordinary work returns ready; stale reason cannot create an invisible ready ticket',()=>{
 const t=task(),ep=t.blockPolicy.episode;t.claim={agentId:'a'};endClaim(t,at);
 expect(t.status).toBe('blocked');expect(t.claim).toBeNull();expect(t.blockPolicy.episode).toBe(ep);
 expect(t.blockedReason).toBe('original unmet condition');
 const ready:any={status:'claimed',blockedReason:'',claim:{agentId:'a'}};endClaim(ready,at);expect(ready.status).toBe('ready');
 const stale:any={status:'claimed',blockedReason:'still unresolved',claim:{agentId:'a'}};endClaim(stale,at);expect(stale.status).toBe('blocked');
});
test('live or unknown lease cannot be stolen or removed by deterministic dependency handler',()=>{
 for(const until of ['2026-11-08T03:10:00Z','unknown']) {
  const t=task('dependency');t.blockPolicy.dependsOn=['dep'];t.claim={agentId:'a',sessionId:'s',leaseUntil:until};
  const before=structuredClone(t);expect(claimHeld(t,at)).toBe(true);
  expect(handleBlock(t,[t,{id:'dep',status:'done'}],at).outcome).toBe('claim_live');expect(t).toEqual(before);
 }
 const t=task();t.claim={leaseUntil:'2026-11-08T02:00:00Z'};expect(claimHeld(t,at)).toBe(false);
 endClaim(t,at);expect(t.status).toBe('blocked');expect(t.claim).toBeNull();
});
test('recovery review is durable metadata only; unchanged source and administrative heartbeat do not retrigger',()=>{
 const t=task('dependency');t.blockPolicy.dependsOn=['dep'];t.history=[{id:'contact',type:'claimed',sessionId:'previous-contact'}];
 const dep={id:'dep',status:'blocked'};
 expect(reviewRecovery(t,[t,dep],at)).toBe(true);const first=structuredClone(t.blockPolicy.recoveryReview);
 expect(first.state).toBe('needs_recovery_evidence');expect(first.nextResponsible.originalAuthorSessionId).toBeNull();
 t.updatedAt='2026-11-08T03:01:00Z';t.history.push({type:'renewed',id:'renew'});
 expect(reviewRecovery(t,[t,dep],'2026-11-08T03:02:00Z')).toBe(false);expect(t.blockPolicy.recoveryReview).toEqual(first);
 dep.status='done';expect(reviewRecovery(t,[t,dep],at)).toBe(true);
 expect(t.blockPolicy.recoveryReview.state).toBe('awaiting_original_handler');expect(t.status).toBe('blocked');
 expect(t.blockPolicy.recoveryReview.dispatchStatus).toBe('not_sent');expect(t.blockPolicy.recoveryReview.actualClaim).toBeNull();
 expect(t.blockPolicy.recoveryReview.firstAction).toBeNull();expect(t.blockPolicy.recoveryReview.executionAuthorized).toBe(false);
});
test('hard budget/owner/device gates and pauses stay held; parent independent acceptance stays pending',()=>{
 for(const kind of ['owner_decision','gate_conflict','explicit_pause','next_iteration']) {
  const t=task(kind);t.blockPolicy.dependsOn=['dep'];reviewRecovery(t,[t,{id:'dep',status:'done'}],at);
  expect(t.status).toBe('blocked');expect(t.blockPolicy.recoveryReview.state).toBe('held');
 }
 const t=task('dependency');t.acceptanceCriteria=[{id:'M2',status:'pending',evidence:''}];
 reviewRecovery(t,[t,{id:'dep',parentTaskId:t.id,status:'done'}],at);
 expect(t.blockPolicy.recoveryReview.state).toBe('independent_acceptance_pending');
});
test('new reason/source is rechecked but cannot auto-clear a gate; new pause is observed',()=>{
 const t=task();reviewRecovery(t,[t],at);t.blockedReason='new sourced blocker';expect(reviewRecovery(t,[t],at)).toBe(true);
 t.tags=['iter-next'];expect(reviewRecovery(t,[t],at)).toBe(true);expect(t.blockPolicy.recoveryReview.state).toBe('held');
});
