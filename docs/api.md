# Agent API

所有接口返回 JSON。Agent claim 使用 lease，默认 30 分钟；续租会把 lease 延长 30 分钟。lease 过期后任务会自动回到 `ready`。

AI 应先读取无需认证的 `GET /.well-known/forgeax-task-board`，再按其中的 `machineGuide` 读取 `GET /api/agent-guide`。适合直接分享给 AI 或团队成员的文档入口是 `GET /agent-guide.md`。

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/tasks` | 查询任务，可用 `status`、`priority`、`projectSlug`、`tag`、`person`、`search`、`topLevel=true`（只返回主任务） |
| POST | `/api/tasks` | 创建任务 |
| PATCH | `/api/tasks/:id` | 更新任务 |
| DELETE | `/api/tasks/:id` | 删除任务 |
| GET | `/api/tasks/:id` | 获取完整任务详情，包含主任务、子任务、资料分组和 Agent 协作状态 |
| GET | `/api/tasks/recent?limit=3` | 获取最近更新的主任务，支持用 `tag` 限定标签作用域 |
| POST | `/api/tasks/:id/resources` | 关联需求文档、Bug 单、验收文档或验收产物 |
| DELETE | `/api/tasks/:id/resources/:resourceId` | 移除一条关联资料 |
| POST | `/api/tasks/:id/claim` | Agent 领取任务 |
| POST | `/api/tasks/:id/renew` | Agent 续租 |
| POST | `/api/tasks/:id/progress` | Agent 记录进度、阶段或阻塞原因 |
| POST | `/api/tasks/:id/release` | Agent 释放任务 |
| POST | `/api/tasks/:id/complete` | Agent 完成任务 |
| GET | `/api/board` | 首页只读原子快照：`sourceAt`、`requiredTag`、授权实例内全部主/子任务，含最后进展报告；不修改领取或父单状态 |
| GET | `/api/summary` | 看板摘要，支持用 `tag` 限定标签作用域 |
| GET | `/api/tags` | 获取标签及任务数；可用 `projectSlug`、`topLevel=true` 过滤统计范围 |
| GET | `/api/people` | 获取协作人员及任务数；可用 `tag`、`projectSlug`、`topLevel=true` 过滤统计范围 |
| GET | `/api/agent-guide` | 获取机器可读的 AI 接入协议、查询方式和 claim 生命周期 |
| GET | `/api/stage-handoffs?projectSlug=dispatcher` | 查询授权项目内的阶段交接 |
| GET | `/api/block-metrics?projectSlug=dispatcher` | 查询授权项目内的阻塞指标 |
| POST | `/api/tasks/:id/block-policy?projectSlug=dispatcher` | 按原单版本登记、认领或核对阶段交接 |
| GET | `/api/events` | SSE 实时事件流 |
| GET (Upgrade) | `/api/events/ws` | 同源 WebSocket 实时事件流，与 SSE 相同事件；网页默认使用，不占 HTTP/1 请求槽 |

## 条件完成原领取

`POST /api/tasks/:id/complete-if-claim` 必须传 `expectedClaim`，其中 `taskId`、`agentId`、`sessionId`、`process`、`cwd`、`claimedAt` 与该领取的 `claimEventId` 均须与当前有效 claim 和最近领取事件一致，且外层 `agentId` 相同。服务在完成前同一处理步骤内检查身份、claim episode 与未过期租约，成功响应 `conditionalComplete` 含 version=1、taskId、claimEventId 、claimedAt 和 saveCompleted=true；返回成功前等待原保存流程完成，不能作为断电 fsync 保证。保存异常返回 503 且结果 unknown；不符或未知返回 409，不修改任务。原验收标准/结果门仍生效。原 `complete` 入口保持原完成行为；旧版服务对新入口返回 405，不产生完成副作用；响应未知时先读取任务及历史对账，不重试。`/api/agent-guide` 的 `completion.conditionalClaimComplete=1` 表示此契约存在，客户端不得把不支持该字段的旧服务当成已校验。

## 标签作用域

`tag` 是大小写不敏感的精确匹配，不是全文搜索。以下接口都支持标签作用域：

```bash
curl -s 'http://localhost:19080/api/tasks?tag=game&status=ready'
curl -s 'http://localhost:19080/api/summary?tag=game&topLevel=true'
curl -s 'http://localhost:19080/api/tasks/recent?tag=game&limit=3'
```

浏览器打开 `http://localhost:19080/?tag=game` 会进入 `#game` 专属视图。列表、统计、最近任务和任务详情都会被限定在该标签内。

