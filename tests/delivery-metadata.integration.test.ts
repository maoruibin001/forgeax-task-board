import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir,'..'), dataDir = await mkdtemp(join(tmpdir(),'test-delivery-'));
const probe = Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('test')});
const port=probe.port!; probe.stop(true);
const base=`http://127.0.0.1:${port}`;
let child:ReturnType<typeof Bun.spawn>;
const rows=Array.from({length:205},(_,n)=>({id:`${n.toString(16).padStart(8,'0')}-1111-4111-8111-111111111111`,
  title:'😀'.repeat(170), description:'large synthetic history '.repeat(3000), test:true,
  status:n%2?'ready':'blocked', priority:'normal', createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',
  tags:n===204?['hidden']:['allowed','test=true'], people:n===3?['target']:[],
  acceptanceCriteria:[{id:'A1',criterion:'synthetic',status:'passed',evidence:'actual fixture evidence'}],
  history:[{type:'created',at:'2026-01-01T00:00:00Z',note:'fixture'}]}));
async function read(path:string) {const r=await fetch(base+path);return {status:r.status,data:await r.json() as any};}
beforeAll(async()=>{
  await writeFile(join(dataDir,'tasks.json'),JSON.stringify(rows));
  child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,
    env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dataDir,
      TASK_BOARD_REQUIRED_TAG:'allowed',TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:''},stdout:'ignore',stderr:'pipe'});
  for(let n=0;n<50;n++){try{if((await fetch(base+'/api/summary')).ok)return;}catch{}await Bun.sleep(20);}
  throw Error('isolated taskboard did not start');
});
afterAll(async()=>{child?.kill('SIGTERM');await child?.exited;await rm(dataDir,{recursive:true,force:true});});

test('advertised delivery pages preserve scope/partition and complete lifecycle omissions without full dump',async()=>{
  const guide=(await read('/api/agent-guide')).data;expect(guide.taskQueries.deliveryMetadata.schemaVersion).toBe(1);
  let cursor='0',snapshot='';const found:any[]=[];
  do {const r=await read('/api/tasks?view=delivery-metadata&test=1&tag=hidden&limit=100&cursor='+cursor+(snapshot?'&snapshot='+snapshot:''));
    expect(r.status).toBe(200);const p=r.data;snapshot ||=p.snapshot;expect(p.snapshot).toBe(snapshot);expect(p.total).toBe(204);
    expect(p.partition.requiredTag).toBe('allowed');expect(p.test).toBe('1');expect(p.sourceOmissionCount).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThan(8*1024*1024);found.push(...p.items);cursor=p.next_cursor;
  }while(cursor!==null);
  expect(new Set(found.map(x=>x.id)).size).toBe(204);expect(found[0].history).toEqual([]);expect(found[0].completedAt).toBeNull();
  expect(found[0].omissions.some((o:any)=>o.field==='completedAt')).toBe(true);expect(found[0].verification.status).toBe('pending');
});
test('test partition/person filters and changes fail closed, original workbench contract stays intact',async()=>{
  const p=(await read('/api/tasks?view=delivery-metadata&test=0')).data;expect(p.total).toBe(0);expect(p.next_cursor).toBeNull();
  expect((await read('/api/tasks?view=delivery-metadata&test=no')).status).toBe(400);
  const one=(await read('/api/tasks?view=delivery-metadata&person=target')).data;expect(one.total).toBe(1);
  const old=(await read('/api/tasks?view=delivery-metadata&limit=100')).data;
  const patch=await fetch(base+'/api/tasks/'+rows[0].id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({result:'fixture result'})});expect(patch.status).toBe(200);
  const next=await read('/api/tasks?view=delivery-metadata&limit=100&cursor=100&snapshot='+old.snapshot);expect(next.status).toBe(409);
  const wb=(await read('/api/tasks?view=workbench&limit=1')).data;expect(wb.view).toBe('workbench');expect(wb.items[0].history).toBeUndefined();
});
