import {test,expect} from 'bun:test';
import {partialProgress,taskMetrics} from '../public/board-selectors.js';
import {latestMeaningfulProgress,progressState,progressChange} from '../progress-events';
test('containers excluded, zero counted, invalid/missing unknown, cancellation excluded, done rate unchanged',()=>{
 const rows=[{id:'p',status:'inbox',progress:0},{id:'a',parentTaskId:'p',status:'blocked',progress:80},{id:'b',parentTaskId:'p',status:'done',progress:100},{id:'c',status:'ready',progress:0},{id:'x',status:'cancelled',progress:90},{id:'missing',status:'ready'},{id:'bad',status:'ready',progress:101}];
 expect(partialProgress(rows,rows)).toMatchObject({sum:180,denominator:3,mean:60,containers:1,cancelled:1,eligible:5,unknown:2,zeros:1,partial:1});
 expect(partialProgress([rows[0]],rows).mean).toBeNull();
 expect(partialProgress([rows[1]],rows).mean).toBe(80);
 expect(taskMetrics(rows,Date.now()).done).toBe(1);
 const changed=rows.map(t=>t.id==='a'?{...t,progress:90}:t);
 expect(taskMetrics(changed,Date.now()).done).toBe(1);expect(partialProgress(changed,changed).mean).toBeCloseTo(190/3);
});
test('100 but not done is separately visible; empty never becomes zero completion',()=>{
 expect(partialProgress([{id:'a',status:'blocked',progress:100}],[]).unaccepted100).toBe(1);
 expect(partialProgress([],[])).toMatchObject({mean:null,denominator:0,unknown:0});
});
test('read/processed/resources/renew/update noise and unchanged percentages cannot advance meaningful time',()=>{
 const events=[{type:'progress',at:'1',progress:20,actor:'author'},{type:'progress',at:'2',progress:40,actor:'author'},...['updated','renewed','updated'].map((type,i)=>({type,at:String(i+3),note:'read processed resource'})),{type:'blocked',at:'8',progress:40,note:'processed'}];
 expect(latestMeaningfulProgress({history:events})).toMatchObject({at:'2',before:20,after:40});
 expect(latestMeaningfulProgress({history:[{type:'updated',at:'9',note:'merged'}]})).toBeNull();
});
test('structured result/acceptance/stage edits track real field differences, generic metadata and same content do not',()=>{
 const task={progress:80,result:'old',tags:['p1','stage-merge'],acceptanceCriteria:[]};const before=progressState(task);
 expect(progressChange(before,progressState({...task,title:'renamed',tags:['stage-merge','p1'],people:['Bob']}))).toBeNull();
 const change=progressChange(before,progressState({...task,tags:['stage-merged'],result:'new result'}));expect(change.fields).toEqual(['result','stages']);
 expect(latestMeaningfulProgress({history:[{type:'updated',at:'now',change,source:'original-receipt',actor:'author'}]})).toMatchObject({kind:'registered-change',source:'original-receipt',at:'now'});
});


test('mixed PATCH progress and same-value report keep the actual structured change time',()=>{
 const change={fields:['progress'],before:{progress:20},after:{progress:40}};
 const history=[{type:'progress',at:'01:00',progress:20},{type:'updated',at:'02:00',change,source:'test://actual-patch'},{type:'progress',at:'03:00',progress:40,note:'read processed same value'}];
 expect(latestMeaningfulProgress({history})).toMatchObject({at:'02:00',kind:'registered-change',source:'test://actual-patch'});
 expect(latestMeaningfulProgress({history:[...history,{type:'progress',at:'04:00',progress:10}]})).toMatchObject({at:'04:00',before:40,after:10});
});
