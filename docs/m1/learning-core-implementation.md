# M1 学习核心实现说明

> 状态：P0 数学闭环、P1 家长端、扫码动态绑定、平台管理、完整听写计划及 ADR-0006/ADR-0007/ADR-0008 听写流程已实现，待最终部署与真机复验
> 日期：2026-12-18
> 分支：`codex/m1-learning-core`
> 上游：[产品开发指导](../../../xiaoan/docs/PRODUCT_DEVELOPMENT_GUIDE.md)、[M1 架构](../../../xiaoan/docs/architecture/M1-lean-architecture.md)、[语言听写设计](../../../xiaoan/docs/design/language-dictation.md)

> **ADR-0006、ADR-0007、ADR-0008 已实施**：[ADR-0006](../../../xiaoan/docs/decisions/ADR-0006-dictation-user-judgment.md) 的词汇听写改为用户自评直接为准、正确词次日复测、只有错词当次重做一次；[ADR-0007](../../../xiaoan/docs/decisions/ADR-0007-dictation-wait-and-grading-flow.md) 的自动听写等待时间按“孩子 × 学科”由家长配置（默认 10 秒，整数 3–60 秒），写入会话快照；核对批改点击“正确/错误”后幂等保存并自动前进，错误词先入队、第一遍核对结束后在场次末尾统一重做一次；首个“上一个”和末个“下一个”严格禁用且不得循环；[ADR-0008](../../../xiaoan/docs/decisions/ADR-0008-dictation-cue-and-complete-before-grading.md) 要求语文直接显示拼音、英语直接显示释义，整组听写完成后才允许进入核对自评。新听写证据使用 `policy_version=m1-dictation-v1.0`；迁移 v42 为加法迁移，旧 `vocab_review_events`、历史掌握和归档考试数据保留原含义，不回写为新规则。

## 1. 基线与复用决策

本轮以 `codex/multi-family-m11.3` 为开发基线，而不是从旧 `dev` 重写。保留以下已经验证的后端资产：

- 邀请注册、家长登录/登出、家庭会话、角色/能力与审计；
- 家庭、孩子、当前孩子和“孩子 × 学科”教材/词书设置；
- 设备一次性配对、设备令牌、固定孩子绑定、改绑、吊销与心跳；
- 家庭/孩子作用域下的题库、错题、扫描、附件、知识地图和报告；
- 语文字词、英语词书、训练计划、词条归属与审核音频资源；
- SQLite 持久化、备份恢复、整页位图渲染与 ETag/304 等现有协议实现。

没有修改或删除旧 `src/domain/learning-policy.js`。旧接口仍按历史策略运行；新会话和证据只使用 `src/learning/policy.js` 的 `m1-v2.0`，两者不混合写同一掌握结论。

## 2. 新增边界

### 2.1 文件

| 文件 | 职责 |
|---|---|
| `src/learning/policy.js` | 掌握阶段、间隔、数学/听写证据推导、错因分类 |
| `src/learning/service.js` | 会话创建/恢复、任务编排、事件幂等、掌握/复习写入、音频授权 |
| `src/learning/http.js` | 浏览器 API、Agent 内部协议适配、设备绑定校验 |
| `src/learning/pages.js` | 签发和校验设备/会话绑定的不透明页面授权，管理安全快照、失效和 48KB 帧响应 |
| `src/eink/learning.js` | 复用现有字体、字号、排版、SVG 光栅化和 1bpp 打包输出学习页面 |
| `src/migrations.js` v33/v34/v36/v37/v42 | 加法建立 `learning_*`、音频授权、页面授权和终端扫码绑定；v36 增加语文固定组词听写，v37 增加数学流程阶段与知识缺口，v42 增加按孩子和学科保存的听写等待设置 |
| `src/security/device-pairing-qr.js` | 生成家长确认二维码 SVG 与终端 800×480 1bpp 二维码页帧 |
| `test/learning-core-policy.test.js` | 新政策核心规则 |
| `test/learning-core.test.js` | 领域与会话集成 |
| `test/learning-core-http.test.js` | 家庭会话、内部 Agent 契约、设备绑定、幂等和音频授权 |
| `test/learning-dictation-plan.test.js` | 听写选题顺序、每日配额、训练计划、暂停恢复、时间限额与慢速音频拒绝 |
| `test/learning-dictation-flow.test.js` | 自评后自动前进、错词末尾统一重做、首尾导航、暂停倒计时与设置快照 |
| `test/eink-learning-page.test.js` | 学习页面排版、帧长度、极性和超页拒绝 |

