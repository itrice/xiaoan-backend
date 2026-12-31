# M1 学习核心实现说明

> 状态：数学/听写闭环、统一人工核对、复习实例重调度、家长每日学习明细、学习场次记录与 ESP32 待核对后端已实现；`xiaoan-web` 的每日明细、学习记录和核对界面尚未开发，须先完成设计图确认
> 日期：2026-12-27
> 分支：`codex/m1-session-records`
> 上游：[产品开发指导](../../../xiaoan/docs/PRODUCT_DEVELOPMENT_GUIDE.md)、[ADR-0010](../../../xiaoan/docs/decisions/ADR-0010-unified-manual-check-and-review-rescheduling.md)、[ADR-0011](../../../xiaoan/docs/decisions/ADR-0011-parent-daily-learning-detail.md)、[ADR-0015](../../../xiaoan/docs/decisions/ADR-0015-english-dictation-auto-wait-setting.md)、[ADR-0016](../../../xiaoan/docs/decisions/ADR-0016-chinese-dictation-auto-wait-setting.md)、[ADR-0021](../../../xiaoan/docs/decisions/ADR-0021-learning-session-records-and-unchecked-items.md)、[每日学习明细设计](../../../xiaoan/docs/design/parent-daily-learning-detail.md)、[学习场次记录设计](../../../xiaoan/docs/design/learning-session-records-and-terminal-verification.md)、[计算题模型](../../../xiaoan/docs/design/math-calculation-question-model.md)、[M1 架构](../../../xiaoan/docs/architecture/M1-lean-architecture.md)、[语言听写设计](../../../xiaoan/docs/design/language-dictation.md)

## 1. 基线与复用决策

本轮以 `codex/multi-family-m11.3` 为开发基线，而不是从旧 `dev` 重写。保留以下已经验证的后端资产：

- 邀请注册、家长登录/登出、家庭会话、角色/能力与审计；
- 家庭、孩子、当前孩子和“孩子 × 学科”教材/词书设置；
- 设备一次性配对、设备令牌、固定孩子绑定、改绑、吊销与心跳；
- 家庭/孩子作用域下的题库、错题、扫描、附件、知识地图和报告；
- 语文字词、英语词书、训练计划、词条归属与审核音频资源；
- SQLite 持久化、备份恢复、整页位图渲染与 ETag/304 等现有协议实现。

没有修改或删除旧 `src/domain/learning-policy.js`。旧接口仍按历史策略运行；新会话和证据使用 `src/learning/policy.js` 的 `m1-v3.0`。已有 `m1-v2.0` 会话仍可按原策略恢复，历史证据不清洗、不重算，两者不混合写同一掌握结论。

## 2. 新增边界

### 2.1 文件

| 文件 | 职责 |
|---|---|
| `src/learning/policy.js` | 掌握阶段、间隔、数学/听写证据推导、错因分类 |
| `src/learning/service.js` | 会话创建/恢复、任务编排、事件幂等、掌握/复习写入、场次核对与音频授权 |
| `src/learning/family-time.js` | 家庭时区规范化、自然日键和“下一次复习严格晚于当前自然日”约束 |
| `src/learning/daily-detail.js` | 只读每日明细、详情、受权附件、HMAC 游标分页、系统更正 |
| `src/learning/session-records.js` | 场次记录、待核对、核对回执、家庭/孩子隔离查询和不可变明细投影 |
| `src/learning/http.js` | 浏览器 API、每日明细和学习记录路由、Agent 内部协议适配、设备绑定校验 |
| `src/learning/pages.js` | 签发和校验设备/会话绑定的不透明页面授权，管理安全快照、失效和 48KB 帧响应 |
| `src/eink/learning.js` | 复用现有字体、字号、排版、SVG 光栅化和 1bpp 打包输出学习页面 |
| `src/migrations.js` v33～v48 | 加法建立 `learning_*`、页面授权、扫码绑定、数学/听写流程；v43 增加展示快照、已提交记录、复习实例、更正和游标修订；v44 增加小问级计算形式；v45/v46 增加自动等待设置；v47 区分正式题图和 OCR 来源证据；v48 增加学习场次、待核对、核对回执和每日可见视图 |
| `src/security/device-pairing-qr.js` | 生成家长确认二维码 SVG 与终端 800×480 1bpp 二维码页帧 |
| `test/learning-core-policy.test.js` | 新政策核心规则 |
| `test/learning-core.test.js` | 领域与会话集成 |
| `test/learning-core-v3.test.js` | `m1-v3.0` 统一人工核对、到期实例消费、自然日重调度和原子事务 |
| `test/learning-core-http.test.js` | 家庭会话、内部 Agent 契约、设备绑定、幂等和音频授权 |
| `test/learning-dictation-plan.test.js` | 听写选题顺序、每日配额、训练计划、暂停恢复、时间限额与慢速音频拒绝 |
| `test/eink-learning-page.test.js` | 学习页面排版、帧长度、极性和超页拒绝 |
| `test/learning-family-time.test.js` | 家庭时区日期与自然日边界 |
| `test/learning-daily-detail.test.js` | 已提交事实、历史快照、分页、权限、更正和删除联动 |
| `test/learning-daily-detail-http.test.js` | 三条家长只读接口、私有缓存、Agent 人工核对、日志最小化与不可用路径 |
| `test/learning-session-records.test.js` | 唯一场次、待核对、原子核对、未核对隔离、幂等、跨日、隔离和删除联动 |
| `test/learning-session-records-http.test.js` | HTTP 场次流程、旧接口兼容、家长只读、权限、私有缓存和日志边界 |
| `test/question-image-assets.test.js` | 正式题图与 OCR 证据隔离、裁剪/扫描限制、历史题面结构过滤、题目与家庭删除联动 |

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

