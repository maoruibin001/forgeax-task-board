import { readyChildQueue, hasReadyConflict, directionNote, isTestTask, isArchivedTask, validClaim, verifiedTask, metricMatch, taskMetrics, taskSourceStage, sourceStageMetrics, partialProgress } from './board-selectors.js';
import { subscribeTaskEvents } from './task-events.js';

const historyLabels = {
  created: 'Created', claimed: 'Claimed', progress: 'Progress', renewed: 'Lease renewed',
  released: 'Released', blocked: 'Blocked', completed: 'Completed', updated: 'Updated',
  lease_expired: 'Lease expired', verification_recorded: 'Verification recorded',
  verification_invalidated: 'Verification invalidated',
};
const acceptanceLabels = {pending:'Pending',passed:'Passed',failed:'Failed'};
function acceptanceEditor(items=[]) { $('#acceptance-items').innerHTML=''; items.forEach(appendAcceptance); }
function appendAcceptance(item={id:crypto.randomUUID(),criterion:'',status:'pending',evidence:''}) { const row=document.createElement('div'); row.dataset.acceptanceId=item.id; row.innerHTML=`<label>Acceptance criteria<input data-criterion maxlength="500" required value="${esc(item.criterion)}"></label><div class="form-grid"><label>Acceptance result<select data-acceptance-status>${Object.entries(acceptanceLabels).map(([key,label])=>`<option value="${key}" ${key===item.status?'selected':''}>${label}</option>`).join('')}</select></label><label>Evidence<input data-acceptance-evidence maxlength="2000" value="${esc(item.evidence)}" placeholder="Actual result or link to a report or screenshot"></label></div>`; $('#acceptance-items').append(row); }
function acceptanceInput() { return [...document.querySelectorAll('[data-acceptance-id]')].map(row=>({id:row.dataset.acceptanceId,criterion:row.querySelector('[data-criterion]').value.trim(),status:row.querySelector('[data-acceptance-status]').value,evidence:row.querySelector('[data-acceptance-evidence]').value.trim()})); }
function acceptancePanel(task) { return task.acceptanceCriteria?.length?`<section class="detail-card"><div class="section-kicker">Acceptance checklist · Completion requires passing evidence</div>${task.acceptanceCriteria.map(item=>`<p><strong>${esc(acceptanceLabels[item.status]||'Review pending')} · ${esc(item.criterion)}</strong><br>${esc(item.evidence||'No acceptance evidence recorded')}</p>`).join('')}<small>Block the task and ask the personal agent to review any untested or failed criteria. Review the cited evidence even when a criterion is marked passed.</small></section>`:''; }
const initialTag = new URLSearchParams(location.search).get('tag')?.trim().toLowerCase() || '';
const initialPerson = new URLSearchParams(location.search).get('person')?.trim().toLowerCase() || '';
const initialView = new URLSearchParams(location.search).get('view') === 'timeline' ? 'timeline' : 'board';
const state = { detailOpen: false, tasks: [], recent: [], tags: [], people: [], currentTask: null, filter: initialTag ? 'all' : 'p0p1', view: initialView, scopeTag: initialTag, scopePerson: initialPerson, sourceAt: null, available: false, error: '', requiredTag: '', readyExpanded: false, includeTests: false, includeArchives: false, metric: '' };
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;' }[c]));
const safeHref = (value) => /^(javascript|data|vbscript):/i.test(String(value ?? '').trim()) ? '#' : esc(value);
const labels = { inbox:'To do', ready:'Ready to claim', claimed:'Claimed', blocked:'Blocked', done:'Completed', cancelled:'Canceled' };
const priorities = { urgent:'Urgent', high:'High', normal:'Normal', low:'Low' };
const columns = ['inbox','ready','claimed','blocked','done','cancelled'];
const resourceKinds = { requirement:'Requirements', bug:'Bug report', acceptance_doc:'Acceptance document', acceptance_artifact:'Acceptance artifact' };
const verificationLabels = {pending:'Verification pending',verified:'Verified',failed:'Verification failed',insufficient:'Insufficient evidence',invalidated:'Verification invalidated'};
function verificationBadge(task) { const status = task.verification?.status || 'pending'; return `<span class="verification-badge verification-${esc(status)}">${esc(verificationLabels[status] || 'Unknown verification status')}</span>`; }
function verificationPanel(task) {
  const v = task.verification || {status:'pending'};
  return `<section class="detail-card verification-panel"><div class="section-heading"><h3>Post-delivery verification</h3>${verificationBadge(task)}</div><p>Verify the actual result and record evidence after the original acceptance checklist passes. Earlier completed tasks retain their original acceptance records and require separate verification.</p>${v.at ? `<div class="verification-record"><strong>${esc(v.reviewer)} · ${formatDate(v.at)}</strong><p>${esc(v.evidence)}</p>${v.reason ? `<p class="danger-text">${esc(v.reason)}${v.invalidatedAt ? ` · ${formatDate(v.invalidatedAt)}` : ''}</p>` : ''}<small>Review the evidence in this signed record. Previous verification results remain in history.</small></div>` : '<p>No independent verification recorded. Existing acceptance and history records are available.</p>'}<form id="verification-form" class="verification-form"><input type="hidden" name="basis" value="${esc(task.verificationBasis)}"><div class="form-grid"><label>Verification result<select name="status"><option value="verified">Verified</option><option value="failed">Verification failed</option><option value="insufficient">Insufficient evidence</option><option value="pending">Reset to verification pending</option></select></label><label>Reviewer<input name="reviewer" required maxlength="200" placeholder="Name of the reviewer or organization that performed the checks"></label></div><label>Evidence / Reason<textarea name="evidence" required maxlength="4000" rows="3" placeholder="Enter verification results or links to reports or screenshots. Explain any failure or missing evidence."></textarea></label><small>${task.status === 'done' ? 'Failed verification or insufficient evidence keeps the completion history and removes the task from the verified count. Set the task to Blocked if it needs rework.' : 'Complete the acceptance checklist and finish the task before verifying it. You can reset verification to pending.'} Changing the result or acceptance criteria invalidates verification. Descriptions, tags, and lease renewals leave it valid.</small><p id="verification-feedback" role="status"></p><button class="primary" type="submit">Save verification</button></form></section>`;
}
async function submitVerification(e) {
  e.preventDefault(); const form = e.currentTarget; const fields = new FormData(form);
  const button = form.querySelector('button[type="submit"]'); button.disabled = true;
  try {
    state.currentTask = await api(`/api/tasks/${state.currentTask.id}/verification`, {method:'POST', body:JSON.stringify({status:fields.get('status'),reviewer:fields.get('reviewer'),evidence:fields.get('evidence'),expectedBasis:fields.get('basis')})});
    await refresh(); toast('Verification saved', verificationLabels[state.currentTask.verification.status]);
  } catch (error) { const feedback = document.querySelector('#verification-feedback'); if (feedback) { feedback.className = 'danger-text'; feedback.textContent = error.message; } }
  finally { button.disabled = false; }
}
const sourceStageLabels = {merged:'Source merged',partial:'Partially merged',pending:'Pending merge',unknown:'Unknown'};
function sourceStageOverview(list) {
  const counts = sourceStageMetrics(list);
  return `<section class="source-stages" aria-label="Source merge stage" data-source-at="${esc(state.sourceAt)}" data-source-total="${counts.total}"><div class="source-stage-heading"><strong>Source merge stage</strong><small>Current selection · Across ${counts.total} original tasks</small></div><div class="source-stage-metrics">${Object.entries(sourceStageLabels).map(([stage,label])=>`<div data-source-stage="${stage}"><span>${label}</span><strong>${counts[stage]}</strong></div>`).join('')}</div><p>Each original task is counted once by its stage tags. Missing or conflicting tags are unknown. Review the original evidence for completion, verification, and claims separately.</p><details class="metric-details source-stage-details"><summary>View source stages and evidence (${counts.total} tasks)</summary><p>stage-merged = merged. stage-partially-merged = partially merged. stage-merge = pending merge. Other stage tags provide context. Each task appears in one stage using the same filtered ID set and snapshot time.</p><div class="metrics-table-wrap"><table><caption>Source stage breakdown · Source ${formatDate(state.sourceAt)}</caption><thead><tr><th>Original task</th><th>Recorded stage / Original tags</th><th>Original evidence</th></tr></thead><tbody>${list.length ? list.map(t=>{
    const source = taskSourceStage(t); const resources = t.resources || [];
    return `<tr data-source-task-id="${esc(t.id)}" data-source-task-stage="${source.stage}"><td><button class="inline-task-link" data-open-task="${esc(t.id)}">${esc(t.title)}</button><small>${esc(t.id)}</small></td><td>${sourceStageLabels[source.stage]}<small>${esc(source.tags.join(' · ') || 'No stage tags')}</small>${source.reason ? `<small>${esc(source.reason)}</small>` : ''}</td><td><button class="inline-task-link" data-open-task="${esc(t.id)}">View task and evidence (${resources.length})</button>${resources.length ? `<details class="source-evidence"><summary>View linked resources</summary><ul>${resources.map(r=>`<li><a href="${safeHref(r.url)}" data-preview-resource>${esc(r.title || r.url)}</a><small>${esc(r.url)}</small></li>`).join('')}</ul></details>` : '<small>No linked resources. Evidence is unknown</small>'}</td></tr>`;
  }).join('') : '<tr><td colspan="3">No tasks match the current filters.</td></tr>'}</tbody></table></div></details></section>`;
}
function renderProgressOverview(list) {
  const at = Date.parse(state.sourceAt); const global = population();
  const work = partialProgress(list, state.tasks);
  const m = taskMetrics(list, at); const g = taskMetrics(global, at);
  const ratio = count => m.total ? `${(100 * count / m.total).toFixed(1)}%` : '0.0%';
  const metrics = [['total','Total tasks',m.total],['done','Completed',m.done],['claimed','Active claims',m.claimed],['verified','Verified · Independent stage',m.verified]];
  $('#progress-overview').innerHTML = `<div class="overview-heading"><div><div class="eyebrow">PROGRESS / Current selection</div><h2>Task progress overview</h2></div><small>Source ${formatDate(state.sourceAt)}</small></div><div class="overview-grid"><div class="completion-donut" style="--completion:${m.total ? m.done/m.total*100 : 0}%" role="img" aria-label="Completed ${m.done} / ${m.total}, ${ratio(m.done)}"><div><strong>${ratio(m.done)}</strong><span>Completion rate</span></div></div><div class="overview-metrics">${metrics.map(([key,label,value])=>`<div class="overview-metric metric-${key}" data-metric="${key}"><span>${label}</span><strong>${value}</strong><div class="metric-track" aria-hidden="true"><i style="width:${m.total ? value/m.total*100 : 0}%"></i></div><small>${key === 'total' ? `Main ${m.main} / Subtasks ${m.child}` : `${ratio(value)} · of filtered tasks`}</small></div>`).join('')}</div></div><section class="registered-progress" aria-label="Recorded work progress, including partial progress"><h3>Recorded work progress · ${work.mean === null ? 'Unknown' : work.mean.toFixed(1)+'%'}</h3><progress max="100" value="${work.mean ?? 0}"></progress><p>Total percentage ${work.sum} ÷ ${work.denominator} tasks with progress values. This unweighted average shows reported progress.</p><small>Eligible tasks ${work.eligible} of which have missing or invalid values ${work.unknown} (excluded from the average).0% ${work.zeros} tasks (start status unknown), 1–99% reported ${work.partial} tasks, 100% reported and completion pending ${work.unaccepted100} tasks. Excluded ${work.containers} containers and ${work.cancelled} canceled tasks. Counts cover the filtered task IDs only.</small></section><p class="overview-execution">Of ${m.claimed} active claims, ${m.reported} have progress reports and ${m.unknown} are awaiting a report. Leases and reports do not indicate whether a process is currently running.</p><div class="overview-global">Global (${state.requiredTag ? `Instance #${esc(state.requiredTag)}` : 'Authorized instance scope'}) total ${g.total} · Completed ${g.done} · Active claims ${g.claimed} · Verified ${g.verified} (main ${g.main} / Subtasks ${g.child})</div><small class="overview-footnote">Main tasks and subtasks each count once. Containers count by their own status. Verified tasks are included in the completed total. Historical archives ${state.includeArchives ? 'included' : `excluded ${state.tasks.filter(isArchivedTask).length} tasks`} (identified by archive tags). Test tasks ${state.includeTests ? 'included' : `excluded ${state.tasks.filter(isTestTask).length} tasks`}.</small>${sourceStageOverview(list)}<section class="registered-progress"><h3>Recent recorded progress changes</h3><small>Includes changes to progress, delivery, acceptance, or stage. Events such as read, processed, renewals, and ordinary updates are excluded. Unrecorded sources are shown as unknown.</small>${list.filter(t=>t.latestMeaningfulProgress).sort((a,b)=>Date.parse(b.latestMeaningfulProgress.at)-Date.parse(a.latestMeaningfulProgress.at)).slice(0,5).map(t=>{const e=t.latestMeaningfulProgress;return `<p><button class="inline-task-link" data-open-task="${esc(t.id)}">${esc(t.title)}</button> · ${formatDate(e.at)} · ${e.kind==='registered-percentage' ? `Recorded progress ${e.before ?? 'Unknown'}→${e.after}%` : `Recorded field changes ${esc(e.change.fields.join('/'))}`}<br><small>Source · ${esc(e.source||'Unknown (unrecorded)')} · ${esc(e.actor)} · ${esc(e.note)}</small></p>`;}).join('')||(state.tasks.some(t=>'latestMeaningfulProgress' in t)?'<p>This snapshot has no confirmed progress changes.</p>':'<p>Recent progress data is still loading. Reported progress and subtask totals are available from existing fields.</p>')}</section><details class="metric-details"><summary>View counting rules and task breakdown (${list.length} tasks)</summary><p>Filters match each task individually by tag, person, priority, search, date, and verification stage. Global totals share the test/archive toggles and authorized scope. Claims are active when the lease has yet to expire at the snapshot time. Task status and verification stage appear separately.</p><div class="metrics-table-wrap"><table><caption>Current selection · Source ${formatDate(state.sourceAt)}</caption><thead><tr><th>Original task</th><th>Type</th><th>Original status</th><th>Verification stage</th><th>Current claim report</th></tr></thead><tbody>${list.length ? list.map(t=>`<tr><td><button class="inline-task-link" data-open-task="${esc(t.id)}">${esc(t.title)}</button><small>${esc(t.id)}</small></td><td>${t.parentTaskId ? 'Subtask' : 'Main task'}</td><td>${esc(labels[t.status] || t.status)}</td><td>${verificationBadge(t)}</td><td>${isClaimed(t) ? (t.latestReport?.type === 'progress' ? `Reported ${t.latestReport.progress ?? 'Unknown'}%` : 'No report for this claim') : 'No active claim'}</td></tr>`).join('') : '<tr><td colspan="5">No tasks match the current filters.</td></tr>'}</tbody></table></div></details>`;
}

