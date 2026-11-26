import {expect, test} from 'bun:test';
import {sourceStageMetrics, taskMetrics, taskSourceStage} from '../public/board-selectors.js';

test('source stages use explicit original-ticket labels, independent of status and verification', () => {
  for (const [tag, stage] of [['stage-merged','merged'],['stage-partially-merged','partial'],['stage-merge','pending']]) {
    for (const status of ['inbox','ready','claimed','blocked','done','cancelled']) {
      expect(taskSourceStage({tags:[tag],status,verification:{status:'verified'}}).stage).toBe(stage);
    }
  }
});

test('missing, unfamiliar and conflicting stages remain unknown; module pending does not override partial', () => {
  for (const tags of [[],['stage-review'],['stage-wb-pending'],['stage-merged','stage-merge'],['stage-merged','stage-partially-merged']]) {
    expect(taskSourceStage({tags,status:'done',verification:{status:'verified'}}).stage).toBe('unknown');
  }
  expect(taskSourceStage({tags:['stage-partially-merged','stage-wb-pending']}).stage).toBe('partial');
  expect(taskSourceStage({tags:[' STAGE-MERGED ','stage-merged']}).stage).toBe('merged');
  expect(taskSourceStage({}).reason).toContain('No explicit source-stage tag recorded');
});

test('one ticket counts once regardless of resources, sessions or children; delivery metrics stay independent', () => {
  const tasks = [
    {id:'merged',status:'blocked',tags:['stage-merged'],resources:[{url:'a'},{url:'b'}]},
    {id:'partial',status:'claimed',tags:['stage-partially-merged'],parentTaskId:'merged',claim:{leaseUntil:'2026-10-30T00:00:00Z'}},
    {id:'pending',status:'done',tags:['stage-merge'],verification:{status:'verified'}},
    {id:'unknown',status:'done',tags:[],verification:{status:'pending'}},
  ];
  const before = structuredClone(tasks);
  expect(sourceStageMetrics(tasks)).toEqual({total:4,merged:1,partial:1,pending:1,unknown:1});
  const delivery = taskMetrics(tasks, Date.parse('2026-10-29T00:00:00Z'));
  expect([delivery.total,delivery.done,delivery.claimed,delivery.verified]).toEqual([4,2,1,1]);
  expect(sourceStageMetrics(tasks.slice(1,3))).toEqual({total:2,merged:0,partial:1,pending:1,unknown:0});
  expect(sourceStageMetrics([])).toEqual({total:0,merged:0,partial:0,pending:0,unknown:0});
  expect(tasks).toEqual(before);
});
