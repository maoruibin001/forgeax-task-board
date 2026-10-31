import {createHash} from 'node:crypto';
import {verificationBasis, verificationView} from './verification';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const eventTypes = new Set(['claimed','completed','released','lease_expired']);
const statuses = new Set(['inbox','ready','claimed','blocked','done','cancelled']);
const timestamp = (v: unknown) => typeof v === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v));
export function deliveryTask(t: any) {
  const omissions: {taskId: string|null,field:string,reason:string}[] = [];
  const missing = (field:string, reason='missing_or_invalid') => {omissions.push({taskId:typeof t.id === 'string'?t.id:null,field,reason});return null;};
  const str = (v:any,field:string) => typeof v === 'string' ? v : missing(field);
  const present = (v:any,field:string) => typeof v === 'string' ? Boolean(v.trim()) : missing(field);
  const time = (v:any,field:string) => v === null ? null : timestamp(v) ? v : missing(field);
  const history = Array.isArray(t.history) ? t.history.flatMap((e:any,n:number) => {
    if (!e || typeof e.type !== 'string') {missing(`history[${n}].type`);return [];}
    if (!eventTypes.has(e.type)) return [];
    return [{id:typeof e.id === 'string' && e.id ? e.id : missing(`history[${n}].id`),type:e.type,
      at:timestamp(e.at)?e.at:missing(`history[${n}].at`)}];
  }) : missing('history');
  if (t.status === 'done' && !history?.some((e:any)=>e.type==='completed')) missing('history.completed','no_retained_canonical_event');
  if (t.status === 'claimed' && !history?.some((e:any)=>e.type==='claimed')) missing('history.claimed','no_retained_canonical_event');
  if (t.status === 'done' && t.completedAt === null) missing('completedAt','done_without_completion_time');
  const criteria = Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria.map((c:any,n:number)=>({
    id:typeof c?.id==='string' && c.id?c.id:missing(`acceptanceCriteria[${n}].id`),
    status:['pending','passed','failed'].includes(c?.status)?c.status:missing(`acceptanceCriteria[${n}].status`),
    evidencePresent:present(c?.evidence,`acceptanceCriteria[${n}].evidence`),
  })) : missing('acceptanceCriteria');
  const acceptance = {count:criteria?.length ?? null,criteria,
    allPassedWithEvidence:criteria === null ? null : criteria.some((c:any)=>c.status===null || c.evidencePresent===null) ? null
      : criteria.length>0 && criteria.every((c:any)=>c.status==='passed' && c.evidencePresent)};
  const resultPresent = present(t.result,'result');
  let verification: any;
  if (t.verification === undefined) {
    // Same normal API default: unregistered pending; never evidence of a review.
    verification={status:'pending',registered:false,at:null,evidencePresent:null,reviewerPresent:null,basisCurrent:null};
  } else if (!t.verification || typeof t.verification!=='object') {
    missing('verification');verification={status:null,registered:null,at:null,evidencePresent:null,reviewerPresent:null,basisCurrent:null};
  } else {
    const raw=t.verification;
    const basisKnown=criteria!==null && !omissions.some(o=>o.field.startsWith('acceptanceCriteria')) && resultPresent!==null;
    const current=basisKnown && typeof raw.basis==='string' ? raw.basis===verificationBasis(t) : missing('verification.basis');
    const normal=basisKnown?verificationView(t):raw;
    verification={status:['pending','verified','failed','insufficient','invalidated'].includes(normal.status)?normal.status:missing('verification.status'),
      registered:true,at:time(raw.at,'verification.at'),evidencePresent:present(raw.evidence,'verification.evidence'),
      reviewerPresent:present(raw.reviewer,'verification.reviewer'),basisCurrent:current};
  }
  const row = {id:str(t.id,'id'),parentTaskId:t.parentTaskId===null?null:str(t.parentTaskId,'parentTaskId'),
    projectSlug:str(t.projectSlug,'projectSlug'),test:typeof t.test==='boolean'?t.test:missing('test'),
    tags:Array.isArray(t.tags)&&t.tags.every((x:any)=>typeof x==='string')?[...t.tags].sort():missing('tags'),
    status:statuses.has(t.status)?t.status:missing('status'),completedAt:time(t.completedAt,'completedAt'),
    history,acceptance,resultPresent,verification};
  return {...row,omissions,contentRevision:digest({row,omissions})};
}
export function deliveryPage(tasks:any[], query:URLSearchParams, partition:Record<string,unknown>) {
  const l=query.get('limit')??'100',c=query.get('cursor')??'0',expected=query.get('snapshot');
  if(!/^[1-9]\d*$/.test(l)||Number(l)>100||!/^(0|[1-9]\d*)$/.test(c)||!Number.isSafeInteger(Number(c))
    ||(Number(c)>0&&!expected)||(expected!==null&&!/^[a-f0-9]{64}$/.test(expected)))
    return {status:400,body:{error:'invalid_pagination'}};
  if(tasks.length>2000) return {status:413,body:{error:'delivery_source_row_bound',maxRows:2000}};
  const rows=tasks.map(deliveryTask).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  if(rows.some(r=>!r.id)||new Set(rows.map(r=>r.id)).size!==rows.length)
    return {status:422,body:{error:'delivery_source_identity_invalid'}};
  const snapshot=digest({schemaVersion:1,partition,rows});
  if(expected!==null&&expected!==snapshot)return {status:409,body:{error:'source_snapshot_changed'}};
  const cursor=Number(c),limit=Number(l),total=rows.length;
  if(cursor>total || cursor%limit!==0)return {status:400,body:{error:'invalid_pagination'}};
  const observedAt=new Date().toISOString();
  const page=(offset:number)=>{const items=rows.slice(offset,offset+limit);return {schemaVersion:1,view:'delivery-metadata',
    ...partition,partition,snapshot,total,observedAt,items,next_cursor:offset+items.length<total?String(offset+items.length):null,
    omissions:items.flatMap(r=>r.omissions),omissionsScope:'page',sourceOmissionCount:rows.reduce((n,r)=>n+r.omissions.length,0),
    coverage:'retained configured Task Board inventory only; no unregistered history or dropped-handoff classification'};};
  // Preflight every page at the selected limit before returning any page. Never truncate.
  for(let n=0;n<Math.max(total,1);n+=limit)if(Buffer.byteLength(JSON.stringify(page(n)))>8*1024*1024)
    return {status:413,body:{error:'delivery_source_byte_bound',maxPageBytes:8*1024*1024}};
  return {status:200,body:page(cursor)};
}
