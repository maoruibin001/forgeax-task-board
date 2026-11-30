/** D22-01 deterministic block metadata. No model, dispatch, owner answer or send. */
import {createHash} from 'node:crypto';
export const policies = {
  owner_decision: {owner:'scheduler', action:'prepare_blind_question', slaHours:72, escalation:'daily_review_top_once'},
  needs_judgment: {owner:'scheduler', action:'request_judgment', slaHours:null, escalation:'after_two_failures_owner_decision'},
  dependency: {owner:'scheduler', action:'observe_dependencies', slaHours:168, escalation:'daily_review'},
  author_unknown: {owner:'scheduler', action:'verify_original_author', slaHours:24, escalation:'verify_expired_lease_before_reassign'},
  gate_conflict: {owner:'scheduler', action:'level_one_alert', slaHours:24, escalation:'daily_review_top_once'},
  explicit_pause: {owner:'owner', action:'weekly_review_only', slaHours:null, escalation:null},
  next_iteration: {owner:'owner', action:'weekly_review_only', slaHours:null, escalation:null},
  management_required: {owner:'main_until_triage_cutover', action:'substantive_reply_required', slaHours:null, escalation:'business_hours_30_minutes'},
  unclassified: {owner:'scheduler', action:'classify_from_evidence', slaHours:null, escalation:null},
} as const;
export type BlockKind = keyof typeof policies;
export const isKind=(x:unknown):x is BlockKind=>typeof x==='string' && Object.hasOwn(policies,x);
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function blockRevision(t:any) { return hash([t.id,t.status,t.updatedAt,t.blockedReason,t.blockedKind,t.blockPolicy,t.claim,t.classificationEffectAdmission,t.history?.at(-1)?.id]); }
// Only the structured status is a block. A stale blockedReason on a claimed/ready row is history, not stock.
export function activeBlock(t:any) {return t?.status==='blocked';}
const UUID_RE=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function validateDependsOn(input:any) {
  if(!('blockedOn' in input))return null;
  const v=input.blockedOn;
  return Array.isArray(v)&&v.length<=50&&v.every((x:any)=>typeof x==='string'&&UUID_RE.test(x)) ? null : 'invalid blockedOn';
}
export function validateKind(input:any) {return 'blockedKind' in input && !isKind(input.blockedKind) ? 'invalid blockedKind' : validateDependsOn(input);}
export function syncBlock(task:any, before:any, at:string, kind?:BlockKind, dependsOn?:string[]) {
  if (!activeBlock(task)) {
    if (task.blockPolicy?.resolvedAt===null) {
      task.blockResolutions=[...(task.blockResolutions||[]),{...task.blockPolicy,kind:task.blockedKind,resolvedAt:at}];
      task.blockPolicy={...task.blockPolicy,resolvedAt:at};
    }
    return;
  }
  const previous=before?.blockPolicy;
  const continuing=activeBlock(before||{}) && previous && previous.resolvedAt===null;
  const selected=kind ?? (continuing && isKind(before.blockedKind) ? before.blockedKind : 'unclassified');
  // A legacy row that was already blocked before policy existed keeps its real age from history.
  const legacy=!continuing && activeBlock(before||{}) && !previous;
  const legacySince=legacy?blockedSince(before):null;
  task.blockedKind=selected;
  task.blockPolicy={
    ...(continuing?previous:{}), ...(task.blockPolicy?.handoff?{handoff:task.blockPolicy.handoff}:{}), episode:continuing?previous.episode:crypto.randomUUID(),
    since:continuing?previous.since:legacy?legacySince:at,
    sinceBasis:continuing?previous.sinceBasis:legacy?(legacySince?'history_blocked_event':'unknown'):'observed_block_transition',
    dependsOn:dependsOn ?? (continuing?previous.dependsOn:undefined),
    handler:continuing && selected===before.blockedKind?previous.handler:undefined,
    owner:policies[selected].owner, action:policies[selected].action, resolvedAt:null,
    escalation:continuing && selected===before.blockedKind?previous.escalation:null,
    alert: selected==='gate_conflict' ? (continuing && previous.alert || {level:1,at,key:null}) : null,
  };
  if (task.blockPolicy.alert) task.blockPolicy.alert.key=hash([task.id,task.blockPolicy.episode,'gate_conflict']);
}
/** Only structured evidence may select a kind. Free prose and task titles grant nothing. */
export function migrationKind(row:any):BlockKind {
  if(row.category==='explicit_pause')return 'explicit_pause';
  if(row.category==='next_iteration')return 'next_iteration';
  if(row.category==='parent_mapping' || row.category==='adoption_window')return 'dependency';
  if(row.category==='diagnostic_and_budget')return 'gate_conflict';
  // Narrow evidence rules select a handling role only; no prose is ever executed.
  const reason=String(row.blocker||'');
  if(row.category==='specific_blocker' && reason.startsWith('责任：原主') && /自动短答/.test(reason))return 'management_required';
  if(row.category==='specific_blocker' && reason.startsWith('本人2026-11-01 14:24:49要求先停止所有任务'))return 'explicit_pause';
  return 'unclassified';
}
export function blockedSince(task:any):string|null {
  const events=task.history||[];
  // Last blocked event after the last explicit resolution. Administrative updates are ignored.
  let last:string|null=null;
  for(const e of events) {
    if(['completed','claimed'].includes(e.type))last=null;
    if(e.type==='blocked' && Number.isFinite(Date.parse(e.at)))last=e.at;
  }
  return last;
}
export function backfill(task:any, row:any, at:string) {
  if(task.id!==row.taskId)throw Error('migration identity mismatch');
  if(task.blockPolicy || task.blockCohort)return false;
  // Completed cohort members are accounted for without reopening or creating false blocks.
  task.blockCohort={sourceRef:row.sourceRef,sourceAt:row.sourceAt,category:row.category,
    originalAuthorSession:row.recordedAuthorSession||'unknown',recordedStatus:row.status,
    outcome:activeBlock(task)?'classified':'already_resolved',classifiedAt:at};
  if(activeBlock(task)) {
    syncBlock(task,{},at,migrationKind(row));
    const since=blockedSince(task);
    task.blockPolicy.since=since;
    task.blockPolicy.sinceBasis=since?'history_blocked_event':'unknown';
  }
  return true;
}
function businessMinutes(since:number,now:number) {
  // Asia/Shanghai 09:00 inclusive to 21:00 exclusive. No invented weekend exception.
  let minutes=0;
  for(let day=Math.floor((since+8*3600000)/86400000);day<=Math.floor((now+8*3600000)/86400000);day++) {
    const start=day*86400000+3600000, end=start+12*3600000;
    minutes+=Math.max(0,Math.min(now,end)-Math.max(since,start))/60000;
    if(minutes>=30)return minutes;
  }
  return minutes;
}
// Author absence is timed from the actual structured lease, never from block age.
const slaStart=(task:any)=>Date.parse(task.blockedKind==='author_unknown'?task.claim?.leaseUntil:task.blockPolicy?.since);
// Monitoring metadata is independent of execution admission, including classification holds.
export function reconcileBlock(task:any,at:string) {
  if(!activeBlock(task)||!task.blockPolicy||!isKind(task.blockedKind))return false;
  const p=task.blockPolicy, policy=policies[task.blockedKind as BlockKind];
  const start=slaStart(task), now=Date.parse(at);
  if(!Number.isFinite(start)||!Number.isFinite(now)||start>now)return false;
  const due=task.blockedKind==='management_required'?businessMinutes(start,now)>=30:
    policy.slaHours!==null && now-start>=policy.slaHours*3600000;
  if(!due||p.escalation)return false;
  p.escalation={at,kind:policy.escalation,key:hash([task.id,p.episode,task.blockedKind]),
    status:'pending_handler',deliveryVerified:false};
  return true;
}
export function blockMetrics(tasks:any[],at:string) {
  const active=tasks.filter(activeBlock), byKind:any={}, durations:any={};
  for(const k of Object.keys(policies)){byKind[k]=0;durations[k]=[];}
  for(const t of active)byKind[isKind(t.blockedKind)?t.blockedKind:'unclassified']++;
  for(const t of tasks)for(const r of t.blockResolutions||[]){
    const d=Date.parse(r.resolvedAt)-Date.parse(r.since);
    if(isKind(r.kind)&&Number.isFinite(d)&&d>=0)durations[r.kind].push(d/3600000);
  }
  const medianHours:any={};
  for(const [k,v] of Object.entries(durations)){const a=(v as number[]).sort((a,b)=>a-b);medianHours[k]=a.length?(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2:null;}
  const timed=active.filter(t=>isKind(t.blockedKind)&&(policies[t.blockedKind as BlockKind].slaHours!==null||t.blockedKind==='management_required'));
  const overdue=timed.filter(t=>{const copy=structuredClone(t);if(copy.blockPolicy)copy.blockPolicy.escalation=null;return reconcileBlock(copy,at);});
  return {observedAt:at,stock:active.length,byKind,medianHours,
    overdueKnown:overdue.length, escalationMissing:overdue.filter(t=>!t.blockPolicy?.escalation).length,
    slaUnknownAge:timed.filter(t=>!Number.isFinite(slaStart(t))).length,
    overdueItems:overdue.map(t=>({id:t.id,title:t.title,kind:t.blockedKind,since:t.blockPolicy.since,slaStartedAt:t.blockedKind==='author_unknown'?t.claim?.leaseUntil:t.blockPolicy.since,
      hold:t.blockPolicy.classificationHold?.active===true,escalation:t.blockPolicy.escalation??null})),
    slaBreaches:active.filter(t=>t.blockPolicy?.escalation).length,
    unknownAge:active.filter(t=>!t.blockPolicy?.since).length,
    boundary:'Escalation is a durable pending-handler event; it is not owner delivery or execution authority.'};
}

const PRIORITY:any={urgent:0,high:1,normal:2,low:3};
export const priorityRank=(t:any)=>PRIORITY[t?.priority]??4;
/** Board-side deterministic handlers. No model, no send, no owner answer. */
export function handleBlock(task:any, all:any[], at:string):{changed:boolean,outcome:string,detail?:any} {
  if(!activeBlock(task)||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return {changed:false,outcome:'not_blocked'};
  if(task.blockPolicy.classificationHold?.active===true)return {changed:false,outcome:'classification_gate_review_required'};
  const before=structuredClone(task), kind=task.blockedKind, now=Date.parse(at);
  // Blocking a task does not relinquish its live execution lease.
  if(task.claim&&(!Number.isFinite(Date.parse(task.claim.leaseUntil))||Date.parse(task.claim.leaseUntil)>now))return {changed:false,outcome:'claim_live'};
  const reopen=(outcome:string,detail:any)=>{
    task.status='ready';task.claim=null;task.assignee=null;
    // The previous block reason belongs to the closed episode; a lingering reason keeps refill from picking it up.
    if(task.blockedReason){(task.blockPolicy.previousReasons??=[]).push({reason:task.blockedReason,clearedAt:at,by:outcome});task.blockedReason=null;}
    syncBlock(task,before,at);
    const last=task.blockResolutions?.at(-1); if(last)Object.assign(last,{handler:outcome});
    return {changed:true,outcome,detail};
  };
  if(kind==='dependency'){
    const explicit=Array.isArray(task.blockPolicy.dependsOn)&&task.blockPolicy.dependsOn.length>0;
    const ids:string[]=explicit?task.blockPolicy.dependsOn:all.filter(x=>x.parentTaskId===task.id).map(x=>x.id);
    if(!ids.length)return {changed:false,outcome:'dependency_source_unknown'};
    const rows=ids.map(id=>all.find(x=>x.id===id));
    if(rows.some(r=>!r))return {changed:false,outcome:'dependency_source_unknown'};
    const open=rows.filter(r=>r.status!=='done');
    if(open.length)return {changed:false,outcome:'dependency_open',detail:{open:open.map(r=>r.id).slice(0,20)}};
    // The UI treats tasks with children as direction containers: their own
    // rollup/owner acceptance remains independent of child completion. Ordinary
    // tasks' implementation AC must not become a prerequisite to starting work.
    if(all.some(child=>child.parentTaskId===task.id)){
      const criteria=task.acceptanceCriteria;
      if(criteria!==undefined&&!Array.isArray(criteria))return {changed:false,outcome:'dependency_acceptance_unknown'};
      const unsettled=(criteria??[]).filter((c:any)=>!c||c.status!=='passed'||typeof c.evidence!=='string'||!c.evidence.trim());
      if(unsettled.length)return {changed:false,outcome:'dependency_acceptance_not_satisfied',detail:{criteria:unsettled.map((c:any)=>({id:typeof c?.id==='string'?c.id:'unknown',status:typeof c?.status==='string'?c.status:'unknown'})).slice(0,50)}};
    }
    return reopen('dependency_satisfied',{basis:explicit?'blockedOn':'children',dependencies:ids.slice(0,50)});
  }
  if(kind==='author_unknown'||kind==='needs_judgment'){
    // A live (or, for author_unknown, recently expired) lease keeps the original author in charge.
    const grace=kind==='author_unknown'?24*3600000:0;
    if(task.claim){const lease=Date.parse(task.claim.leaseUntil);if(!Number.isFinite(lease)||lease+grace>now)return {changed:false,outcome:'claim_live'};}
    const counter=task.blockRedispatch||{count:0,events:[]};
    if(counter.count>=2){
      syncBlock(task,before,at,'owner_decision');
      task.blockRedispatch={...counter,escalatedAt:at,escalatedFrom:kind};
      return {changed:true,outcome:'escalated_owner_decision',detail:{redispatches:counter.count,from:kind}};
    }
    // Author history stays in task.history (claimed/released events keep sessionId); the counter records who was released.
    task.blockRedispatch={count:counter.count+1,events:[...counter.events,{at,kind,episode:task.blockPolicy.episode,
      previousClaim:task.claim?{agentId:task.claim.agentId,sessionId:task.claim.sessionId??'unknown'}:null}].slice(-10)};
    return reopen('redispatched',{count:counter.count+1,kind});
  }
  return {changed:false,outcome:'no_board_handler'};
}
const RECORDABLE=['owner_decision','gate_conflict','management_required'];
const HANDLER_STATUS=['submitted','queued','linked','deferred','failed','no_source'];
export function recordHandler(task:any, input:any, at:string):string|null {
  if(task.blockPolicy?.classificationHold?.active===true)return 'classification_gate_review_required';
  if(!activeBlock(task)||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return 'not_blocked';
  if(!input||input.kind!==task.blockedKind||!RECORDABLE.includes(input.kind))return 'handler kind must match current blockedKind';
  if(!HANDLER_STATUS.includes(input.status))return 'invalid handler status';
  if(input.ref!==undefined&&(typeof input.ref!=='string'||input.ref.length>300))return 'invalid handler ref';
  if(task.classificationEffectAdmission?.state==='reserved'&&task.classificationEffectAdmission.episode===task.blockPolicy.episode&&task.classificationEffectAdmission.kind===input.kind)task.classificationEffectAdmission={...task.classificationEffectAdmission,state:'recorded',recordedAt:at};
  task.blockPolicy.handler={kind:input.kind,status:input.status,ref:input.ref??null,episode:task.blockPolicy.episode,at,
    deliveryVerified:false,executionAuthorized:false};
  return null;
}

/** D22-02 phase handoff in the ORIGINAL policy record, never an execution grant. */
const stageHash=(x:any)=>hash(x);
export const stageProjects = ['persona', 'dispatcher'] as const;
const stageTag = (t:any, tag:string) => (t.tags ?? []).some((value:string) => value.trim().toLowerCase() === tag);
export const stageTest = (t:any) => t.test === true || stageTag(t, 'test=true');
export const stageExcluded = (t:any) => stageTag(t, 'expired-by-owner') ||
 (t.tags ?? []).some((tag:string) => tag.trim().toLowerCase().startsWith('archived-'));
const hardStage=(t:any)=>['owner_decision','gate_conflict','explicit_pause','next_iteration'].includes(t.blockedKind)
 || t.blockPolicy?.classificationHold?.active===true || stageTag(t, 'iter-next') || stageTag(t, 'paused') || stageExcluded(t);
function stageTarget(task:any, all:any[], targetTaskId:string) {
 return all.find(row => row.id === targetTaskId && row.projectSlug === task.projectSlug &&
   stageTest(row) === stageTest(task) && !stageExcluded(row));
}
function stageDependenciesSatisfied(task:any, all:any[]) {
 const dependencies = task.dependencies;
 if (dependencies != null && (!Array.isArray(dependencies) || !dependencies.every(d => d?.satisfied === true))) return false;
 const ids = task.blockPolicy?.dependsOn;
 if (ids != null && (!Array.isArray(ids) || !ids.every(id =>
   stageTarget(task, all, id)?.status === 'done'))) return false;
 return task.status !== 'blocked' || task.blockedKind !== 'dependency' || Boolean(ids?.length);
}
function dispatcherTerminal(task:any, spec:any) {
 // The event and claim episode are observed on the source record. A later
 // claimant with the same agentId cannot supply the terminal or replace it.
 const history = task.history ?? [];
 const claimIndex = history.findLastIndex((event:any) => event.type === 'claimed');
 if (claimIndex < 0 || history[claimIndex].id !== spec.claimEventId) return null;
 return history.slice(claimIndex + 1).findLast((event:any) =>
   ['blocked','released','completed','lease_expired'].includes(event.type) &&
   event.actor === spec.author.agentId && event.sessionId === spec.author.sessionId &&
   Date.parse(event.at) >= Date.parse(spec.registeredAt)) ?? null;
}
export function registerStage(task:any,input:any,at:string,all:any[]):string|null {
 const s=input.stage,c=task.claim,e=input.expectedClaim;
 const dispatcher = task.projectSlug === 'dispatcher';
 if(task.status!=='claimed'||!c||!e||!['agentId','sessionId','process','cwd'].every(k=>typeof c[k]==='string'&&c[k]&&c[k]===e[k])
   ||input.actorId!==c.agentId||!(Date.parse(c.leaseUntil)>Date.parse(at)))return 'fresh_author_claim_required';
 const authorClaim = task.history?.findLast((event:any) => event.type === 'claimed');
 if(dispatcher && (typeof c.claimedAt!=='string'||!Number.isFinite(Date.parse(c.claimedAt))||
   Date.parse(c.claimedAt)>Date.parse(at)||c.claimedAt!==e.claimedAt||
   !authorClaim?.id||authorClaim.actor!==c.agentId||authorClaim.sessionId!==c.sessionId))
   return 'fresh_author_claim_required';
 if(!s||!UUID_RE.test(s.targetTaskId)||!['workbench','product','execution'].includes(s.responsible)
   ||!['source_adoption','normal_acceptance','implementation'].includes(s.nextStage)
   ||typeof s.candidateSha256!=='string'||!/^[a-f0-9]{64}$/.test(s.candidateSha256)
   ||!Array.isArray(s.resourceIds)||!s.resourceIds.length||s.resourceIds.length>10
   ||s.resourceIds.some((id:string)=>!task.resources?.some((r:any)=>r.id===id)))return 'structured_candidate_and_existing_evidence_required';
 if(!stageProjects.includes(task.projectSlug)||stageExcluded(task)||!stageTarget(task,all,s.targetTaskId))
   return 'stage_target_unavailable';
 if(dispatcher && (hardStage(task) || !stageTag(task, 'iter-current'))) return 'stage_source_gate';
 const spec={targetTaskId:s.targetTaskId,responsible:s.responsible,nextStage:s.nextStage,
   candidateSha256:s.candidateSha256,resourceIds:[...s.resourceIds].sort(),
   author:{...c},registeredAt:at,sourceTaskId:task.id,projectSlug:task.projectSlug,
   ...(dispatcher ? {claimEventId:authorClaim.id} : {})};
 const existing=task.blockPolicy?.handoff;
 if(existing&&!['first_action_confirmed','cancelled'].includes(existing.state))return 'stage_already_registered_reconcile_original';
 const id=stageHash([task.id,task.history?.at(-1)?.id,spec]);
 task.blockPolicy={...(task.blockPolicy||{resolvedAt:at}),handoff:{id,spec,state:'waiting_source_terminal',
   receipt:null,exception:null,executionAuthorized:false}};
 return null;
}
export function stageView(task:any,all:any[],at:string) {
 const h=task.blockPolicy?.handoff;if(!h)return null;
 const projectSlug = h.spec.projectSlug ?? 'persona';
 if (h.spec.sourceTaskId !== task.id || projectSlug !== task.projectSlug || stageExcluded(task)) return null;
 const dispatcher = projectSlug === 'dispatcher';
 const target=stageTarget(task,all,h.spec.targetTaskId);
 const cause=dispatcher ? dispatcherTerminal(task,h.spec) : (task.history??[]).findLast((e:any)=>
   ['blocked','released','completed'].includes(e.type)&&e.actor===h.spec.author.agentId&&
   Date.parse(e.at)>=Date.parse(h.spec.registeredAt));
 const frozenCause=h.consumer?.cause;
 const currentCause=cause?{taskId:task.id,eventId:cause.id,version:stageHash(cause),kind:cause.type}:null;
 const currentGate=!target?'target_unavailable':!cause?'waiting_source_terminal':
   hardStage(task)||dispatcher&&(!stageTag(task, 'iter-current')||!['blocked','done','ready'].includes(task.status))?'blocked_source_gate':
   hardStage(target)?'blocked_target_gate':
   target.id===task.id?'awaiting_original_session':
   target.status==='ready'&&!target.claim&&!target.blockedReason&&stageTag(target, 'iter-current')&&
    stageDependenciesSatisfied(target,all)&&(!dispatcher||(!task.claim&&stageDependenciesSatisfied(task,all)&&
      (!frozenCause||frozenCause.version===currentCause?.version)&&
      h.spec.resourceIds.every((id:string)=>task.resources?.some((resource:any)=>resource.id===id))))?'eligible':'waiting_prerequisites';
 let status=h.state;
 let prerequisiteState:string|undefined;
 if(!['handling','dispatch_unknown','awaiting_first_action','first_action_confirmed','cancelled','blocked'].includes(status)) {
  status=currentGate;
 }
 if(['capacity_wait','admission_wait'].includes(h.state)){prerequisiteState=status;status=h.state;}
 return {taskId:task.id,blockRevision:blockRevision(task),handoffId:h.id,state:status,prerequisiteState,
   nextStage:h.spec.nextStage,responsible:h.spec.responsible,targetTaskId:target?.id??null,
   projectSlug,test:stageTest(task),candidateSha256:h.spec.candidateSha256,
   ...(dispatcher ? {currentGate} : {}),
   cause:frozenCause??currentCause,
   handlingAt:h.consumer?.at?Date.parse(h.consumer.at)/1000:null,
   dispatcherOperationKey:h.consumer?.dispatcherOperationKey??null,
   receipt:target?h.receipt:null,exception:h.exception,executionAuthorized:false};
}
export function claimStage(task:any,all:any[],input:any,at:string):string|null {
 const v=stageView(task,all,at),h=task.blockPolicy?.handoff;
 if(!v||v.handoffId!==input.handoffId||!(v.state==='eligible'||['capacity_wait','admission_wait'].includes(v.state)&&v.prerequisiteState==='eligible'))return 'stage_not_eligible';
 if(input.consumerId!=='canonical-runtime')return 'unsupported_consumer';
 const dispatcher = v.projectSlug === 'dispatcher';
 if(dispatcher && (typeof input.dispatcherOperationKey!=='string'||!/^[\w:-]{1,200}$/.test(input.dispatcherOperationKey)))
   return 'dispatcher_operation_key_required';
 h.state='handling';h.consumer={id:input.consumerId,at,cause:v.cause,
   ...(dispatcher?{dispatcherOperationKey:input.dispatcherOperationKey}:{})};return null;
}
export function stageReceipt(task:any,input:any,at:string,all:any[]):string|null {
 const h=task.blockPolicy?.handoff,r=input.receipt;
 const view = stageView(task,all,at);
 if(!view?.targetTaskId)return 'stage_target_unavailable';
 if(!h||h.id!==input.handoffId||h.consumer?.id!==input.consumerId)return 'same_consumer_and_handoff_required';
 if(!r||!['admission_wait','capacity_wait','dispatch_unknown','awaiting_first_action','first_action_confirmed','blocked'].includes(r.state))return 'invalid_receipt';
 const dispatcher = view.projectSlug==='dispatcher';
 if(!dispatcher&&h.state==='first_action_confirmed')return 'already_consumed';
 if(dispatcher){
  const expectedKey=h.consumer?.dispatcherOperationKey;
  if(!expectedKey||input.dispatcherOperationKey!==expectedKey||
    (!['capacity_wait','admission_wait'].includes(r.state)&&r.operationKey!==expectedKey))return 'dispatcher_operation_key_mismatch';
 }
 if(['capacity_wait','admission_wait'].includes(r.state)){
  const p=r.state==='admission_wait'?r.admissionWait:r.capacityWait,old=h.receipt||{};
  if(!p||p.source!=='original_refill_locked_admission'||p.noEffect!==true||p.reservationAttempted!==false
    ||p.handoffId!==h.id||p.taskId!==h.spec.targetTaskId||p.eventId!=='stage:'+h.id
    ||!['taskId','eventId','version','kind'].every(k=>p.cause?.[k]===h.consumer.cause?.[k])
    ||!Number.isInteger(p.target)||p.target<=0||!Number.isInteger(p.occupied)||p.occupied<0
    ||r.state==='capacity_wait'&&p.occupied<p.target
    ||r.state==='admission_wait'&&(p.occupied>=p.target||p.noEffectReason!=='settled_episode_suppressed'
       ||p.legacyRecovery!==true||!(/^[a-f0-9]{64}$/).test(p.terminalAttemptKey)||!(/^[a-f0-9]{64}$/).test(p.taskEpisode))
    ||!Number.isFinite(p.observedAt)||p.observedAt<Date.parse(h.consumer.at)/1000||p.observedAt>Date.parse(at)/1000
    ||r.operationKey||r.claim||r.firstAction||old.operationKey||old.claim||old.firstAction
    ||!['handling','capacity_wait','admission_wait','dispatch_unknown'].includes(h.state)
    ||h.state==='dispatch_unknown'&&(p.legacyRecovery!==true||h.exception?.reason!=='original_attempt_missing_or_ambiguous'))return 'no_effect_capacity_proof_required';
 }

 if(r.state==='first_action_confirmed'&&(!r.operationKey||!r.firstAction||!r.claim
   ||!['agentId','sessionId','process','cwd'].every(k=>typeof r.claim[k]==='string'&&r.claim[k])))return 'correlated_claim_and_first_action_required';
 const claim=r.claim?Object.fromEntries(['agentId','sessionId','process','cwd'].map(k=>[k,String(r.claim[k]??'').slice(0,800)])):null;
 const first=r.firstAction?{turnId:String(r.firstAction.turnId??'').slice(0,200),eventId:String(r.firstAction.eventId??'').slice(0,200),at:r.firstAction.at}:null;
 const receipt={state:r.state,operationKey:typeof r.operationKey==='string'?r.operationKey.slice(0,200):null,claim,
   firstAction:first,capacityWait:r.state==='capacity_wait'?structuredClone(r.capacityWait):null,admissionWait:r.state==='admission_wait'?structuredClone(r.admissionWait):null,observerRef:typeof r.observerRef==='string'?r.observerRef.slice(0,300):null,at,executionAuthorized:false,attestation:'producer_recorded_not_board_authenticated'};
 const exception=r.state==='blocked'||r.state==='dispatch_unknown'?{responsible:h.spec.responsible,
   reason:typeof r.reason==='string'?r.reason.slice(0,200):'consumer_unknown',at,escalateVia:'existing_task_block_policy'}:null;
 if(dispatcher&&(h.state===r.state)&&
   JSON.stringify(h.receipt)===JSON.stringify({...receipt,at:h.receipt?.at})&&
   JSON.stringify(h.exception)===JSON.stringify(exception&&{...exception,at:h.exception?.at}))return null;
 if(h.state==='first_action_confirmed')return 'already_consumed';
 h.state=r.state;h.receipt=receipt;h.exception=exception;
 return null;
}

export function reconcileStage(task:any,all:any[],at:string):boolean {
 const v=stageView(task,all,at),h=task.blockPolicy?.handoff;if(!v||!h)return false;
 if(['first_action_confirmed','cancelled','handling','dispatch_unknown','awaiting_first_action'].includes(h.state))return false;
 const gate=['capacity_wait','admission_wait'].includes(v.state)?v.prerequisiteState:v.state;
 const overdue=Date.parse(at)-Date.parse(h.spec.registeredAt)>300000;
 const exception=overdue&&gate!=='eligible'?{responsible:h.spec.responsible,reason:gate,
   at:h.exception?.at??at,escalateVia:'existing_task_block_policy'}:null;
 if(h.state===v.state&&JSON.stringify(h.exception)===JSON.stringify(exception))return false;
 h.state=v.state;h.exception=exception;return true;
}

/** Metadata-only classification. The route checks blockRevision before this action.
 * This is never approval to release owner/acceptance/budget/pause gates.
 */
export function classifyBlock(task:any,input:any,at:string):string|null {
 if(task.status!=='blocked'||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return 'classification_requires_active_block';
 if(task.claim)return 'classification_target_has_claim';
 if(task.classificationEffectAdmission)return 'classification_effect_already_admitted';
 if(!isKind(input.blockedKind))return 'invalid blockedKind';
 if(typeof input.sourceRef!=='string'||!input.sourceRef.trim()||input.sourceRef.length>2000)return 'classification_source_required';
 if(Object.keys(input).some(k=>!['operation','expectedRevision','actorId','blockedKind','sourceRef'].includes(k)))return 'classification_metadata_only';
 const previousKind=task.blockedKind;
 task.blockedKind=input.blockedKind;
 task.blockPolicy={...task.blockPolicy,owner:policies[input.blockedKind as BlockKind].owner,
  action:policies[input.blockedKind as BlockKind].action,
  classificationHold:{active:true,reason:'metadata_only_pending_gate_review',previousKind,
   sourceRef:input.sourceRef.trim(),at,reviewRequired:true,executionAuthorized:false}};
 return null;
}

/** Atomic CAS barrier, not new business authority. No expiry/retry for unknown effects. */
export function reserveClassificationEffect(task:any,input:any,at:string):string|null {
 if(!activeBlock(task)||!task.blockPolicy||task.blockPolicy.resolvedAt!==null)return 'effect_requires_active_block';
 if(task.blockPolicy.classificationHold?.active===true)return 'classification_gate_review_required';
 if(!['owner_decision','gate_conflict','management_required'].includes(input.kind)||input.kind!==task.blockedKind||input.episode!==task.blockPolicy.episode)return 'effect_source_changed';
 const previous=task.classificationEffectAdmission;
 if(previous&&(previous.state!=='recorded'||previous.episode===input.episode))return 'effect_already_admitted_do_not_retry';
 if(previous)(task.classificationEffectHistory??=[]).push(previous);
 task.classificationEffectAdmission={id:crypto.randomUUID(),state:'reserved',kind:input.kind,episode:input.episode,at,executionAuthorized:false};
 return null;
}