在带 `tag` 的作用域中创建或更新任务时，服务端会自动加入并保留该标签；即使请求中的 `tags` 漏掉它，也不会把任务移出当前作用域：

```bash
curl -s -X POST 'http://localhost:19080/api/tasks?tag=game' \
  -H 'content-type: application/json' \
  -d '{"title":"接通技能动作条","tags":["P0"]}'
```

上述任务最终标签为 `P0`、`game`。带标签作用域创建子任务时，主任务也必须拥有同一标签。

## 协作人员筛选

任务的 `people` 是人工负责人/协作者数组，与表示当前唯一 AI 租约的 `claim` 相互独立。`person` 使用大小写不敏感的精确匹配，并可与标签、状态和优先级组合：

```bash
curl -s 'http://localhost:19080/api/people?tag=game&topLevel=true'
curl -s 'http://localhost:19080/api/tasks?tag=game&person=小明&status=ready'
curl -s 'http://localhost:19080/api/summary?tag=game&person=小明&topLevel=true'
```

## 云端固定作用域与基础认证

云端独立实例可以通过环境变量强制只暴露一个标签，并启用 HTTP Basic Authentication：

```bash
TASK_BOARD_REQUIRED_TAG=game
TASK_BOARD_AUTH_USER=game
TASK_BOARD_AUTH_PASSWORD='独立生成的高强度密码'
TASK_BOARD_HOST=0.0.0.0
```

设置 `TASK_BOARD_REQUIRED_TAG=game` 后，API 会忽略调用者传入的其他 `tag` 并始终限定为 `game`；根页面会重定向到 `/?tag=game`，所有新建或更新任务都强制保留 `game`。认证用户名和密码必须同时设置；只设置其中一个时所有请求都会返回 401。

创建任务示例：

```json
{
  "title": "整理游戏启动流程",
  "description": "检查默认场景和 bootstrap 的衔接",
  "priority": "high",
  "deadline": "2026-07-30T18:00:00+08:00",
  "tags": ["architecture", "game"],
  "people": ["小明", "小红"],
  "projectSlug": "hellforge",
  "parentTaskId": null
}
```

`parentTaskId` 为空表示主任务；填写一个主任务 ID 即创建子任务。子任务只能挂在主任务下，主任务详情中的 `subtasks` 会列出它们。

关联资料示例：

```json
{
  "kind": "acceptance_artifact",
  "title": "Playwright 验收截图",
  "url": "docs/evidence/task-123.png",
  "note": "覆盖主流程和异常流程",
  "actorId": "agent-id"
}
```

`kind` 支持 `requirement`、`bug`、`acceptance_doc`、`acceptance_artifact`。任务详情和 claim 响应都会返回 `resources`、`resourcesByKind`、`parentTask`、`mainTask`、`subtasks`，以及当前 `claim`、`assignee`、`history`，Agent 可以直接据此执行和验收。
进度记录示例：

```json
{
  "agentId": "forge",
  "progress": 60,
  "note": "已完成 API 和数据模型，正在接入 UI"
}
```

任务响应中的 `history` 是追踪记录；每次 claim、renew、progress、blocked、release、complete 都会追加事件。Agent 不应只在最终完成时更新任务。

领取任务时必须传 `agentId`、`sessionId`、`process` 和 `cwd`：`sessionId` 区分 Agent 会话，`process` 记录领取任务的进程/宿主，`cwd` 记录当前工作目录。它们会写入 `claim` 与 `assignee`，并显示在任务卡上。


## 逐项验收与完成门槛

