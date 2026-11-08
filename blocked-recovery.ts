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

export function reviewRecovery(task:any, all:any[], at:string) {
  if(task.status!=='blocked'||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return false;
  const p=task.blockPolicy;
  const explicit=Array.isArray(p.dependsOn)&&p.dependsOn.length>0;
  const ids=explicit?p.dependsOn:all.filter(t=>t.parentTaskId===task.id).map(t=>t.id);
  const dependencies=ids.map((id:string)=>{const t=all.find(t=>t.id===id);return {
    id,status:t?.status??'unknown',acceptanceCriteria:t?.acceptanceCriteria??null,result:t?.result??null};});
  // Administrative history, renewals and observations cannot manufacture new recovery evidence.
  const basis=hash([p.episode,task.blockedKind,task.blockedReason,p.classificationHold,
    dependencies,task.acceptanceCriteria,task.resources,task.tags,task.claim ?
      [task.claim.agentId,task.claim.sessionId,task.claim.process,task.claim.cwd,task.claim.claimedAt] : null]);
  if(p.recoveryReview?.basis===basis)return false;
  const hard=['owner_decision','gate_conflict','explicit_pause','next_iteration'].includes(task.blockedKind)
    ||(task.tags||[]).some((t:string)=>t==='iter-next'||t==='expired-by-owner'||t.startsWith('archived-'))
    ||p.classificationHold?.active===true;
  const depsSatisfied=dependencies.length>0&&dependencies.every((d:any)=>d.status==='done');
  const independent=all.some(t=>t.parentTaskId===task.id)
    &&(!Array.isArray(task.acceptanceCriteria)||task.acceptanceCriteria.some((c:any)=>c.status!=='passed'||!c.evidence?.trim()));
  // A historic claimant is a traceable contact, never certified as the original author.
  const contact=[...(task.history||[])].reverse().find((e:any)=>e.type==='claimed'&&e.sessionId);
  p.recoveryReview={basis,checkedAt:at,sourceRef:'task-board:'+task.id,
    state:claimHeld(task,at)?'claim_held':hard?'held':independent?'independent_acceptance_pending':
      task.blockedKind==='dependency'&&depsSatisfied?'awaiting_original_handler':'needs_recovery_evidence',
    nextResponsible:{role:task.blockedKind==='explicit_pause'||task.blockedKind==='next_iteration'?'owner':'original_author_or_adoption_window',
      originalAuthorSessionId:null,recordedContactSessionId:contact?.sessionId??null,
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
