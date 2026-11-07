import {test,expect} from 'bun:test';
import {handleBlock,syncBlock} from '../block-policy';
const at='2026-11-07T11:20:00Z';
function fixture(criteria:any){const parent:any={id:'fixture-parent',test:true,status:'blocked',blockedReason:'M2 independent gate awaits real acceptance',claim:null,history:[{type:'blocked',at}],acceptanceCriteria:criteria,verification:{status:'pending'}};syncBlock(parent,{},at,'dependency');const children=Array.from({length:9},(_,i)=>({id:'fixture-child-'+i,parentTaskId:parent.id,test:true,status:'done'}));return {parent,children};}
test('R1 nine done children/M1 passed cannot release pending M2; repeated ticks are read-only',()=>{
 const {parent,children}=fixture([{id:'M1',status:'passed',evidence:'fixture children verified'},{id:'M2',status:'pending',evidence:''}]);const before=structuredClone(parent);
 for(let i=0;i<2;i++){const r=handleBlock(parent,[parent,...children],at);expect(r.changed).toBe(false);expect(r.outcome).toBe('dependency_acceptance_not_satisfied');expect(r.detail.criteria).toEqual([{id:'M2',status:'pending'}]);expect(parent).toEqual(before);}
});
test('failed, malformed or unsupported parent acceptance remains blocked even with explicit dependencies',()=>{
 for(const criteria of [[{id:'owner',status:'failed',evidence:'fixture failure'}],[{id:'x',status:'passed',evidence:''}],[null],{M2:'unknown'}]){
  const {parent,children}=fixture(criteria);parent.blockPolicy.dependsOn=children.map(c=>c.id);const before=structuredClone(parent);expect(handleBlock(parent,[parent,...children],at).changed).toBe(false);expect(parent).toEqual(before);
 }
});
test('pure dependency can reopen, evidenced parent criteria stay intact and nothing auto-completes',()=>{
 for(const criteria of [[],[{id:'gate',status:'passed',evidence:'fixture gate evidence'}]]){
  const {parent,children}=fixture(criteria);const old=structuredClone(parent);const r=handleBlock(parent,[parent,...children],at);expect(r.outcome).toBe('dependency_satisfied');expect(parent.status).toBe('ready');expect(parent.acceptanceCriteria).toEqual(criteria);expect(parent.verification).toEqual(old.verification);expect(parent.blockPolicy.previousReasons.at(-1).reason).toBe(old.blockedReason);expect(parent.blockResolutions).toHaveLength(1);
 }
});

test('ordinary non-container can start after dependencies complete while implementation AC is pending',()=>{
 const task:any={id:'ordinary-implementation',test:true,status:'blocked',blockedReason:'dependency only',history:[],acceptanceCriteria:[{id:'F1',criterion:'implementation to be done after start',status:'pending',evidence:''}]};
 syncBlock(task,{},at,'dependency');task.blockPolicy.dependsOn=['upstream'];const ac=structuredClone(task.acceptanceCriteria);
 const r=handleBlock(task,[task,{id:'upstream',test:true,status:'done'}],at);
 expect(r.outcome).toBe('dependency_satisfied');expect(task.status).toBe('ready');expect(task.acceptanceCriteria).toEqual(ac);expect(task.completedAt).toBeUndefined();
});
