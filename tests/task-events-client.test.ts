import {expect,test} from 'bun:test';
import {subscribeTaskEvents} from '../public/task-events.js';

function fixture(origin='http://127.0.0.1:19080') {
  const sockets:any[]=[],timers:any[]=[],events:any[]=[],counts={open:0,failed:0,cancelled:0};
  class Socket {url:string;onmessage:any;onopen:any;onerror:any;onclose:any;closed=false;
    constructor(url:string){this.url=url;sockets.push(this);}
    close(){this.closed=true;this.onclose?.();}}
  const stop=subscribeTaskEvents({origin,WebSocketClass:Socket as any,onmessage:(e:any)=>events.push(e),
    onopen:()=>counts.open++,onunavailable:()=>counts.failed++,schedule:(fn:any,delay:any)=>{timers.push({fn,delay});return timers.length as any;},cancel:()=>counts.cancelled++});
  return {sockets,timers,events,counts,stop};
}
test('same-origin subscription uses websocket and forwards original event envelope',()=>{
  const f=fixture();expect(f.sockets[0].url).toBe('ws://127.0.0.1:19080/api/events/ws');
  f.sockets[0].onopen();const event={data:JSON.stringify({type:'daily.reminder',count:3})};f.sockets[0].onmessage(event);
  expect(f.events).toEqual([event]);expect(f.counts.open).toBe(1);f.stop();
  const secure=fixture('https://example.test');expect(secure.sockets[0].url).toBe('wss://example.test/api/events/ws');secure.stop();
});
test('error plus close refreshes once, reconnects, and page stop cancels it',()=>{
  const f=fixture();f.sockets[0].onerror();f.sockets[0].onclose();
  expect(f.counts.failed).toBe(1);expect(f.timers.length).toBe(1);expect(f.timers[0].delay).toBe(3000);
  f.timers[0].fn();expect(f.sockets.length).toBe(2);f.sockets[1].onopen();expect(f.counts.open).toBe(1);
  f.stop();f.sockets[1].onmessage({data:'late'});expect(f.events).toEqual([]);expect(f.sockets[1].closed).toBe(true);expect(f.counts.cancelled).toBe(1);
});
test('constructor failure refreshes unavailable state without falling back to HTTP SSE',()=>{
  let failed=0,retry:any,delay=0,cancelled=0;
  class Broken {constructor(){throw Error('synthetic offline');}}
  const stop=subscribeTaskEvents({origin:'http://example.test',WebSocketClass:Broken as any,onmessage:()=>{},onopen:()=>{},onunavailable:()=>failed++,schedule:(f:any,d:any)=>{retry=f;delay=d;return 1 as any;},cancel:()=>cancelled++});
  expect(failed).toBe(1);expect(delay).toBe(3000);stop();retry();expect(failed).toBe(1);expect(cancelled).toBe(1);
});
