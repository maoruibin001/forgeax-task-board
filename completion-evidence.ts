type CompletionTask = {
  createdAt: string;
  status: string;
  completedAt: string | null;
  firstAcceptedAt?: string | null;
  history: {type: string; at: string}[];
};

function validInstant(value: string | null | undefined): value is string {
  return Boolean(value && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Number.isFinite(Date.parse(value)));
}

export function firstBoardAcceptance(task: CompletionTask): string | null | undefined {
  if (task.firstAcceptedAt !== undefined) {
    return validInstant(task.firstAcceptedAt) ? task.firstAcceptedAt : null;
  }
  // Legacy PATCH completions have a timestamp but no dedicated history event.
  // Legacy reopen writes retain completedAt until the next completion.
  const candidates = [task.completedAt, ...task.history
    .filter(event => event.type === 'completed').map(event => event.at)];
  const first = candidates.filter(validInstant).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (first) return first;
  if (task.status === 'done' || task.completedAt || candidates.length > 1) return null;
  return undefined;
}

export function recordBoardAcceptance(task: CompletionTask, at: string, prior = task) {
  const earlier = firstBoardAcceptance(prior);
  task.firstAcceptedAt = earlier === undefined ? at : earlier;
}

export function boardAcceptanceEvidence(task: CompletionTask) {
  const at = firstBoardAcceptance(task);
  if (at === undefined) return {};
  if (at !== null) return {firstAcceptedAt: at};
  return {uncertainSince: task.history.find(event => event.type === 'created' && validInstant(event.at))?.at
    ?? (validInstant(task.createdAt) ? task.createdAt : null)};
}
