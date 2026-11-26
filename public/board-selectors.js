// Project only the current /api/board snapshot; never infer dependency clearance.
export function readyChildQueue(allTasks, matchingTasks) {
  const isReadyChild = task => Boolean(task.parentTaskId) && task.status === 'ready';
  const global = allTasks.filter(isReadyChild);
  const selected = matchingTasks.filter(isReadyChild);
  return {
    selected,
    globalCount: global.length,
    outsideCount: global.length - selected.length,
    conflictCount: selected.filter(hasReadyConflict).length,
  };
}

export function hasReadyConflict(task) {
  return task.status === 'ready' && Boolean(task.blockedReason?.trim());
}

export function directionNote(task, allTasks) {
  if (task.parentTaskId || task.status !== 'inbox') return '';
  const count = allTasks.filter(child => child.parentTaskId === task.id).length;
  return count
    ? `Direction management · ${count} ${count === 1 ? 'subtask is' : 'subtasks are'} listed for follow-up. The container status is inbox.`
    : 'Direction management · Define the next step. This container has no subtasks and its status is inbox.';
}

export function isTestTask(task) {
  return task.test === true || (task.tags || []).some(tag => String(tag).trim().toLowerCase() === 'test=true');
}
export function isArchivedTask(task) {
  // The existing archive is tagged in the same task store; never infer archive from done/cancelled.
  return (task.tags || []).some(tag => /^archived-\d{8}$/i.test(String(tag).trim()));
}
export function validClaim(task, at) {
  return task.status === 'claimed' && Boolean(task.claim) && Date.parse(task.claim.leaseUntil) > at;
}
export function verifiedTask(task) {
  return task.status === 'done' && task.verification?.status === 'verified';
}
export function metricMatch(task, metric, at) {
  if (metric === 'claimed') return validClaim(task, at);
  if (metric === 'verified') return verifiedTask(task);
  if (['pending','failed','insufficient','invalidated'].includes(metric)) return (task.verification?.status || 'pending') === metric;
  return !metric || task.status === metric;
}
export function taskMetrics(tasks, at) {
  const count = predicate => tasks.filter(predicate).length;
  const claimed = tasks.filter(task => validClaim(task, at));
  // A report is evidence of a reported action in this claim round, never a live process probe.
  const reported = claimed.filter(task => task.latestReport?.type === 'progress'
    && task.latestReport.actor === task.claim.agentId
    && Date.parse(task.latestReport.at) >= Date.parse(task.claim.claimedAt));
  return {
    total: tasks.length, main: count(task => !task.parentTaskId), child: count(task => Boolean(task.parentTaskId)),
    done: count(task => task.status === 'done'), claimed: claimed.length, verified: count(verifiedTask),
    reported: reported.length, unknown: claimed.length - reported.length,
    blocked: count(task => task.status === 'blocked'), cancelled: count(task => task.status === 'cancelled'),
  };
}

// Source stages are declarations on the original ticket, not delivery/verification results.
// Module-specific tags (for example stage-wb-pending) remain visible as context only.
const sourceStageTags = {
  'stage-merged': 'merged',
  'stage-partially-merged': 'partial',
  'stage-merge': 'pending',
};
export function taskSourceStage(task) {
  const tags = [...new Set((task.tags || []).map(tag => String(tag).trim().toLowerCase()))]
    .filter(tag => tag.startsWith('stage-'));
  const stages = [...new Set(tags.map(tag => sourceStageTags[tag]).filter(Boolean))];
  return {stage: stages.length === 1 ? stages[0] : 'unknown', tags,
    reason: stages.length > 1 ? 'Conflicting source-stage tags' : stages.length ? '' : 'No explicit source-stage tag recorded'};
}
export function sourceStageMetrics(tasks) {
  const counts = {total: tasks.length, merged: 0, partial: 0, pending: 0, unknown: 0};
  for (const task of tasks) counts[taskSourceStage(task).stage]++;
  return counts;
}

// Equal weights describe registered progress, never actual effort or acceptance.
// Containers are organizational rows; a filtered container never imports hidden children.
export function partialProgress(tasks, allTasks) {
  const containers = new Set(allTasks.filter(t => t.parentTaskId).map(t => t.parentTaskId));
  const leaves = tasks.filter(t => !containers.has(t.id) && t.status !== 'cancelled');
  const known = leaves.filter(t => typeof t.progress === 'number' && Number.isFinite(t.progress) && t.progress >= 0 && t.progress <= 100);
  const sum = known.reduce((n,t) => n+t.progress,0);
  return {sum, denominator:known.length, mean:known.length ? sum/known.length : null,
    eligible:leaves.length, unknown:leaves.length-known.length,
    zeros:known.filter(t=>t.progress===0).length, partial:known.filter(t=>t.progress>0 && t.progress<100).length,
    unaccepted100:known.filter(t=>t.progress===100 && t.status!=='done').length,
   containers:tasks.filter(t=>containers.has(t.id)).length, cancelled:tasks.filter(t=>t.status==='cancelled').length,
    ids:known.map(t=>t.id)};
}