v43 新增：

- `learning_task_snapshots`：任务展示时冻结的最小安全题面/词条内容、阶段、知识点和内容版本；更新触发器禁止原地改写；
- `learning_snapshot_assets`：数学题面获授权图片的 `assetRef`、家庭/孩子、快照与内部存储键映射；对外接口只返回 `assetRef`；
- `learning_submitted_records`：结果提交成功时与证据、掌握和复习安排在同一个事务中写入；按“家庭 × 孩子 × 来源事件”唯一，记录 `learningDate`、`timeZone`、提交答案、结果、核对方式、提示/答案揭示/协助、`operatorRole`、策略版本和真实提交时间；
- `learning_submitted_record_corrections`：系统纠错只允许追加更正事实，保留原记录和原因，不允许更新或删除原事实；
- `learning_review_instances`：到期复习实例与具体会话任务绑定；同一学习轨道只允许一个活动实例，提交时原子消耗并写入 `next_due_at`，会话跳过、退出、超时或过期时取消；
- `learning_cursor_revisions`：按家庭/孩子记录明细修订代次；新增提交、系统更正或删除联动后使旧游标失效；
- v43 迁移将历史 `learning_evidence` 回填为已提交记录，但没有当时可靠题面/词条快照的记录统一标记 `snapshotStatus=unavailable`，不从当前题库或词书回填。

v44 新增：

- `mistake_parts.calculation_layout`：可为空的计算形式，只接受
  `horizontal / vertical / stepwise`，用于表达同一道计算题内不同小问可以分别采用
  横式、竖式和脱式；
- v44 是加法迁移，旧小问保持 `NULL`，不根据题目级
  `mistakes.calculation_layout` 回填；
- 读取展示时按“小问形式优先、空值沿用题目级默认值”解析实际生效形式；非计算题
  拒绝小问计算形式，从计算题切换为非计算题时清除旧小问形式并记录题目修订；
- 任务快照保存解析后的生效形式，后续编辑题库只影响新任务，不改写当前任务和历史
  证据。

关键约束：

- `event_id` 与 `request_id` 的唯一性按家庭/孩子作用域隔离，不使用跨租户全局唯一值；
- `request_id` 相同、但会话类型不同的重放返回 `LEARNING_REQUEST_ID_CONFLICT`；
- 所有学习数据同时带 `family_id`、`student_id`，查询经过当前租户上下文；
- 展示快照和已提交记录是不可变事实；刷新、重试、题库编辑、词书更新或策略升级都不能改写历史；
- 计算题的公共题干、有序小问和生效计算形式共同构成完整题面；不能只保存或展示
  “1. 计算下面各题。”，也不能把题目级默认形式强制套用到所有混合小问；
- 竖式只保存规范算式摘要、计算形式标记和受权原题图片，不转换文字坐标，也不声称
  识别学生纸上的竖式计算过程；

v45～v46 新增：

- `vocab_settings.english_auto_wait_seconds INTEGER NOT NULL DEFAULT 10`，
  数据库约束只接受 `3–60` 的整数秒，语义是当前孩子英语自动听写中当前词最后
  一轮朗读结束后到播放下一词（末词后进入核对）前的等待秒数；
- `vocab_settings.chinese_auto_wait_seconds INTEGER NOT NULL DEFAULT 10`，
  使用相同的 `3–60` 整数秒约束，语义是当前孩子语文自动听写中当前字词最后
  一轮朗读结束后到播放下一词（末词后进入核对）前的等待秒数；
- v45 与 v46 均为加法迁移，已有设置行升级后对应新列自动取 10 秒并保留原有
  每日上限、英语模式、另一学科等待配置、教材选择及 `updated_at`，不改变历史听写证据；
- `GET /api/vocab/settings` 返回该字段，`PUT /api/vocab/settings` 支持局部更新
  并继续以认证上下文中的当前孩子为所有者；请求体中另一个 `studentId` 不生效；
- `GET /api/vocab/settings` 同时返回 `englishAutoWaitSeconds` 与
  `chineseAutoWaitSeconds`，`PUT` 可独立局部更新任一字段或同时更新两者；
- OpenAPI 升为 `0.36.0`，声明两学科默认值、3–60 秒范围以及“仅当前孩子对应学科自动模式”；
- 配置读取失败不阻断听写；学生端从下一场英语听写生效，当前会话不中途变速，
  两遍朗读之间的固定短间隔、手动播放和另一学科设置均不受影响；
- 历史 `vocab_review_events`、旧 `mastery_evidence` 和旧 `review_schedule` 不改写，不自动提升为新掌握；
- 删除学习数据必须按家庭或孩子作用域执行：`deleteFamilyLearningData(familyId)` 用于家庭级删除，内部方法 `deleteFamilyStudentLearningData({ familyId, studentId })` 供后续硬删除孩子的同一流程调用；两者都在单事务内清理学习会话、任务、证据、掌握、复习实例、展示快照、已提交记录、更正、回执、页面/音频授权和听写设置，提交后仅在无其他引用时删除附件文件，并递增目标设备的 `cache_epoch` 与目标孩子的游标修订代次。按孩子删除不影响其他孩子，事务失败不会删除文件或留下部分清理。

