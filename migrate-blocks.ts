/** Preview only: no production writes. Adoption/migration requires independent review. */
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {backfill,blockMetrics} from './block-policy';
const [source,output]=process.argv.slice(2);
if(!source||!output)throw Error('usage: bun migrate-blocks.ts TRIAGE.json preview.json');
const raw=readFileSync(source),input=JSON.parse(raw.toString());
if(input.uniqueTasks!==89 || input.rows.length!==89 || new Set(input.rows.map((r:any)=>r.taskId)).size!==89)throw Error('Original 89-row cohort required');
const at=new Date().toISOString(),rows=[];
for(const row of input.rows){
 const r=await fetch('http://localhost:19080/api/tasks/'+encodeURIComponent(row.taskId));
 if(!r.ok)throw Error('source unavailable '+row.taskId);
 const task=await r.json() as any;
 if(task.id!==row.taskId)throw Error('source identity mismatch');
 const before={status:task.status,blockedReason:task.blockedReason,updatedAt:task.updatedAt,claim:task.claim};
 backfill(task,row,at);
 rows.push({id:task.id,title:task.title,before,blockedKind:task.blockedKind||null,blockPolicy:task.blockPolicy||null,blockCohort:task.blockCohort,
   sourceChangedSinceTriage:task.status!==row.status||task.blockedReason!==row.blocker,
   sourceRef:row.sourceRef,triageEventId:row.eventId});
}
const counts:any={};for(const r of rows)counts[r.blockedKind||'already_resolved']=(counts[r.blockedKind||'already_resolved']||0)+1;
writeFileSync(output,JSON.stringify({taskId:'aebd57b3-a3e0-4395-ae2c-06e19bdb9100',producerSession:process.env.CODEX_THREAD_ID||'unknown',initiator:'owner_task_assignment',previewOnly:true,productionWrites:0,observedAt:at,sourceSha256:createHash('sha256').update(raw).digest('hex'),cohort:89,counts,rows},null,2));
console.log(JSON.stringify({previewOnly:true,cohort:89,counts,sourceChanges:rows.filter(x=>x.sourceChangedSinceTriage).length}));
