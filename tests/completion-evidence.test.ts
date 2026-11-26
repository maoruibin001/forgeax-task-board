import {expect, test} from 'bun:test';
import {boardAcceptanceEvidence, recordBoardAcceptance} from '../completion-evidence';

const createdAt = '2026-11-24T23:00:00Z';
const first = '2026-11-25T05:59:59Z';
const second = '2026-11-25T06:00:00Z';

test('legacy PATCH evidence stays on the original date after a later-day re-completion', () => {
  const task = {createdAt, status: 'ready', completedAt: first, history: [{type: 'updated', at: first}]};
  recordBoardAcceptance(task, second);
  task.status = 'done';
  task.completedAt = second;
  task.history.push({type: 'completed', at: second});
  expect(boardAcceptanceEvidence(task)).toEqual({firstAcceptedAt: first});
});

test('legacy completed events establish the date, while create-as-done without evidence stays uncertain', () => {
  const task = {createdAt, status: 'done', completedAt: null, history: [{type: 'created', at: createdAt}]};
  expect(boardAcceptanceEvidence(task)).toEqual({uncertainSince: createdAt});
  expect(boardAcceptanceEvidence({...task, history: [...task.history, {type: 'completed', at: first}]}))
    .toEqual({firstAcceptedAt: first});
  recordBoardAcceptance(task, second);
  expect(boardAcceptanceEvidence({...task, completedAt: second})).toEqual({uncertainSince: createdAt});
});