v47 新增：

- `attachments.asset_role` 取值为 `content` 或 `ocr_evidence`，默认 `content`；
  `content` 是上传或用户确认的正式题图/题目附件，`ocr_evidence` 是扫描流程生成的
  OCR 来源切图；
- 普通错题、列表、复习和仪表盘接口的 `attachments` 只返回 `content`；单题详情仅在
  `ocrEvidence` 返回 `ocr_evidence`，且不暴露存储键或原始文件名；
- OCR 证据不能绑定为普通附件、不能裁剪、不能作为新扫描原图，也不能进入题面内容
  单元或选项图片；替换正式附件只处理 `content`，不会误删证据；
- 数学任务快照只捕获 `asset_role='content' AND kind IN ('question','part')` 的图片。
  竖式 OCR 自动切图不再冒充正式题图；若需保留竖式排版，必须上传或明确确认正式题图；
- 被来源、内容单元、派生记录或选项图片引用的未绑定扫描原图受 24 小时 TTL 清理保护，
  直接删除返回 409；
- v47 保守回填已确认导入候选中可验证的旧 `scan-<candidateNo>.png` 切图，并清理其
  在文字/图片派生结构中的引用，不改写任何历史学习快照；
- OpenAPI 升为 `0.37.0`，`Attachment.assetRole`、单题详情的 `ocrEvidence` 与
  `imageDerivations` 不含 `storageKey` 均有契约约束；
- 删除题目、孩子或家庭时，正式题图和 OCR 证据元数据、文件及后续缓存均联动清理。

v48 新增：

- 加法建立 `learning_session_records`、`learning_session_record_items`、
  `learning_session_verification_receipts` 与只读视图
  `learning_daily_visible_records`；身份、完成结果和回执由数据库触发器保护，普通产品
  流程不能覆盖已完成场次；
- 场次来源固定为 `web` 或 `esp32_terminal`，状态固定为
  `pending_verification` 或 `completed`；`sessionId` 同时是场次记录、待核对和
  `xiaoan-web` 待办的唯一关联键，不另建第二套状态；
- Web 听写在最后一项人工核对提交后只形成一条 `web/completed`；旧
  `/api/vocab/reviews` 响应保持原形状，并在同一事务映射为 `web/completed`；
- ESP32 使用现有内部 `complete_session` 上报后形成一条
  `esp32_terminal/pending_verification`，只固化已经呈现过的目标前缀；终端只依赖现有
  听写完成能力，不新增 OCR、手写识别或固件判题；
- 学端在同一个 `POST /api/learning/v2/record-sessions/{sessionId}/verification`
  原子提交完整且唯一的逐项结果。`correct` / `incorrect` 仍写统一
  `manual_check` 证据、掌握和复习实例；`unchecked` 只形成最终展示事实，不写证据、
  错因、掌握或调度，也不消费复习实例；
- 正确复习项仍遵循 ADR-0010 在同一事务消费到期实例、移出当天队列并安排到后续家庭
  自然日；未核对的新词仍是未学新词，未核对的复习词保留原实例和原到期；
- 终端完成上报时冻结 `learningDate` 与 `timeZone`，隔日核对不改变归属日；待核对
  场次不进入每日明细，确认完成后才按终端上报日期出现，并把 `unchecked` 单列而不
  纳入正确率或错误率分母；
- 核对回执以家庭、孩子和 `eventId` 幂等，并保存请求哈希；相同载荷重放返回原响应，
  相同 `eventId` 的不同载荷或已完成场次的新 `eventId` 返回 409，不产生第二条记录；
- 新增接口：`GET /api/learning/v2/record-sessions?status=`、单场详情、上述核对
  POST，以及家长只读 `GET /api/parent/learning-records?childId=&status=` 和单场
  详情。家长路径非 GET 返回 405，不存在家长专属判题或重评接口；
- 所有学端/家长学习记录响应及错误响应使用 `Cache-Control: private, no-store` 和
  `X-Content-Type-Options: nosniff`；平台管理员、设备令牌、匿名、跨家庭和跨孩子
  访问均被拒绝；日志和审计只含场次 ID、状态与数量，不含词条、释义、答案、完整
  请求体或查询串；
- 记录读取只依据服务端认证上下文；浏览器会话不能向内部服务创建的 ESP32 场次写入
  事件，防止通过 Web 入口冒充终端来源。当前 `family_users` 仅有家庭所有者账号，
  因此现有学端家庭会话的操作者按认证主体审计为 `parent`，不接收客户端伪造的
  `operatorRole`，也不在没有学生登录身份时伪造 `student`；