旧政策测试保留在 `test/learning-policy.test.js`，没有因新增测试而删除历史回归覆盖。

### 2.2 数据模型

v33 新增：

- `learning_sessions`：不透明会话 ID、家庭/孩子、类型/学科、状态、时间预算、政策版本、`request_id` 幂等键；
- `learning_tasks`：会话内题目或词条任务、类型、提示等级、答案揭示状态、完成状态；
- `learning_evidence`：服务端推导的正确、独立、置信度、提示、变式/保持、错因和服务端政策结果；
- `learning_event_receipts`：每个孩子作用域内的幂等事件结果，重连/重试直接重放；
- `learning_mastery`：按“家庭 × 孩子 × 学科 × 学习轨道”保存当前阶段和下次复习；
- `learning_review_items`：到期复习/重测安排；
- `learning_audio_grants`：会话签出的不透明音频授权，绑定家庭、孩子、会话、任务与过期时间。

v34 新增：

- `learning_page_grants`：不透明页面授权，绑定家庭、孩子、设备、会话、任务、页面类型、提示/揭示状态、布局版本、安全渲染快照和过期时间；
- 同一会话/任务/页面类型/状态只复用一张活动授权，提示等级或查看答案状态变化时签发新页面 ID，旧页面按当前状态校验后失效；
- 页面快照只含安全头部、正文和页脚，不含答案、解析、题目 ID、内容 ID、儿童姓名或 URL；服务端重新渲染时校验原始 48,000 字节帧；
- 页面只对 `internal_service` 且具备有效绑定设备的调用签发，浏览器家长会话不会获得设备页面；生产用页面 ID 为 `page_<随机 UUID>`。

v35 新增：

- `companion_memories` 保存孩子可确认、修改、归档的伙伴记忆；与 learning 表隔离。

v36 新增：

- `zh_occurrences.dictation_word` / `dictation_pinyin` 保存每个生字 occurrence 的固定组词及拼音；
- `learning_audio_grants.display_term` / `phonetic` 保存本次听写的展示标签和固定组词拼音快照，错词修复沿用同一快照；
- 中文听写选词先在“同一教材 × 同一单元”内按词语覆盖过滤生字，再应用会话数量上限；未覆盖生字朗读固定组词的独立预生成音频，展示“力（力量）”，标准答案使用“力量”，掌握轨道仍归原生字词条；运行时不得回退浏览器实时 TTS。

v37 新增：

- `learning_sessions.focus_json` 保存数学最小知识缺口、选择原因和修补轮次；听写会话同时保存计划快照、当日配额、计划组成、活跃时间累计和自动完成原因，无需新增第二套表；
- `learning_tasks.learning_phase` 区分 `diagnostic / repair / independent / transfer / retention`，`knowledge_point` 绑定当前知识点；
- 数学题目从同一知识点的题目库确定性选题：诊断、修补、独立练习使用同一题，变式任务必须选择同知识点的**不同题**；没有第二道题时明确标记暂不能生成变式，不把原题换标签伪装成变式；
- 前置关系从现有知识卡 `prerequisites_json` 读取，在到期、掌握阶段相同的候选中优先选择上游前置缺口；
- `device_pairing_claims` 保存终端发起、家长确认、终端单次领取的短时绑定申请；数据库只存轮询密钥哈希，长期设备令牌仍只在领取响应中出现一次。

