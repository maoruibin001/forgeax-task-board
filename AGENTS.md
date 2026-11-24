# Task Board agent entrypoint

Before using this service, read `GET /.well-known/forgeax-task-board`, then read the returned `machineGuide` or `documentation` URL. For local source work, the complete API reference is `docs/api.md`.

Task `people[]` are human collaborators. The single active AI worker is represented by `claim`. A claim must include `agentId`, `sessionId`, `process`, and `cwd`; keep progress and lease history current, then explicitly complete, block, or release the task.

## Low-cost normal agent workflow

Start at `/.well-known/forgeax-task-board`, follow `machineGuide`, then use
`GET /api/agent-view?limit=20&fields=id,title,status,claim` for bounded UI-equivalent
reads. Add exact `tag`, `person`, `projectSlug`, `priority` (including `p0p1`),
`metric` (status or verification), free `search`, and `date=today|overdue`.
Specify `timeZone` for browser-date parity (default Asia/Shanghai). Tests and
archived-YYYYMMDD records are excluded by default; opt in explicitly.

Preserve `snapshot` and all filters/projection on following `next_cursor` pages.
409 `source_snapshot_changed`: discard the incomplete result and start at cursor 0.
Never publish a partial denominator. Summary uses the same UI selector functions
and includes selected/global counts, original-ticket source stages, partial
progress and ready-child queue counts. `sourceAt` is observation time, not work.
Unknown projected values are null; omitted fields were not requested. Max 100
rows and 1MiB per response; 413 means narrow fields, not download the full board.
Detail, history, author evidence, resources and stage receipts remain available
from `GET /api/tasks/<id>`; a last claimant is not necessarily the author.

Use explicit actual `actorId` for PATCH/create/resources, and actual `agentId` for
claim/progress/renew/release/complete. Existing historical `human` defaults do not
prove owner identity. Records/claims do not start a process or grant model,
spending, external send, service maintenance or owner-decision authority.

```sh
curl -fsS 'http://localhost:19080/api/agent-view?tag=iter-current&metric=blocked&limit=20&fields=id,title,blockedKind,claim'
curl -fsS 'http://localhost:19080/api/tasks/TASK_ID'
curl -fsS -X POST 'http://localhost:19080/api/tasks/TASK_ID/claim' -H 'Content-Type: application/json' -d '{"agentId":"ACTUAL_AGENT","sessionId":"ACTUAL_SESSION","process":"ACTUAL_PROCESS","cwd":"ACTUAL_CWD","note":"Source and first planned action"}'
```

Read claim back, perform a real first action, then report it. Renew before expiry.
POST `progress` with `{agentId,progress,note}`; blocked reports also set
`status:blocked,blockedKind`. POST `renew` with `{agentId,note}`. POST `release`
with `{agentId,note}` retains an existing block and otherwise returns ready.
Use an explicit PATCH to reopen a blocked task after resolving the blocker. POST `complete` with `{agentId,result}` only after actual
acceptance; pending/failed AC returns 409. Independent verification is a separate
POST `verification` with current `expectedBasis`, reviewer and evidence.

Writes currently have no general Idempotency-Key deduplication. Do not retry an
unknown create/resource/claim/write blindly: GET the original task/history,
reconcile the actual result, and resume only if no effect is established. A 409
claim conflict means another holder; do not steal/release it. Block-policy and
stage operations require the current `blockRevision` and their own claim/cause
contract; reread on conflict, never reuse a stale snapshot as authority.

`/api/events` (SSE) and `/api/events/ws` (same-origin WS) are notifications, not
complete durable audit replay; reconnect then reread the snapshot. The companion
c83 task owns `/api/task-changes` and `/api/task-changes/coverage`: planned schema1,
RFC3339 zone required for start/end, half-open [start,end), optional bounds,
sequence/watermark pagination and explicit legacy coverage. Until its normal
adoption is advertised by agent-guide, do not interpret the legacy catch-all
HTTP200 as this API or assume deletion audit/history coverage.

See [API coverage table](docs/agent-coverage.md) and [full API reference](docs/api.md).