有验收标准的任务在 `acceptanceCriteria` 中登记 `{id, criterion, status, evidence}`。`id`稳定且唯一，`status`为 `pending`、`passed`、`failed`；`evidence`是实际验收结果或可核对资料，不能只写“实现了”。

`POST /api/tasks`或`PATCH /api/tasks/:id`保存标准与结果。所有项必须为passed且有非空证据，才能经`complete`、PATCH done或新建done完成；否则409，原状态与历史不变，应按正常progress/blocked交个人分身判断。编辑界面使用同一检查。已登记项不可直接删除；改写标准会使该项恢复pending并清空旧证据。历史没有结构化标准的记录保留，不据此推断过去已经验收。读取/领取、实现/测试/上线、主管审阅分别留证，登记为passed也仍需主管核查引用证据。

## 首页快照与筛选口径

`GET /api/board` 与任务 API 使用同一认证和 `TASK_BOARD_REQUIRED_TAG` 边界。它返回当前授权实例内的全部主/子任务和服务端 `sourceAt`，不接受可选标签/人员/优先级筛选。浏览器在这一份快照上按各任务自己的标签、人员、优先级、搜索及日期条件筛选；子任务不会继承父任务的优先级或人员。标签、人员选项计数也包括子任务。`/api/tasks`、`/api/summary` 原有筛选含义保持不变。

首页上方统计为当前筛选的任务数（主、子分别计数），全局行指当前实例授权范围，强制标签仍生效。工作流只列匹配主任务和匹配子任务的关联主任务；关联卡明确说明其本身不匹配筛选。主卡汇总为授权实例内的全部子单，并注明匹配数量；不据子单状态改写父单。当前领取区按筛选显示有效 `claimed` 子/主单，筛选外有效领取单独计数，可通过普通按钮清除筛选查看。关联父单与原子单链接读取原 ID；选中筛选不是访问权限。

有效领取要求 `status=claimed` 且租约未过期；租约只说明领取权，不说明执行进程实时在跑。`latestReport` 同时出现在任务列表、详情及子任务摘要中，仅取本次领取以来的 progress/blocked/completed/released/lease_expired 事件，不把 renew 或旧领取轮的百分比当成新进展。没有本次报告时明确显示未知，不生成平均百分比。来源读取失败时首页隐藏旧任务、统计和详情，标示不可用及上次成功来源时间；刷新成功后恢复。

首页源码合入阶段只投影同一次 `/api/board` 的当前筛选任务及原票 `resources`，不另建运行账或改变任务状态。`stage-merged`、`stage-partially-merged`、`stage-merge` 分别登记源码已合入、部分合入、待合入；缺少明确标签或同时出现多个互斥标签时记为 unknown。其他模块阶段标签仅显示为上下文，不能推断源码已合入。每个当前任务 ID 计一项，四类互斥；展开明细可核对原 ID、原标签和关联资料。这是原票登记的源码阶段，证据未由页面自动认证，不等同整票 done、验证完成、运行采用或本人验收。来源不可用时沿原规则隐藏旧阶段统计和明细。

首页显眼的“可领取子任务”队列与第一项统计仅计算同一快照中 `parentTaskId` 非空且 `status=ready` 的原子单。队列列出当前筛选数量、当前授权实例的全局数量与筛选外数量，展示父方向、原 ID 和详情入口；默认预览六项，可展开全部，或清除筛选查看全局。它不读取另一份任务列表，也不改变任何状态、claim 或父子关系。

`ready` 不代表前置或验收依赖已满足。队列可以展开原任务说明，不推断结构化依赖；`ready` 同时带有非空 `blockedReason` 时，保留在原状态计数中并明显标示“状态需核对”，原详情同步显示说明。主工作流仅代表主单状态，“方向管理 · 待推进”用于 inbox 容器；已拆解的容器显示子单数量，不暗示尚未整理。主单 ready 列明确标为“主单可领取”，与子任务队列分别计数。来源不可用时队列与数量也隐藏旧结果。


## 独立验证阶段与进度图表