v42 新增：

- `learning_dictation_settings` 按 `family_id × student_id × subject` 保存 `auto_wait_seconds`，数据库约束为 3–60 秒；无记录时服务端返回默认 10 秒；
- 新听写会话把当前等待秒数写入 `learning_sessions.focus_json.dictationFlow.autoWaitSeconds`，形成不可变场次快照；家长中途修改只影响后续新会话；
- `dictationFlow` 同步保存阶段（`dictation / grading / retry / result`）、第一遍词表与结果、当前索引、错词重做任务队列、下次复习时间和暂停时剩余倒计时；
- 重做任务以 `dictation_repair` 追加在会话末尾并签发自己的音频授权，第一遍错词不插队、不改写原核对顺序。

关键约束：

- `event_id` 与 `request_id` 的唯一性按家庭/孩子作用域隔离，不使用跨租户全局唯一值；
- `request_id` 相同、但会话类型不同的重放返回 `LEARNING_REQUEST_ID_CONFLICT`；
- 所有学习数据同时带 `family_id`、`student_id`，查询经过当前租户上下文；
- v42 只新增设置表；历史 `vocab_review_events`、旧 `mastery_evidence`、旧 `review_schedule` 和已有会话 `focus_json` 不改写，不自动提升为新掌握。

## 3. 政策与证据

### 3.1 数学

- 提示或查看答案后做对只能得到 `GUIDED` 或受提示证据；
- 无提示、答案未揭示且服务端判题正确才产生独立证据；
- 独立证据可从 `INDEPENDENT` 进入迁移；迁移任务独立正确到 `TRANSFER`；
- 只有迁移/保持任务在延迟后独立完成，才进入 `RETAINED`；
- 错答使阶段降为 `GUIDED`；下次复习默认提前；
- 间隔候选为 1、3、7、14、30 天，由政策版本显式记录。
- 一个数学会话按证据推进：先做 `diagnostic`；未独立答对进入 `repair`，修补后必须再完成 `independent`；只有独立、无提示、答案未揭示且服务端判对，才进入同知识点不同题的 `transfer` 变式；
- `next_review_at` 仍由同一个掌握政策保存；到期且阶段为 `TRANSFER/RETAINED` 时，新会话首题直接生成 `retention` 延迟保持任务。

### 3.2 英语单词与语文词语听写

