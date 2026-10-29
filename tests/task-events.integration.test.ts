import {afterAll,beforeAll,expect,test} from 'bun:test';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root=join(import.meta.dir,'..'),owned:any[]=[];
async function start(auth=false){
  const data=await mkdtemp(join(tmpdir(),'test-task-events-'));await writeFile(join(data,'tasks.json'),'[]');
  const probe=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('test')});const port=probe.port!;probe.stop(true);
  const child=Bun.spawn([process.execPath,join(root,'server.ts')],{cwd:root,env:{...process.env,PORT:String(port),TASK_BOARD_HOST:'127.0.0.1',TASK_BOARD_DATA_DIR:data,TASK_BOARD_REQUIRED_TAG:'',TASK_BOARD_AUTH_USER:auth?'synthetic-user':'',TASK_BOARD_AUTH_PASSWORD:auth?'synthetic-only':''},stdout:'ignore',stderr:'pipe'});
  const entry={data,child,base:`http://127.0.0.1:${port}`,port};owned.push(entry);
  for(let i=0;i<50;i++){try{const r=await fetch(entry.base+'/.well-known/forgeax-task-board');if(r.ok)return entry;}catch{}await Bun.sleep(20);}throw Error('isolated source did not start');
}
let plain:any,auth:any;const sockets:WebSocket[]=[];
beforeAll(async()=>{plain=await start();auth=await start(true);});
afterAll(async()=>{sockets.forEach(s=>s.close());for(const e of owned){e.child.kill('SIGTERM');await e.child.exited;await rm(e.data,{recursive:true,force:true});}});
async function connect(entry:any,headers?:Record<string,string>){
  const socket=new WebSocket(entry.base.replace('http:','ws:')+'/api/events/ws',{headers} as any);sockets.push(socket);
  const events:any[]=[];await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('synthetic websocket did not connect')),2000);socket.onmessage=e=>{events.push(JSON.parse(String(e.data)));if(events[0]?.type==='connected'){clearTimeout(timer);resolve();}};socket.onerror=()=>{clearTimeout(timer);reject(Error('unexpected websocket connection failure'));};});
  return {socket,events};
}
test('seven websocket subscribers leave HTTP board readable and all receive unchanged task events',async()=>{
  const connected=[];for(let n=0;n<7;n++)connected.push(await connect(plain,{origin:plain.base}));
  const board=await fetch(plain.base+'/api/board');expect(board.status).toBe(200);expect((await board.json()as any).tasks).toEqual([]);
  const created=await fetch(plain.base+'/api/tasks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'TEST live events',test:true,tags:['test=true','P0']})});const task=await created.json()as any;expect(created.status).toBe(201);
  for(let n=0;n<50&&!connected.every(c=>c.events.some(e=>e.type==='task.updated'&&e.task.id===task.id));n++)await Bun.sleep(10);
  for(const c of connected)expect(c.events.some(e=>e.type==='task.updated'&&e.task.id===task.id&&e.task.test===true)).toBe(true);
});
test('socket messages cannot mutate tasks; legacy SSE endpoint remains available',async()=>{
  const client=await connect(plain,{origin:plain.base});const before=await(await fetch(plain.base+'/api/summary')).json();
  client.socket.send(JSON.stringify({method:'POST',path:'/api/tasks',title:'must not execute'}));
  await Bun.sleep(10);
  expect(await(await fetch(plain.base+'/api/summary')).json()).toEqual(before);
  const cancel=new AbortController();const res=await fetch(plain.base+'/api/events',{signal:cancel.signal});expect(res.status).toBe(200);expect(res.headers.get('content-type')).toBe('text/event-stream');
  const reader=res.body!.getReader();const first=await reader.read();expect(new TextDecoder().decode(first.value)).toContain('"type":"connected"');cancel.abort();
});
test('existing authentication and same-origin checks protect socket upgrade',async()=>{
  expect((await fetch(auth.base+'/api/events/ws')).status).toBe(401);
  const authorization='Basic '+btoa('synthetic-user:synthetic-only');
  expect((await fetch(auth.base+'/api/events/ws',{headers:{authorization,origin:'https://wrong.example'}})).status).toBe(403);
  expect((await fetch(auth.base+'/api/events/ws',{headers:{authorization,origin:auth.base}})).status).toBe(400);
  const c=await connect(auth,{authorization,origin:auth.base});expect(c.events[0].type).toBe('connected');
});