async function api(path, options) {
  let response;
  try {
    response = await fetch(path, {
      cache: 'no-store', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', 'x-task-board-display': 'english' },
      ...options,
    });
  } catch {
    throw new Error('Could not reach the Task Center. Refresh and retry.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || 'The Task Center request failed. Refresh and retry.');
  return data;
}
function scopedPath(path, includePerson = true) { const url = new URL(path, location.origin); if (state.scopeTag) url.searchParams.set('tag', state.scopeTag); if (includePerson && state.scopePerson) url.searchParams.set('person', state.scopePerson); return `${url.pathname}${url.search}${url.hash}`; }
function boardLocation() {
  const url = new URL(location.href);
  if (state.view === 'timeline') url.searchParams.set('view', 'timeline');
  else url.searchParams.delete('view');
  return url.pathname + url.search;
}
function tagsWithScope(tags) { const result = [...new Map((tags || []).map(tag => [String(tag).trim().toLowerCase(), String(tag).trim()])).values()].filter(Boolean); if (state.scopeTag && !result.some(tag => tag.toLowerCase() === state.scopeTag)) result.push(state.scopeTag); return result; }
function toast(title, message = '') { const el = document.createElement('div'); el.className = 'toast'; el.innerHTML = `<strong>${esc(title)}</strong><small>${esc(message)}</small>`; $('#toasts').append(el); setTimeout(() => el.remove(), 4200); }
function formatDate(value, withTime = true) { if (!value) return 'No deadline'; const d = new Date(value); return d.toLocaleString('en-US', { month:'short', day:'numeric', ...(withTime ? { hour:'2-digit', minute:'2-digit', second:'2-digit' } : {}) }); }
function isOverdue(t) { return t.deadline && Date.parse(t.deadline) < Date.now() && !['done','cancelled'].includes(t.status); }
function searchableText(t) { return `${t.id} ${t.title} ${t.description} ${(t.tags || []).join(' ')} ${(t.people || []).join(' ')} ${t.projectSlug} ${(t.resources || []).map(x => `${x.title} ${x.url} ${x.note}`).join(' ')}`.toLowerCase(); }
function isClaimed(t) { return validClaim(t, Date.parse(state.sourceAt)); }
function population() { return state.tasks.filter(t => (state.includeTests || !isTestTask(t)) && (state.includeArchives || !isArchivedTask(t))); }
function inScope(t) { return (!state.scopeTag || (t.tags || []).some(tag => tag.toLowerCase() === state.scopeTag)) && (!state.scopePerson || (t.people || []).some(person => person.toLowerCase() === state.scopePerson)); }
function visibleTasks() {
  let list = population().filter(inScope).filter(t => metricMatch(t, state.metric, Date.parse(state.sourceAt)));
  const q = $('#search').value.trim().toLowerCase();
  const p = $('#priority-filter').value;
  if (q) list = list.filter(t => searchableText(t).includes(q));
  // Searching an ID still searches children, while respecting every visible filter.
  if (p === 'p0p1') list = list.filter(t => (t.tags || []).some(tag => /^p[01]$/i.test(tag)));
  else if (p) list = list.filter(t => t.priority === p);
  if (state.filter === 'overdue') list = list.filter(isOverdue);
  if (state.filter === 'today') list = list.filter(t => t.deadline && new Date(t.deadline).toDateString() === new Date().toDateString());
  return list;
}
function agentMeta(t) {
  const c = t.claim; const a = t.assignee;
  if (!c && !a) return '';
  const name = c ? (a?.id === c.agentId ? a.name || c.agentId : c.agentId) : a?.name || a?.id;
  return `<span class="agent-pill">${c ? 'Claimed by' : 'Last worker'} · ${esc(name || 'Unknown')}</span>`;
}
function taskId(t) { return `<div class="task-id" title="${esc(t.id)}">ID · ${esc(t.id)}</div>`; }
function readyConflictMarkup(t) { return hasReadyConflict(t) ? `<div class="ready-conflict"><strong>Status needs review · ready still has a blocker</strong><span>${esc(t.blockedReason)}</span><small>Review the original task details and dependencies before claiming.</small></div>` : ''; }
function renderReadyQueue(list) {
  const queue = readyChildQueue(population(), list);
  $('#ready-panel').classList.toggle('hidden', queue.selected.length === 0 && queue.outsideCount === 0);
  $('#ready-panel').classList.toggle('compact-panel', queue.selected.length === 0);
  $('#ready-count').textContent = queue.selected.length;
  $('#ready-subtitle').textContent = `Current selection ${queue.selected.length} tasks · Global ${queue.globalCount} tasks · Outside filters ${queue.outsideCount} tasks${queue.conflictCount ? `. Of these, ${queue.conflictCount} need status review.` : ''}.`;
  $('#show-all-ready').classList.toggle('hidden', queue.outsideCount === 0);
  const shown = state.readyExpanded ? queue.selected : queue.selected.slice(0, 6);
  $('#ready-tasks').innerHTML = shown.map(t => {
    const parent = state.tasks.find(task => task.id === t.parentTaskId);
    return `<article class="ready-card" data-ready-id="${esc(t.id)}"><div class="task-top"><button class="claim-title" data-open-task="${esc(t.id)}">${esc(t.title)}</button><span class="priority priority-${t.priority}">${priorities[t.priority]}</span></div>${taskId(t)}<div class="claim-parent">Parent direction ${parent ? `<button class="inline-task-link" data-open-task="${esc(parent.id)}">${esc(parent.title)}</button> · ${labels[parent.status]}` : 'Outside the authorized instance scope'}</div><div class="task-meta"><span class="status-badge status-ready">Original status ready</span>${(t.people || []).map(person => `<span class="person-tag">👤 ${esc(person)}</span>`).join('')}${(t.tags || []).map(tag => `<span class="tag">#${esc(tag)}</span>`).join('')}</div>${readyConflictMarkup(t)}${t.description ? `<details class="ready-description"><summary>Original description and dependencies</summary><p>${esc(t.description)}</p></details>` : '<small class="ready-no-description">No description provided. Open task details to review acceptance.</small>'}<button class="inline-task-link ready-detail" data-open-task="${esc(t.id)}">View original subtask →</button></article>`;
  }).join('');
  $('#toggle-ready').classList.toggle('hidden', queue.selected.length <= 6);
  $('#toggle-ready').textContent = state.readyExpanded ? `Collapse list (${queue.selected.length} tasks)` : `Show all ${queue.selected.length} tasks (showing ${shown.length})`;
  $('#toggle-ready').setAttribute('aria-expanded', String(state.readyExpanded));
}
function stageMarkup(t) {
  const h=t.blockPolicy?.handoff;if(!h)return '';
  const names={source_adoption:'Source adoption',normal_acceptance:'Acceptance',implementation:'Continue implementation'};
  const owners={workbench:'Workbench adoption window',product:'Product adoption window',execution:'Original responsibility chain'};
  const states={admission_wait:'Awaiting admission review before dispatch',capacity_wait:'Awaiting admission capacity before dispatch',waiting_source_terminal:'Awaiting current stage delivery',waiting_prerequisites:'Prerequisites pending',eligible:'Ready for handoff',handling:'Handoff consumption recorded',dispatch_unknown:'Dispatch awaiting reconciliation',awaiting_first_action:'Awaiting first action',first_action_confirmed:'Claim linked to first action',awaiting_original_session:'Awaiting continuation by original session',blocked_source_gate:'Original stage gate failed',blocked_target_gate:'Next stage gate failed',blocked:'Handoff blocked'};
  return `<div class="stage-handoff"><strong>Next stage ${esc(names[h.spec?.nextStage]||'Pending review')}</strong><span>Owner ${esc(owners[h.spec?.responsible]||'Pending review')} · ${esc(states[h.state]||'Pending review')}</span>${h.exception?`<strong class="danger-text">Handoff issue requires action by ${esc(owners[h.exception.responsible]||'original owner')}</strong>`:''}<small>Sending, receiving, processing, and execution are recorded separately.</small></div>`;
}
function progressMarkup(t) {
  const report = t.latestReport;
  return `<div class="task-progress">${report ? `<strong>${report.progress === undefined ? esc(labels[t.status] || t.status) : `Progress recorded ${esc(report.progress)}%`}</strong><span>${esc(report.note || 'No progress note')}</span><small>Reported ${formatDate(report.at)}</small>` : '<strong>No progress report for this claim</strong>'}<small>Task updated ${formatDate(t.updatedAt)}</small>${t.claim ? `<small>Claimed ${formatDate(t.claim.claimedAt)} · Lease expires ${formatDate(t.claim.leaseUntil)}</small>` : ''}${t.status === 'blocked' ? `<span class="danger-text">Blocker ${esc(t.blockedReason)}</span><span>Classification ${esc(t.blockedKind || 'unclassified')} · Responsible role ${esc(t.blockPolicy?.owner || 'unknown')}</span>${t.blockPolicy?.alert ? '<strong class="danger-text">Stage 1 gate alert · Pending</strong>' : ''}${t.blockPolicy?.escalation ? `<strong class="danger-text">SLA Escalated ${esc(t.blockPolicy.escalation.kind)} · ${formatDate(t.blockPolicy.escalation.at)}</strong><small>Processing is recorded. Delivery to the owner and clearance are still unconfirmed.</small>` : ''}` : ''}${stageMarkup(t)}</div>`;
}
function childSummary(parent, matched) {
  const children = population().filter(t => t.parentTaskId === parent.id);
  if (!children.length) return '';
  const childWork = partialProgress(children, state.tasks);
  const selected = children.filter(t => matched.has(t.id));
  const preview = [...selected].sort((a,b) => Number(isClaimed(b)) - Number(isClaimed(a)) || Number(b.status === 'blocked') - Number(a.status === 'blocked')).slice(0, 3);
  return `<div class="child-summary"><strong>All subtasks · ${children.length} tasks</strong><span>Reported subtask progress ${childWork.mean === null ? 'Unknown' : childWork.mean.toFixed(1)+'%'} · Task completion pending ${children.filter(t=>t.status!=='done').length}  subtasks. Parent acceptance is tracked separately.</span><span>ready ${children.filter(t => t.status === 'ready').length} · Active claims ${children.filter(isClaimed).length} · Completed ${children.filter(t => t.status === 'done').length} · Blocked ${children.filter(t => t.status === 'blocked').length}</span><small>Matches current filters ${selected.length} tasks. Parent status remains“${esc(labels[parent.status])}”</small>${preview.map(t => `<button class="child-preview" data-open-task="${esc(t.id)}"><span>${esc(t.title)}</span><small>${labels[t.status]} · ${t.latestReport?.progress === undefined ? 'No progress report' : `recorded ${t.latestReport.progress}%`}</small></button>`).join('')}${selected.length > preview.length ? `<small>Remaining ${selected.length-preview.length}  subtasks are listed in the main task.</small>` : ''}</div>`;
}
function card(t, matched = new Set()) {
  const overdue = isOverdue(t);
  const context = !matched.has(t.id);
  return `<article class="task-card" data-id="${esc(t.id)}" tabindex="0" aria-label="View ${esc(t.title)}"><div class="task-top"><div>${context ? '<small class="context-label">Related main task · Outside current filters</small>' : ''}<div class="task-title">${esc(t.title)}</div>${taskId(t)}</div><span class="priority priority-${t.priority}">${(t.tags || []).find(tag => /^p[01]$/i.test(tag))?.toUpperCase() || priorities[t.priority]}</span></div>${directionNote(t, state.tasks) ? `<p class="direction-note">${esc(directionNote(t, state.tasks))}</p>` : ''}${t.description ? `<div class="task-desc">${esc(t.description)}</div>` : ''}<div class="task-meta">${t.deadline ? `<span class="deadline ${overdue ? 'overdue' : ''}">◷ ${formatDate(t.deadline)}</span>` : ''}${t.projectSlug ? `<span class="tag">${esc(t.projectSlug)}</span>` : ''}${(t.people || []).map(x => `<span class="person-tag">👤 ${esc(x)}</span>`).join('')}${(t.tags || []).slice(0,2).map(x => `<span class="tag">#${esc(x)}</span>`).join('')}${agentMeta(t)}${verificationBadge(t)}</div>${t.claim || t.latestReport ? progressMarkup(t) : ''}${childSummary(t, matched)}</article>`;
}
function renderOverview(list) {
  const global = population(); const claimed = global.filter(isClaimed); const selectedClaims = list.filter(isClaimed);
  const mainCount = items => items.filter(t => !t.parentTaskId).length;
  $('#stat-ready').textContent = readyChildQueue(global, list).selected.length;
  $('#stat-overdue').textContent = list.filter(isOverdue).length;
  $('#stat-claimed').textContent = selectedClaims.length;
  $('#stat-today').textContent = list.filter(t => !['done','cancelled'].includes(t.status) && t.deadline && new Date(t.deadline).toDateString() === new Date().toDateString()).length;
  $('#nav-count').textContent = list.length;
  renderProgressOverview(list);
  const filters = [state.metric ? $('#metric-filter').selectedOptions[0].textContent : '', state.scopeTag ? `tags #${state.scopeTag}` : 'All tags', state.scopePerson ? `Person ${state.scopePerson}` : 'All people', $('#priority-filter').selectedOptions[0].textContent, $('#search').value.trim() ? 'Search active' : '', ['overdue','today'].includes(state.filter) ? (state.filter === 'overdue' ? 'Overdue' : 'Due today') : ''].filter(Boolean).join(' · ');
  $('#scope-summary').innerHTML = `<strong>Current selection · ${esc(filters)}</strong><span>Main tasks ${mainCount(list)} · Subtasks ${list.length-mainCount(list)} · Active claims ${selectedClaims.length} (main ${mainCount(selectedClaims)} / Subtasks ${selectedClaims.length-mainCount(selectedClaims)})</span><span>Global${state.requiredTag ? ` (instance #${esc(state.requiredTag)})` : ' (authorized instance scope)'} · Main tasks ${mainCount(global)} · Subtasks ${global.length-mainCount(global)} · Active claims ${claimed.length} (main ${mainCount(claimed)} / Subtasks ${claimed.length-mainCount(claimed)})</span>`;
  $('#claims-subtitle').textContent = `Current selection ${selectedClaims.length} tasks · Outside filters ${claimed.length-selectedClaims.length} tasks. Claim and progress records do not measure live execution.`;
  $('#claims-count').textContent = selectedClaims.length;
  $('#claims-panel').classList.toggle('hidden', selectedClaims.length === 0 && claimed.length === 0);
  $('#claims-panel').classList.toggle('compact-panel', selectedClaims.length === 0);
  $('#show-all-claims').classList.toggle('hidden', claimed.length === selectedClaims.length);
  $('#active-claims').innerHTML = selectedClaims.map(t => {
    const parent = global.find(x => x.id === t.parentTaskId);
    return `<article class="claim-card"><button class="claim-title" data-open-task="${esc(t.id)}">${esc(t.title)}</button>${taskId(t)}<div class="task-meta"><span>${t.parentTaskId ? 'Subtask' : 'Main task'}</span>${agentMeta(t)}</div>${t.parentTaskId ? `<div class="claim-parent">Main task ${parent ? `<button class="inline-task-link" data-open-task="${esc(parent.id)}">${esc(parent.title)}</button> · ${labels[parent.status]}` : 'Outside the authorized instance scope'}</div>` : ''}${progressMarkup(t)}</article>`;
  }).join('');
}
function renderSource() {
  const available = state.available;
  $('#data-status').textContent = available ? `Task source /api/board · Read at ${formatDate(state.sourceAt)} · Totals follow the current filters. Main tasks/subtasks are counted individually.` : `Task source unavailable. ${state.error || 'Initial load pending'}. ${state.sourceAt ? `Last successful read ${formatDate(state.sourceAt)}. Previous results are hidden.` : 'No successful read yet.'} Refresh to retry.`;
  $('#data-status').classList.toggle('unavailable', !available);
  $('#connection-label').textContent = available ? 'Task source available' : 'Task source unavailable';
  document.querySelector('.connection i').style.background = available ? 'var(--accent)' : 'var(--red)';
  $('#server-time').textContent = available ? formatDate(state.sourceAt) : 'Unavailable';
}
function syncNavigation() { document.querySelectorAll('.nav').forEach(x => x.classList.toggle('active', x.dataset.view === state.view)); document.querySelectorAll('.side-link').forEach(x => x.style.color = x.dataset.filter === state.filter ? 'var(--accent)' : ''); }
function renderRecent() { $('#recent-tasks').innerHTML = state.recent.length ? state.recent.map((t, index) => `<button class="recent-task ${state.currentTask?.id === t.id ? 'active' : ''}" data-recent-id="${esc(t.id)}"><span class="recent-index">0${index + 1}</span><span><strong>${esc(t.title)}</strong><small>${labels[t.status]} · ${formatDate(t.updatedAt, false)}</small></span></button>`).join('') : '<div class="recent-empty">No recent main tasks</div>'; }
function renderScope() {
  $('#page-title').textContent = state.scopeTag ? `#${state.scopeTag} Task Board` : 'Task Center';
  $('#page-subtitle').textContent = state.scopePerson ? `Showing tasks with ${state.scopePerson} as a collaborator.` : state.scopeTag ? `Viewing and creating tasks tagged #${state.scopeTag}.` : 'Organize work for yourself and your agents.';
  $('#board-subtitle').textContent = 'Each populated main-task status has its own row. Claimable subtasks are listed above. Related main tasks are excluded from filter counts.';
  document.title = state.scopeTag ? `#${state.scopeTag} Task Board · ForgeaX` : 'Task Board · ForgeaX';
}
function renderTagOptions() {
  const options = state.tags.map(({ tag, count }) => `<option value="${esc(tag)}">#${esc(tag)}(${count})</option>`).join('');
  const missing = state.scopeTag && !state.tags.some(item => item.tag === state.scopeTag) ? `<option value="${esc(state.scopeTag)}">#${esc(state.scopeTag)}(${state.available ? 0 : 'Count unknown'})</option>` : '';
  $('#tag-filter').innerHTML = `<option value="">All tags</option>${missing}${options}`;
  $('#tag-filter').value = state.scopeTag;
}
function renderPeopleOptions() {
  const options = state.people.map(({ person, count }) => `<option value="${esc(person.toLowerCase())}">${esc(person)}(${count})</option>`).join('');
  const missing = state.scopePerson && !state.people.some(item => item.person.toLowerCase() === state.scopePerson) ? `<option value="${esc(state.scopePerson)}">${esc(state.scopePerson)}(${state.available ? 0 : 'Count unknown'})</option>` : '';
  $('#person-filter').innerHTML = `<option value="">All people</option>${missing}${options}`;
  $('#person-filter').value = state.scopePerson;
}
function render() {
  renderSource();
  const list = visibleTasks(); const matched = new Set(list.map(t => t.id));
  const parents = state.tasks.filter(t => !t.parentTaskId && (matched.has(t.id) || state.tasks.some(child => child.parentTaskId === t.id && matched.has(child.id))));
  // A child remains visible even when its parent is outside the authorized instance.
  const entries = [...parents, ...list.filter(t => t.parentTaskId && !state.tasks.some(parent => parent.id === t.parentTaskId))];
  if (state.available) {
    renderOverview(list);
    renderReadyQueue(list);
    $('#board-heading').classList.toggle('hidden', list.length === 0);
    $('#board').innerHTML = list.length ? columns.map(status => {
      const items = entries.filter(t => t.status === status);
      if (!items.length) return '';
      const label = status === 'inbox' ? 'Direction management · To do' : status === 'ready' ? 'Main task ready to claim' : labels[status];
      return `<section class="column" data-status="${status}" aria-label="${label}"><div class="column-head"><span class="dot ${status === 'claimed' ? 'urgent' : status === 'done' ? 'normal' : 'high'}"></span><strong>${label}</strong><b>${items.length}</b></div><div class="column-body">${items.map(t => card(t, matched)).join('')}</div></section>`;
    }).join('') : '<div class="empty board-empty" role="status">No tasks match. Adjust the filters or search.</div>';
    document.querySelectorAll('.task-card').forEach(el => {
      el.addEventListener('click', e => { if (!e.target.closest('button')) void openDetail(el.dataset.id); });
      el.addEventListener('keydown', e => { if (e.target === el && ['Enter',' '].includes(e.key)) { e.preventDefault(); void openDetail(el.dataset.id); } });
    });
    document.querySelectorAll('[data-open-task]').forEach(el => el.onclick = e => { e.stopPropagation(); void openDetail(el.dataset.openTask); });
    const dated = list.filter(t => t.deadline).sort((a,b) => Date.parse(a.deadline)-Date.parse(b.deadline));
    $('#timeline').innerHTML = dated.length ? dated.map(t => `<div class="timeline-item"><div class="timeline-date">${formatDate(t.deadline)}</div><button class="timeline-card" data-id="${esc(t.id)}"><div class="task-title">${esc(t.title)}</div>${taskId(t)}<span>${t.parentTaskId ? 'Subtask' : 'Main task'} · ${labels[t.status]}</span></button></div>`).join('') : '<div class="empty">No tasks with deadlines match the current filters.</div>';
    document.querySelectorAll('.timeline-card').forEach(el => el.onclick = () => void openDetail(el.dataset.id));
    state.recent = [...parents].sort((a,b) => {
      const latest = t => Math.max(Date.parse(t.updatedAt), ...list.filter(child => child.parentTaskId === t.id).map(child => Date.parse(child.updatedAt)));
      return latest(b)-latest(a);
    }).slice(0,3);
    state.tags = [...new Set(population().filter(t => !state.scopePerson || (t.people || []).some(p => p.toLowerCase() === state.scopePerson)).flatMap(t => t.tags || []).map(t => t.toLowerCase()))].map(tag => ({tag,count:population().filter(t => (t.tags || []).some(x => x.toLowerCase() === tag) && (!state.scopePerson || (t.people || []).some(p => p.toLowerCase() === state.scopePerson))).length})).sort((a,b) => b.count-a.count || a.tag.localeCompare(b.tag));
    const scoped = population().filter(t => !state.scopeTag || (t.tags || []).some(tag => tag.toLowerCase() === state.scopeTag));
    state.people = [...new Set(scoped.flatMap(t => t.people || []).map(p => p.toLowerCase()))].map(person => ({person,count:scoped.filter(t => (t.people || []).some(p => p.toLowerCase() === person)).length})).sort((a,b) => b.count-a.count || a.person.localeCompare(b.person));
  } else {
    ['stat-ready','stat-overdue','stat-claimed','stat-today','nav-count'].forEach(id => $('#'+id).textContent = '—');
    $('#progress-overview').innerHTML = '<p class="danger-text">Task overview unavailable. Refresh to retry.</p>';
    $('#scope-summary').textContent = 'Filtered and global totals are unavailable.';
    $('#ready-panel').classList.add('hidden'); $('#claims-panel').classList.add('hidden'); $('#board-heading').classList.add('hidden');
    $('#claims-subtitle').textContent = 'Active claims are unavailable.';
    $('#show-all-claims').classList.add('hidden');
    $('#ready-count').textContent = '—';
    $('#ready-subtitle').textContent = 'Ready subtasks are unavailable.';
    $('#show-all-ready').classList.add('hidden'); $('#toggle-ready').classList.add('hidden');
    $('#ready-tasks').innerHTML = '<div class="empty">Task source unavailable. Previous results are hidden.</div>';
    $('#active-claims').innerHTML = $('#board').innerHTML = $('#timeline').innerHTML = '<div class="empty">Task source unavailable. Previous results are hidden.</div>';
    state.recent = []; state.tags = []; state.people = [];
  }
  $('#board-view').classList.toggle('hidden', state.view !== 'board'); $('#timeline-view').classList.toggle('hidden', state.view !== 'timeline'); $('#task-detail-view').classList.toggle('hidden', !state.detailOpen);
  if (state.detailOpen && state.currentTask) { if (state.available) renderDetail(); else $('#detail-content').innerHTML = '<div class="empty">Task source unavailable. Refresh to check the details.</div>'; }
  renderScope(); renderTagOptions(); renderPeopleOptions(); renderRecent(); syncNavigation();
}
let refreshSequence = 0;
async function refresh() {
  const sequence = ++refreshSequence;
  try {
    const [snapshot, detail] = await Promise.all([api('/api/board'), state.currentTask?.id ? api(`/api/tasks/${encodeURIComponent(state.currentTask.id)}`) : Promise.resolve(null)]);
    if (sequence !== refreshSequence) return;
    if (!Array.isArray(snapshot.tasks) || !snapshot.sourceAt) throw new Error('Invalid task snapshot');
    state.tasks = snapshot.tasks; state.sourceAt = snapshot.sourceAt; state.requiredTag = snapshot.requiredTag || ''; state.available = true; state.error = '';
    document.dispatchEvent(new Event('task-board:refresh'));
    if (detail && state.currentTask?.id === detail.id) state.currentTask = detail;
  } catch (error) {
    if (sequence !== refreshSequence) return;
    state.available = false; state.error = error.message;
  }
  render();
}
async function configureSession() { try { const session = await api('/api/session'); $('#logout-btn').classList.toggle('hidden', !session.authEnabled); } catch {} }
async function logout() { try { await fetch('/api/logout', { method:'POST' }); } finally { const next = `${location.pathname}${location.search}${location.hash}`; location.replace(`/login?next=${encodeURIComponent(next)}`); } }
let detailSequence = 0;
let detailOpener;
let detailScroll = 0;
async function openDetail(id, updateHash = true) {
  if (!id) return;
  if (!state.detailOpen) { detailOpener = document.activeElement; detailScroll = window.scrollY; }
  state.detailOpen = true;
  const sequence = ++detailSequence;
  state.currentTask = null;
  if (updateHash) history.replaceState(null, '', `${boardLocation()}#task=${encodeURIComponent(id)}`);
  $('#task-detail-view').classList.remove('hidden');
  $('#task-detail-view').scrollTop = 0;
  $('#detail-content').innerHTML = '<p role="status" class="loading">Loading task details…</p>';
  $('[data-back]').focus({preventScroll:true});
  try {
    const task = await api(`/api/tasks/${encodeURIComponent(id)}`);
    if (sequence !== detailSequence || !state.detailOpen) return;
    state.currentTask = task; renderDetail();
  } catch (error) {
    if (sequence !== detailSequence || !state.detailOpen) return;
    $('#detail-content').innerHTML = `<p role="alert" class="danger-text">Failed to load details. ${esc(error.message)}</p><button id="retry-detail" class="ghost">Retry</button>`;
    $('#retry-detail').onclick = () => void openDetail(id, false);
  }
}
function goBack() {
  ++detailSequence; state.detailOpen = false; state.currentTask = null;
  $('#task-detail-view').classList.add('hidden');
  history.replaceState(null, '', boardLocation());
  detailOpener?.isConnected && detailOpener.focus({preventScroll:true});
  window.scrollTo(0, detailScroll);
}
function closePreview() {
  $('#resource-preview').classList.add('hidden'); $('#resource-content').replaceChildren();
  previewOpener?.isConnected && previewOpener.focus({preventScroll:true});
}
let previewOpener;
async function openResource(link) {
  previewOpener = link;
  $('#resource-preview').classList.remove('hidden');
  $('#resource-title').textContent = link.textContent;
  const content = $('#resource-content'); content.replaceChildren();
  $('#close-preview').focus({preventScroll:true});
  let url;
  try { if (!link.getAttribute('href') || link.getAttribute('href') === '#') throw new Error(); url = new URL(link.getAttribute('href'), location.href); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); }
  catch { content.textContent = 'This resource cannot be previewed in the browser. Check the original path.'; return; }
  const note = document.createElement('p');
  note.textContent = `Resource URL ${url.href}. The embedded preview may require sign-in or permission from the resource owner.`;
  content.append(note);
  const status = document.createElement('p'); status.setAttribute('role', 'status'); status.textContent = 'Loading resource preview…'; content.append(status);
  const attachmentRoot = new URL('attachments/', location.href);
  if (url.origin === attachmentRoot.origin && url.pathname.startsWith(attachmentRoot.pathname)
    && /\.(?:png|jpe?g|gif|webp|avif)$/i.test(url.pathname)) {
    const image = document.createElement('img');
    image.alt = link.textContent;
    image.style.maxWidth = '100%';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => { status.textContent = 'Image preview loaded.'; };
    image.onerror = () => { status.textContent = 'Unable to load the image. Check the address and access permissions.'; };
    image.src = url.href;
    content.append(image);
    return;
  }
  const frame = document.createElement('iframe'); frame.title = link.textContent; frame.setAttribute('sandbox', ''); frame.referrerPolicy = 'no-referrer';
  frame.onload = () => { status.textContent = 'Preview request finished. Check the pane below for the resource.'; };
  frame.onerror = () => { status.textContent = 'Unable to load the resource. Check the address and access permissions.'; };
  frame.src = url.href; content.append(frame);
}
function parentOptions(selected = '', currentId = '') { return `<option value="">Main task (no parent)</option>${state.tasks.filter(t => !t.parentTaskId && t.id !== currentId && (!state.scopeTag || (t.tags || []).some(tag => tag.toLowerCase() === state.scopeTag))).map(t => `<option value="${esc(t.id)}" ${t.id === selected ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}`; }
let editingTask = null;
function openNew(parentId = '') { editingTask = null; $('#modal-title').textContent = parentId ? 'New subtask' : 'New main task'; $('#task-id').value = ''; $('#task-form').reset(); acceptanceEditor([]); $('#task-result').value=''; $('#task-status').value = 'ready'; $('#task-priority').value = 'normal'; $('#task-tags').value = state.scopeTag; $('#task-people').value = state.scopePerson; $('#task-parent').innerHTML = parentOptions(parentId); $('#task-parent').value = parentId; $('#delete-task').classList.add('hidden'); $('#modal').classList.remove('hidden'); setTimeout(() => $('#task-title').focus(), 80); }
function openEdit(id) { const t = state.currentTask?.id === id ? state.currentTask : state.tasks.find(x => x.id === id); if (!t) return; editingTask = t; $('#modal-title').textContent = t.parentTaskId ? 'Edit subtask' : 'Edit main task'; $('#task-id').value = t.id; $('#task-title').value = t.title; $('#task-description').value = t.description; acceptanceEditor(t.acceptanceCriteria||[]); $('#task-result').value=t.result||''; $('#task-status').value = t.status; $('#task-priority').value = t.priority; $('#task-deadline').value = t.deadline ? new Date(t.deadline).toISOString().slice(0,16) : ''; $('#task-project').value = t.projectSlug; $('#task-tags').value = (t.tags || []).join(', '); $('#task-people').value = (t.people || []).join(', '); $('#task-parent').innerHTML = parentOptions(t.parentTaskId || '', t.id); $('#task-parent').value = t.parentTaskId || ''; $('#delete-task').classList.remove('hidden'); $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
async function submit(e) {
  e.preventDefault();
  const id = $('#task-id').value;
  const splitList = value => value.split(',').map(item => item.trim()).filter(Boolean);
  const tags = splitList($('#task-tags').value);
  const deadline = $('#task-deadline').value;
  const input = {
    acceptanceCriteria: acceptanceInput(),
    result: $('#task-result').value.trim(),
    title: $('#task-title').value.trim(),
    description: $('#task-description').value.trim(),
    status: $('#task-status').value,
    priority: $('#task-priority').value,
    deadline: deadline ? new Date(deadline).toISOString() : null,
    projectSlug: $('#task-project').value.trim(),
    tags: editingTask && !inScope(editingTask) ? tags : tagsWithScope(tags),
    people: splitList($('#task-people').value),
    parentTaskId: $('#task-parent').value || null,
  };
  if (input.status === 'done' && input.acceptanceCriteria.some(item => item.status !== 'passed' || !item.evidence)) {
    return toast('Unable to complete task', 'Pass every criterion and record evidence. Block the task if any criterion fails.');
  }
  if (editingTask?.id === id) {
    // The form shows translations. Preserve untouched originals, including any
    // acceptance or result text used to compute a verification basis.
    for (const key of ['title', 'description', 'result']) {
      if (input[key] === String(editingTask[key] ?? '').trim()) delete input[key];
    }
    if (JSON.stringify(input.acceptanceCriteria) === JSON.stringify(editingTask.acceptanceCriteria)) {
      delete input.acceptanceCriteria;
    }
  }
  try {
    const saved = await api(id ? `/api/tasks/${id}` : scopedPath('/api/tasks'), {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(input),
    });
    const leavesPersonScope = state.scopePerson && !(saved.people || []).some(person => person.toLowerCase() === state.scopePerson);
    if (leavesPersonScope) {
      state.currentTask = null;
      state.view = 'board';
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    }
    closeModal();
    await refresh();
    toast(id ? 'Task updated' : input.parentTaskId ? 'Subtask created' : 'Main task created');
    if (!leavesPersonScope && (!id || state.detailOpen)) await openDetail(saved.id, false);
  } catch (error) {
    toast('Save failed', error.message);
  }
}
async function deleteTask() { const id = $('#task-id').value; if (!id || !confirm('Delete this task and all its subtasks?')) return; try { await api(`/api/tasks/${id}`, { method:'DELETE' }); closeModal(); goBack(); await refresh(); toast('Task deleted'); } catch (e) { toast('Delete failed', e.message); } }
function resourceCard(resource) { return `<div class="resource-item"><div><a href="${safeHref(resource.url)}" data-preview-resource>${esc(resource.title)}</a><small>${esc(resource.url)}</small>${resource.note ? `<p>${esc(resource.note)}</p>` : ''}</div><button class="icon-action danger-text" data-remove-resource="${esc(resource.id)}" title="Remove resource">×</button></div>`; }
function resourceGroup(task, kind) { const resources = task.resourcesByKind?.[kind] || []; return `<section class="resource-group"><div class="resource-group-head"><div><h4>${resourceKinds[kind]}</h4><span>${resources.length ? `${resources.length} linked` : 'No linked resources'}</span></div></div>${resources.length ? `<div class="resource-list">${resources.map(resourceCard).join('')}</div>` : ''}<form class="resource-form" data-resource-kind="${kind}"><input name="title" required placeholder="Resource name, for example PRD v2 / BUG-123" /><input name="url" required placeholder="URL or repository-relative path" /><input name="note" placeholder="Note (optional)" /><button class="ghost" type="submit">＋ Link</button></form></section>`; }
function agentPanel(task) {
  const claim = task.claim; const assignee = task.assignee; const report = task.latestReport;
  if (!claim && !assignee) return `<div class="agent-empty"><span class="agent-icon">◉</span><div><strong>No agent claim</strong><p>Opening details leaves the claim unchanged. After claiming, report progress to record the work.</p></div></div>`;
  const name = claim ? (assignee?.id === claim.agentId ? assignee.name || claim.agentId : claim.agentId) : assignee?.name || assignee?.id;
  return `<div class="agent-panel"><div class="agent-avatar">◉</div><div class="agent-info"><strong>${claim ? 'Claimed by' : 'Last worker'} · ${esc(name || 'Unknown')}</strong><span>${esc(claim?.process || assignee?.process || 'agent')} · ${esc(claim?.cwd || assignee?.cwd || 'Working directory unknown')}</span>${claim ? `<small>Lease through ${formatDate(claim.leaseUntil)} · Claimed ${formatDate(claim.claimedAt)}</small>` : ''}</div>${report?.progress === undefined ? '' : `<div class="progress-ring"><b>${report.progress}%</b><span>recorded</span></div>`}</div><div class="task-progress">${report ? `<span>${esc(report.note || 'No progress note')}</span><small>Reported ${formatDate(report.at)}</small>` : '<span>No progress report for this claim</span>'}</div>`;
}
function historyMarkup(task) { const history = [...(task.history || [])].reverse(); return history.length ? `<div class="history-list">${history.map(item => `<div class="history-item"><i class="history-dot"></i><div><strong>${esc(historyLabels[item.type] || item.type)}</strong><span>${formatDate(item.at)} · ${esc(item.actor)}</span>${item.note ? `<p>${esc(item.note)}</p>` : ''}</div>${item.progress === undefined ? '' : `<b>${item.progress}%</b>`}</div>`).join('')}</div>` : '<div class="empty">No history yet</div>'; }
function taskLink(task, label = task.title) { return `<button class="inline-task-link" data-task-id="${esc(task.id)}">${esc(label)}</button>`; }
function renderDetail() {
  const task = state.currentTask; if (!task) { $('#detail-content').innerHTML = '<div class="empty">Select a main task to view details</div>'; return; }
  const isMain = task.isMainTask ?? !task.parentTaskId; const overdue = isOverdue(task); const parentBlock = task.parentTask ? `<div class="task-relation"><span>Main task</span>${taskLink(task.parentTask)}</div>` : ''; const mainBlock = task.mainTask ? `<div class="task-relation"><span>Main task</span>${taskLink(task.mainTask)}</div>` : '';
  $('#detail-content').innerHTML = `<div class="detail-head"><div><div class="eyebrow">${isMain ? 'MAIN TASK' : 'SUBTASK'} / ${esc(task.id)}</div><h2>${esc(task.title)}</h2><div class="detail-badges"><span class="status-badge status-${task.status}">${labels[task.status]}</span>${verificationBadge(task)}<span class="priority priority-${task.priority}">${priorities[task.priority]}</span>${(task.people || []).map(person => `<span class="person-tag">👤 ${esc(person)}</span>`).join('')}${task.deadline ? `<span class="deadline ${overdue ? 'overdue' : ''}">◷ ${overdue ? 'Overdue · ' : ''}${formatDate(task.deadline)}</span>` : ''}</div></div><div class="detail-actions"><button class="ghost" id="edit-current">Edit</button>${isMain ? `<button class="primary" id="add-subtask">＋ Subtask</button>` : ''}</div></div><div class="detail-grid"><div class="detail-main"><section class="detail-card description-card"><div class="section-kicker">Task description</div>${directionNote(task, state.tasks) ? `<p class="direction-note">${esc(directionNote(task, state.tasks))}</p>` : ''}${readyConflictMarkup(task)}<p>${task.description ? esc(task.description) : 'No task description.'}</p>${parentBlock}${mainBlock}${task.result ? `<div class="result-block"><strong>Delivery result</strong><p>${esc(task.result)}</p></div>` : ''}</section>${acceptancePanel(task)}${verificationPanel(task)}${isMain ? `<section class="detail-card"><div class="section-heading"><div><div class="section-kicker">Subtasks</div><h3>Subtask <span>${task.subtasks?.length || 0}</span></h3></div><button class="ghost" id="add-subtask-inline">＋ Add subtask</button></div>${task.subtasks?.length ? `<div class="subtask-list">${task.subtasks.map(child => `<button class="subtask-row" data-task-id="${esc(child.id)}"><span class="subtask-status status-${child.status}"></span><span class="subtask-title">${esc(child.title)}</span><span>${labels[child.status]} · ${verificationLabels[child.verification?.status || 'pending']}</span><b>${child.latestReport?.progress === undefined ? 'No progress report' : `recorded ${child.latestReport.progress}%`}</b></button>`).join('')}</div>` : '<div class="empty compact">No subtasks yet. Assign individual steps to different agents.</div>'}</section>` : ''}<section class="detail-card"><div class="section-heading"><div><div class="section-kicker">Linked resources</div><h3>Requirements, bugs, and acceptance evidence</h3></div><span class="section-hint">Agents access these resources when reading or claiming the task.</span></div><div class="resource-groups">${Object.keys(resourceKinds).map(kind => resourceGroup(task, kind)).join('')}</div></section></div><aside class="detail-side"><section class="detail-card agent-card"><div class="section-kicker">Agent collaboration</div>${agentPanel(task)}<div class="agent-context-note">people lists human collaborators. claim is the current Agent lease. Both are available in the task details API.</div></section><section class="detail-card"><div class="section-heading"><div><div class="section-kicker">Activity</div><h3>Task history</h3></div></div>${historyMarkup(task)}</section></aside></div>`;
  $('#verification-form').onsubmit = submitVerification;
  $('#edit-current').onclick = () => openEdit(task.id); if (isMain) { $('#add-subtask').onclick = () => openNew(task.id); $('#add-subtask-inline').onclick = () => openNew(task.id); } document.querySelectorAll('[data-task-id]').forEach(el => el.addEventListener('click', () => void openDetail(el.dataset.taskId))); document.querySelectorAll('[data-remove-resource]').forEach(el => el.addEventListener('click', () => void removeResource(el.dataset.removeResource))); document.querySelectorAll('.resource-form').forEach(form => form.addEventListener('submit', (e) => void addResource(e, form.dataset.resourceKind)));
}
async function addResource(e, kind) { e.preventDefault(); const form = e.currentTarget; const data = new FormData(form); try { const saved = await api(`/api/tasks/${state.currentTask.id}/resources`, { method:'POST', body: JSON.stringify({ kind, title:data.get('title'), url:data.get('url'), note:data.get('note'), actorId:'human' }) }); state.currentTask = saved; form.reset(); await refresh(); toast('Resource linked', resourceKinds[kind]); } catch (e) { toast('Could not link resource', e.message); } }
async function removeResource(id) { if (!confirm('Remove this linked resource?')) return; try { state.currentTask = await api(`/api/tasks/${state.currentTask.id}/resources/${encodeURIComponent(id)}`,  { method:'DELETE' }); await refresh(); toast('Resource removed'); } catch (e) { toast('Removal failed', e.message); } }
function enableNotifications() { if (!('Notification' in window)) return toast('This browser does not support notifications'); Notification.requestPermission().then(p => toast(p === 'granted' ? 'Notifications enabled' : 'Notifications disabled', 'Every day at 10:00 you will receive a reminder to check your tasks')); }
function handleEvent(evt) { try { const data = JSON.parse(evt.data); if (data.type === 'daily.reminder') { toast('Good morning. Your tasks are ready to review.', `Pending ${data.count} tasks · overdue ${data.overdue} tasks`); if (Notification.permission === 'granted') new Notification('ForgeaX task reminder', { body: `Pending ${data.count} tasks pending, ${data.overdue}  overdue, ${data.dueToday} tasks` }); } if (data.type?.startsWith('task.')) void refresh(); } catch {} }

document.addEventListener('click', (e) => { const resource = e.target.closest('[data-preview-resource]'); if (resource) { e.preventDefault(); void openResource(resource); return; } const nav = e.target.closest('[data-view]'); if (nav) { goBack(); state.view = nav.dataset.view; state.currentTask = null; history.replaceState(null, '', boardLocation()); render(); } const filter = e.target.closest('[data-filter]'); if (filter) { goBack(); state.filter = filter.dataset.filter; $('#priority-filter').value = ['p0p1', 'urgent', 'high', 'normal', 'low'].includes(state.filter) ? state.filter : ''; state.view = 'board'; state.currentTask = null; render(); } const recent = e.target.closest('[data-recent-id]'); if (recent) void openDetail(recent.dataset.recentId); const back = e.target.closest('[data-back]'); if (back) goBack(); });
$('#add-acceptance').onclick=()=>appendAcceptance();
$('#new-task').onclick = () => openNew(); $('#close-modal').onclick = closeModal; $('#cancel-form').onclick = closeModal; $('#delete-task').onclick = deleteTask; $('#task-form').onsubmit = submit; $('#notify-btn').onclick = enableNotifications; $('#logout-btn').onclick = () => void logout(); $('#refresh').onclick = () => void refresh(); $('#search').oninput = render; $('#tag-filter').onchange = () => { goBack(); state.scopeTag = $('#tag-filter').value; const url = new URL(location.href); if (state.scopeTag) url.searchParams.set('tag', state.scopeTag); else url.searchParams.delete('tag'); url.hash = ''; history.replaceState(null, '', `${url.pathname}${url.search}`); state.filter = state.scopeTag ? 'all' : 'p0p1'; $('#priority-filter').value = state.scopeTag ? '' : 'p0p1'; state.currentTask = null; state.view = 'board'; render(); }; $('#priority-filter').onchange = () => { state.filter = $('#priority-filter').value || 'all'; render(); }; $('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); }; $('#date-label').textContent = new Date().toLocaleDateString('en-US', { month:'long', day:'numeric', weekday:'long' }); $('#priority-filter').value = state.scopeTag ? '' : 'p0p1';
$('#person-filter').onchange = () => { goBack(); state.scopePerson = $('#person-filter').value; const url = new URL(location.href); if (state.scopePerson) url.searchParams.set('person', state.scopePerson); else url.searchParams.delete('person'); url.hash = ''; history.replaceState(null, '', `${url.pathname}${url.search}`); state.currentTask = null; state.view = 'board'; render(); };
window.addEventListener('hashchange', () => { const id = new URLSearchParams(location.hash.replace(/^#/, '')).get('task'); if (id) void openDetail(id, false); else if (state.detailOpen) goBack(); });
const hashTask = new URLSearchParams(location.hash.replace(/^#/, '')).get('task'); if (hashTask) void openDetail(hashTask, false);
let stopEvents;
function startEvents() {
  if (stopEvents) return;
  stopEvents = subscribeTaskEvents({origin:location.origin, onmessage:handleEvent,
    onopen:() => void refresh(), onunavailable:() => void refresh()});
}
function pauseEvents() {
  stopEvents?.();
  stopEvents = undefined;
}
window.addEventListener('pagehide', pauseEvents);
window.addEventListener('pageshow', startEvents);
startEvents();
void configureSession();
void refresh();

function showAllTasks() {
  state.scopeTag = ''; state.scopePerson = ''; state.filter = 'all';
  state.readyExpanded = false; state.metric = ''; $('#metric-filter').value = '';
  $('#priority-filter').value = ''; $('#search').value = '';
  const url = new URL(location.href); url.searchParams.delete('tag'); url.searchParams.delete('person'); url.hash = '';
  history.replaceState(null, '', `${url.pathname}${url.search}`); render();
}
$('#show-all-claims').onclick = showAllTasks;
$('#show-all-ready').onclick = showAllTasks;
$('#toggle-ready').onclick = () => { state.readyExpanded = !state.readyExpanded; render(); };

$('#metric-filter').onchange = () => { state.metric = $('#metric-filter').value; render(); };
$('#include-tests').onchange = () => { state.includeTests = $('#include-tests').checked; render(); };

$('#include-archives').onchange = () => { state.includeArchives = $('#include-archives').checked; render(); };

$('#close-preview').onclick = closePreview;
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !$('#modal').classList.contains('hidden')) return;
  if (!$('#resource-preview').classList.contains('hidden')) closePreview();
  else if (state.detailOpen) goBack();
});