- 对错只接受用户自评 `result=correct|incorrect`；键入、OCR、家长复核或 Agent 标签都不参与自动判题、置信度或复习日期，所有新听写证据统一记录为 `self_reported` 且不生成独立掌握结论；
- 听写阶段始终在 `presentation.dictationCue` 返回安全提示：语文为带声调的完整拼音，英语为中文释义，不包含汉字答案或待拼写英语单词；浏览器直接展示，设备沿用服务端页面排版，不需要先请求提示；
- `dictation` 阶段不接受 `begin_grading`、`reveal_answer`、`submit_answer` 或 `record_repair`，且不返回这些动作的自评能力；只有有序词表推进到第一遍最后一项才允许 `begin_grading`，成功后阶段改为 `grading` 并从第 1 项显示参考答案；
- 自评正确不在当天追加或重做，直接安排次日再次听写；自评错误先进入会话内待重做队列，第一遍核对继续向后，不在点击“错误”的瞬间插队；
- 全部词完成第一遍核对后，无错词直接进入结果页；有错词则按原顺序追加 `dictation_repair` 任务和新的不透明音频授权，每个错词在本场次末尾只重做一次；
- 重做后不再循环，正确词与错词都安排次日再次听写；新政策不进入 3/7/14/30 天间隔，也不提升或降级历史词汇掌握阶段，`policy_version` 为 `m1-dictation-v1.0`；
- 核对批改点击“正确/错误”后，服务端在同一幂等事务中记录本次自评并返回下一状态；重复 `event_id` 不会重复计数或越过下一项。用户可用“上一个”返回旧词并重新自评；
- 第一遍和重做阶段均遵守有序词表边界：第一项无“上一个”、最后一项无“下一个”，单项两者都无；`next_item` 在末项返回 `409 LEARNING_NO_NEXT_ITEM`，不冒充完成会话；
- 家长按“孩子 × 学科”读取或更新等待时间（默认 10 秒，整数 3–60 秒）；新会话保存快照，暂停时保存剩余秒数，继续后恢复，手动切词清空当前倒计时；
- 听写队列复用现有 `vocab_items`、教材词书和标准音频目录，不新增第二套词书数据；
- 相同教材相同单元的词语包含某生字时，该生字不单独出题；未覆盖生字使用 occurrence 上固定组词，不由模型临时组词；
- 听写队列仍优先“多次错词的到期复习 → 其他到期复习 → 近期且当天未出现的错词 → 家长计划或未学过的新词”；当天已自评过的词不再被“近期错词”分支重复拉进下一场；
- `vocab_settings.daily_limit` 控制同一自然日（Asia/Shanghai）内不同有效词条的总上限；同一天多个会话共享已用配额，错词订正、重复提交和同一词条再次出现不重复占名额；
- 单场听写最多选择 24 项；每日上限大于 24 时，剩余配额留到后续会话。进入队列的答案必须能在 `dictation_complete` 固定版式（27px、单栏 318px）中完整显示，超宽英文对白或短语不进入听写队列，也不占用本场名额；
- 有已保存训练计划时，新词数仍受当日剩余配额约束：按天数模式取“计划剩余日均新词数”，按每日词数模式取家长设置的固定每日新词数；无计划时从当前有效教材的未学过词补充；
- 单会话同时受数量和活跃时间双限额。暂停停止计时，恢复继续；计划、当前任务、累计活跃时间和完成状态持久化在 SQLite，进程重启后可从后端恢复；达到时间上限时先保存本轮已提交证据，再跳过剩余任务并自动完成；
- 慢速音频不在当前 M1 范围：不进入 `allowedActions`，直接请求返回 `422 LEARNING_AUDIO_RATE_UNSUPPORTED`；`GET ...?rate=slow` 同样明确拒绝，不能把正常音频伪装成慢速。

## 4. 浏览器学习接口

浏览器接口仍要求家庭会话，匿名请求返回 401；租户和孩子来自后端会话，不能通过 JSON 指定其他孩子。

```http
POST /api/learning/v2/sessions
GET  /api/learning/v2/sessions/{session_id}
POST /api/learning/v2/sessions/{session_id}/events
GET  /api/learning/v2/audio/{audio_id}?format=mp3|ogg
GET  /api/learning/v2/progress
GET  /api/learning/v2/reports/weekly?to=<ISO time>
GET  /api/parent/children/{child_id}/dictation-settings/{chinese|english}
PATCH /api/parent/children/{child_id}/dictation-settings/{chinese|english}
```

浏览器会话视图包含：

- `session`：状态、学科、政策版本、时间预算和到期时间；
- `progress`：总任务/完成数；
- `task`：当前任务和 `presentation`；
- `allowedActions`；
- `result`（仅在提交事件响应中）：是否独立、置信度、阶段/间隔变化和反馈。
- `dictationPlan`（仅听写会话）：日期、教材/词书、数量与时间限额、可用/已计划/顺延数量、活跃时间进度和自动完成原因；不包含答案或原文；
- `dictationFlow`（仅听写会话）：政策版本、`phase`、场次等待快照、暂停剩余秒数、第一遍与重做计数、当前索引、首尾禁用标记和次日复习时间；
- `dictationResult`（听写完成后）：安全答案列表及 `summary`，含总数、自评正确/错误数、已重做错词数、重做任务数和次日复习时间；
- 数学会话另有 `mathFlow`：当前阶段、最小缺口与原因、已执行步骤和下一复习安排。

