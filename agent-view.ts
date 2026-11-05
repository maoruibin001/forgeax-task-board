import {createHash} from 'node:crypto';
import {isTestTask,isArchivedTask,metricMatch,taskMetrics,sourceStageMetrics,partialProgress,readyChildQueue} from './public/board-selectors.js';
const fields=['id','title','description','status','priority','projectSlug','tags','people','parentTaskId','createdAt','updatedAt','deadline','progress','test','assignee','claim','latestReport','latestMeaningfulProgress','resources','verification','subtaskCount','blockedReason','blockedKind','blockPolicy','blockRevision'];
const defaults=['id','title','status','priority','tags','people','parentTaskId','progress','claim','updatedAt','blockedKind'];
export function agentView(tasks:any[],q:URLSearchParams,at:string,requiredTag:string|null){
 const fail=(error:string,status=400)=>({status,body:{error}});
 const keys=['limit','cursor','snapshot','fields','tag','person','projectSlug','search','priority','metric','date','timeZone','includeTests','includeArchives'];
 if([...q.keys()].some(k=>!keys.includes(k)||q.getAll(k).length!==1))return fail('invalid_query');
 const get=(k:string,d='')=>q.get(k)??d;
 const limit=Number(get('limit','20')),cursor=Number(get('cursor','0'));
 if(!/^[1-9]\d*$/.test(get('limit','20'))||limit>100||!/^(0|[1-9]\d*)$/.test(get('cursor','0'))||!Number.isSafeInteger(cursor))return fail('invalid_pagination');
 if(!['0','1'].includes(get('includeTests','0'))||!['0','1'].includes(get('includeArchives','0')))return fail('invalid_partition');
 const selected=get('fields',defaults.join(',')).split(',');if(selected.some(k=>!fields.includes(k))||new Set(selected).size!==selected.length)return fail('invalid_fields');
 const metric=get('metric'),priority=get('priority'),date=get('date'),tz=get('timeZone','Asia/Shanghai');
 if(!['','inbox','ready','claimed','blocked','done','cancelled','verified','pending','failed','insufficient','invalidated'].includes(metric)||!['','urgent','high','normal','low','p0p1'].includes(priority)||!['','today','overdue'].includes(date))return fail('invalid_filter');
 let day:(d:string)=>string;try{const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:tz});day=d=>Number.isFinite(Date.parse(d))?fmt.format(new Date(d)):'';day(at);}catch{return fail('invalid_timezone');}
 const lower=(v:any)=>String(v??'').trim().toLowerCase();
 const has=(xs:any[],s:string)=>!s||(xs||[]).some(x=>lower(x)===lower(s));
 const population=tasks.filter(t=>has(t.tags,requiredTag||'')&&(get('includeTests','0')==='1'||!isTestTask(t))&&(get('includeArchives','0')==='1'||!isArchivedTask(t)));
 const now=Date.parse(at);
 const rows=population.filter(t=>has(t.tags,get('tag'))&&has(t.people,get('person'))&&(!get('projectSlug')||t.projectSlug===get('projectSlug'))&&metricMatch(t,metric,now)
 &&(!priority||(priority==='p0p1'?(t.tags||[]).some((s:string)=>/^p[01]$/i.test(s)):t.priority===priority))
 &&(!get('search')||`${t.id} ${t.title} ${t.description} ${(t.tags||[]).join(' ')} ${(t.people||[]).join(' ')} ${t.projectSlug} ${(t.resources||[]).map((r:any)=>`${r.title} ${r.url} ${r.note}`).join(' ')}`.toLowerCase().includes(get('search').trim().toLowerCase()))
 &&(!date||date==='today'&&t.deadline&&day(t.deadline)===day(at)||date==='overdue'&&t.deadline&&Date.parse(t.deadline)<now&&!['done','cancelled'].includes(t.status))).sort((a,b)=>a.id.localeCompare(b.id));
 const metrics=taskMetrics(rows,now),queue=readyChildQueue(population,rows);
 const summary={metrics,global:taskMetrics(population,now),sourceStages:sourceStageMetrics(rows),partialProgress:partialProgress(rows,population),readyChildren:{selected:queue.selected.length,global:queue.globalCount,outside:queue.outsideCount,conflicts:queue.conflictCount}};
 const identity=[...q.entries()].filter(([k])=>!['cursor','snapshot','limit'].includes(k)).sort(([a],[b])=>a.localeCompare(b));
 const token=createHash('sha256').update(JSON.stringify([identity,rows,summary])).digest('hex');
 if(cursor>0&&!get('snapshot'))return fail('snapshot_required');
 if(get('snapshot')&&get('snapshot')!==token)return fail('source_snapshot_changed',409);
 if(cursor>rows.length)return fail('invalid_pagination');
 const items=rows.slice(cursor,cursor+limit).map(t=>Object.fromEntries(selected.map(f=>[f,t[f]??null])));
 const body={schemaVersion:1,sourceAt:at,sourceUpdatedAt:rows.reduce((a,t)=>a>t.updatedAt?a:t.updatedAt,null),snapshot:token,total:rows.length,partition:{requiredTag,timeZone:tz,includeTests:get('includeTests','0')==='1',includeArchives:get('includeArchives','0')==='1'},summary,items,next_cursor:cursor+items.length<rows.length?String(cursor+items.length):null};
 if(Buffer.byteLength(JSON.stringify(body))>1048576)return fail('projection_too_large_use_fields',413);
 return {status:200,body};
}
