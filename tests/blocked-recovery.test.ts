import {test,expect} from 'bun:test';
import {claimHeld,endClaim,reviewRecovery,requestRecovery,recoveryReceipt} from '../blocked-recovery';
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
test('explicit recovery request needs same-task author and new evidence; source observations cannot open hard gates',()=>{
 const t=task();t.id='same-task';t.resources=[{id:'author',note:JSON.stringify({taskId:t.id,author:{sessionId:'original'}})},
   {id:'new-proof',addedAt:'2026-11-08T03:01:00Z'}];
 const input={actorId:'coordinator',recovery:{authorResourceId:'author',evidenceResourceIds:['new-proof'],condition:'new actual evidence'}};
 const later='2026-11-08T03:02:00Z';
 expect(requestRecovery(t,input,later)).toBeNull();const saved=JSON.stringify(t);
 expect(requestRecovery(t,input,later)).toBeNull();expect(JSON.stringify(t)).toBe(saved);expect(t.status).toBe('blocked');
 expect(requestRecovery(t,{...input,recovery:{...input.recovery,condition:'changed'}},later)).toBe('original_recovery_request_must_be_reconciled');
 for(const kind of ['owner_decision','gate_conflict','explicit_pause','next_iteration']){
  const hold=structuredClone(t);hold.blockedKind=kind;expect(requestRecovery(hold,input,later)).toBe('recovery_gate_held');
 }
 const stale=structuredClone(t);stale.resources[1].addedAt='2026-11-08T02:59:00Z';expect(requestRecovery(stale,input,later)).toBe('new_recovery_evidence_required');
 const unknown=structuredClone(t);unknown.blockPolicy.since=null;expect(requestRecovery(unknown,input,later)).toBe('block_source_time_unknown');
});
test('recovery receipts distinguish accepted/claim from native source action/terminal; unknown never grants or regresses',()=>{
 const t=task();t.blockPolicy.recoveryRequest={basis:'b'.repeat(64),authorSessionId:'original'};
 const claim={agentId:'worker',sessionId:'original',process:'fixture',cwd:'/test',leaseUntil:'2026-11-08T03:10:00Z'};
 t.claim=claim;
 const receipt:any={basis:'b'.repeat(64),operationKey:'a'.repeat(64),expectedClaim:claim,status:'accepted'};
 expect(recoveryReceipt(t,{actorId:'worker',receipt},at)).toBeNull();expect(t.blockPolicy.recoveryRequest.state).toBe('sent_awaiting_first_action');
 expect(t.blockPolicy.recoveryRequest.receipt.executionAuthorized).toBe(false);
 receipt.status='observed';receipt.observerRef='d19_follow_tracks:'+receipt.operationKey;
 receipt.firstAction={turnId:'real-turn',eventId:'real-item',at:1};
 expect(recoveryReceipt(t,{actorId:'worker',receipt},at)).toBeNull();expect(t.blockPolicy.recoveryRequest.state).toBe('first_action_reported');
 receipt.terminal={turnId:'real-turn',eventId:'real-terminal',at:2};
 expect(recoveryReceipt(t,{actorId:'worker',receipt},at)).toBeNull();expect(t.status).toBe('blocked');
 expect(t.blockPolicy.recoveryRequest.state).toBe('terminal_reported');expect(t.blockPolicy.recoveryRequest.receipt.taskBoardNativeVerified).toBe(false);
 delete receipt.terminal;expect(recoveryReceipt(t,{actorId:'worker',receipt},at)).toBe('native_terminal_receipt_must_not_regress');
 expect(recoveryReceipt(t,{actorId:'other',receipt},at)).toBe('original_recovery_claim_required');
});