浏览器请求体目前使用领域字段：

```json
{
  "eventId": "evt_web_0001",
  "kind": "record_repair",
  "payload": {
    "answerMode": "paper_self_check",
    "result": "correct",
    "answer": "apple"
  }
}
```

其中 `answer` 只作辅助展示记录，不能改变 `result`。第一遍最后一项完成整组听写后提交 `begin_grading` 进入核对；听写阶段不提供 `reveal_answer` 或自评动作。第一遍核对提交 `submit_answer`，错词重做提交 `record_repair`；提前提交分别返回 `409 LEARNING_DICTATION_NOT_COMPLETED` 或 `409 LEARNING_DICTATION_GRADING_REQUIRED`。家长设置 PATCH 请求体为 `{"autoWaitSeconds": 10}`，响应中的 `appliesTo` 固定为 `next_session`。

## 5. Agent 内部契约

内部路径不接受浏览器家庭会话，只接受服务凭据、设备绑定与显式家庭/孩子上下文。

### 5.1 身份

```text
Authorization: Bearer <LEARNING_AGENT_SERVICE_TOKEN>
X-Xiaoan-Family-Id: <family_id>
X-Xiaoan-Child-Id: <student_id>
X-Xiaoan-Device-Id: <devices.public_id>
```

- 服务令牌必须与 `LEARNING_AGENT_SERVICE_TOKEN` 一致；
- 后端查询 `devices`，要求公开 ID、家庭、孩子匹配且状态为 `active`；
- 缺失设备标识返回 400 `LEARNING_DEVICE_REQUIRED`；无效或已撤销返回 403 `LEARNING_DEVICE_BINDING_INVALID`；
- 请求体不能靠 `studentId` 改为同家庭另一个孩子，越界返回 403 `LEARNING_CHILD_SCOPE_MISMATCH`；
- 服务令牌错误返回 401 `AGENT_SERVICE_UNAUTHORIZED`。

### 5.2 会话

```http
POST /internal/v1/learning/sessions
GET  /internal/v1/learning/sessions/{session_id}
POST /internal/v1/learning/sessions/{session_id}/events
GET  /internal/v1/learning/audio/{audio_id}?rate=normal|slow
GET  /internal/v1/learning/pages/{page_id}
```

创建：

```json
{"kind":"dictation","subject":"english","request_id":"start-0001"}
```

重复 `request_id` 返回同一会话。返回为 Agent 已提交的顶层协议视图，例如：

```json
{
  "session_id": "ses_...",
  "kind": "dictation",
  "subject": "english",
  "state": "awaiting_response",
  "is_last_task": false,
  "allowed_actions": [
    "request_audio_replay",
    "request_hint",
    "reveal_answer",
    "begin_grading",
    "next_item",
    "pause_session",
    "complete_session",
    "end_session"
  ],
  "presentation": {
    "audio_id": "aud_...",
    "rate": "normal",
    "page_id": "page_..."
  },
  "dictation_flow": {
    "policy_version": "m1-dictation-v1.0",
    "phase": "dictation",
    "auto_wait_seconds": 10,
    "auto_wait_remaining_seconds": null,
    "first_pass_total": 5,
    "first_pass_completed": 0,
    "retry_total": 0,
    "retry_completed": 0,
    "pending_retry_count": 0,
    "current_index": 0,
    "current_total": 5,
    "is_first": true,
    "is_last": false,
    "next_review_at": null
  },
  "speech": "先听一遍，再把听到的单词或词语写下来。"
}
```

听写完成后会话视图附加 `dictation_result`，内部协议字段固定为 snake_case，
供 Agent 严格解析且不包含答案原文：

