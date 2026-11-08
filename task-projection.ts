import { createHash } from 'node:crypto';

// Only the opt-in workbench list uses this compact projection. The full task
// API, detail API, authorization, filtering and lifecycle retain their contract.
const text = (value: unknown, size: number) => typeof value === 'string' ? Array.from(value).slice(0, size).join('') : '';
export function workbenchTask(task: any) {
  const selected = Object.fromEntries(['id','status','priority','progress','createdAt','updatedAt','completedAt','parentTaskId']
    .map(key => [key, task[key]]));
  const fields = (value: any, keys: string[]) => value && typeof value === 'object'
    ? Object.fromEntries(keys.map(key => [key, text(value[key], 120)])) : null;
  return {...selected, title:text(task.title,160), result:text(task.result,200), blockedReason:text(task.blockedReason,300),
    test:task.test === true, tags:task.tags,
    recoveryRequest:task.blockPolicy?.recoveryRequest??null,
    assignee:fields(task.assignee,['kind','id','name']),
    claim:fields(task.claim,['agentId','sessionId','claimedAt','leaseUntil']),
    acceptanceCriteria:Array.isArray(task.acceptanceCriteria)
      ? task.acceptanceCriteria.map((row: any) => ({status:row?.status, evidence:text(row?.evidence,300)}))
      : [{status:'pending',evidence:''}]};
}

export function workbenchPage(tasks: any[], query: URLSearchParams) {
  const limitText = query.get('limit') ?? '100', cursorText = query.get('cursor') ?? '0';
  if (!/^[1-9]\d*$/.test(limitText) || !/^(0|[1-9]\d*)$/.test(cursorText))
    return {status:400, body:{error:'invalid_pagination'}};
  const limit = Number(limitText), cursor = Number(cursorText), expected = query.get('snapshot');
  if (!Number.isSafeInteger(limit) || limit > 100 || !Number.isSafeInteger(cursor)
      || (cursor > 0 && !expected) || (expected !== null && !/^[a-f0-9]{64}$/.test(expected)))
    return {status:400, body:{error:'invalid_pagination'}};
  const rows = tasks.map(workbenchTask);
  const snapshot = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  if (expected !== null && expected !== snapshot)
    return {status:409, body:{error:'source_snapshot_changed'}};
  if (cursor > rows.length) return {status:400, body:{error:'invalid_pagination'}};
  const items = rows.slice(cursor,cursor+limit), end = cursor+items.length;
  return {status:200, body:{version:1, view:'workbench', snapshot, total:rows.length,
    sourceUpdatedAt:rows.reduce((latest:string|null,row:any) => !latest || row.updatedAt > latest ? row.updatedAt : latest,null),
    items, next_cursor:end < rows.length ? String(end) : null}};
}