保留原 `status`（包括 `done`），增加独立 `verification` 记录。未登记返回 `status=pending`，UI 显示“验证未登记”，不表示历史未做过验收；旧逐项标准、证据、ID和历史不变。历史 done 不自动转为 verified。

`POST /api/tasks/:id/verification` 是唯一写入入口，沿用原认证及实例/标签/人员作用域。先 GET 详情，核对实际交付与证据，再提交：

```json
{
  "status": "verified",
  "reviewer": "实际验证人的署名",
  "evidence": "实际结果、报告或截图入口；不能只写实现了",
  "expectedBasis": "GET详情返回的verificationBasis"
}
```

- `verified`：验证完成。必须已 `done`、有明确逐项标准、全部 passed 且逐项有证据，并有实际交付结果。仍须验证人审阅实际证据；字符串非空不是事实真实性证明。
- `failed` / `insufficient`：验证不通过 / 证据不足。已完成后记录具体原因，保留完成历史，移出验证完成计数。需要返工时通过正常编辑改为 blocked；不能凭失败记录宣称当前真实验收通过。
- `pending`：退回验证未登记，必须署名并说明原因；此前历史保留。
- `invalidated`：交付结果、逐项标准/证据或完成状态变化后自动失效，记录原因与时间。普通说明、标题、标签、人员、优先级、关联资料增补与续租不使验证失效。实质需求变更应登记到逐项标准，实际产物变更应更新交付结果。验收项仅重排不使验证失效。

所有写入须提供验证人、实际证据/原因和当前 `expectedBasis`。过时依据返回409；新建/PATCH直接写 `verification` 返回400。验证人与证据是署名记录，不是新增身份认证或权限。每次结果和失效写入 `history`，历史事件包含当时完整 verification 快照。标准变化仍沿原规则重置为 pending 并清空该项证据；带未通过验收的记录不能保存为 done。已完成记录不带 status 的标准更新会退到 blocked，需按原门槛重新完成。

首页环图、四项数字、比例、当前/全局与任务明细均来自同一次 `/api/board` 的 `sourceAt`。主/子各计一项，容器保持原状态，验证完成是已完成的子集，不能相加；有效领取按快照时未过期的 claimed 租约计数，其本轮已报告与未知单列，不代表此刻进程在跑。图表支持正常标签、人员、优先级、搜索、日期、验证阶段筛选；展开明细可进入原 ID。

测试任务以显式 `test:true` 或精确标签 `test=true` 识别，首页默认排除，正常复选框可纳入；全局和当前沿用同一测试开关。既有任务 API 返回语义不变，不因 UI 测试筛选隐藏 API 记录。当前库内精确 `archived-YYYYMMDD` 标签识别的历史归档默认排除，可用“含历史归档”正常复选框纳入；不凭done/cancelled猜测归档。仅统计当前任务库，全局和当前沿用同一归档开关，不读取额外归档库、不重建第二任务库。来源失败时隐藏旧图表、任务和明细并显示上次成功时间。

## 工作台有限分页投影（显式 opt-in）

`GET /api/tasks?view=workbench&limit=100&cursor=0` 在原认证、强制标签及查询过滤后，返回 `{version:1,view:"workbench",snapshot,total,sourceUpdatedAt,items,next_cursor}`。limit为1..100；cursor为非负整数。后续页必须带首包snapshot及next_cursor；源投影变化返回409 `source_snapshot_changed`，不能拼接不同快照。空源total=0、items=[]、next_cursor=null。

items仅含工作台原列表投影所需身份、状态、时间、标签、有限展示文本及验收摘要字段；不包含description、history或resources。单票详情仍沿原接口。未指定view的/api/tasks仍返回原完整数组，原筛选、claim和生命周期不变。消费者必须读齐total且校验快照、cursor和唯一ID后才能发布数量；缺页/失败/不支持分页均为unknown，不退回下载全量或呈现半板。此路由只读，不授予任何执行权。


## 完整交付元数据有界分页（schemaVersion 1）