- 删除孩子或家庭时同事务清理场次、项、核对回执和后续游标缓存；OpenAPI 升为
  `0.39.0`，冻结五个新路径及只读/私有缓存约束。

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
- 浏览器 `parent_session` 继续使用上述诊断、修补、独立、变式和延迟保持闭环；Agent 的 `internal_service` 数学会话只承接终端错题复习，不再调用最小缺口诊断回退；
- `internal_service` 只查询当前家庭、当前孩子、`subject='math'`、`content_type='mistake'`、状态为 `active/scheduled` 且 `due_at <= now` 的 `learning_review_items`，并要求关联题目仍属于错题类别、对应 `track_key` 未被活动任务或复习实例占用；满足条件时只生成一道 `math_retention` 任务及活动复习实例；
- 内部数学会话没有符合上述条件的到期错题时，返回 `409 LEARNING_NO_DUE_MATH_REVIEW`（“今天没有需要复习的数学错题”），不得回退到诊断、修补、变式或题库题；完成复习后仍按统一事务消费实例并写入下一次到期。

### 3.2 英语单词与语文词语听写

- 英语和语文自动听写的题间等待分别读取
  `vocab_settings.english_auto_wait_seconds` 与
  `vocab_settings.chinese_auto_wait_seconds`（各自默认 10 秒、范围 3–60 秒），
  只归属于当前认证孩子；同家庭不同孩子和跨家庭互不影响。两个值彼此独立，
  不进入掌握政策、复习调度或每日明细；
- 新策略只接受 `typed` 和统一的 `manual_check`；`paper_self_check`、`trusted_review` 仅保留给历史 `m1-v2.0` 会话恢复，新会话提交时明确返回 `LEARNING_ANSWER_MODE_RETIRED`；
- 英语 `typed` 由服务端确定性比对，无提示且答案未揭示时是 `verified` 独立证据；
- 语文 `typed` 可能受输入法联想影响，按 `manual_check / self_reported` 处理，不得伪装成确定性验证；
- 学生和家长都从同一个学生端界面提交 `manual_check`，明确给出 `correct` 或 `incorrect`；声明式入口和内部协议均映射到同一条 `submit_answer` 主链；
- `operatorRole` 只记录实际操作者用于审计，不改变证据置信度、掌握阶段或复习日期；不存在家长专属判题页面、菜单、开关、接口或特权路径；
- 错词会生成 `dictation_repair` 任务和新的不透明音频授权；
- 订正任务紧跟当前错词插入，后续待做项顺延一位；同一单元内同一个词条的多个来源只计一次；
- 听写队列复用现有 `vocab_items`、教材词书和标准音频目录，不新增第二套词书数据；
- 相同教材相同单元的词语包含某生字时，该生字不单独出题；未覆盖生字使用 occurrence 上固定组词，不由模型临时组词；
- 听写队列顺序固定为“多次错词的到期复习 → 其他到期复习 → 近期未修复错词 → 家长计划或未学过的新词”；
- `vocab_settings.daily_limit` 控制同一自然日（Asia/Shanghai）内不同有效词条的总上限；同一天多个会话共享已用配额，错词订正、重复提交和同一词条再次出现不重复占名额；
- 单场听写最多选择 24 项；每日上限大于 24 时，剩余配额留到后续会话。进入队列的答案必须能在 `dictation_complete` 默认版式（27px、两栏 318px）中完整显示，超宽英文对白或短语不进入听写队列，也不占用本场名额；
- 有已保存训练计划时，新词数仍受当日剩余配额约束：按天数模式取“计划剩余日均新词数”，按每日词数模式取家长设置的固定每日新词数；无计划时从当前有效教材的未学过词补充；
- 单会话同时受数量和活跃时间双限额。暂停停止计时，恢复继续；计划、当前任务、累计活跃时间和完成状态持久化在 SQLite，进程重启后可从后端恢复；达到时间上限时先保存本轮已提交证据，再跳过剩余任务并自动完成；
- 慢速音频不在当前 M1 范围：不进入 `allowedActions`，直接请求返回 `422 LEARNING_AUDIO_RATE_UNSUPPORTED`；`GET ...?rate=slow` 同样明确拒绝，不能把正常音频伪装成慢速。

### 3.3 统一人工核对与正确复习重调度

- `manual_check` 只说明核对方式，不因操作者是学生还是家长而升级为系统验证；提示、答案揭示或实质协助会继续降权；
- 延迟、无协助的保持/重测结果可按学科记忆策略推进阶段，但这是任务阶段与学习条件的作用，`operatorRole` 始终不参与政策计算；
- 到期复习项提交时，在同一幂等事务中完成：写证据、写掌握、消费当前 `learning_review_instances`、移出当天待复习队列、写新的 `next_due_at`、写已提交记录和事件回执；
- 新策略写入的 `next_due_at` 必须严格晚于提交时刻所属家庭自然日；刷新、重试、跨设备恢复或重新创建会话都不能让同一个正确到期实例当天再次出现；
- 正确复习项离开当天待复习队列后仍按原学习记录的保留策略保存在提交日期的每日明细中；错误项可进入一次订正，但原错误记录不被覆盖。

### 3.4 旧版 Web 听写复习队列修正

- `/api/vocab/settings` 增加当前孩子的 `englishAutoWaitSeconds` 与
  `chineseAutoWaitSeconds` 读写：各自默认 10 秒，只接受 3–60 整数，更新任一字段
  或其他设置时保留未提交字段的原值；请求体中的 `studentId` 不参与定位，
  不能读写其他孩子或家庭的设置；
