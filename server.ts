import { loadPanelTranslations, panelEnglish, panelWriteError } from './panel-language';
import {claimHeld, endClaim, reviewRecovery, requestRecovery, recoveryReceipt} from './blocked-recovery';
import {agentView} from './agent-view';
import {syncBlock, validateKind, blockRevision, backfill, reconcileBlock, blockMetrics, handleBlock, recordHandler, registerStage, stageView, claimStage, stageReceipt, reconcileStage, classifyBlock, reserveClassificationEffect, stageProjects, stageTest, stageExcluded} from './block-policy';
import {progressState, progressChange, latestMeaningfulProgress} from './progress-events';
import { parseAcceptance, completionError, type AcceptanceCriterion } from './acceptance';
import { verificationBasis, verificationView, verificationError, type Verification } from './verification';
import { workbenchPage } from './task-projection';
import { deliveryPage } from './delivery-metadata';
import { boardAcceptanceEvidence, firstBoardAcceptance, recordBoardAcceptance } from './completion-evidence';
import type { ServerWebSocket } from 'bun';
import { join, dirname, resolve } from 'node:path';
import { chmod, mkdir, rename } from 'node:fs/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';

const ROOT = import.meta.dir;
const DATA_DIR = process.env.TASK_BOARD_DATA_DIR ? resolve(process.env.TASK_BOARD_DATA_DIR) : join(ROOT, 'data');
const DATA_FILE = join(DATA_DIR, 'tasks.json');
const panelTranslations = await loadPanelTranslations(join(DATA_DIR, 'panel-english.json'));
const PORT = Number(process.env.PORT ?? 19080);
const LEASE_MS = 30 * 60 * 1000;
const TZ = process.env.TASK_TIMEZONE ?? 'Asia/Shanghai';
const HOST = process.env.TASK_BOARD_HOST ?? '0.0.0.0';
const REQUIRED_TAG = normalizeTag(process.env.TASK_BOARD_REQUIRED_TAG);
const AUTH_USER = String(process.env.TASK_BOARD_AUTH_USER ?? '');
const AUTH_PASSWORD = String(process.env.TASK_BOARD_AUTH_PASSWORD ?? '');
const SESSION_COOKIE = 'forgeax_task_board_session';
const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

type Status = 'inbox' | 'ready' | 'claimed' | 'blocked' | 'done' | 'cancelled';
const STATUSES = ['inbox', 'ready', 'claimed', 'blocked', 'done', 'cancelled'];
function statusError(input: any) { return input && input.status !== undefined && !STATUSES.includes(input.status) ? `invalid status; allowed: ${STATUSES.join('/')}` : null; }
type Priority = 'urgent' | 'high' | 'normal' | 'low';
type ResourceKind = 'requirement' | 'bug' | 'acceptance_doc' | 'acceptance_artifact';
type TaskResource = { id: string; kind: ResourceKind; title: string; url: string; note: string; addedAt: string; addedBy: string };
type TaskEvent = { id: string; type: 'created' | 'claimed' | 'progress' | 'renewed' | 'released' | 'blocked' | 'completed' | 'updated' | 'lease_expired' | 'verification_recorded' | 'verification_invalidated'; verification?: Verification; change?: any; source?: string; sessionId?: string; claimEnded?: boolean; at: string; actor: string; note?: string; progress?: number };
type Task = {
  id: string; title: string; description: string; status: Status; priority: Priority;
  createdAt: string; updatedAt: string; deadline: string | null; tags: string[]; people: string[];
  projectSlug: string; assignee: { kind: 'human' | 'agent'; id: string; name?: string; process?: string; cwd?: string } | null;
  claim: { agentId: string; sessionId?: string; process?: string; cwd?: string; claimedAt: string; leaseUntil: string } | null;
  parentTaskId: string | null; resources: TaskResource[]; acceptanceCriteria: AcceptanceCriterion[];
  test?: boolean; verification?: Verification; blockedKind?: any; blockPolicy?: any; blockCohort?: any; blockResolutions?: any[];
  completedAt: string | null; firstAcceptedAt?: string | null; completedBy: string | null; result: string; blockedReason: string; progress: number; history: TaskEvent[];
};

const priorityRank: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const resourceKinds: ResourceKind[] = ['requirement', 'bug', 'acceptance_doc', 'acceptance_artifact'];

function compareTasks(a: Task, b: Task) {
  const aHasDeadline = Boolean(a.deadline);
  const bHasDeadline = Boolean(b.deadline);

  // Tasks with a deadline are ordered chronologically. If neither task has
  // one, priority is the useful fallback ordering.
  if (aHasDeadline && bHasDeadline) return Date.parse(a.deadline!) - Date.parse(b.deadline!);
  if (aHasDeadline !== bHasDeadline) return Number(bHasDeadline) - Number(aHasDeadline);
  return priorityRank[a.priority] - priorityRank[b.priority];
}

const seed: Task[] = [
  makeTask({ title: 'Define the three most important goals for this week', description: 'Break this week’s work into actionable outcomes.', priority: 'urgent', deadline: todayAt(18), tags: ['planning'] }),
  makeTask({ title: 'Run browser acceptance for Hellforge', description: 'Verify startup, Play, core combat, and error logs.', priority: 'high', projectSlug: 'hellforge', deadline: addDays(1, 17), tags: ['qa', 'hellforge'] }),
  makeTask({ title: 'Document Agent task collaboration rules', description: 'Document claim, renewal, blocking, and delivery formats.', priority: 'normal', tags: ['agents'] }),
];