```json
{
  "dictation_result": {
    "summary": {
      "total": 2,
      "correct_count": 1,
      "incorrect_count": 1,
      "repaired_count": 1,
      "retry_count": 1,
      "next_review_at": "2026-12-18T16:00:00.000Z"
    }
  }
}
```

`is_last_task` 由学习引擎按当前学习进度计算。数学会话只有在当前任务处于
`transfer`（真实变式）或 `retention`（延迟保持）阶段时为 `true`；诊断、修补和
独立重做阶段仍可能继续追加任务，不会提前标记为最后一道题。终端侧只能在
`is_last_task=true` 时把“下一题”解释为可能结束当前作业，并必须经过用户确认，
不能自行判定掌握或跳过作答。

事件必须同时提供 `Idempotency-Key` 与 `event_id` 且二者一致：

```json
{
  "event_id": "event-0001",
  "name": "submit_result",
  "payload": {
    "source": "device",
    "answerMode": "paper_self_check",
    "result": "correct"
  }
}
```

协议名称映射：

| Agent 名称 | 领域事件 |
|---|---|
| `pause_session` | `pause` |
| `resume_session` | `resume` |
| `end_session` | `end_session` |
| `complete_session` | `complete_session` |
| `request_hint` | `request_hint` |
| `reveal_answer` | `reveal_answer` |
| `submit_result` / `submit_answer` | `submit_answer` |
| `begin_grading` | `begin_grading` |
| `record_repair` | `record_repair` |
| `next_item` | `next_item` |
| `previous_item` | `previous_item` |
| `request_audio_replay` | `request_audio_replay`（仅 `rate=normal`） |

提交载荷：

- 数学：`{"source":"device","answer":"1"}`；
- 英语/语文第一遍自评：`{"source":"device","answerMode":"typed","answer":"apple","result":"correct|incorrect","errorCategory":"..."}`；`answer` 仅作辅助记录，结果始终由 `result` 决定；
- 错词重做：`{"source":"device","answerMode":"paper_self_check","result":"correct"}`，或使用 `name=record_repair`；
- 不允许 Agent/设备提交独立掌握、置信度、复习日期或系统判题结果；`trusted_review`、OCR 和键入内容均不会改变用户自评。

事件响应：

```json
{
  "accepted": true,
  "duplicate": false,
  "session": { "...": "完整协议会话视图" }
}
```

重复相同 `event_id` 返回 200、`duplicate=true` 和原会话结果；跨孩子使用相同 `event_id` 不会冲突或读到对方结果。

### 5.3 音频

- 音频 ID 只能由当前绑定孩子的听写任务签出；
- 默认返回 OGG/Opus，要求 `Content-Encoding` 不压缩且大小受现有静态音频服务约束；
- 当前只开放 `rate=normal` 的重听；`request_slow_audio` 不进入 `allowed_actions`，直接请求 `rate=slow` 返回 422 `LEARNING_AUDIO_RATE_UNSUPPORTED`，不能把正常音频伪装成慢速；
- 任意 URL、跨家庭、跨孩子、过期 ID 均不可用。

### 5.4 页面接口

内部会话视图在存在可安全展示的当前页面时，在 `presentation.page_id` 签发不透明页面 ID。设备通过 Agent 读取：

```http
GET /internal/v1/learning/pages/{page_id}
Authorization: Bearer <LEARNING_AGENT_SERVICE_TOKEN>
X-Xiaoan-Family-Id: <family_id>
X-Xiaoan-Child-Id: <student_id>
X-Xiaoan-Device-Id: <devices.public_id>
If-None-Match: "<last-etag>"   # 可选
```

响应约束：

