import {test,expect} from 'bun:test';
import {syncBlock,registerStage,stageView,claimStage,stageReceipt,blockRevision,reconcileStage} from '../block-policy';
const at='2026-11-04T08:00:00Z',end='2026-11-04T08:01:00Z';
function fixture(){
 const target:any={id:crypto.randomUUID(),status:'ready',projectSlug:'persona',test:true,tags:['iter-current'],claim:null,blockedReason:''};
 const source:any={id:crypto.randomUUID(),status:'claimed',projectSlug:'persona',test:true,tags:['iter-current'],
  claim:{agentId:'author',sessionId:'original-session',process:'codex:7',cwd:'/test',leaseUntil:'2026-11-04T09:00:00Z'},
  resources:[{id:'candidate-evidence'}],history:[{id:'claimed',type:'claimed',actor:'author',at,sessionId:'original-session'}]};
 const input:any={actorId:'author',expectedClaim:{...source.claim},stage:{targetTaskId:target.id,responsible:'workbench',nextStage:'source_adoption',candidateSha256:'a'.repeat(64),resourceIds:['candidate-evidence']}};
 return {source,target,input};
}
function registered(){const f=fixture();expect(registerStage(f.source,f.input,at,[f.source,f.target])).toBeNull();return f;}
function terminal(f:any){const before=structuredClone(f.source);f.source.status='blocked';f.source.claim=null;syncBlock(f.source,before,end,'unclassified');f.source.history.push({id:'terminal',actor:'author',type:'blocked',at:end});return f;}
test('author claim required; registration is passive and survives original blocked transition',()=>{
 const f=fixture();f.input.expectedClaim.sessionId='foreign';expect(registerStage(f.source,f.input,at,[f.source,f.target])).toBe('fresh_author_claim_required');
 const g=registered();expect(stageView(g.source,[g.source,g.target],at)?.state).toBe('waiting_source_terminal');terminal(g);
 const v=stageView(g.source,[g.source,g.target],end)!;expect(v.state).toBe('eligible');expect(v.cause?.eventId).toBe('terminal');expect(g.source.status).toBe('blocked');expect(g.target.status).toBe('ready');
});
test('paused owner budget next iteration gates remain blocked; no blanket reopen',()=>{
 for(const kind of ['gate_conflict','owner_decision','explicit_pause','next_iteration']){
  const f=terminal(registered());f.source.blockedKind=kind;expect(stageView(f.source,[f.source,f.target],end)?.state).toBe('blocked_source_gate');expect(f.source.status).toBe('blocked');
 }
 const g=terminal(registered());g.target.tags=['iter-next'];expect(stageView(g.source,[g.source,g.target],end)?.state).toBe('blocked_target_gate');
});
test('two consumers compete for single policy claim; no repeated invocation after restart',()=>{
 const f=terminal(registered());const v=stageView(f.source,[f.source,f.target],end)!;
 const input={consumerId:'canonical-runtime',handoffId:v.handoffId};expect(claimStage(f.source,[f.source,f.target],input,end)).toBeNull();
 expect(claimStage(f.source,[f.source,f.target],input,end)).toBe('stage_not_eligible');
 const restarted=JSON.parse(JSON.stringify(f.source));expect(stageView(restarted,[restarted,f.target],end)?.state).toBe('handling');
 expect(claimStage(restarted,[restarted,f.target],input,end)).toBe('stage_not_eligible');
});
test('unknown delivery stays occupied; named exception; notify accepted cannot count first action',()=>{
 const f=terminal(registered());const h=f.source.blockPolicy.handoff;claimStage(f.source,[f.source,f.target],{consumerId:'canonical-runtime',handoffId:h.id},end);
 const i:any={consumerId:'canonical-runtime',handoffId:h.id,receipt:{state:'first_action_confirmed'}};
 expect(stageReceipt(f.source,i,end,[f.source,f.target])).toBe('correlated_claim_and_first_action_required');
 i.receipt={state:'dispatch_unknown',reason:'unknown_not_safe_to_retry'};expect(stageReceipt(f.source,i,end,[f.source,f.target])).toBeNull();
 expect(h.exception.responsible).toBe('workbench');expect(h.state).toBe('dispatch_unknown');
 expect(claimStage(f.source,[f.source,f.target],i,end)).toBe('stage_not_eligible');
});
test('same task requires original session instead of duplicate author',()=>{
 const f=registered();f.source.blockPolicy.handoff.spec.targetTaskId=f.source.id;terminal(f);
 expect(stageView(f.source,[f.source,f.target],end)?.state).toBe('awaiting_original_session');
});

test('unavailable original consumer becomes persistent named exception, never turns ready',()=>{
 const f=registered();f.source.blockPolicy.handoff.spec.targetTaskId=f.source.id;terminal(f);
 expect(reconcileStage(f.source,[f.source,f.target],'2026-11-04T08:06:00Z')).toBe(true);
 expect(f.source.blockPolicy.handoff.exception.responsible).toBe('workbench');expect(f.source.status).toBe('blocked');
 const after=JSON.parse(JSON.stringify(f.source));expect(after.blockPolicy.handoff.exception.reason).toBe('awaiting_original_session');
 expect(reconcileStage(after,[after,f.target],'2026-11-04T08:07:00Z')).toBe(false);
});
