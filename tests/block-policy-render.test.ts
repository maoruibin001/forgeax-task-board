import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const fn=source.slice(source.indexOf('function progressMarkup('),source.indexOf('function childSummary('));
const render=runInNewContext(`${fn};progressMarkup`,{esc:(v:any)=>String(v??'').replaceAll('<','&lt;').replaceAll('>','&gt;'),formatDate:(v:any)=>v,labels:{blocked:'阻塞'}});
test('ordinary blocked card renders classification, SLA upgrade and level-one alert even without prose',()=>{
 const html=render({status:'blocked',blockedReason:'',blockedKind:'gate_conflict',blockPolicy:{owner:'scheduler',alert:{level:1},escalation:{kind:'daily_review_top_once',at:'2026-11-02T00:00:00Z'}}});
 expect(html).toContain('gate_conflict');expect(html).toContain('scheduler');expect(html).toContain('一级门禁告警');expect(html).toContain('SLA 已升级');expect(html).toContain('实际解卡尚未确认');
 expect(render({status:'blocked',blockedKind:'<script>',blockPolicy:{owner:'<unsafe>'}})).not.toContain('<script>');
});