function todayAt(hour: number) { const d = new Date(); d.setHours(hour, 0, 0, 0); return d.toISOString(); }
function addDays(days: number, hour: number) { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.toISOString(); }
function now() { return new Date().toISOString(); }
function normalizeParentId(value: unknown) { const id = String(value ?? '').trim(); return id || null; }
function normalizeTag(value: unknown) { return String(value ?? '').trim().toLowerCase(); }
function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((item) => {
    const tag = String(item ?? '').trim();
    const key = normalizeTag(tag);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [tag];
  });
}
function normalizePeople(value: unknown): string[] { return normalizeTags(value); }
function scopedTag(url: URL) { return REQUIRED_TAG || normalizeTag(url.searchParams.get('tag')); }
function scopedPerson(url: URL) { return normalizeTag(url.searchParams.get('person')); }
function hasTag(task: Task, tag: string) { return !tag || normalizeTags(task.tags).some((item) => normalizeTag(item) === tag); }
function hasPerson(task: Task, person: string) { return !person || normalizePeople(task.people).some((item) => normalizeTag(item) === person); }
function blockProject(url: URL) {
  const values = url.searchParams.getAll('projectSlug');
  if (!values.length) return 'persona';
  return values.length === 1 ? stageProjects.find(project => project === values[0]) : undefined;
}
function blockProjectTasks(project: string, tag: string, person: string) {
  return tasks.filter(task => task.projectSlug === project && hasTag(task, tag) &&
    hasPerson(task, person) && !stageExcluded(task));
}
function ensureTag(value: unknown, tag: string) {
  const tags = normalizeTags(value);
  const existing = tags.findIndex((item) => normalizeTag(item) === tag);
  if (tag && existing >= 0) tags[existing] = tag;
  else if (tag) tags.push(tag);
  return tags;
}
function normalizeResources(value: unknown): TaskResource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const input = item as Record<string, unknown>;
    const kind = resourceKinds.includes(input.kind as ResourceKind) ? input.kind as ResourceKind : null;
    const title = String(input.title ?? '').trim();
    const url = String(input.url ?? '').trim();
    if (!kind || !title || !url) return [];
    return [{ id: String(input.id ?? crypto.randomUUID()), kind, title, url, note: String(input.note ?? ''), addedAt: String(input.addedAt ?? now()), addedBy: String(input.addedBy ?? 'human') }];
  });
}
function makeTask(input: Partial<Task> & Pick<Task, 'title'>): Task {
  const t = now();
  const task = { test: input.test === true, id: crypto.randomUUID(), title: input.title, description: input.description ?? '', status: input.status ?? 'ready', priority: input.priority ?? 'normal', createdAt: input.createdAt ?? t, updatedAt: t, deadline: input.deadline ?? null, tags: normalizeTags(input.tags), people: normalizePeople(input.people), projectSlug: input.projectSlug ?? '', assignee: input.assignee ?? null, claim: input.claim ?? null, parentTaskId: normalizeParentId(input.parentTaskId), resources: normalizeResources(input.resources), acceptanceCriteria: parseAcceptance(input.acceptanceCriteria ?? []).criteria, completedAt: null, completedBy: null, result: input.result ?? '', blockedReason: String(input.blockedReason ?? ''), progress: input.progress ?? 0, history: input.history ?? [] } as Task;
  syncBlock(task, {}, t, input.blockedKind, input.blockedOn);
  const actor = String((input as any).actorId || 'human');
  task.history.push({ id: crypto.randomUUID(), type: 'created', at: t, actor });
  if (task.status === 'done') {
    task.firstAcceptedAt = t;
    task.completedAt = t;
    task.completedBy = actor;
    task.progress = 100;
    record(task, 'completed', actor, task.result, 100, t);
  }
  return task;
}

let tasks: Task[] = [];
const clients = new Set<ReadableStreamDefaultController>();
const eventSockets = new Set<ServerWebSocket>();
let lastReminderDate = '';