- 旧版听写浏览器链路继续使用 `/api/vocab/review/today`、`/api/vocab/items`、`/api/vocab/dictation` 和 `POST /api/vocab/reviews`，不迁移或改写历史 `vocab_review_events`；
- `GET /api/vocab/items` 新增 `due=true` 筛选：只返回 `status=active`、已学且 `due_at <= 当前自然日` 的条目；不带 `due` 时保留原查询行为供管理和兼容调用方使用；
- `GET /api/vocab/dictation?scope=review&status=active` 只从当日到期且已学的条目生成队列；`status=mastered` 仍用于查看已掌握分类；
- 正确提交沿用现有间隔策略更新 `due_at`（严格晚于当前自然日）或进入 `mastered`，随后页面重新拉取当日队列；当前实现同时修复 `xiaoan-web` 与后端旧静态页，使正确项在当天列表、刷新、重开页面和重复提交后都不再出现，只有服务端日期到达新 `due_at` 后才重新出现；
- 旧版 `POST /api/vocab/reviews` 的同日重复提交继续按最后结果覆盖排期并保留历史事件，重复正确提交不会在同一自然日再次推进间隔；
- OpenAPI 契约升至 `0.32.0`，仅新增可选查询参数和收紧 `scope=review&status=active` 的语义，不改变响应字段和其他旧接口。

## 4. 浏览器学习接口

浏览器接口仍要求家庭会话，匿名请求返回 401；租户和孩子来自后端会话，不能通过 JSON 指定其他孩子。

```http
POST /api/learning/v2/sessions
GET  /api/learning/v2/sessions/{session_id}
POST /api/learning/v2/sessions/{session_id}/events
GET  /api/learning/v2/sessions/{session_id}/tasks/{task_id}/assets/{asset_ref}
GET  /api/learning/v2/audio/{audio_id}?format=mp3|ogg
GET  /api/learning/v2/progress
GET  /api/learning/v2/reports/weekly?to=<ISO time>
GET  /api/learning/v2/reports/history
GET  /api/learning/v2/reports/history/{report_type}/{period_key}
GET  /api/parent/children/{child_id}/daily-learning
GET  /api/parent/children/{child_id}/daily-learning/records/{record_id}
GET  /api/parent/children/{child_id}/daily-learning/assets/{asset_ref}
```

浏览器会话视图包含：

- `session`：状态、学科、政策版本、时间预算和到期时间；
- `progress`：总任务/完成数；
- `task`：当前任务和 `presentation`；
- 数学 `task.presentation.assets`：当前任务快照中属于题目或小问的图片不透明引用，
  只含 `assetRef / mimeType / altText`，不返回题库附件编号、原始地址或存储键；
- 数学 `task.presentation.parts`：任务创建时冻结的有序小问，只含
  `partNo / label / prompt` 展示字段；不返回标准答案、学生作答、提示或解析。
- `allowedActions`；
- `result`（仅在提交事件响应中）：是否独立、置信度、阶段/间隔变化和反馈。
- `dictationPlan`（仅听写会话）：日期、教材/词书、数量与时间限额、可用/已计划/顺延数量、活跃时间进度和自动完成原因；不包含答案或原文；
- 数学会话另有 `mathFlow`：当前阶段、最小缺口与原因、已执行步骤和下一复习安排。

浏览器请求体目前使用领域字段：

```json
{
  "eventId": "evt_web_0001",
  "kind": "submit_answer",
  "payload": { "answerMode": "typed", "answer": "apple" }
}
```

人工核对统一使用学生端事件，不能在载荷中声明操作者特权：

```json
{
  "eventId": "evt_web_manual_0001",
  "kind": "submit_manual_check",
  "payload": { "result": "correct", "errorCategory": "unknown" }
}
```

浏览器处理会将 `submit_manual_check` 映射到既有 `submit_answer` 主链并固定
`answerMode=manual_check`、`source=web`；退回真实 `incorrect` 时必须明确提交，
不会在未提交时创建明细记录。

### 4.1 家长每日学习明细

三条 `/api/parent/children/...` 路由均为只读 `GET`，需要当前家庭家长会话：

- 列表默认按服务端家庭时区取当天，接受 `date=YYYY-MM-DD`、可选
  `subject=english|chinese|math`、`limit=1～100` 和上一页 `cursor`；禁止未来日期；
- `summary` 始终统计该日期的全部已提交记录，不随 `subject` 过滤；`sections`
  只包含本次分页的已提交记录，按英语、语文、数学和提交时间稳定排序；
- 游标使用 HMAC 签名，绑定家庭、孩子、日期、学科、排序版本、快照点和修订代次，
  默认 15 分钟过期；跨作用域返回 409，过期或修订代次变化返回 410；
- 列表只读取 `learning_daily_visible_records` 与冻结快照，不读取当前待复习队列
  或当前可编辑题库；该视图只投影已完成听写场次及普通数学已提交记录，`unchecked`
  项单列且没有证据 ID、错因或操作者；分页快照保证后续新提交不会插入旧游标的结果；
- 详情返回单条记录和追加式系统更正；`snapshotStatus=unavailable` 时不得向当前
  题库补题；纸笔/人工核对记录的 `capturedAnswer` 为 `null`，仅真实采集过的
  `typed` 答案返回文本；
- 附件接口只允许读取被已提交记录引用的家庭/孩子快照图片，返回
  `Cache-Control: private, no-store, no-transform`、`same-origin` 和 `nosniff`；
