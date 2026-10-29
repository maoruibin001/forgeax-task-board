import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {subscribeTaskEvents} from '../public/task-events.js';

// Execute the real app's lifecycle wiring and the unchanged subscription module.
function fixture() {
  const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const begin=source.indexOf('let stopEvents;'),end=source.indexOf('void configureSession();',begin);
  expect(begin).toBeGreaterThan(0);expect(end).toBeGreaterThan(begin);
  const listeners=new Map<string,Function[]>(),sockets:any[]=[],messages:any[]=[],timers:any[]=[],cancelled:any[]=[];
  let refreshes=0;
  class Socket {
    onopen:any;onmessage:any;onerror:any;onclose:any;closed=false;
    constructor(readonly url:string){sockets.push(this);}
    close(){if(this.closed)return;this.closed=true;this.onclose?.();}
  }
  vm.runInNewContext(source.slice(begin,end),{
    location:{origin:'http://fixture.invalid'},
    subscribeTaskEvents:(args:any)=>subscribeTaskEvents({...args,WebSocketClass:Socket,
      schedule:(fn:any,delay:number)=>{const id=timers.length;timers.push({id,fn,delay});return id;},cancel:(id:any)=>cancelled.push(id)}),
    handleEvent:(event:any)=>messages.push(event),refresh:()=>refreshes++,
    window:{addEventListener:(name:string,fn:Function)=>listeners.set(name,[...(listeners.get(name)||[]),fn])},
  });
  const dispatch=(name:string,persisted=true)=>{for(const fn of listeners.get(name)||[])fn({persisted});};
  return {listeners,sockets,messages,timers,cancelled,dispatch,refreshes:()=>refreshes,
    active:()=>sockets.filter(socket=>!socket.closed)};
}

test('initial and duplicate pageshow keep exactly one live subscription',()=>{
  const f=fixture();expect(f.active().length).toBe(1);
  f.dispatch('pageshow',false);f.dispatch('pageshow',true);f.dispatch('pageshow',true);
  expect(f.sockets.length).toBe(1);expect(f.active().length).toBe(1);
  expect(f.listeners.get('pageshow')?.length).toBe(1);expect(f.listeners.get('pagehide')?.length).toBe(1);
});
test('three leave/return cycles restore task and daily events once without stale callbacks or leaked sockets',()=>{
  const f=fixture();f.sockets[0].onopen();let expectedMessages=0;
  for(let n=0;n<3;n++){
    const old=f.active()[0];f.dispatch('pagehide');f.dispatch('pagehide');
    expect(old.closed).toBe(true);expect(f.active().length).toBe(0);
    old.onmessage({data:'stale'});expect(f.messages.length).toBe(expectedMessages);
    f.dispatch('pageshow');f.dispatch('pageshow');expect(f.active().length).toBe(1);expect(f.sockets.length).toBe(n+2);
    const live=f.active()[0];live.onopen();
    live.onmessage({data:'{"type":"task.updated","task":{"test":true}}'});
    live.onmessage({data:'{"type":"daily.reminder","test":true}'});expectedMessages+=2;
    expect(f.messages.length).toBe(expectedMessages);
  }
  expect(f.sockets.filter(s=>s.closed).length).toBe(3);expect(f.active().length).toBe(1);
  expect(f.refreshes()).toBe(4);
});
test('pagehide cancels pending reconnect; persisted pageshow does not revive its stale timer',()=>{
  const f=fixture(),old=f.sockets[0];old.onerror();old.close();
  expect(f.timers.length).toBe(1);expect(f.timers[0].delay).toBe(3000);
  f.dispatch('pagehide');expect(f.cancelled).toEqual([0]);f.dispatch('pageshow');
  expect(f.active().length).toBe(1);expect(f.sockets.length).toBe(2);
  f.timers[0].fn();old.onerror();old.onopen();old.onmessage({data:'stale'});
  expect(f.active().length).toBe(1);expect(f.sockets.length).toBe(2);expect(f.messages).toEqual([]);
});
