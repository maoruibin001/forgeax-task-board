import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { panelEnglish, panelWriteError, pendingTranslation } from '../panel-language';

test('reviewed text appears by digest even when a mirrored task has no new changes', () => {
  const original = '\u7b49\u5f85\u786e\u8ba4';
  const hash = createHash('sha256').update(original).digest('hex');
  const receipt = { taskId: 'task-93', claimEventId: 'claim-17', saveCompleted: true };
  const task = {
    id: 'task-93', title: 'Review delivery', description: '[dispatcher-task:task-93]', status: 'done',
    updatedAt: '2026-11-25T13:00:00Z', verificationBasis: 'basis-1', conditionalComplete: receipt,
    history: [{ id: 'event-5', note: original, change: { before: { result: original } } }],
  };
  const snapshot = structuredClone(task);
  const translations = new Map([[hash, 'Awaiting confirmation']]);
  const expected = { ...task, history: [{ ...task.history[0], note: 'Awaiting confirmation',
    change: { before: { result: 'Awaiting confirmation' } } }] };
  expect(panelEnglish(task, translations)).toEqual(expected);
  expect(panelEnglish(task, translations)).toEqual(expected);
  expect(task).toEqual(snapshot);
  expect(panelEnglish({ note: original + ' v2' }, translations)).toEqual({ note: pendingTranslation });
});

test('new mixed-language prose is rejected before a write while old text can stay in place', () => {
  const title = 'Release \u5f85\u786e\u8ba4';
  expect(panelWriteError({ title })).toBe('Enter English text in title and retry.');
  expect(panelWriteError({ title, status: 'ready' }, { title })).toBeNull();
  expect(panelWriteError({ acceptanceCriteria: [{ evidence: '\u672a\u901a\u8fc7' }] }))
    .toBe('Enter English text in acceptanceCriteria.0.evidence and retry.');
  expect(panelWriteError({ result: pendingTranslation })).toBe('Enter English text in result and retry.');
  expect(panelWriteError({ title: 'Review release', result: 'Verified /api/answer', url: '/docs/\u89c4\u683c.md' }))
    .toBeNull();
});