- `200`：`application/octet-stream`、恰好 48,000 字节、800×480、1bpp、MSB 在左、`0=黑/1=白`、无 `Content-Encoding`；
- 返回 `ETag` / `X-Etag`、`X-Layout-Version: eink-learning-v3`、`X-Page-Type`、`X-Page-Expires-At`、`X-Cache-Epoch` 和 `Cache-Control: private, no-cache, no-transform`；
- 设备的 `cache_epoch` 持久化在 `devices` 表中；改绑孩子、吊销设备或清除家庭学习数据时递增。Agent 和固件在代次变化时先清空本地安全页面缓存与未确认事件，再保存新代次；
- `If-None-Match` 命中同一帧时返回 `304` 且无 body；
- 参数错误/越权不是位图：不存在或跨设备/家庭/孩子返回 `404 LEARNING_PAGE_NOT_FOUND`；设备绑定失效返回 `403 LEARNING_DEVICE_BINDING_INVALID`；会话或任务已切换/完成返回 `409 LEARNING_PAGE_STALE`；授权或会话过期返回 `410 LEARNING_PAGE_EXPIRED`；
- 页面授权由认证后的设备绑定二次校验，不能只凭 `page_id`；改绑孩子、跨设备、吊销设备和解绑均立即失效；
- 固件只可持久缓存 `math_question`、`math_hint`、`dictation_prompt`；`math_retry`、`dictation_complete` 及其他结果/答案页不得进入离线缓存；
- 页面内容只来自服务器在签发时生成的安全快照，不信任客户端文本，也不把题目/内容 ID 写入 URL 或可见页面。

本轮支持的页面：

| `page_type` | 触发状态 | 内容 |
|---|---|---|
| `math_question` | 数学当前任务、无提示、未揭示答案 | 当前题面；若只有图片而无安全文字题面，不签发页面 |
| `math_hint` | 数学当前任务已请求提示、未揭示答案 | 后端返回的当前提示文本，提示后作答不记独立掌握 |
| `math_retry` | 数学当前任务已揭示答案 | 只显示“独立重做”引导，不在新页面重复答案解析 |
| `dictation_prompt` | 英语/语文听写任务、未揭示答案 | 保留顶部学科与进度，正文仅显示居中提示；语文为带声调拼音，英语为中文释义，固定 56px、最多三行；不包含答案或另外的操作说明 |
| `dictation_complete` | 英语/语文听写完成后 | 一屏按题号显示本次听写全部正确答案，最多 24 项；左右两栏各 12 项，固定字号 27px、行距 33px；选题阶段已排除超宽答案并将单场上限设为 24，渲染阶段对异常旧数据仍拒绝超宽或超过 24 项的页面，不截断答案 |

进行中页面状态与服务端当前任务强绑定：请求提示、揭示答案、进入下一任务、暂停/恢复、结束或超时都会使旧状态页面失效。听写完成后签发独立的 `dictation_complete` 核对页，授权仍绑定家庭、孩子、设备和该已完成会话；旧听写提示页立即返回 stale。旧 `/api/eink/*` 保留给旧路径和兼容调试，不作为新 Agent 主链路。

## 6. 数学与听写当前能力边界

已完成：

- 数学诊断、最小知识缺口、提示修补、独立练习、同知识点不同题的真实变式、延迟保持与下次复习展示；
- 数学当前任务生成、提示阶梯、答案门控、确定性判题、独立/提示证据、练习后动态推进任务；
- `/api/learning/v2/progress` 与周报汇总 `learning_evidence / learning_mastery / learning_review_items`，输出稳定知识点、优先缺口、家长行动和真实数据边界；
- 英语与语文听写任务、标准音频授权、用户自评、第一遍自动前进、末尾错词统一重做、可配置等待时间、首尾导航和隔离；
- 暂停、恢复、结束、主动完成和重听事件；
- 会话请求幂等、事件幂等、设备绑定和跨家庭隔离；
- 家长端孩子管理、设备管理、进度、周报、手动配对码 UI，以及终端发起/家长确认/终端单次领取的扫码动态绑定；
- Agent 为已认证设备定时上报 heartbeat，家长设备页据此显示在线状态；
- 旧全量接口回归与旧 `m6-v1` 回归。