- 列表、详情与错误响应均为 `Cache-Control: private, no-store`；平台管理员令牌
  不能绕过家庭授权，跨家庭或不存在统一返回 404；
- `LEARNING_CURSOR_SECRET` 未设置时回退 `LEARNING_AGENT_SERVICE_TOKEN`；两者都
  为空时返回 503 `LEARNING_DAILY_DETAIL_UNAVAILABLE`，不会返回伪造空日；
- 读取只记录家庭、孩子、日期、请求者和结果状态的最小审计元数据，日志不得记录
  题面、答案、词条或完整查询串。

### 4.2 数学原题图片与示意图的任务快照展示

数学任务创建时已经把有效题目图片写入 `learning_snapshot_assets`。浏览器会话返回
当前任务快照的不透明 `assets` 引用，`xiaoan-web` 通过当前家庭会话读取：

```http
GET /api/learning/v2/sessions/{session_id}/tasks/{task_id}/assets/{asset_ref}
```

- 查询同时校验家庭、当前孩子、学习会话、任务、任务快照和附件引用；匿名请求
  返回 401，跨家庭/孩子或错误任务引用统一返回 404；
- 只返回快照捕获的 JPEG、PNG 或 WebP 原/裁剪图片，不接受外部 URL 或存储路径；
- 仅捕获 `question / part` 图片，不把 `answer` 学生作答或 `draft` 录题来源图当成
  题面；只有 `assetRole=content` 的上传或确认图片可以进入快照，OCR 自动切图以
  `ocr_evidence` 只作来源追溯，不进入任务快照；
- 题目文字始终保留；有正式题图或示意图时作为“题目图片（上传的题图或题目中的示意图）”
  补充展示，
  没有图片的纯文字题不渲染图片区，也不把图片当作所有题目的唯一载体；
- 响应使用 `Cache-Control: private, no-store, no-transform`、`same-origin` 和
  `nosniff`；浏览器以家庭会话下载后生成临时对象地址，任务切换或离开页面时撤销；
- 有原题图片但未加载完整时，Web 禁用作答提交并提供重试，避免把“计算下面各题”
  等标题文字误当作完整题面，或漏看题目示意图；图片获取失败不会写入学习证据；
- 图片来自任务快照而不是实时题库，所以学习过程中修改题库不会替换孩子当前看过
  的题面；后续历史每日明细仍只读自己的冻结快照。
- 数学任务快照 schema v2 同时保留公共题干、题目级兼容形式和有序小问；每个小问
  包含 `partNo / label / prompt / calculationLayout`，其中
  `calculationLayout` 是题目级默认值与小问自身设置合成后的生效值。新建、修补、
  独立练习、变式和保持任务都会冻结这些字段，历史每日明细的 `blocks` 也会按
  “公共题干 → 小问标签与形式 → 小问题面”保存完整题面。旧 schema v1 快照缺少
  小问字段时，只为尚未结束的旧任务做当前小问的兼容展示，不改写原快照，也不把
  当前题库内容回填进历史明细；
- `xiaoan-web` 的数学练习页按“主题干 → 小问列表 → 原题图片”完整展示，不把
  “计算下面各题”一类公共指令误当作唯一题面；
