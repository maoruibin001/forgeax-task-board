import {test,expect} from 'bun:test';
import {syncBlock,reconcileBlock,blockMetrics,handleBlock,reserveClassificationEffect} from '../block-policy';
const start='2026-11-01T00:00:00Z',at='2026-11-07T12:00:00Z';
function held(kind:any,since:any=start){const t:any={id:crypto.randomUUID(),title:'held',status:'blocked',history:[],acceptanceCriteria:[{id:'M2',status:'pending'}],classificationEffectAdmission:{state:'unknown'}};syncBlock(t,{},start,kind);t.blockPolicy.since=since;t.blockPolicy.classificationHold={active:true,reason:'metadata_only_pending_gate_review'};return t;}
test('held SLA monitoring registers once without changing hold, unknown admission, acceptance or handler gates',()=>{
 for(const kind of ['gate_conflict','owner_decision','management_required']){
  const t=held(kind),before=structuredClone(t);
  expect(reconcileBlock(t,at)).toBe(true);expect(t.blockPolicy.escalation.deliveryVerified).toBe(false);
  const escalation=t.blockPolicy.escalation;delete t.blockPolicy.escalation;
  const original=structuredClone(before);delete original.blockPolicy.escalation;expect(t).toEqual(original);
  t.blockPolicy.escalation=escalation;expect(reconcileBlock(t,at)).toBe(false);
  expect(handleBlock(t,[t],at).outcome).toBe('classification_gate_review_required');
  expect(reserveClassificationEffect(t,{effectKind:kind},at)).toBeTruthy();
 }
});
test('unknown/future ages, non-timed owner pauses, and non-blocked tasks do not invent escalation',()=>{
 for(const t of [held('author_unknown',null),held('author_unknown','invalid'),held('author_unknown','2027-01-01'),held('explicit_pause'),held('next_iteration')])expect(reconcileBlock(t,at)).toBe(false);
 const t=held('author_unknown');t.status='claimed';expect(reconcileBlock(t,at)).toBe(false);
});
test('metrics expose actual overdue denominator, missing registrations and unknown SLA ages independently',()=>{
 const a=held('owner_decision'),b=held('gate_conflict'),u=held('dependency',null),paused=held('explicit_pause');
 reconcileBlock(a,at);const m=blockMetrics([a,b,u,paused],at);
 expect(m.overdueKnown).toBe(2);expect(m.slaBreaches).toBe(1);expect(m.escalationMissing).toBe(1);expect(m.slaUnknownAge).toBe(1);
 expect(m.overdueItems).toHaveLength(2);expect(m.overdueItems.every(t=>t.hold)).toBe(true);expect(b.blockPolicy.escalation).toBeNull();
});

test('sealed A3 omissions respect lease evidence; originals remain untouched',async()=>{
 const rows=[{"id": "2e1a9a1b-a9e3-4323-b9ae-9ed8ce75ee8c", "kind": "author_unknown", "since": "2026-11-02T10:28:20.000Z"}, {"id": "ac0bf998-eb1e-4684-ba03-0a714c802d22", "kind": "management_required", "since": "2026-11-05T08:08:13.988Z"}, {"id": "45fc2fdc-b867-438b-88e7-3bda95ea76f8", "kind": "dependency", "since": "2026-10-27T12:46:28.917Z"}, {"id": "5d60bfbe-cfce-4df7-83f5-301fc13fc933", "kind": "dependency", "since": "2026-10-27T12:44:08.485Z"}, {"id": "1f348e8c-798e-42ec-b47e-b439a55ac646", "kind": "dependency", "since": "2026-10-25T16:51:43.137Z"}, {"id": "7e53850a-e52d-4bd0-84ab-9edc72e088b5", "kind": "dependency", "since": "2026-10-25T02:26:13.894Z"}, {"id": "387ee514-b736-4028-9792-97e549381566", "kind": "gate_conflict", "since": "2026-11-04T02:59:17.868Z"}, {"id": "af6375ea-17f4-4c16-a06d-da8e4baa0ec1", "kind": "management_required", "since": "2026-11-02T11:08:28.239Z"}, {"id": "7b04fac5-39e5-421c-b298-bc6e04fd82eb", "kind": "management_required", "since": "2026-11-02T10:54:11.734Z"}];expect(rows).toHaveLength(9);
 for(const row of rows){const t=held(row.kind,row.since);t.id=row.id;expect(reconcileBlock(t,'2026-11-07T12:09:32.517Z')).toBe(row.kind!=='author_unknown');expect(t.status).toBe('blocked');expect(t.blockPolicy.classificationHold.active).toBe(true);}
});

test('author_unknown needs actual lease expired 24h; since never substitutes missing evidence',()=>{
 const t=held('author_unknown');expect(reconcileBlock(t,at)).toBe(false);expect(blockMetrics([t],at).slaUnknownAge).toBe(1);
 t.claim={agentId:'original',leaseUntil:'2026-11-06T12:00:00Z'};const before=structuredClone(t);
 expect(reconcileBlock(t,'2026-11-07T11:59:59Z')).toBe(false);expect(reconcileBlock(t,at)).toBe(true);
 expect(t.claim).toEqual(before.claim);expect(t.blockPolicy.classificationHold).toEqual(before.blockPolicy.classificationHold);
 expect(t.classificationEffectAdmission).toEqual(before.classificationEffectAdmission);
});