仍需后续迭代：

- 变式目前要求同一知识点至少存在两道题；没有第二题时不会生成伪变式，需要家长继续录入题目；
- 跨知识点迁移题和更高难度的变式生成策略；
- 跨设备同时打开多个听写会话的配额预留仲裁；当前每日配额按已提交的有效词条扣除，正常顺序恢复/继续学习不会超额；
- 图片型数学题、答案反馈页和更多题型的自定义页面排版；当前无安全文字题面的图片题不签发页面，需后续复用照片路径补齐；本轮未开放的页面类型必须返回明确错误或省略 `page_id`；
- 慢速音频按 ADR-0005 不在本轮 M1 范围；
- 真实固件编译、烧录后的扫码配对、心跳、断网复连、P95 延迟和极端内存测试；本机开发环境没有 ESP-IDF，需在已安装 ESP-IDF 的机器完成。

## 7. 迁移、回滚与上线

- v33 是加法迁移：不改写旧错题、词书、复习事件和掌握表；
- v38 新增独立的听写核对页授权表，不改写既有页面授权或学习证据；
- v42 只新增 `learning_dictation_settings` 与对应服务逻辑；不改写已有会话、证据或历史词汇复习事件；
- 迁移前沿用仓库一致性备份；生产数据升级后若回滚镜像，旧服务必须能够忽略新表；
- 新学习链路应先灰度和影子验证，不与旧复习接口同时为同一事件写掌握；
- 一旦新会话开始产生生产证据，回滚前必须停止相关写入并备份 v33 数据；
- 不执行删除旧表、旧策略、旧接口或旧 `vocab_review_events` 的操作，直到出现独立清理 ADR 和调用方清单。

## 8. 验证结果

本轮验证：

- `node --test test/learning-core.test.js test/learning-core-http.test.js test/learning-core-policy.test.js test/learning-policy.test.js`：16/16 通过；
- `node --test test/eink-learning-page.test.js test/learning-core-http.test.js test/migrations.test.js`：17/17 通过；
- `node --test`：417/417 通过（加入页面代理和 v34 迁移后最终结果）；
- 新增测试覆盖：Agent 协议字段、Bearer 服务身份、设备绑定/撤销边界、`request_id` 幂等、事件 `Idempotency-Key` 一致性、重复事件 `duplicate=true`、数学/听写证据置信度、修复任务音频授权、家长复核与 Agent 复核隔离、跨孩子同事件 ID 隔离、暂停/重听/提交及旧策略回归。
- 页面测试覆盖：不透明 `page_id` 同状态复用、48,000 字节/极性/无压缩、ETag 与 304、跨设备/跨家庭拒绝、提示后旧页面 `409`、完成后失效、过期 `410`、设备吊销 `403`、数学/英语/语文安全快照不含答案，以及 v33→v34 加法迁移。

## 9. 后续联调清单

1. Agent 只从会话响应的 `presentation.page_id` 获取页面，经当前设备身份代理 `GET /internal/v1/learning/pages/{page_id}`，校验 48,000 字节/未压缩/ETag，并把 304 原样透传；禁止把 URL 或旧 `/api/eink/*` 暴露给设备；
2. Agent 修正“已绑定连接中的 `resume_session` 被重新绑定逻辑截获”的问题，确保暂停后能通过设备事件恢复；
3. Agent 固件按本文字段实现 `submit_result` 载荷与事件 ACK，页面变更后使用新 `page_id`，遇到 `409/410` 重新获取会话而不是复用旧屏幕；
4. 补图片题/答案反馈页；慢速音频按 ADR-0005 明确拒绝，不在本轮补做；
5. `xiaoan-web` 接入家庭会话的新学习 API，删除对旧接口的复制式掌握判断；
6. 在临时 SQLite 备份库和模拟家庭上做真实 Agent、后端、假设备/真设备 E2E，再考虑部署切流。
