# Normal UI to API coverage

All endpoints share normal server authentication and REQUIRED_TAG boundary.
Agent read projection adds bounded access; it does not install another task store.

| Human-visible capability | Normal API | Semantics |
|---|---|---|
| Main tasks, children, direction containers | agent-view; tasks/:id | parentTaskId/subtasks/original IDs; children do not change parent status |
| Task pools, combined search/priority/tag/person/project/date | agent-view | exact tag/person, resource text search, explicit timezone; tests/archive opt-in |
| Counts, done vs verified, valid claims | agent-view summary.metrics/global | same taskMetrics as UI; lease is not live execution |
| Partial progress, container exclusions | summary.partialProgress | same UI selector; unaccepted100 separate, missing stays unknown |
| Source adoption stage and original evidence | summary.sourceStages; fields=tags,resources | source labels do not mean done/runtime/acceptance |
| Ready-child pool, outside-filter counts | summary.readyChildren | original child IDs via parentTaskId/status; no dependency clearance inferred |
| Human collaborators/people | people; agent-view fields=people | not the current agent lease |
| Current holder and most recent execution | fields=claim,assignee; tasks/:id | author must be supported by original history/resources; unknown not guessed |
| Claim lease and progress/first-action reports | tasks/:id; agent-view projection | full process/cwd available when claim projected |
| Per-item acceptance and independent verification | tasks/:id + verification | separate from status; original expectedBasis required |
| Requirements, bugs, artifacts, notes | tasks/:id/resources; fields=resources | read attribution; create/delete via existing lifecycle |
| Blocking classification/role/SLA/escalation | fields=blockedKind,blockPolicy; block-metrics | pending handler does not prove owner delivery |
| Persistent next-stage handoffs and receipts | stage-handoffs; tasks/:id/block-policy | blockPolicy guide advertises four operations; expectedRevision/claim guarded |
| Current task history | tasks/:id history | recorded events, not proof of complete legacy changes/deletions |
| Durable changes/deletions/time query/history page | companion c83 /api/task-changes + coverage | integration pending until advertised and normally loaded; no duplicate writer |
| Daily task reminder / realtime updates | events (SSE), events/ws | notification only; no replay guarantee before c83 integration |
| Normal server identity/session/scope | api/session; discovery; agent-guide | runtime worker outcome outside Board is not fabricated from a PID or claim |

## Bounded list contract

GET /api/agent-view accepts limit 1..100, cursor integer, snapshot, fields, tag,
person, projectSlug, search, priority, metric, date, timeZone, includeTests=0|1,
includeArchives=0|1. Status filtering uses metric, including inbox/ready/blocked/
done/claimed/cancelled and verification stages. Query errors return 400 with a
stable error; source changes409; response limit413. All pages use a canonical
query+source+summary digest, stable ID order and consistent total. Every page
contains sourceAt, sourceUpdatedAt, partition, total, snapshot, summary, items,
next_cursor. GETs do not record progress or refresh work evidence timestamps.

Existing full /api/board, /api/tasks, summary, tags, people and recent routes keep
their legacy behavior. /api/tasks?view=workbench and delivery-metadata remain
separate existing contracts; their fields and default partitions are unchanged.
