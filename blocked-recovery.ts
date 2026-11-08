/** Recovery observations in the original Task Board. Never an execution grant. */
import {createHash} from 'node:crypto';
import {syncBlock} from './block-policy';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

export function claimHeld(task:any, at:string) {
  // Unknown leases fail closed, regardless of the visible task status.
  return !!task.claim && (!Number.isFinite(Date.parse(task.claim.leaseUntil))
    || Date.parse(task.claim.leaseUntil)>Date.parse(at));
}

export function endClaim(task:any, at:string) {
  const before=structuredClone(task);
  // Release and timeout end responsibility; neither proves a blocker resolved.
  task.status=task.status==='blocked'||!!task.blockedReason ? 'blocked' : 'ready';
  task.claim=null;task.assignee=null;
  syncBlock(task,before,at);
}

export function recoveryHold(task:any) {
  return ['owner_decision','gate_conflict','explicit_pause','next_iteration'].includes(task.blockedKind)
    ||task.blockPolicy?.classificationHold?.active===true
    ||(task.tags||[]).some((t:string)=>t==='iter-next'||t==='expired-by-owner'||t.toUpperCase()==='PAUSED'||t.startsWith('archived-'));
}

/** An explicit, source-bound request to remediate a software block, never clear it. */
export function requestRecovery(task:any,input:any,at:string,all:any[]=[]):string|null {
  if(task.status!=='blocked'||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return 'active_block_required';
  if(recoveryHold(task)||!['unclassified','dependency'].includes(task.blockedKind))return 'recovery_gate_held';
  if(task.claim&&(!claimHeld(task,at)||task.claim.agentId!==input.actorId))return 'current_claim_owner_required';
  if(task.blockedKind==='dependency'){
    const ids=task.blockPolicy.dependsOn?.length?task.blockPolicy.dependsOn:all.filter(t=>t.parentTaskId===task.id).map(t=>t.id);
    if(!Array.isArray(ids)||!ids.length||ids.some((id:string)=>all.find(t=>t.id===id)?.status!=='done'))return 'dependencies_not_satisfied';
    if(all.some(t=>t.parentTaskId===task.id)&&(!Array.isArray(task.acceptanceCriteria)||task.acceptanceCriteria.some((c:any)=>c.status!=='passed'||!c.evidence?.trim())))return 'independent_acceptance_pending';
  }
  if(!Number.isFinite(Date.parse(task.blockPolicy.since)))return 'block_source_time_unknown';
  const spec=input.recovery;
  if(!spec||typeof spec.authorResourceId!=='string'||!Array.isArray(spec.evidenceResourceIds)
    ||!spec.evidenceResourceIds.length||spec.evidenceResourceIds.length>10
    ||new Set(spec.evidenceResourceIds).size!==spec.evidenceResourceIds.length
    ||typeof spec.condition!=='string'||!spec.condition.trim()||spec.condition.length>1000)return 'sourced_recovery_required';
  const author=task.resources.find((r:any)=>r.id===spec.authorResourceId);
  let note:any;try{note=JSON.parse(author?.note??'');}catch{return 'original_author_source_required';}
  if(note?.taskId!==task.id||typeof note.author?.sessionId!=='string'||!note.author.sessionId)return 'original_author_source_required';
  const resources=spec.evidenceResourceIds.map((id:string)=>task.resources.find((r:any)=>r.id===id));
  if(resources.some((r:any)=>!r||!Number.isFinite(Date.parse(r.addedAt))
    ||Date.parse(r.addedAt)>Date.parse(at)||Date.parse(r.addedAt)<=Date.parse(task.blockPolicy.since)))return 'new_recovery_evidence_required';
  const request={episode:task.blockPolicy.episode,authorSessionId:note.author.sessionId,
    authorResourceId:author.id,evidenceResourceIds:[...spec.evidenceResourceIds].sort(),condition:spec.condition.trim()};
  const basis=hash([request,author,resources]);
  const old=task.blockPolicy.recoveryRequest;
  if(old&&old.basis!==basis)return 'original_recovery_request_must_be_reconciled';
  if(!old)task.blockPolicy.recoveryRequest={...request,basis,requestedAt:at,requestedBy:input.actorId,
    state:'pending',executionAuthorized:false};
  return null;
}

export function recoveryReceipt(task:any,input:any,at:string):string|null {
  const request=task.blockPolicy?.recoveryRequest, r=input.receipt;
  if(!request||!r||r.basis!==request.basis||typeof r.operationKey!=='string'
    ||!/^[a-f0-9]{64}$/.test(r.operationKey)||!['accepted','unknown','rejected','observed'].includes(r.status))return 'original_recovery_receipt_required';
  if(request.receipt&&request.receipt.operationKey!==r.operationKey)return 'original_recovery_operation_changed';
  const c=task.claim,expected=r.expectedClaim;
  if(!expected||expected.sessionId!==request.authorSessionId||input.actorId!==expected.agentId)return 'original_recovery_claim_required';
  const keys=['agentId','sessionId','process','cwd'];
  if(c&&(!keys.every(k=>expected[k]===c[k])||!claimHeld(task,at)))return 'current_recovery_claim_changed';
  if(!c&&!task.history?.some((e:any)=>e.type==='claimed'&&e.actor===expected.agentId&&e.sessionId===expected.sessionId))return 'original_recovery_claim_history_required';
  if(r.status==='observed'&&(typeof r.observerRef!=='string'||r.observerRef!=='d19_follow_tracks:'+r.operationKey))return 'native_observer_reference_required';
  const nativeEvent=(e:any)=>e&&typeof e.turnId==='string'&&e.turnId.length>0&&e.turnId.length<=200
    &&typeof e.eventId==='string'&&e.eventId.length>0&&e.eventId.length<=200&&Number.isFinite(e.at)&&e.at>=0;
  if(r.firstAction&&!nativeEvent(r.firstAction)||r.terminal&&!nativeEvent(r.terminal))return 'bounded_native_event_required';
  const event=(e:any)=>e?{turnId:e.turnId,eventId:e.eventId,at:e.at}:null;
  // Metadata is an attributed source report. Board never turns it into a grant,
  // inferred live process, complete result, or independent verification.
  const receipt={operationKey:r.operationKey,status:r.status,expectedClaim:{...expected},
    observerRef:r.observerRef??null,firstAction:event(r.firstAction),terminal:event(r.terminal),
    noInFlightVerified:r.noInFlightVerified===true,sourceReported:true,
    taskBoardNativeVerified:false,executionAuthorized:false};
  if(request.receipt&&JSON.stringify(request.receipt)===JSON.stringify(receipt))return null;
  if(request.receipt?.terminal&&!receipt.terminal)return 'native_terminal_receipt_must_not_regress';
  if(request.receipt?.firstAction&&!receipt.firstAction&&!receipt.terminal)return 'native_action_receipt_must_not_regress';
  request.receipt=receipt;request.lastReceiptAt=at;
  request.state=r.terminal?'terminal_reported':r.firstAction?'first_action_reported':
    r.status==='accepted'?'sent_awaiting_first_action':r.status==='observed'?'claim_observed':r.status;
  return null;
}

export function reviewRecovery(task:any, all:any[], at:string) {
  if(task.status!=='blocked'||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return false;
  const p=task.blockPolicy;
  const explicit=Array.isArray(p.dependsOn)&&p.dependsOn.length>0;
  const ids=explicit?p.dependsOn:all.filter(t=>t.parentTaskId===task.id).map(t=>t.id);
  const dependencies=ids.map((id:string)=>{const t=all.find(t=>t.id===id);return {
    id,status:t?.status??'unknown',acceptanceCriteria:t?.acceptanceCriteria??null,result:t?.result??null};});
  // Administrative history, renewals and observations cannot manufacture new recovery evidence.
  const basis=hash([p.episode,task.blockedKind,task.blockedReason,p.classificationHold,
    dependencies,task.acceptanceCriteria,task.resources,task.tags,p.recoveryRequest?.basis??null,task.claim ?
      [task.claim.agentId,task.claim.sessionId,task.claim.process,task.claim.cwd,task.claim.claimedAt] : null]);
  if(p.recoveryReview?.basis===basis)return false;
  const hard=['owner_decision','gate_conflict','explicit_pause','next_iteration'].includes(task.blockedKind)
    ||(task.tags||[]).some((t:string)=>t==='iter-next'||t==='expired-by-owner'||t.toUpperCase()==='PAUSED'||t.startsWith('archived-'))
    ||p.classificationHold?.active===true;
  const depsSatisfied=dependencies.length>0&&dependencies.every((d:any)=>d.status==='done');
  const independent=all.some(t=>t.parentTaskId===task.id)
    &&(!Array.isArray(task.acceptanceCriteria)||task.acceptanceCriteria.some((c:any)=>c.status!=='passed'||!c.evidence?.trim()));
  // A historic claimant is a traceable contact, never certified as the original author.
  const contact=[...(task.history||[])].reverse().find((e:any)=>e.type==='claimed'&&e.sessionId);
  p.recoveryReview={basis,checkedAt:at,sourceRef:'task-board:'+task.id,
    state:claimHeld(task,at)?'claim_held':hard?'held':independent?'independent_acceptance_pending':p.recoveryRequest?.state==='pending'?'recovery_requested':
      task.blockedKind==='dependency'&&depsSatisfied?'awaiting_original_handler':'needs_recovery_evidence',
    nextResponsible:{role:task.blockedKind==='explicit_pause'||task.blockedKind==='next_iteration'?'owner':'original_author_or_adoption_window',
      originalAuthorSessionId:p.recoveryRequest?.authorSessionId??null,originalAuthorSourceResourceId:p.recoveryRequest?.authorResourceId??null,recordedContactSessionId:contact?.sessionId??null,
      contactSourceEventId:contact?.id??null,coordinator:'scheduler:d22-01'},
    recoveryCondition:hard?'Original gate must be explicitly satisfied; observation grants no authority':
      independent?'Parent acceptance remains independent of completed dependencies':
      depsSatisfied?'Original handler must recheck current dependency and claim under CAS':
      'New sourced recovery evidence and original responsibility must be verified before continuation',
    dependencies:dependencies.map(({id,status}:any)=>({id,status})),
    dispatchStatus:'not_sent',actualClaim:task.claim?structuredClone(task.claim):null,firstAction:null,terminal:null,
    observationOnly:true,
    executionAuthorized:false,acceptedMeansRunning:false};
  return true;
}
