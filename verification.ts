import { createHash } from 'node:crypto';
import { completionError, type AcceptanceCriterion } from './acceptance';

export type Verification = {
  status: 'pending' | 'verified' | 'failed' | 'insufficient' | 'invalidated';
  reviewer: string; at: string | null; evidence: string; basis: string;
  invalidatedAt?: string; reason?: string;
};
type Subject = {
  status: string; title: string; description: string; result: string;
  acceptanceCriteria: AcceptanceCriterion[]; verification?: Verification;
};
// Bind actual delivery and acceptance evidence; descriptive edits and renewals do not invalidate review.
export function verificationBasis(task: Subject) {
  return createHash('sha256').update(JSON.stringify({
    result: task.result,
    acceptanceCriteria: [...task.acceptanceCriteria].sort((a,b) => a.id.localeCompare(b.id)),
  })).digest('hex');
}
export function verificationView(task: Subject): Verification {
  const current = task.verification;
  if (!current) return { status:'pending', reviewer:'', at:null, evidence:'', basis:'' };
  if (current.status === 'verified' && (task.status !== 'done' || current.basis !== verificationBasis(task)
    || !task.acceptanceCriteria.length || completionError(task.acceptanceCriteria) || !String(task.result ?? '').trim())) {
    return { ...current, status:'invalidated', reason:'Delivery or acceptance evidence changed. Verify again.' };
  }
  return current;
}
export function verificationError(task: Subject, input: Record<string, unknown>) {
  if (!['verified','failed','insufficient','pending'].includes(String(input.status))) return 'Verification status must be verified / failed / insufficient / pending';
  if (typeof input.reviewer !== 'string' || !input.reviewer.trim() || input.reviewer.length > 200) return 'Enter the reviewer name (maximum 200 characters)';
  if (typeof input.evidence !== 'string' || !input.evidence.trim() || input.evidence.length > 4000) return 'Enter actual verification evidence or explain the failure or missing evidence (maximum 4000 characters)';
  if (input.expectedBasis !== verificationBasis(task)) return 'Delivery or acceptance evidence changed. Refresh the task details and review again.';
  if (input.status === 'pending') return null;
  if (task.status !== 'done') return 'Complete the original acceptance checklist and finish the task before recording verification.';
  if (input.status === 'verified') {
    if (!task.acceptanceCriteria.length) return 'Verification requires explicit acceptance criteria and evidence. Earlier completed tasks require separate verification.';
    if (completionError(task.acceptanceCriteria) || !String(task.result ?? '').trim()) return 'Pass the original acceptance checks and record the actual delivery result before verifying.';
  }
  return null;
}
