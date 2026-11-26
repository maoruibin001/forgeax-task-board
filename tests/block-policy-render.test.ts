import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const fn=source.slice(source.indexOf('function stageMarkup('),source.indexOf('function childSummary('));
const render=runInNewContext(`${fn};progressMarkup`,{esc:(v:any)=>String(v??'').replaceAll('<','&lt;').replaceAll('>','&gt;'),formatDate:(v:any)=>v,labels:{blocked:'阻塞'}});
test('ordinary blocked card renders classification, SLA upgrade and level-one alert even without prose',()=>{
 const html=render({status:'blocked',blockedReason:'',blockedKind:'gate_conflict',blockPolicy:{owner:'scheduler',alert:{level:1},escalation:{kind:'daily_review_top_once',at:'2026-11-02T00:00:00Z'}}});
 expect(html).toContain('gate_conflict');expect(html).toContain('scheduler');expect(html).toContain('Stage 1 gate alert');expect(html).toContain('SLA Escalated');expect(html).toContain('clearance are still unconfirmed');
 expect(render({status:'blocked',blockedKind:'<script>',blockPolicy:{owner:'<unsafe>'}})).not.toContain('<script>');
});

test('stage card names the next owner and distinguishes first action from unknown dispatch',()=>{
 const task:any={status:'blocked',blockPolicy:{handoff:{spec:{nextStage:'source_adoption',responsible:'workbench'},state:'dispatch_unknown',exception:{responsible:'workbench'}}}};
 const html=render(task);expect(html).toContain('Workbench adoption window');expect(html).toContain('Dispatch awaiting reconciliation');expect(html).toContain('Handoff issue');expect(html).not.toContain('Claim linked to first action');
 task.blockPolicy.handoff.state='first_action_confirmed';task.blockPolicy.handoff.exception=null;expect(render(task)).toContain('Claim linked to first action');
});