先从 `/api/agent-guide` 的 `taskQueries.deliveryMetadata` 发现能力，再读 `/api/tasks?view=delivery-metadata&projectSlug=persona&test=0&limit=100&cursor=0`；旧服务没有该能力时停止，不猜未知 view，不退回全量转储或逐票 N+1。沿用原认证、强制 tag、person/status/priority/search/topLevel 与项目筛选。`test=0/1/all`（默认all）按原boolean true或test=true标签分区；行中缺失boolean保留null及omission，不能当作确定非测试。

同一既有内存 store 同步投影，无新存储/缓存/运行账。返回 schemaVersion、view、projectSlug、test、完整partition、snapshot、total、observedAt、items、next_cursor、page omissions及sourceOmissionCount。每行含原id/parentTaskId/projectSlug/test/tags/status/completedAt；history仅保留全部claimed/completed/released/lease_expired的原event id/type/at，不带note/actor私密文本，不推断掉棒。AC给count、原criterion id/status和evidencePresent、allPassedWithEvidence；resultPresent给存在性；verification沿正常verificationView，提供status/registered/at/evidencePresent/reviewerPresent/basisCurrent。未登记独核为pending/registered=false，证据及basis为null，不自动成为review PASS。缺失/异常字段为null并列出taskId/field/reason，不以缺失当false/0。证据非空只代表存在，页面不认证真实性或独立身份。

contentRevision为该行投影和omissions摘要；snapshot包含全部有序ID/投影/omissions与partition，包括原事件ID，能识别同毫秒追加；不含仅更新时间、progress/renewed正文或observedAt。只改变非空结果/证据正文且无独核依据变化时不影响存在性投影。scope、筛选、limit必须保持不变；每页必须同snapshot/total/partition，唯一ID读齐total且next_cursor终止、校验schema与omissions后才可发布分母。有相关omission、409变化、缺页、重复ID、截断、错误或旧服务不支持时视源unknown，不公布部分数量、不盲重试。

limit 1..100，cursor为相同limit的页边界（后页必带snapshot）；最多2000行，每页8MiB，发第一页前预检全部页字节上限，超界413无items，身份缺失/重复422，错页400，内容/partition变化409。分母只覆盖当前保留的配置任务库，不覆盖未登记的desktop-main历史、可信掉棒分类、gate ledger、判断cohort或本人验收。observedAt只是观测时间，不是事件revision。

## Agent UI-equivalent bounded view (987)

`GET /api/agent-view` exposes combined UI filters, field projection and same-source
summary without downloading full descriptions/history. See AGENTS.md and
[coverage table](agent-coverage.md) for defaults, filters, paging/error examples,
unknowns and lifecycle retry rules. Machine discovery: agent-guide.taskQueries.agentView.
Historical time-window changes/deletion audit belongs to companion c83; until
advertised in the normal guide it remains unavailable, not an HTTP200 fallback.

## Project-scoped stage handoffs

Discover the contract at `/api/agent-guide` under `blockPolicy.projectScope`.
`GET /api/stage-handoffs` and `GET /api/block-metrics` accept one exact
`projectSlug` of `persona` or `dispatcher`. Omission selects `persona`.
An unsupported, empty, or repeated project parameter returns 400. Both
endpoints return the selected `projectSlug` and apply the board's existing
authentication, required tag, and optional tag and person filters. Archived
and owner-expired rows are excluded. Metrics cover production records.
Stage reads select production by default. `test=1` selects test rows marked
by `test:true` or `test=true`.

Dispatcher stage writes use the original source ID at
`POST /api/tasks/:id/block-policy?projectSlug=dispatcher` with its current
`expectedRevision` and the actual `actorId`. `register_stage` takes
`expectedClaim` from the source detail and `stage` containing
`targetTaskId`, `responsible`, `nextStage`, `candidateSha256`, and
`resourceIds`. The current author lease and claim episode must match. The
source and target must be visible in the same project and test partition.
Registration preserves the source's task status and is available while its
author holds the claim. Operators and integrations can use the author route
to register a candidate before releasing the source.

