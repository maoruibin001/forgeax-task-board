import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function harness() {
  const nodes = new Map();
  const node = (key) => {
    if (!nodes.has(key)) {
      const classes = new Set(['hidden']);
      nodes.set(key, {innerHTML:'', scrollTop:10, focus(){}, classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)}});
    }
    return nodes.get(key);
  };
  const requests = [];
  const state = {view:'timeline',detailOpen:false,currentTask:null,filter:'urgent',scopeTag:'owner'};
  const context = {state,$:node,document:{activeElement:{isConnected:true,focus(){}}},window:{scrollY:380,scrollTo(){}},history:{replaceState(){}},boardLocation:()=>'/原列表?tag=owner',esc:String,encodeURIComponent,renderDetail:()=>{node('#detail-content').innerHTML=state.currentTask.id;},api:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))};
  const actions = runInNewContext(source.slice(source.indexOf('let detailSequence'),source.indexOf('function closePreview'))+'\n({openDetail,goBack})', context);
  return {state,node,requests,...actions};
}
test('open/close retains timeline, filters and board DOM; stale responses cannot reopen closed panel',async()=>{
  const h=harness();h.node('#timeline-view').innerHTML='original rows';
  const pending=h.openDetail('a');expect(h.state.view).toBe('timeline');expect(h.node('#timeline-view').innerHTML).toBe('original rows');
  expect(h.node('#detail-content').innerHTML).toContain('Loading task details');h.goBack();h.requests[0].resolve({id:'a'});await pending;
  expect(h.state.currentTask).toBeNull();expect(h.node('#task-detail-view').classList.contains('hidden')).toBe(true);expect(h.state.filter).toBe('urgent');expect(h.state.scopeTag).toBe('owner');
});
test('newer task wins out-of-order responses and load failure stays in the panel with retry',async()=>{
  const h=harness();const a=h.openDetail('a'),b=h.openDetail('b');h.requests[1].resolve({id:'b'});await b;h.requests[0].resolve({id:'a'});await a;expect(h.state.currentTask.id).toBe('b');
  const c=h.openDetail('missing');h.requests[2].reject(new Error('404'));await c;
  expect(h.node('#detail-content').innerHTML).toContain('Failed to load details. 404');expect(h.node('#retry-detail').onclick).toBeFunction();expect(h.state.view).toBe('timeline');
});
