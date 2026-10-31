import {expect,test} from 'bun:test';
import {deliveryTask,deliveryPage} from '../delivery-metadata';
import {verificationBasis} from '../verification';
const at='2026-11-01T00:00:00.000Z';
function task(id='a'):any{return {id,parentTaskId:null,projectSlug:'fixture',test:true,tags:['test=true'],status:'done',completedAt:at,
 history:[{id:'claim1',type:'claimed',at},{id:'completion1',type:'completed',at}],result:'private prose',
 acceptanceCriteria:[{id:'A',status:'passed',evidence:'private evidence',criterion:'fixture'}]};}
const partition={projectSlug:'fixture',test:'1',requiredTag:null};
const page=(rows:any[],q='')=>deliveryPage(rows,new URLSearchParams(q),partition);
test('complete canonical lifecycle and verification metadata retain IDs without prose',()=>{
 const t=task();t.verification={status:'verified',at,evidence:'review evidence',reviewer:'fixture',basis:verificationBasis(t)};
 const r=deliveryTask(t);expect(r.omissions).toEqual([]);expect(r.history).toEqual(t.history);
 expect(r.acceptance.allPassedWithEvidence).toBe(true);expect(r.verification.basisCurrent).toBe(true);expect(r.verification.status).toBe('verified');
 expect(JSON.stringify(r)).not.toContain('private');expect(JSON.stringify(r)).not.toContain('review evidence');
 t.result='changed';expect(deliveryTask(t).verification.status).toBe('invalidated');
});
test('missing fields remain null with explicit omissions; default unregistered review is pending',()=>{
 const r=deliveryTask({id:'a',history:[{type:'claimed',at}],status:'ready'});
 expect(r.test).toBeNull();expect(r.resultPresent).toBeNull();expect(r.acceptance.count).toBeNull();expect(r.history![0].id).toBeNull();
 expect(r.omissions.some(o=>o.field==='history[0].id')).toBe(true);expect(r.verification).toMatchObject({status:'pending',registered:false,basisCurrent:null,evidencePresent:null});
 const legacy=task();legacy.history=[];legacy.completedAt=null;expect(deliveryTask(legacy).omissions.map(o=>o.field)).toEqual(['history.completed','completedAt']);
 const empty=task();empty.acceptanceCriteria=[];empty.result='';expect(deliveryTask(empty).acceptance.allPassedWithEvidence).toBe(false);expect(deliveryTask(empty).resultPresent).toBe(false);
});
test('snapshot detects same-ms canonical event append and relevant evidence changes, ignores progress prose/renewals',()=>{
 const t=task(),original=page([t]).body as any;t.history.push({id:'p',type:'progress',at,note:'heartbeat'});t.updatedAt=at;
 expect((page([t]).body as any).snapshot).toBe(original.snapshot);
 t.history.push({id:'completion2',type:'completed',at});expect((page([t]).body as any).snapshot).not.toBe(original.snapshot);
 expect(page([t],'snapshot='+original.snapshot).status).toBe(409);
 const r=deliveryTask(t);t.result='other nonempty result';expect(deliveryTask(t).contentRevision).toBe(r.contentRevision);
 // Presence-only result contract: nonempty prose edits affect review basis when a review is registered.
 t.verification={status:'verified',at,evidence:'review',reviewer:'test',basis:verificationBasis(t)};const s=page([t]).body as any;t.result='new';expect((page([t]).body as any).snapshot).not.toBe(s.snapshot);
});
test('all pages have exact membership, partition and digest; changing partition invalidates old token',()=>{
 const rows=Array.from({length:205},(_,i)=>task(String(i).padStart(3,'0'))),found:any[]=[];let cursor='0',token='';
 do{const r=page(rows,'limit=100&cursor='+cursor+(token?'&snapshot='+token:''));expect(r.status).toBe(200);const p=r.body as any;
 token ||=p.snapshot;expect(p.snapshot).toBe(token);expect(p.total).toBe(205);expect(p.partition).toEqual(partition);found.push(...p.items);cursor=p.next_cursor;}while(cursor!==null);
 expect(new Set(found.map(t=>t.id)).size).toBe(205);expect(deliveryPage(rows,new URLSearchParams('snapshot='+token),{...partition,test:'all'}).status).toBe(409);
});
test('bad cursors, duplicate IDs, over-bound source and oversized page fail explicitly without items',()=>{
 for(const q of ['limit=0','limit=101','cursor=1','cursor=-1','snapshot=bad'])expect(page([task()],q).status).toBe(400);
 expect(page([task(),task()]).status).toBe(422);expect(page(Array.from({length:2001},(_,i)=>task(String(i)))).status).toBe(413);
 const huge=task();huge.history[0].id='x'.repeat(8*1024*1024);const p=page([huge]);expect(p.status).toBe(413);expect((p.body as any).items).toBeUndefined();
 const later=page([task('0'),{...huge,id:'z'}],'limit=1');expect(later.status).toBe(413);expect((later.body as any).items).toBeUndefined();
});
test('complete empty set is explicit zero, deterministic reads do not mutate canonical source',()=>{
 const rows=[task()],before=structuredClone(rows);page(rows);expect(rows).toEqual(before);const p=page([]).body as any;
 expect(p.total).toBe(0);expect(p.items).toEqual([]);expect(p.next_cursor).toBeNull();expect(p.sourceOmissionCount).toBe(0);
});