async function load() {
  await mkdir(DATA_DIR, { recursive: true });
  try { tasks = JSON.parse(await Bun.file(DATA_FILE).text()); tasks = tasks.map((task) => ({ ...task, tags: normalizeTags(task.tags), people: normalizePeople(task.people), progress: task.progress ?? (task.status === 'done' ? 100 : 0), history: task.history ?? [], claim: task.claim ? { ...task.claim, process: task.claim.process, cwd: task.claim.cwd } : null, assignee: task.assignee ? { ...task.assignee, process: task.assignee.process, cwd: task.assignee.cwd } : null })); }
  catch (error) {
    // Never replace an existing task store after a read/schema/JSON failure.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    tasks = seed; await save();
  }
  tasks = tasks.map((task) => ({ ...task, parentTaskId: normalizeParentId(task.parentTaskId), resources: normalizeResources(task.resources), acceptanceCriteria: task.acceptanceCriteria === undefined ? [] : (parseAcceptance(task.acceptanceCriteria).error ? [{id:'invalid-record',criterion:'The original acceptance record is invalid. Review it and restore the criteria.',status:'pending',evidence:''}] : parseAcceptance(task.acceptanceCriteria).criteria) }));
  expireLeases();
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saveQueue: Promise<void> = Promise.resolve();
async function save() {
  await mkdir(dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  await Bun.write(tmp, JSON.stringify(tasks, null, 2));
  await chmod(tmp, 0o600);
  await rename(tmp, DATA_FILE);
}
function enqueueSave() { saveQueue = saveQueue.then(save, save); return saveQueue; }
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => void enqueueSave().catch((error) => console.error('[task-board] save failed', error)), 30); }
async function flushPendingSave() { clearTimeout(saveTimer); await enqueueSave(); }
function broadcast(event: unknown) {
  const payload = JSON.stringify(event), data = `data: ${payload}\n\n`;
  for (const c of clients) { try { c.enqueue(data); } catch { clients.delete(c); } }
  for (const socket of eventSockets) { try { socket.send(payload); } catch { eventSockets.delete(socket); } }
}
function record(t: Task, type: TaskEvent['type'], actor: string, note?: string, progress?: number, at = now()) { t.history ??= []; t.history.push({ id: crypto.randomUUID(), type, at, actor, ...(note ? { note } : {}), ...(progress === undefined ? {} : { progress }) }); }
function touch(t: Task) {
  const v = t.verification;
  if (v && !['pending','invalidated'].includes(v.status) && (v.basis !== verificationBasis(t) || t.status !== 'done')) {
    t.verification = {...v, status:'invalidated', invalidatedAt:now(), reason:'The delivery result, acceptance basis, or completion status changed. Verify again.'};
    record(t, 'verification_invalidated', t.history.at(-1)?.actor ?? 'system', t.verification.reason);
    t.history.at(-1)!.verification = {...t.verification};
  }
  t.updatedAt = now(); persist(); broadcast({ type:'task.updated', task:t });
}
function expireLeases() {
  const time = Date.now();
  let changed = false;
  for (const task of tasks) {
    const claim = task.claim;
    if (!['claimed','blocked'].includes(task.status) || !claim || !(Date.parse(claim.leaseUntil) <= time)) continue;
    const at = now();
    endClaim(task, at);
    record(task, 'lease_expired', claim.agentId, 'Claim lease expired; responsibility released; unresolved blocker retained', undefined, at);
    task.history.at(-1)!.sessionId = claim.sessionId;
    task.updatedAt = at;
    changed = true;
    broadcast({ type: 'task.lease_expired', taskId: task.id });
  }
  if (changed) persist();
}
function find(id: string) { return tasks.find((t) => t.id === id); }
function taskSummary(t: Task) { return { latestMeaningfulProgress:latestMeaningfulProgress(t), test: t.test === true, verification: verificationView(t), latestReport: taskReport(t), id: t.id, title: t.title, status: t.status, priority: t.priority, progress: t.progress, deadline: t.deadline, tags: t.tags, people: t.people, projectSlug: t.projectSlug, parentTaskId: t.parentTaskId, updatedAt: t.updatedAt, assignee: t.assignee, claim: t.claim }; }
function taskReport(t: Task) {
  const claimIndex = t.claim ? t.history.findLastIndex(event => event.type === 'claimed'
    && event.actor === t.claim!.agentId && event.at === t.claim!.claimedAt) : -1;
  // Event order disambiguates progress/release/re-claim within the same millisecond.
  const history = claimIndex >= 0 ? t.history.slice(claimIndex + 1) : t.history;
  const report = [...history].reverse().find(event =>
    ['progress', 'blocked', 'completed', 'released', 'lease_expired'].includes(event.type)
    && (claimIndex >= 0 || !t.claim || Date.parse(event.at) > Date.parse(t.claim.claimedAt)));
  return report ?? null;
}
// A read-only, single-source snapshot for the homepage. No parent lifecycle is changed.
function boardTask(t: Task) {
  return { ...taskSummary(t), description: t.description, resources: t.resources,
    subtaskCount: tasks.filter(child => child.parentTaskId === t.id && hasTag(child, REQUIRED_TAG)).length,
    classificationEffectAdmission:(t as any).classificationEffectAdmission, blockedReason: t.blockedReason, blockedKind:t.blockedKind, blockPolicy:t.blockPolicy, blockRevision:blockRevision(t) };
}
function mainTaskOf(t: Task) { let current = t; const seen = new Set<string>(); while (current.parentTaskId && !seen.has(current.id)) { seen.add(current.id); const parent = find(current.parentTaskId); if (!parent) break; current = parent; } return current; }
function parentError(taskId: string | null, parentTaskId: string | null, tag = '') {
  if (!parentTaskId) return null;
  if (taskId && taskId === parentTaskId) return 'a task cannot be its own parent';
  const parent = find(parentTaskId);
  if (!parent) return 'parent task not found';
  if (parent.parentTaskId) return 'subtasks can only belong to a main task';
  if (tag && !hasTag(parent, tag)) return 'parent task is outside the requested tag scope';
  return null;
}
function serializeTask(t: Task, detail = false, tag = '') {
  const children = tasks.filter((child) => child.parentTaskId === t.id && hasTag(child, tag));
  const base = { ...t, blockRevision:blockRevision(t), verification: verificationView(t), verificationBasis: verificationBasis(t), latestReport: taskReport(t), isMainTask: !t.parentTaskId, subtaskCount: children.length };
  if (!detail) return base;
  const parentCandidate = t.parentTaskId ? find(t.parentTaskId) : null;
  const parent = parentCandidate && hasTag(parentCandidate, tag) ? parentCandidate : null;
  const main = mainTaskOf(t);
  const resourcesByKind = Object.fromEntries(resourceKinds.map((kind) => [kind, t.resources.filter((resource) => resource.kind === kind)]));
  return { ...base, parentTask: parent ? taskSummary(parent) : null, mainTask: main.id !== t.id && hasTag(main, tag) ? taskSummary(main) : null, subtasks: children.sort(compareTasks).map(taskSummary), resourcesByKind };
}
function json(data: unknown, status = 200, headers: HeadersInit = {}) { return Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } }); }
async function body(req: Request) { try { return await req.json(); } catch { return {}; } }
function pathId(url: URL) { return decodeURIComponent(url.pathname.split('/')[3] ?? ''); }
function safeEqual(actual: string, expected: string) {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}
function authEnabled() { return Boolean(AUTH_USER || AUTH_PASSWORD); }
function credentialsConfigured() { return Boolean(AUTH_USER && AUTH_PASSWORD); }
function validCredentials(user: string, password: string) {
  if (!credentialsConfigured()) return false;
  const userMatches = safeEqual(user, AUTH_USER);
  const passwordMatches = safeEqual(password, AUTH_PASSWORD);
  return userMatches && passwordMatches;
}
function basicAuthorized(req: Request) {
  const header = req.headers.get('authorization') ?? '';
  if (!header.startsWith('Basic ')) return false;
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    return separator >= 0 && validCredentials(decoded.slice(0, separator), decoded.slice(separator + 1));
  } catch { return false; }
}
function sessionSignature(issuedAt: string) { return createHmac('sha256', AUTH_PASSWORD).update(`${AUTH_USER}:${issuedAt}`).digest('hex'); }
function sessionToken() { const issuedAt = String(Date.now()); return `${issuedAt}.${sessionSignature(issuedAt)}`; }
function cookieValue(req: Request, name: string) {
  const cookie = req.headers.get('cookie') ?? '';
  for (const part of cookie.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return ''; }
  }
  return '';
}
function sessionAuthorized(req: Request) {
  if (!credentialsConfigured()) return false;
  const [issuedAt, signature, extra] = cookieValue(req, SESSION_COOKIE).split('.');
  const age = Date.now() - Number(issuedAt);
  return !extra && /^\d+$/.test(issuedAt ?? '') && /^[a-f0-9]{64}$/.test(signature ?? '') && age >= 0 && age <= SESSION_MAX_AGE_SECONDS * 1000 && safeEqual(signature, sessionSignature(issuedAt));
}
function authorized(req: Request) {
  if (!authEnabled()) return true;
  if (!credentialsConfigured()) return false;
  return basicAuthorized(req) || sessionAuthorized(req);
}
function unauthorized() { return json({ error: 'Authentication required' }, 401, { 'www-authenticate': 'Basic realm="ForgeaX Game Task Board", charset="UTF-8"' }); }
function sessionCookie(token: string, maxAge = SESSION_MAX_AGE_SECONDS) { return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`; }
function scopedRoot() { return REQUIRED_TAG ? `/?tag=${encodeURIComponent(REQUIRED_TAG)}` : '/'; }
function loginRedirect(url: URL) {
  const login = new URL('/login', url);
  login.searchParams.set('next', `${url.pathname}${url.search}${url.hash}`);
  return Response.redirect(login, 302);
}
async function login(req: Request) {
  if (!credentialsConfigured()) return json({ error: 'Authentication is not configured correctly' }, 503);
  const input = await body(req);
  if (!validCredentials(String(input.username ?? ''), String(input.password ?? ''))) return json({ error: 'Incorrect username or password.' }, 401);
  return new Response(null, { status: 204, headers: { 'set-cookie': sessionCookie(sessionToken()), 'cache-control': 'no-store' } });
}
function logout() { return new Response(null, { status: 204, headers: { 'set-cookie': sessionCookie('', 0), 'cache-control': 'no-store' } }); }
const stageOperations = ['register_stage','claim_stage','stage_receipt','reconcile_stage'];
function agentGuide(url: URL) {
  const origin = url.origin;
  return {
    name: 'ForgeaX Task Board', blockPolicy:{schemaVersion:1,recoveryReview:{operation:'review_recovery',requestOperation:'request_recovery',receiptOperation:'recovery_receipt',metadataOnly:true,executionAuthorized:false},stageHandoffs:'/api/stage-handoffs',stageOperations,projectScope:{parameter:'projectSlug',default:'persona',supported:stageProjects,explicitStageWrite:['dispatcher'],dispatcherOperationKeyRequired:true},classification:{operation:'classify',expectedRevisionRequired:true,metadataOnly:true,consumerHoldRequired:true,effectAdmission:'reserve_classification_effect',sourceRefRequired:true},metrics:'/api/block-metrics',taskAction:'block-policy'}, apiVersion: 1,
    scope: { requiredTag: REQUIRED_TAG || null, personFilter: 'case-insensitive exact match via ?person=<name>' },
    authentication: { api: credentialsConfigured() ? 'HTTP Basic' : 'none', browser: credentialsConfigured() ? 'form login + HttpOnly session cookie' : 'none', credentials: 'obtain out of band from the board owner' },
    discovery: `${origin}/.well-known/forgeax-task-board`, documentation: `${origin}/agent-guide.md`, machineGuide: `${origin}/api/agent-guide`,
    taskQueries: {
      agentView:{path:'/api/agent-view',schemaVersion:1,maxLimit:100,maxBytes:1048576,filters:['tag','person','projectSlug','search','priority','metric','date','timeZone','includeTests','includeArchives'],example:'/api/agent-view?tag=iter-current&metric=blocked&fields=id,title,blockedKind&limit=20',fields:'comma-separated allowlisted fields; omitted fields absent, unknown values null',snapshot:'Keep query fixed and pass snapshot with next_cursor; 409 reread from page zero'},
      boardSnapshot: '/api/board',
      boardSnapshotSemantics: 'Atomic authorized-instance snapshot with sourceAt and main/child tasks; browser filters apply to each task. A valid claim is a lease, not proof of live execution.',
      readyMainTasks: '/api/tasks?status=ready&topLevel=true',
      byPerson: '/api/tasks?status=ready&topLevel=true&person=<name>',
      people: '/api/people?topLevel=true',
      detail: '/api/tasks/<taskId>',
      deliveryMetadata: {path:'/api/tasks?view=delivery-metadata&limit=100&cursor=0',schemaVersion:1,maxRows:2000,maxPageBytes:8388608,testPartitions:['all','0','1'],consistency:'same snapshot/total/partition across all pages; fail closed on change, missing pages, omissions or identity mismatch; no partial denominator'},
      workbenchPages: '/api/tasks?view=workbench&limit=100&cursor=0',
      browserEvents: '/api/events/ws (same-origin authenticated WebSocket; read-only events)',
    },
    claim: { method: 'POST', path: '/api/tasks/<taskId>/claim', requiredBody: ['agentId', 'sessionId', 'process', 'cwd'], leaseMinutes: LEASE_MS / 60_000 },
    verification: { path: '/api/tasks/<taskId>/verification', method: 'POST', requiredBody: ['status','reviewer','evidence','expectedBasis'], rule: 'Independent verification preserves the original status. A done task requires passed criteria, a delivery result, and evidence to become verified. Earlier done tasks retain their acceptance history and start with verification pending. Changes to delivery or acceptance invalidate verification. The reviewer is a signed name.' },
    completion: {conditionalClaimComplete:1,criteria:'acceptanceCriteria[{id,criterion,status:pending|passed|failed,evidence}]', rule:'All criteria must pass with evidence. Block the task and ask the personal agent to review untested or failed criteria. The same gate applies to complete, PATCH, and creation with status done. Changing criteria clears their evidence.'},
    lifecycle: [
      'Discover and list ready tasks; GET /api/tasks returns a JSON array.',
      'Read the full task detail immediately before claiming.',
      'Claim exactly one task and retain the returned lease.',
      'Report progress and renew the lease before it expires.',
      'Finish with complete, or explicitly block/release the task.',
    ],
    coverageDocumentation:'/agent-guide.md#normal-ui-to-api-coverage',
    historyIntegration:{ownerTask:'c83df907-e268-45d2-9578-c2eccb6aef5e',status:'pending_normal_adoption',plannedQuery:'/api/task-changes',plannedCoverage:'/api/task-changes/coverage',time:'RFC3339 zone, [start,end), optional bounds; do not use before normal capability advertisement'},
    writeRetry:{genericIdempotency:false,unknown:'GET original task/history before retry; no blind create/resource replay',claimConflict:'409 do not steal; read current holder'},
    peopleSemantics: 'people[] contains human collaborators/owners; claim contains the single active AI lease holder.',
  };
}
function discovery(url: URL) {
  const guide = agentGuide(url);
  return json({ name: guide.name, apiVersion: guide.apiVersion, authentication: guide.authentication, scope: guide.scope, documentation: guide.documentation, machineGuide: guide.machineGuide });
}

async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url); expireLeases();
  if (url.pathname === '/api/session' && req.method === 'GET') return json({ authenticated: true, authEnabled: authEnabled(), requiredTag: REQUIRED_TAG || null });
  if (url.pathname === '/api/agent-guide' && req.method === 'GET') return json(agentGuide(url));
  if (url.pathname === '/api/events') {
    const stream = new ReadableStream({ start(controller) { clients.add(controller); controller.enqueue(`data: ${JSON.stringify({ type: 'connected' })}\n\n`); }, cancel(controller) { clients.delete(controller); } });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' } });
  }
  if(url.pathname==='/api/agent-view' && req.method==='GET'){const page=agentView(tasks.filter(t=>hasTag(t,REQUIRED_TAG)).map(boardTask),url.searchParams,now(),REQUIRED_TAG||null);return json(page.body,page.status);}
  if (url.pathname === '/api/completion-evidence' && req.method === 'GET') {
    return json({ requiredTag: REQUIRED_TAG || null, tasks: tasks
      .filter(task => hasTag(task, REQUIRED_TAG) && !task.test && !hasTag(task, 'test=true'))
      .flatMap<{id: string; dispatcherTaskId?: string; firstAcceptedAt?: string; uncertainSince?: string | null}>(task => {
        const dispatcherTaskId = /\[dispatcher-task:([\w-]+)\]/.exec(task.description)?.[1];
        if (dispatcherTaskId) return [{ id: task.id, dispatcherTaskId }];
        const evidence = boardAcceptanceEvidence(task);
        return Object.keys(evidence).length ? [{ id: task.id, ...evidence }] : [];
      }) });
  }
  if (url.pathname === '/api/board' && req.method === 'GET') {
    return json({ sourceAt: now(), requiredTag: REQUIRED_TAG || null,
      tasks: tasks.filter(task => hasTag(task, REQUIRED_TAG)).sort(compareTasks).map(boardTask) });
  }
  if (url.pathname === '/api/summary') {
    const topLevelOnly = url.searchParams.get('topLevel') === 'true'; const tag = scopedTag(url); const person = scopedPerson(url);
    const filtered = tasks.filter((t) => (!topLevelOnly || !t.parentTaskId) && hasTag(t, tag) && hasPerson(t, person));
    const active = filtered.filter((t) => !['done', 'cancelled'].includes(t.status));
    return json({ total: filtered.length, ready: active.filter((t) => t.status === 'ready' || t.status === 'inbox').length, claimed: active.filter((t) => t.status === 'claimed').length, blocked: active.filter((t) => t.status === 'blocked').length, overdue: active.filter((t) => t.deadline && Date.parse(t.deadline) < Date.now()).length, dueToday: active.filter((t) => t.deadline && new Date(t.deadline).toDateString() === new Date().toDateString()).length });
  }
  if (url.pathname === '/api/tags' && req.method === 'GET') {
    const project = url.searchParams.get('projectSlug'); const topLevelOnly = url.searchParams.get('topLevel') === 'true'; const person = scopedPerson(url); const counts = new Map<string, number>();
    for (const task of tasks) if (hasTag(task, REQUIRED_TAG) && hasPerson(task, person) && (!topLevelOnly || !task.parentTaskId) && (!project || task.projectSlug === project)) for (const tag of normalizeTags(task.tags)) { const key = normalizeTag(tag); counts.set(key, (counts.get(key) ?? 0) + 1); }
    return json([...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)));
  }
  if (url.pathname === '/api/people' && req.method === 'GET') {
    const project = url.searchParams.get('projectSlug'); const topLevelOnly = url.searchParams.get('topLevel') === 'true'; const tag = scopedTag(url); const counts = new Map<string, { person: string; count: number }>();
    for (const task of tasks) if (hasTag(task, tag) && (!topLevelOnly || !task.parentTaskId) && (!project || task.projectSlug === project)) for (const person of normalizePeople(task.people)) { const key = normalizeTag(person); const current = counts.get(key); counts.set(key, { person: current?.person ?? person, count: (current?.count ?? 0) + 1 }); }
    return json([...counts.values()].sort((a, b) => b.count - a.count || a.person.localeCompare(b.person)));
  }
  if(url.pathname==='/api/stage-handoffs' && req.method==='GET'){
    const project = blockProject(url);
    if (!project) return json({error:'invalid_block_policy_project'},400);
    const test = url.searchParams.get('test') === '1';
    const selected = blockProjectTasks(project,scopedTag(url),scopedPerson(url))
      .filter(task => stageTest(task) === test);
    const at = now();
    return json({schemaVersion:1,projectSlug:project,sourceAt:at,
      items:selected.map(task=>stageView(task,selected,at)).filter(Boolean)});
  }
  if(url.pathname==='/api/block-metrics' && req.method==='GET'){
    const project = blockProject(url);
    if (!project) return json({error:'invalid_block_policy_project'},400);
    const selected = blockProjectTasks(project,scopedTag(url),scopedPerson(url)).filter(task=>!stageTest(task));
    return json({...blockMetrics(selected,now()),projectSlug:project});
  }
  if (url.pathname === '/api/tasks' && req.method === 'GET') {
    const status = url.searchParams.get('status'); const priority = url.searchParams.get('priority'); const search = (url.searchParams.get('search') ?? '').toLowerCase(); const project = url.searchParams.get('projectSlug'); const topLevelOnly = url.searchParams.get('topLevel') === 'true'; const tag = scopedTag(url); const person = scopedPerson(url);
    let result = tasks.filter((t) => (!topLevelOnly || !t.parentTaskId) && hasTag(t, tag) && hasPerson(t, person) && (!status || t.status === status) && (!priority || t.priority === priority) && (!project || t.projectSlug === project) && (!search || `${t.id} ${t.title} ${t.description} ${t.tags.join(' ')} ${t.people.join(' ')} ${t.projectSlug} ${t.resources.map((resource) => `${resource.title} ${resource.url} ${resource.note}`).join(' ')}`.toLowerCase().includes(search)));
    if (url.searchParams.get('view') === 'delivery-metadata') {
      const test = url.searchParams.get('test') ?? 'all';
      if (!['all','0','1'].includes(test)) return json({error:'invalid_test_partition'},400);
      if (test !== 'all') result = result.filter(t => (t.test === true || hasTag(t,'test=true')) === (test === '1'));
      const page = deliveryPage(result, url.searchParams, {projectSlug:project, test, requiredTag:REQUIRED_TAG || null,
        tag:tag || null, person:person || null, status, priority, search, topLevel:topLevelOnly});
      return json(page.body,page.status);
    }
    result = result.sort(compareTasks);
    if (url.searchParams.get('view') === 'workbench') {
      const page = workbenchPage(result, url.searchParams);
      return json(page.body, page.status);
    }
    return json(result.map((task) => serializeTask(task, false, tag)));
  }
  if (url.pathname === '/api/tasks/recent' && req.method === 'GET') { const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 3) || 3, 1), 10); const tag = scopedTag(url); const person = scopedPerson(url); return json(tasks.filter((task) => !task.parentTaskId && hasTag(task, tag) && hasPerson(task, person)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, limit).map(taskSummary)); }
  if (url.pathname === '/api/tasks' && req.method === 'POST') { const input = await body(req); const languageError = panelWriteError(input); if (languageError) return json({error:languageError},400); if(validateKind(input))return json({error:validateKind(input)},400); if(statusError(input))return json({error:statusError(input)},400); if ('verification' in input) return json({error:'Use the independent verification endpoint to record verification.'},400); if (!String(input.title ?? '').trim()) return json({ error: 'title is required' }, 400); const tag = scopedTag(url); const parentTaskId = normalizeParentId(input.parentTaskId); const error = parentError(null, parentTaskId, tag); if (error) return json({ error }, 400); const acceptance = parseAcceptance(input.acceptanceCriteria ?? []); if (acceptance.error) return json({error:acceptance.error},400); if(input.status === 'done') { const error=completionError(acceptance.criteria); if(error)return json({error},409); if(acceptance.criteria.length && !String(input.result??'').trim())return json({error:'Enter the actual delivery result after acceptance.'},409); } const task = makeTask({ ...input, acceptanceCriteria:acceptance.criteria, tags: ensureTag(input.tags, tag), parentTaskId }); tasks.unshift(task); touch(task); return json(serializeTask(task, true, tag), 201); }
  if (!url.pathname.startsWith('/api/tasks/')) return json({ name: 'ForgeaX Task Board', blockPolicy:{schemaVersion:1,recoveryReview:{operation:'review_recovery',requestOperation:'request_recovery',receiptOperation:'recovery_receipt',metadataOnly:true,executionAuthorized:false},stageHandoffs:'/api/stage-handoffs',stageOperations:['register_stage','claim_stage','stage_receipt','reconcile_stage'],classification:{operation:'classify',expectedRevisionRequired:true,metadataOnly:true,consumerHoldRequired:true,effectAdmission:'reserve_classification_effect',sourceRefRequired:true},metrics:'/api/block-metrics',taskAction:'block-policy'}, timezone: TZ });
  const tag = scopedTag(url); const person = scopedPerson(url); const id = pathId(url); const task = find(id); if (!task || !hasTag(task, tag) || !hasPerson(task, person)) return json({ error: 'task not found' }, 404);
  if (req.method === 'GET') return json(serializeTask(task, true, tag));
  if (req.method === 'DELETE' && url.pathname.split('/').length === 4) { tasks = tasks.filter((t) => t.id !== id && t.parentTaskId !== id); persist(); broadcast({ type: 'task.deleted', taskId: id }); return json({ ok: true }); }
  const action = url.pathname.split('/')[4]; const input = await body(req);
  if(validateKind(input))return json({error:validateKind(input)},400);
  const beforeBlock=structuredClone(task);
  if(action==='block-policy' && req.method==='POST'){
    let stageTasks: Task[] = [];
    if (stageOperations.includes(input.operation)) {
      const project = blockProject(url);
      if (!project) return json({error:'invalid_block_policy_project'},400);
      stageTasks = blockProjectTasks(project,tag,person);
      if (!stageTasks.includes(task)) return json({error:'stage_source_outside_project_scope'},409);
    }
    if(input.expectedRevision!==blockRevision(task))return json({error:'block_source_changed'},409);
    if(typeof input.actorId!=='string'||!input.actorId.trim())return json({error:'actorId required'},400);
    const at=now();let changed=false;
    if(input.operation==='reserve_classification_effect'){
      const error=reserveClassificationEffect(task,input,at);if(error)return json({error},409);changed=true;
    }else if(input.operation==='classify'){
      const error=classifyBlock(task,input,at);if(error)return json({error},409);changed=true;
    }else if(input.operation==='migrate'){
      if(!input.row || input.row.taskId!==task.id)return json({error:'migration_identity_mismatch'},400);
      changed=backfill(task,input.row,at);
    }else if(input.operation==='reconcile')changed=reconcileBlock(task,at);
    else if(input.operation==='handle'){const r=handleBlock(task,tasks,at);changed=r.changed;
      if(changed){record(task,'updated',input.actorId,'D22-01 handle: '+r.outcome);
        Object.assign(task.history.at(-1)!,{blockHandler:{outcome:r.outcome,detail:r.detail??null},claimEnded:!!beforeBlock.claim&&!task.claim,blockBefore:{kind:beforeBlock.blockedKind,status:beforeBlock.status,policy:beforeBlock.blockPolicy},blockAfter:{kind:task.blockedKind,status:task.status,policy:task.blockPolicy}});touch(task);}
      return json({...serializeTask(task,true,tag),handlerOutcome:r.outcome});}
    else if(input.operation==='request_recovery'){const before=JSON.stringify(task.blockPolicy?.recoveryRequest);const error=requestRecovery(task,input,at,tasks);if(error)return json({error},409);changed=JSON.stringify(task.blockPolicy?.recoveryRequest)!==before;}
    else if(input.operation==='recovery_receipt'){const before=JSON.stringify(task.blockPolicy?.recoveryRequest);const error=recoveryReceipt(task,input,at);if(error)return json({error},409);changed=JSON.stringify(task.blockPolicy?.recoveryRequest)!==before;}
    else if(input.operation==='review_recovery')changed=reviewRecovery(task,tasks,at);
    else if(input.operation==='reconcile_stage')changed=reconcileStage(task,stageTasks,at);
    else if(['register_stage','claim_stage','stage_receipt'].includes(input.operation)){
      const fn=input.operation==='register_stage'?()=>registerStage(task,input,at,stageTasks):input.operation==='claim_stage'?()=>claimStage(task,stageTasks,input,at):()=>stageReceipt(task,input,at,stageTasks);
      const error=fn();if(error)return json({error},409);
      changed=JSON.stringify(task.blockPolicy?.handoff)!==JSON.stringify(beforeBlock.blockPolicy?.handoff);
    }
    else if(input.operation==='record_handler'){const error=recordHandler(task,input.handler,at);if(error)return json({error},409);changed=true;}
    else return json({error:'unsupported block operation'},400);
    if(changed){record(task,'updated',input.actorId,'D22-01 '+input.operation);
      Object.assign(task.history.at(-1)!,{blockBefore:{kind:beforeBlock.blockedKind,policy:beforeBlock.blockPolicy},blockAfter:{kind:task.blockedKind,policy:task.blockPolicy}});touch(task);}
    if(['recovery_receipt','request_recovery','review_recovery','classify','reserve_classification_effect','register_stage','claim_stage','stage_receipt','reconcile_stage'].includes(input.operation))await enqueueSave();
    return json(serializeTask(task,true,tag));
  }
  const languageError = panelWriteError(input, req.method === 'PATCH' && !action ? task : undefined);
  if (languageError) return json({error:languageError},400);
  if ('verification' in input) return json({error:'Use the independent verification endpoint to record verification.'},400);
  if (action === 'verification' && req.method === 'POST') {
    const error = verificationError(task, input);
    if (error) return json({error},409);
    task.verification = { status:input.status, reviewer:input.reviewer.trim(), at:now(), evidence:input.evidence.trim(), basis:verificationBasis(task) };
    record(task, 'verification_recorded', task.verification.reviewer, task.verification.evidence);
    task.history.at(-1)!.verification = {...task.verification};
    touch(task); return json(serializeTask(task, true, tag));
  }
  if(action==='complete-if-claim' && req.method!=='POST')return json({error:'unsupported operation'},405);
  if(action==='complete-if-claim' && (typeof input.result!=='string' || !input.result.trim()))return json({error:'actual_result_required'},409);
  const acceptance = parseAcceptance('acceptanceCriteria' in input ? input.acceptanceCriteria : task.acceptanceCriteria);
  if(acceptance.error)return json({error:acceptance.error},400);
  if ('acceptanceCriteria' in input && task.acceptanceCriteria.some(old => !acceptance.criteria.some(next => next.id === old.id))) return json({error:'Keep existing criteria. Revise their text and perform acceptance again when requirements change.'},409);
  // A changed criterion invalidates its old evidence and must pass again.
  for(const next of acceptance.criteria) { const old=task.acceptanceCriteria.find(old=>old.id===next.id); if(old && old.criterion!==next.criterion){next.status='pending';next.evidence='';} }
  if(action==='complete' || action==='complete-if-claim' || (req.method==='PATCH' && input.status==='done')) { const viaComplete=action==='complete'||action==='complete-if-claim'; const error=completionError(viaComplete?task.acceptanceCriteria:acceptance.criteria,task.acceptanceCriteria); if(error)return json({error,acceptancePending:true},409); if(acceptance.criteria.length && !String((viaComplete?input.result:(input.result??task.result))??'').trim())return json({error:'Enter the actual delivery result after acceptance.'},409); }
  if (action === 'claim') { if (claimHeld(task,now())) return json({ error: 'task is already claimed', claim: task.claim }, 409); if (['done', 'cancelled'].includes(task.status)) return json({ error: 'task is not claimable' }, 409); const agentId = String(input.agentId ?? '').trim(); if (!agentId) return json({ error: 'agentId is required' }, 400); const sessionId = String(input.sessionId ?? '').trim(); if (!sessionId) return json({ error: 'sessionId is required' }, 400); const process = String(input.process ?? input.processName ?? '').trim(); const cwd = String(input.cwd ?? input.workdir ?? '').trim(); if (!process) return json({ error: 'process is required' }, 400); if (!cwd) return json({ error: 'cwd is required' }, 400); const claimedAt = now(); task.status = 'claimed'; task.claim = { agentId, sessionId, process, cwd, claimedAt, leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() }; task.assignee = { kind: 'agent', id: agentId, name: input.agentName, process, cwd }; syncBlock(task,beforeBlock,claimedAt); record(task, 'claimed', agentId, input.note); task.history.at(-1)!.sessionId = sessionId; touch(task); return json(serializeTask(task, true, tag)); }
  if (action === 'renew') { if (!task.claim || task.claim.agentId !== input.agentId) return json({ error: 'only the current agent can renew' }, 403); task.claim.leaseUntil = new Date(Date.now() + LEASE_MS).toISOString(); record(task, 'renewed', input.agentId, input.note); touch(task); return json(serializeTask(task, true, tag)); }
  if (action === 'progress') { if (!task.claim || task.claim.agentId !== input.agentId) return json({ error: 'only the current agent can report progress' }, 403); const progress = Number(input.progress); if (!Number.isFinite(progress) || progress < 0 || progress > 100) return json({ error: 'progress must be between 0 and 100' }, 400); task.progress = Math.round(progress); if (input.status === 'blocked') { task.status = 'blocked'; task.blockedReason = String(input.note ?? ''); syncBlock(task,beforeBlock,now(),input.blockedKind,input.blockedOn); record(task, 'blocked', input.agentId, task.blockedReason, task.progress); task.history.at(-1)!.sessionId = task.claim.sessionId; } else { task.status = 'claimed'; syncBlock(task,beforeBlock,now(),input.blockedKind); record(task, 'progress', input.agentId, input.note, task.progress); } touch(task); return json(serializeTask(task, true, tag)); }
  if (action === 'release') { if (task.claim && task.claim.agentId !== input.agentId) return json({ error: 'only the current agent can release' }, 403); const sessionId = task.claim?.sessionId; endClaim(task,now()); record(task, 'released', input.agentId ?? 'human', input.note, task.progress); task.history.at(-1)!.sessionId = sessionId; task.claim = null; task.assignee = null; touch(task); return json(serializeTask(task, true, tag)); }
  if (action === 'complete-if-claim') { {
    const e=input.expectedClaim; const c=task.claim; const at=Date.now();
    const keys=['agentId','sessionId','process','cwd','claimedAt'] as const;
    const latestClaim=task.history.filter(event=>event.type==='claimed').at(-1);
    if (!e || typeof e!=='object' || Array.isArray(e) || e.taskId!==task.id || task.status!=='claimed' ||
        !c || input.agentId!==e.agentId || keys.some(k=>typeof e[k]!=='string'||!e[k]||e[k]!==c[k]) ||
        typeof e.claimEventId!=='string' || !e.claimEventId || latestClaim?.id!==e.claimEventId ||
        latestClaim?.actor!==e.agentId || latestClaim?.sessionId!==e.sessionId ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(c.claimedAt) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(c.leaseUntil) ||
        !Number.isFinite(Date.parse(c.claimedAt)) || !Number.isFinite(Date.parse(c.leaseUntil)) ||
        Date.parse(c.claimedAt)>at || Date.parse(c.leaseUntil)<=at || Date.parse(c.leaseUntil)<=Date.parse(c.claimedAt))
      return json({error:'expected_claim_changed_or_expired'},409);
  } }
  if (action === 'complete' || action === 'complete-if-claim') {
    if (task.claim && task.claim.agentId !== input.agentId) return json({ error: 'only the current agent can complete' }, 403);
    const at = now();
    const wasDone = task.status === 'done';
    const actor = String(input.agentId ?? 'human');
    recordBoardAcceptance(task, at);
    task.status = 'done';
    task.progress = 100;
    task.result = String(input.result ?? '');
    if (!wasDone || !task.completedAt) {
      task.completedAt = at;
      task.completedBy = actor;
    }
    record(task, wasDone ? 'updated' : 'completed', actor, task.result, 100, at);
    task.history.at(-1)!.sessionId = task.claim?.sessionId;
    task.claim = null;
    syncBlock(task, beforeBlock, at);
    touch(task);
    const serialized = serializeTask(task, true, tag);
    if (action !== 'complete-if-claim') return json(serialized);
    try { await flushPendingSave(); } catch { return json({error:'conditional_complete_persistence_unknown'},503); }
    return json({...serialized,conditionalComplete:{version:1,taskId:task.id,claimEventId:input.expectedClaim.claimEventId,claimedAt:input.expectedClaim.claimedAt,saveCompleted:true}});
  }
  if (action === 'resources' && req.method === 'POST') { const resource = normalizeResources([{ ...input, addedBy: input.addedBy ?? input.actorId ?? 'human' }])[0]; if (!resource) return json({ error: 'resource requires kind, title and url' }, 400); task.resources.push(resource); record(task, 'updated', String(input.actorId ?? resource.addedBy), `added resource: ${resource.title}`); touch(task); return json(serializeTask(task, true, tag), 201); }
  if (action === 'resources' && req.method === 'DELETE') { const resourceId = decodeURIComponent(url.pathname.split('/')[5] ?? ''); const before = task.resources.length; task.resources = task.resources.filter((resource) => resource.id !== resourceId); if (task.resources.length === before) return json({ error: 'resource not found' }, 404); record(task, 'updated', String(input.actorId ?? 'human'), `removed resource: ${resourceId}`); touch(task); return json(serializeTask(task, true, tag)); }
  if (req.method === 'PATCH' && !action) {
    if (statusError(input)) return json({ error: statusError(input) }, 400);
    const parentTaskId = 'parentTaskId' in input ? normalizeParentId(input.parentTaskId) : task.parentTaskId;
    const parentErrorMessage = parentError(task.id, parentTaskId, tag);
    if (parentErrorMessage) return json({ error: parentErrorMessage }, 400);
    const resources = 'resources' in input ? normalizeResources(input.resources) : task.resources;
    if ('resources' in input && (!Array.isArray(input.resources) || resources.length !== input.resources.length)) return json({ error:'each resource requires kind, title and url' },400);
    const beforeProgressState = progressState(task);
    const beforeBasis = verificationBasis(task); const wasDone = task.status === 'done';
    const hadClaim = !!task.claim;
    const allowed = ['title', 'description', 'status', 'priority', 'deadline', 'projectSlug', 'blockedReason', 'assignee', 'progress', 'result'];
    for (const key of allowed) if (key in input) (task as any)[key] = input[key];
    if ('tags' in input) task.tags = ensureTag(input.tags, tag); else if (tag) task.tags = ensureTag(task.tags, tag);
    if ('people' in input) task.people = normalizePeople(input.people);
    if ('parentTaskId' in input) task.parentTaskId = parentTaskId;
    task.resources = resources; task.acceptanceCriteria = acceptance.criteria;
    // A done row cannot retain completion after its acceptance is changed to pending/failed.
    if (task.status === 'done' && beforeBasis !== verificationBasis(task) && completionError(task.acceptanceCriteria)) {
      task.status = 'blocked'; task.blockedReason = 'Acceptance criteria or result changed. Repeat acceptance and complete the task again.';
    }
    syncBlock(task,beforeBlock,now(),input.blockedKind,input.blockedOn);
    if (task.status !== 'claimed') task.claim = null;
    record(task, 'updated', input.actorId ?? 'human', input.note);
    // Usage attribution needs to know when a PATCH ended the claim (status left 'claimed').
    if (hadClaim && !task.claim) task.history.at(-1)!.claimEnded = true;
    const change = progressChange(beforeProgressState, progressState(task));
    if (change) Object.assign(task.history.at(-1)!, {change,source:String(input.source ?? '').slice(0,2000)});
    if (task.status === 'done' && (!wasDone || !task.completedAt)) {
      const at = now();
      recordBoardAcceptance(task, at, beforeBlock);
      task.completedAt = at;
      task.completedBy = String(input.actorId ?? 'human');
      task.progress = 100;
      if (!wasDone) record(task, 'completed', task.completedBy, task.result, 100, at);
    } else if (wasDone && task.status !== 'done') {
      // Keep legacy evidence (including known gaps) before reopening can obscure it.
      task.firstAcceptedAt = firstBoardAcceptance(beforeBlock);
    }
    touch(task); return json(serializeTask(task, true, tag));
  }
  return json({ error: 'unsupported operation' }, 405);
}

function reminderTick() {
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const values = Object.fromEntries(local.map((p) => [p.type, p.value])); const date = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  if (values.hour === '10' && values.minute === '00' && lastReminderDate !== date) { lastReminderDate = date; const pending = tasks.filter((t) => !['done', 'cancelled'].includes(t.status)); const payload = { type: 'daily.reminder', date, count: pending.length, overdue: pending.filter((t) => t.deadline && Date.parse(t.deadline) < Date.now()).length, dueToday: pending.filter((t) => t.deadline && new Date(t.deadline).toDateString() === new Date().toDateString()).length }; console.log(`[task-board] daily reminder ${JSON.stringify(payload)}`); broadcast(payload); }
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { await flushPendingSave(); }
  catch (error) { console.error(`[task-board] failed to flush data during ${signal}`, error); process.exit(1); }
  process.exit(0);
}

await load(); setInterval(reminderTick, 30_000); setInterval(expireLeases, 60_000);
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) process.on(signal, () => void shutdown(signal));
Bun.serve({ hostname: HOST, port: PORT, idleTimeout: 0, fetch: async (req, server) => {
  const url = new URL(req.url);
  if (url.pathname === '/.well-known/forgeax-task-board' && req.method === 'GET') return discovery(url);
  if (url.pathname === '/agent-guide.md' && req.method === 'GET') return new Response(Bun.file(join(ROOT, 'public', 'agent-guide.md')), { headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' } });
  if (url.pathname === '/api/login' && req.method === 'POST') return login(req);
  if (url.pathname === '/api/logout' && req.method === 'POST') return logout();
  if (url.pathname === '/login' && req.method === 'GET') {
    if (!authEnabled() || authorized(req)) return Response.redirect(new URL(scopedRoot(), url), 302);
    const file = Bun.file(join(ROOT, 'public', 'login.html'));
    return new Response(file, { headers: { 'cache-control': 'no-store' } });
  }
  if (!authorized(req)) return url.pathname.startsWith('/api/') ? unauthorized() : loginRedirect(url);
  if (url.pathname === '/api/events/ws') {
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return json({error:'Origin refused'},403);
    if (server.upgrade(req)) return;
    return json({error:'WebSocket upgrade required'},400);
  }
  if (REQUIRED_TAG && url.pathname === '/' && normalizeTag(url.searchParams.get('tag')) !== REQUIRED_TAG) { url.searchParams.set('tag', REQUIRED_TAG); return Response.redirect(url, 302); }
  if (url.pathname.startsWith('/api/')) {
    const response = await handler(req);
    if (req.headers.get('x-task-board-display') !== 'english'
        || !response.headers.get('content-type')?.includes('application/json')) return response;
    const data = await response.json();
    return Response.json(panelEnglish(data, panelTranslations), { status: response.status, headers: response.headers });
  }
  const path = url.pathname === '/' ? '/index.html' : url.pathname; const file = Bun.file(join(ROOT, 'public', path)); return (await file.exists()) ? new Response(file) : new Response('Not found', { status: 404 });
}, websocket:{
  open(socket) { eventSockets.add(socket); socket.send(JSON.stringify({type:'connected'})); },
  close(socket) { eventSockets.delete(socket); },
  message() { /* Read-only subscription: client messages never perform actions. */ },
} });
console.log(`[task-board] running at http://${HOST}:${PORT} · timezone ${TZ} · scope ${REQUIRED_TAG || 'all'} · auth ${AUTH_USER && AUTH_PASSWORD ? 'enabled' : 'disabled'}`);
