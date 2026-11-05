import {afterAll,beforeAll,test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=join(import.meta.dir,'..'),dir=await mkdtemp(join(tmpdir(),'d22-test-'));
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('fixture')});const port=probe.port!;probe.stop(true);
const base=`http://127.0.0.1:${port}`;let child:any;
async function call(path:string,body?:any,method='POST'){const r=await fetch(base+path,{method:body?method:'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json() as any};}
async function launch(){child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:dir,TASK_BOARD_REQUIRED_TAG:'',TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:''},stdout:'ignore',stderr:'pipe'});for(let n=0;n<80;n++){try{if((await fetch(base+'/api/summary')).ok)return;}catch{}await Bun.sleep(25);}throw Error('fixture startup failed');}
beforeAll(launch);
afterAll(async()=>{child?.kill('SIGTERM');await child?.exited;await rm(dir,{recursive:true,force:true});});

test('normal agent view advertises bounded capability and uses explicit test partition without mutating source',async()=>{
 const t=(await call('/api/tasks',{title:'API fixture',test:true,projectSlug:'persona',tags:['api-fixture'],people:['Alice'],actorId:'api-test'})).body;
 const before=(await call('/api/tasks/'+t.id)).body;expect(before.history.find((e:any)=>e.type==='created').actor).toBe('api-test');
 const guide=(await call('/api/agent-guide')).body;expect(guide.taskQueries.agentView.schemaVersion).toBe(1);
 const page=await call('/api/agent-view?includeTests=1&tag=api-fixture&person=alice&fields=id,title&limit=1');expect(page.status).toBe(200);expect(page.body.total).toBe(1);expect(page.body.items).toEqual([{id:t.id,title:'API fixture'}]);
 expect((await call('/api/agent-view?tag=api-fixture')).body.total).toBe(0);
 expect((await call('/api/tasks/'+t.id)).body).toEqual(before);
 const doc=await fetch(base+'/agent-guide.md');expect((await doc.text()).includes('/api/agent-view')).toBe(true);
 expect((await call('/api/agent-view?fields=bad')).status).toBe(400);
});
