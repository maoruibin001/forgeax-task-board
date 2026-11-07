# D22-01 metadata-only block classification (private candidate)

POST /api/tasks/:id/block-policy with JSON:

```
{"operation":"classify","expectedRevision":"<fresh GET blockRevision>","actorId":"<actual actor>","blockedKind":"dependency","sourceRef":"<reviewed original evidence>"}
```

Existing normal auth/scope applies. Target must be blocked with active policy and
no claim. Outer route checks expectedRevision before mutation; stale source409,
invalid kind400, unsupported/effect fields409. GET again after an unknown result;
never blindly retry. SourceRef is evidence text, not permission.

Only blockedKind and fixed policy owner/action are classified; state, claim,
blockedReason, episode/since/sinceBasis, author history, AC, pause/owner/budget
and dependency evidence remain unchanged. A classificationHold active marker
records provenance and prevents all automatic Board handlers, SLA reconcile and
handler stamps. The existing Workbench worker must also skip held tasks before
reconcile/Board calls/owner queue/outbox/management effects. The marker grants
no approval; this patch adds no HTTP clearing/unlock action.

Adoption MUST be paired: first original WB window loads the worker hold check,
verifies actual module/source; then Board window adopts this route and advertises
capability. No real classification writes before BOTH are normally loaded and
verified. Do not install Board alone and call it safe: old WB can still enqueue
owner/alert/management effects. Preserve c83 and 79a work and use their original
windows; no new timer/process identity or model.

Then original A2 executor GETs current versions/evidence and makes explicit
CAS metadata writes/GET readback. Ambiguous or protected rows remain unclassified
until evidence supports a class; no synthetic ready, M2 owner replacement or
redispatch. Clearing a hold or performing an unblock is separate original gate
work with its own authorization and acceptance, never implied by classification.

## B1 revision: classification versus effect admission

A worker must POST operation=reserve_classification_effect with current
expectedRevision, kind and episode before an owner-question, alert or management
hook. This and classify mutate the same authoritative task synchronously under
CAS. Both acknowledge only after the existing durable save barrier completes.
Classification checks the persistent task-level classificationEffectAdmission;
reservation checks the current kind/episode and hold. A classification winner
therefore forbids any later stale or fresh reservation; an admission winner
forbids classification. A fresh GET alone is explicitly insufficient.

The marker is task-level and participates in blockRevision, so claim/release or
an episode replacement cannot erase an in-flight admission. Unknown admission
responses and hook failures are never retried automatically. The marker has no
TTL/HTTP clearing action; original responsible actors must reconcile the exact
hook outcome and gates. A matching record_handler stamp may mark it recorded,
which means a hook returned and was stamped, not delivery/owner approval. A new
normal episode can reserve a new effect only after the previous marker was
recorded; the old marker is retained in classificationEffectHistory. Classify
conservatively refuses any task with prior admission, including recorded ones;
this candidate does not invent permission to reclassify an already-effectful
history. Metadata-only classification remains allowed when no effect was admitted.

WB deployment first is fail-closed: an old Board cannot reserve, so the new worker
calls no external hooks until the matching Board capability is normally loaded.
Original custody/quiescence requirements still apply; do not stop a worker with
an unknown in-flight effect and infer it disappeared. Already queued notices or
unknown pre-deployment effects are not revoked or replayed by this patch.
