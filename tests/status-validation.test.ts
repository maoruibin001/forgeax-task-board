import {afterAll,beforeAll,expect,test} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
const root=join(import.meta.dir,'..'), data=await mkdtemp(join(tmpdir(),'status-validation-'));
const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('probe')});const port=probe.port!;probe.stop(true);const base=`http://127.0.0.1:${port}`;let child:ReturnType<typeof Bun.spawn>;
async function req(path:string,method='GET',input?:unknown){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:input===undefined?undefined:JSON.stringify(input)});return {status:r.status,data:await r.json() as any};}
beforeAll(async()=>{child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:data,TASK_BOARD_AUTH_USER:'',TASK_BOARD_AUTH_PASSWORD:'',TASK_BOARD_REQUIRED_TAG:''},stdout:'ignore',stderr:'pipe'});for(let n=0;n<100;n++){try{if((await fetch(base+'/api/summary')).ok)return;}catch{}await Bun.sleep(20);}throw Error('isolated board unavailable');});
afterAll(async()=>{child?.kill('SIGTERM');await child?.exited;await rm(data,{recursive:true,force:true});});
test('POST rejects an out-of-enum status with 400 and writes nothing',async()=>{
 const before=(await req('/api/summary')).data.total;const r=await req('/api/tasks','POST',{title:'TEST bad status',test:true,tags:['test=true'],status:'completed'});expect(r.status).toBe(400);expect((await req('/api/summary')).data.total).toBe(before);
});
test('PATCH rejects an out-of-enum status with 400 and leaves the task unchanged',async()=>{
 const t=(await req('/api/tasks','POST',{title:'TEST patch status',test:true,tags:['test=true']})).data;const r=await req(`/api/tasks/${t.id}`,'PATCH',{status:'completed'});expect(r.status).toBe(400);expect((await req(`/api/tasks/${t.id}`)).data.status).toBe('ready');
});
test('valid statuses still accepted',async()=>{
 const t=(await req('/api/tasks','POST',{title:'TEST ok status',test:true,tags:['test=true'],status:'inbox'})).data;expect(t.status).toBe('inbox');expect((await req(`/api/tasks/${t.id}`,'PATCH',{status:'ready'})).status).toBe(200);
});