The dispatcher `currentGate` reflects live prerequisites even after a claim
or receipt. Eligibility requires a terminal event from the registered source
lease, a released or expired source lease, current-iteration source and
target, available source evidence, clear gates and dependencies, and a ready
target without a claim or blocker. A same-card handoff remains
`awaiting_original_session`. `claim_stage` verifies these conditions
again under the source revision and requires the current `handoffId`,
`consumerId:"canonical-runtime"`, and a stable `dispatcherOperationKey`.
The response durably records the key and source cause. A consumer checks the
current gate again before invoking the ordinary dispatcher admission path.

`stage_receipt` uses the same handoff, consumer, and dispatcher operation
key. For outcomes with possible effects, the inner `receipt.operationKey`
also matches the key. Capacity/admission waits retain their existing
no-effect proof contract. An identical dispatcher receipt with a fresh
revision is idempotent. A conflicting source revision returns 409. If a
response is unknown, reread the original stage and reconcile the durable key
and outcome before any action. `reconcile_stage` updates the stage
observation under the same source revision and project. These records carry
`executionAuthorized:false`. Execution, owner approval, and product
acceptance use their existing workflows.

## Blocked recovery observations (c982 candidate)

`POST /api/tasks/:id/block-policy` with `operation:"review_recovery"`, the current
`expectedRevision` and actual `actorId` records a deterministic observation in
`blockPolicy.recoveryReview`. Discover support in `agent-guide.blockPolicy.recoveryReview`
before calling. It does not classify, clear a gate, dispatch, notify, claim or
approve work. A stale revision returns 409. Identical substantive source evidence
does not append another history event or advance `checkedAt`; that timestamp is
the last substantive review, not a heartbeat. The existing ten-minute Workbench
policy worker is the only automatic caller added by this candidate.

The record separates held gates, live/unknown claims, independent parent
acceptance, satisfied dependencies awaiting the original handler, and missing
recovery evidence. A recorded historic claimant is labelled as a contact;
`originalAuthorSessionId:null` remains unknown. `dispatchStatus:not_sent`, a
source-observed claim, and unknown native first action/terminal are distinct.
`request_recovery` on the same revision-guarded route accepts
`recovery:{authorResourceId,evidenceResourceIds,condition}`. The author resource
must contain a same-task structured `author.sessionId`; evidence must exist and
be newer than the blocked episode. Hard gates, pauses, unknown source age,
unsatisfied dependencies and independent parent acceptance cannot request
continuation. It keeps blocked, creates one stable recovery basis and does not
approve execution. A different request cannot overwrite an unresolved one.

The compact workbench projection carries `recoveryRequest` so only pending
requests need full blocked detail. The existing Refill worker admits those
requests only through the **reuse** route. The Workbench adapter matches the
explicit author with one same-task released native journal mapping, checks the
original admission/permit/context and native full command/background idle
state, resumes that exact thread/session, attaches its real process and fresh
claim, then invokes the original guarded start. Resume and start preserve the
existing model/effort. Missing, busy or ambiguous provenance never falls back
to a new author/create; any unknown start stays in the original journal.

`recovery_receipt` accepts `{receipt:{basis,operationKey,status,expectedClaim,
observerRef?,firstAction?,terminal?,noInFlightVerified?}}`. States distinguish
pending, sent/awaiting action, native source-reported action and terminal.
Observed receipts point to `d19_follow_tracks:<operationKey>`, retain exact
claim identity, are idempotent under a fresh revision and cannot regress a
terminal/action record. Native event projection retains IDs/times only.
These are attributed producer reports (`taskBoardNativeVerified:false`), not
Task Board native authentication, actual-running inference or independent
acceptance. Existing follow-through observations and a non-author check remain
necessary. No receipt clears a gate, completes a task, releases a permit or
sends a notification. Normal adoption and real acceptance remain pending until
recorded against the sealed candidate.

Release and lease expiry now end the claim atomically while retaining an
unresolved blocked state/reason. A released ordinary claim without a blocker
still returns ready. A blocked task's live or malformed lease cannot be replaced
by a second claim or cleared by the deterministic dependency handler. Expiry of
a blocked claim clears responsibility and preserves its block episode. Explicit
block resolution remains with the existing revision-guarded handler or an
authorized ordinary task update; release alone proves no resolution.
