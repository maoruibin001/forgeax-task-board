import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir,'..'), dataDir = await mkdtemp(join(tmpdir(),'test-projection-'));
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

test('complete compact pages preserve all authorized IDs and omit large history/body',async()=>{
  const found:any[]=[];let cursor='0',snapshot='';
  do {
    const r=await read('/api/tasks?view=workbench&limit=100&cursor='+cursor+(snapshot?'&snapshot='+snapshot:''));
    expect(r.status).toBe(200);const p=r.data;
    if(snapshot)expect(p.snapshot).toBe(snapshot);else snapshot=p.snapshot;
    expect(p.total).toBe(204);expect(p.sourceUpdatedAt).toBe('2026-01-01T00:00:00Z');
    expect(JSON.stringify(p).length).toBeLessThan(200_000);
    for(const row of p.items){expect(row.description).toBeUndefined();expect(row.history).toBeUndefined();}
    found.push(...p.items);cursor=p.next_cursor;
  }while(cursor!==null);
  expect(found.map(x=>x.id)).toEqual(rows.slice(0,204).map(x=>x.id));
  expect(found[0].title).toBe('😀'.repeat(160));
  expect(found[0].acceptanceCriteria).toEqual([{status:'passed',evidence:'actual fixture evidence'}]);
});
test('legacy list stays an array with full bodies and unchanged details',async()=>{
  const legacy=await read('/api/tasks?limit=1&cursor=1');expect(legacy.status).toBe(200);
  expect(Array.isArray(legacy.data)).toBe(true);expect(legacy.data.length).toBe(204);
  expect(legacy.data[0].description).toBe(rows[0].description);
  const detail=await read('/api/tasks/'+rows[0].id);expect(detail.data.history).toEqual(rows[0].history);
});
test('projection honors required scope, person and status filters before paging',async()=>{
  const p=await read('/api/tasks?view=workbench&tag=hidden&person=target&status=ready');
  expect(p.status).toBe(200);expect(p.data.total).toBe(1);expect(p.data.items[0].id).toBe(rows[3].id);
});
test('invalid cursor/limit or cursor without snapshot is rejected',async()=>{
  for(const q of ['limit=0','limit=101','cursor=-1','cursor=1','cursor=NaN','cursor=9007199254740992','snapshot=x'])
    expect((await read('/api/tasks?view=workbench&'+q)).status).toBe(400);
});
test('empty filtered source is explicit complete zero, reads do not mutate tasks',async()=>{
  const before=(await read('/api/tasks/'+rows[0].id)).data;
  const p=await read('/api/tasks?view=workbench&person=missing');
  expect(p.data.items).toEqual([]);expect(p.data.total).toBe(0);expect(p.data.next_cursor).toBeNull();expect(p.data.sourceUpdatedAt).toBeNull();
  expect((await read('/api/tasks/'+rows[0].id)).data).toEqual(before);
});
const adapterSource = process.env.TASK_BOARD_WORKBENCH_DIR;
test.skipIf(!adapterSource)('Python workbench adapter consumes complete real candidate HTTP pages with a >8MiB legacy dump',async()=>{
  const text=await(await fetch(base+'/api/tasks')).text();expect(Buffer.byteLength(text)).toBeGreaterThan(8*1024*1024);
  const script=`import sys,json,tempfile,pathlib
sys.path.insert(0,sys.argv[1]);import task_center
with tempfile.TemporaryDirectory(prefix='test-wb-cross-runtime-') as tmp:
 p=pathlib.Path(tmp);(p/'task-center-binding.json').write_text(json.dumps({'version':1,'url':sys.argv[2]}))
 r=task_center.observe(p,include_test=True,limit=20)
 assert r['available'] and not r['stale'],r
 assert r['total']==204 and r['counts']['testExcluded']==204,r
 assert len(r['items'])==20 and r['next_cursor']=='20',r
 assert task_center.MAX_SOURCE_BYTES==8*1024*1024
 print(json.dumps({'test':True,'available':r['available'],'total':r['total'],'sourceUpdatedAt':r['sourceUpdatedAt'],'perResponseGuard':task_center.MAX_SOURCE_BYTES}))
`;
  const python=Bun.spawn([process.env.TASK_BOARD_PYTHON || 'python3','-c',script,adapterSource!,base],{stdout:'pipe',stderr:'pipe'});
  const [out,error,code]=await Promise.all([new Response(python.stdout).text(),new Response(python.stderr).text(),python.exited]);
  if(code!==0)throw Error(error);expect(JSON.parse(out).total).toBe(204);
});
test('source mutation between pages returns 409 rather than mixed snapshot',async()=>{
  const first=(await read('/api/tasks?view=workbench&limit=100')).data;
  const change=await fetch(base+'/api/tasks/'+rows[0].id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({title:'TEST changed'})});
  expect(change.status).toBe(200);
  const next=await read('/api/tasks?view=workbench&limit=100&cursor=100&snapshot='+first.snapshot);
  expect(next.status).toBe(409);expect(next.data.error).toBe('source_snapshot_changed');
});
