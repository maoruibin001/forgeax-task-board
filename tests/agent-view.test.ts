import {test,expect} from 'bun:test';
import {agentView} from '../agent-view';
import {taskMetrics,sourceStageMetrics,partialProgress} from '../public/board-selectors.js';
const at='2026-11-05T02:00:00Z';
const rows=Array.from({length:6},(_,i)=>({id:String(i),title:'task '+i,status:i===0?'inbox':i===1?'claimed':i===2?'done':'ready',priority:'high',tags:['P1','allowed'],people:['Alice'],projectSlug:'persona',test:i===5,parentTaskId:i?'0':null,updatedAt:at,progress:i*20,resources:[],claim:i===1?{agentId:'a',leaseUntil:'2026-11-05T02:30:00Z'}:null}));
const run=(q='')=>agentView(rows,new URLSearchParams(q),at,null);
test('same actual UI population and metric functions, default tests excluded; bounded fields',()=>{
 const r:any=run();expect(r.status).toBe(200);expect(r.body.total).toBe(5);expect(r.body.summary.metrics).toEqual(taskMetrics(rows.slice(0,5),Date.parse(at)));expect(r.body.summary.sourceStages).toEqual(sourceStageMetrics(rows.slice(0,5)));expect(r.body.summary.partialProgress).toEqual(partialProgress(rows.slice(0,5),rows.slice(0,5)));expect(r.body.items[0].description).toBeUndefined();
});
test('combined exact filters, verification/lease semantics and global vs selected',()=>{
 const r:any=run('tag=ALLOWED&person=alice&priority=p0p1&metric=claimed&fields=id,claim');expect(r.body.items.map((x:any)=>x.id)).toEqual(['1']);expect(r.body.summary.global.total).toBe(5);expect(r.body.summary.metrics.claimed).toBe(1);
 expect((run('person=missing') as any).body.total).toBe(0);
});
test('pages require fixed source and query, never mixed snapshots, order of query immaterial',()=>{
 const r:any=run('limit=2&fields=id');const p:any=run('fields=id&limit=2&cursor=2&snapshot='+r.body.snapshot);expect(p.status).toBe(200);expect(p.body.items.map((x:any)=>x.id)).toEqual(['2','3']);
 rows[4].title='changed';expect(run('fields=id&limit=2&cursor=2&snapshot='+r.body.snapshot).status).toBe(409);
 expect(run('cursor=2').status).toBe(400);
});
test('malformed/unbounded query rejected, required instance scope never overridden',()=>{
 for(const q of ['limit=101','cursor=-1','fields=secret','includeTests=x','metric=nonsense','person=a&person=b','timeZone=invalid','unknown=true'])expect(run(q).status).toBe(400);
 expect((agentView(rows,new URLSearchParams('tag=other'),at,'allowed') as any).body.total).toBe(0);
 expect((run('includeTests=1') as any).body.total).toBe(6);
});
test('explicit timezone date boundary and unknown projection',()=>{
 const data=[{...rows[0],deadline:'2026-11-04T23:00:00Z'}];
 const q=new URLSearchParams('date=today&timeZone=Asia/Shanghai&fields=id,blockedKind');const r:any=agentView(data,q,at,null);expect(r.body.total).toBe(1);expect(r.body.items[0].blockedKind).toBeNull();
 expect((agentView(data,new URLSearchParams('date=today&timeZone=UTC'),at,null) as any).body.total).toBe(0);
});

test('large projections fail explicitly and do not publish partial items',()=>{
 const r:any=agentView([{...rows[0],description:'x'.repeat(1048577)}],new URLSearchParams('fields=id,description'),at,null);expect(r.status).toBe(413);expect(r.body.items).toBeUndefined();
});
