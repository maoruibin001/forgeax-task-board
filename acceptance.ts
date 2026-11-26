// Explicit acceptance records are evidence claims, not independent verification.
// The reviewer must inspect the referenced result before recording "passed".
export type AcceptanceCriterion = { id: string; criterion: string; status: 'pending' | 'passed' | 'failed'; evidence: string };

export function parseAcceptance(value: unknown): { criteria: AcceptanceCriterion[]; error?: string } {
  if (!Array.isArray(value) || value.length > 40) return { criteria: [], error: 'Acceptance criteria must be an array of at most 40 items' };
  const criteria: AcceptanceCriterion[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return { criteria: [], error: 'Invalid acceptance criterion' };
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || seen.has(item.id)
      || typeof item.criterion !== 'string' || !item.criterion.trim() || item.criterion.length > 500
      || !['pending', 'passed', 'failed'].includes(String(item.status))
      || typeof item.evidence !== 'string' || item.evidence.length > 2000) return { criteria: [], error: 'Each criterion requires a unique ID, criterion text, status, and evidence. Allowed statuses are pending, passed, and failed.' };
    seen.add(item.id);
    criteria.push({ id: item.id, criterion: item.criterion.trim(), status: item.status as AcceptanceCriterion['status'], evidence: item.evidence.trim() });
  }
  return { criteria };
}

export function completionError(criteria: AcceptanceCriterion[], previous: AcceptanceCriterion[] = []): string | null {
  if (previous.some(old => !criteria.some(next => next.id === old.id && next.criterion === old.criterion)))
    return 'Review the requirement change before removing or rewriting original acceptance criteria during completion.';
  if (criteria.some(item => item.status !== 'passed' || !item.evidence.trim()))
    return 'Complete all acceptance checks and record actual evidence. Block the task and ask the personal agent to review any remaining issues.';
  return null;
}