- 计算题的领域结构是“公共题干 + 有序小问”。同一题组可有多个计算小问；竖式、
  横式、脱式属于小问的计算形式，题目级 `calculationLayout` 只能作为旧数据或同构
  题组的默认值。编辑器、扫描确认、题库详情和练习页统一使用小问字段；若任一
  小问要求竖式，只有用户上传或确认的正式题图才会作为 `attachments` 保存和展示；
  OCR 自动切图保留在 `ocrEvidence`，不冒充正式题图，也不据此声称识别了学生
  手写竖式过程。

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
    "submit_result",
    "pause_session",
    "complete_session",
    "end_session"
  ],
  "presentation": {
    "audio_id": "aud_...",
    "rate": "normal",
    "page_id": "page_..."
  },
  "speech": "先听一遍，再把听到的单词或词语写下来。"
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
  "name": "submit_manual_check",
  "payload": {
    "source": "device",
    "result": "correct",
    "errorCategory": "not_heard"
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
| `submit_manual_check` | `submit_answer`（固定 `answerMode=manual_check`） |
| `request_audio_replay` | `request_audio_replay`（仅 `rate=normal`） |

提交载荷：

- 数学：`{"source":"device","answer":"1"}`；
- 英语/语文键入：`{"source":"device","answerMode":"typed","answer":"apple"}`；
- 英语/语文统一人工核对：`{"source":"device","result":"correct|incorrect","errorCategory":"..."}`，协议名使用 `submit_manual_check`，服务端固定 `answerMode=manual_check`；
- 新策略不接受 `paper_self_check` 或 `trusted_review`；历史 `m1-v2.0` 会话仍可恢复，但不能借旧值创建新的家长判题或可信复核路径。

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
- 支持 `?text_scale=xsmall|small|default|large|xlarge`，缺省为 `default`；非法值返回 `400 LEARNING_TEXT_SCALE_INVALID`。渲染缓存键和 ETag 均包含字号，避免不同字号错误复用 304；
- 默认字号继续使用既有 56px 听写提示和 27px 听写核对版式。放大后如内容放不下，正文/提示逐级回退到可读字号或明确拒绝，听写完成页可改用三栏；任何档位都不得截断题目、选项或答案；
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
| `dictation_prompt` | 英语/语文听写任务、未揭示答案 | 保留顶部学科与进度，正文仅显示居中提示；语文为带声调拼音，英语为中文释义，默认 56px、最多三行，按字号档位调整并在放不下时回退；不包含答案或另外的操作说明 |
| `dictation_complete` | 英语/语文听写完成后 | 一屏按题号显示本次听写全部正确答案，最多 24 项；默认左右两栏各 12 项、27px、行距 33px，大字号可改用三栏并在必要时回退；选题阶段已排除超宽答案并将单场上限设为 24，渲染阶段对异常旧数据仍拒绝超宽或超过 24 项的页面，不截断答案 |

进行中页面状态与服务端当前任务强绑定：请求提示、揭示答案、进入下一任务、暂停/恢复、结束或超时都会使旧状态页面失效。听写完成后签发独立的 `dictation_complete` 核对页，授权仍绑定家庭、孩子、设备和该已完成会话；旧听写提示页立即返回 stale。旧 `/api/eink/*` 保留给旧路径和兼容调试，不作为新 Agent 主链路。

## 6. 数学与听写当前能力边界

已完成：

- 数学诊断、最小知识缺口、提示修补、独立练习、同知识点不同题的真实变式、延迟保持与下次复习展示；
- 数学当前任务生成、提示阶梯、答案门控、确定性判题、独立/提示证据、练习后动态推进任务；
- `/api/learning/v2/progress` 与周报汇总 `learning_evidence / learning_mastery / learning_review_items`，输出稳定知识点、优先缺口、家长行动和真实数据边界；
- 历史报告只读接口从 `report_snapshots` 返回当前家庭、当前孩子的旧版日报/周报列表与详情；详情只白名单化呈现快照中的报告事实，损坏或缺失载荷显式返回 `snapshotStatus=unavailable`，不读取当前题库或待复习队列补算；平台管理员和终端身份不能绕过家庭授权；
- 英语与语文听写任务、标准音频授权、统一 `manual_check`、键入校验、错词修复、延迟保持和隔离；
- 学生与家长共用同一人工核对主链，实际操作者只进入审计字段，不改变政策结果；
- 到期复习实例原子消费、当天离队和严格晚于家庭自然日的下一次调度；
- 每日学习明细后端：不可变展示快照、已提交事实、历史日期、家庭时区、稳定游标分页、受权附件、显式缺失快照和审计更正；
- 学习场次记录后端：一次学习一条唯一记录、ESP32 待核对、完整原子核对、`unchecked` 隔离、幂等回执、家庭/孩子只读隔离和每日明细衔接；
- 删除家庭或按孩子删除学习数据时，在单事务内联动清理快照、记录、更正、复习实例和附件引用，并递增目标设备缓存代次与游标修订代次；仍被题库或其他孩子引用的共享图片不会误删；
- 暂停、恢复、结束、主动完成和重听事件；
- 会话请求幂等、事件幂等、设备绑定和跨家庭隔离；
- 家长端孩子管理、设备管理、进度、周报、手动配对码 UI，以及终端发起/家长确认/终端单次领取的扫码动态绑定；
- Agent 为已认证设备定时上报 heartbeat，家长设备页据此显示在线状态；
- 旧全量接口回归与旧 `m6-v1` 回归。

仍需后续迭代：

- 变式目前要求同一知识点至少存在两道题；没有第二题时不会生成伪变式，需要家长继续录入题目；
- 跨知识点迁移题和更高难度的变式生成策略；
- 跨设备同时打开多个听写会话的配额预留仲裁；当前每日配额按已提交的有效词条扣除，正常顺序恢复/继续学习不会超额；
- 硬件终端图片型数学题、答案反馈页和更多题型的自定义页面排版；浏览器练习页已可读取任务快照图片，但当前无安全文字题面的图片题仍不向墨水屏签发页面；未开放的页面类型必须返回明确错误或省略 `page_id`；
- `xiaoan-web` 的 `/parent/daily`、学习记录列表/详情和待核对页面尚未开发；按产品开发指导，必须先提交桌面端、移动端和关键状态设计图并经产品负责人确认后再编码；
- 不开发家长专属判题、重评、修改阶段、重排复习或远程控制入口；慢速音频按 ADR-0005 不在本轮 M1 范围；
- 真实固件编译、烧录后的扫码配对、心跳、断网复连、P95 延迟和极端内存测试；本机开发环境没有 ESP-IDF，需在已安装 ESP-IDF 的机器完成。

## 7. 迁移、回滚与上线

- 当前 schema 为 v48，v33～v48 均为加法迁移，不改写旧错题、词书、复习事件和掌握表；
- v43 为既有证据补建只读明细记录，缺失历史快照显式标记 `unavailable`，不回填当前题库内容；
- v44 只新增 `mistake_parts.calculation_layout`，旧行保持 `NULL`；旧任务继续按
  原快照或题目级兼容值展示，不批量回填，也不影响旧题掌握状态；
- v45 只新增 `vocab_settings.english_auto_wait_seconds`，旧行默认 10 秒；旧客户端
  忽略新增响应字段仍可使用，回滚镜像不删除该列，重新升级前仍须核对迁移校验和；
- v46 只新增 `vocab_settings.chinese_auto_wait_seconds`，旧行默认 10 秒，并保留
  v45 英语配置；旧客户端忽略新增响应字段仍可使用，回滚镜像不删除该列；
- v48 只新增学习场次、记录项、核对回执和只读每日视图，并从既有
  `learning_submitted_records` 保守回填听写历史；缺失历史快照保持
  `snapshotStatus=unavailable`，不从当前词书回填。回滚镜像不删除 v48 表，重新升级
  前必须确认迁移校验和一致；
- 迁移前沿用仓库一致性备份；生产数据升级后若回滚镜像，旧服务必须能够忽略新表；
- 新学习链路应先灰度和影子验证，不与旧复习接口同时为同一事件写掌握；
- 一旦新会话开始产生生产证据，回滚前必须停止相关写入并备份当前数据库；回滚镜像不会删除 v43/v44 表，但重新升级前必须确认迁移校验和一致；
- 不执行删除旧表、旧策略、旧接口或旧 `vocab_review_events` 的操作，直到出现独立清理 ADR 和调用方清单。

## 8. 验证结果

本轮验证：

- `pnpm test`：517/517 通过；
- 本轮受影响测试：`learning-session-records` 覆盖唯一场次、待核对、原子核对、幂等回执、`unchecked` 不推进、跨日归属、隔离、不可变快照和删除联动；`learning-session-records-http` 覆盖 Web/旧接口兼容、ESP32 上报、家长只读、匿名/设备/管理员拒绝、跨家庭/孩子、私有缓存及 500 日志最小化；`migrations` 覆盖 v47→v48 历史回填、视图和幂等；`api-docs` 覆盖 OpenAPI `0.40.0`、历史报告只读路径和私有缓存约束；
- 既有学习核心回归继续通过：`learning-family-time`、`learning-core-v3`、`learning-daily-detail`、`learning-daily-detail-http`、`learning-dictation-plan`、`question-basic-types`、`question-intake-ocr-agent`；
- 受影响源文件 `node --check` 与 `git diff --check` 通过；
- 新增测试覆盖：Agent 协议字段、Bearer 服务身份、设备绑定/撤销边界、`request_id` 幂等、事件 `Idempotency-Key` 一致性、重复事件 `duplicate=true`、数学/听写证据确定性、统一 `manual_check`、操作者中立、修复任务音频授权、跨孩子同事件 ID 隔离、暂停/重听/提交及旧策略回归。
- 页面测试覆盖：不透明 `page_id` 同状态复用、48,000 字节/极性/无压缩、ETag 与 304、跨设备/跨家庭拒绝、提示后旧页面 `409`、完成后失效、过期 `410`、设备吊销 `403`、数学/英语/语文安全快照不含答案，以及 v33→v34 加法迁移。
- 每日明细测试覆盖：只记录已提交事实、正确复习离队后保留历史、跨时区自然日冻结、数学题面/附件快照、题库更新不改历史、旧记录 `snapshotStatus=unavailable`、稳定游标冻结与拒绝非法作用域、系统更正追加事实、家庭/孩子/管理员权限边界、日志最小化、家庭删除联动，以及按孩子删除的单事务回滚、跨孩子隔离、共享附件引用保护和缓存/游标失效。
- 场次记录测试覆盖：一次听写唯一 `web/completed` 或 `esp32_terminal/pending_verification`、只固化已呈现前缀、完整逐项核对、未核对不写证据或调度、正确复习消费并延后、事务回滚、同 `eventId` 重放/冲突、不可由 Web 冒充终端来源、跨日冻结、家庭/孩子隔离、家长接口只读、快照不随词书修改和删除联动。
- 数学任务展示测试覆盖：小问按 `partNo` 冻结、标准答案/学生答案/提示/解析不进入展示快照、题库后续编辑不改当前任务、旧 schema v1 任务只做不落库的兼容展示、页面安全题面包含全部小问，以及数学错题、复习和家长每日明细不纳入 OCR 来源证据。

## 9. 后续联调清单

1. Agent 只从会话响应的 `presentation.page_id` 获取页面，经当前设备身份代理 `GET /internal/v1/learning/pages/{page_id}`，校验 48,000 字节/未压缩/ETag，并把 304 原样透传；禁止把 URL 或旧 `/api/eink/*` 暴露给设备；
2. Agent 修正“已绑定连接中的 `resume_session` 被重新绑定逻辑截获”的问题，确保暂停后能通过设备事件恢复；
3. Agent/固件将人工核对统一改为 `submit_manual_check`，并只传 `correct|incorrect`、可选错因与协助信息；实际操作者由后端认证上下文确定，客户端不能声明家长特权；页面变更后使用新 `page_id`，遇到 `409/410` 重新获取会话而不是复用旧屏幕；
4. 补图片题/答案反馈页；慢速音频按 ADR-0005 明确拒绝，不在本轮补做；
5. `xiaoan-web` 接入家庭会话的新学习 API，删除对旧接口的复制式掌握判断；
6. `xiaoan-web` 的 `/parent/daily` 必须先完成桌面端、移动端、空态、分页、缺失快照、越权与游标失效设计图并取得产品负责人确认，再接入三条只读明细接口和私有缓存清理；
7. 在临时 SQLite 备份库和模拟家庭上做真实 Agent、后端、假设备/真设备 E2E，再考虑部署切流。
