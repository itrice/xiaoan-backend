# 子鱼学习AI · 全学科学习伙伴

子鱼学习AI 是面向小学 3～6 年级全学科的 AI 学习伙伴（当前知识库数据覆盖人教版六年级数学，其余年级与学科待排期扩容）。它不以“快速给答案”为目标，而是通过错题定位薄弱知识点，再让学生独立重做，直到能够稳定掌握。

## 当前版本

- 记录题目、原答案、正确答案、订正记录和主要错因。
- 根据题干关键词自动判断六年级数学知识点。
- 按“待复习 → 练习中 → 需巩固 → 已掌握”四状态管理错题。
- 每日优先安排当前不会的题；复习时先作答，卡住后再给提示和步骤。
- 连续两次独立答对后标记为掌握，并按 7/14/30 天间隔安排回顾。
- 提供日总结、家长可读周报、掌握变化和提示依赖统计。
- 按知识点聚合错题数量、复习状态与掌握度。
- 九个受控学习工具，支持权限、Schema、幂等、硬超时和调用审计。
- 支持修改录错的题目、答案、知识点和订正记录，并保留修订历史。
- 支持一道题包含多个小问，为每个小问保存独立答案、可接受答案变体和判题结果。
- 支持拍照、相册和桌面粘贴录入图片题；原图保存在本机，SQLite 只保存元数据。
- 使用内部 OCR 识别图片；上传后无二次同意确认，OCR 文字再由纯文本模型分析小问和答案建议。
- 拍照选题支持单题和多题模式；多题先定位并编号，勾选后再逐题分析，不把边界发现误当成答案分析。
- 建立 12 个六年级数学知识点卡片、84 个知识片段和可追溯来源，支持别名与全文检索。
- 诊断、提示和作答评价只引用检索到的知识来源；覆盖不足时明确提示，不编造来源。
- 建立 90 条 M7 评测与安全样本，覆盖知识点识别、错因诊断、提示有效性、步骤评价和提示注入。
- 提供上下文长度、限流、模型异常降级、运营指标和全量学习数据删除能力。
- 提供电子墨水屏只读队列、800×480 1bpp 设备帧、PNG 预览和 ETag/304 增量响应。
- 数据默认保存在本机 SQLite 文件，不依赖云服务。

M3 已接入 OpenAI-compatible LLM 网关、知识检索工具和结构化诊断，真实 DeepSeek 模型 30/30 题自测已通过并完成验收；
本地规则继续作为模型未配置或调用失败时的降级方案。

M4 已通过整体验收：安全复习、分级提示、追问和 LLM 步骤评价均已交付并验证。

M5 已加入可发布知识库与检索：12 个知识点、来源引用、覆盖不足提示和 48 题检索评测
（含 12 道留出改写题）。Top-3 命中率 100%，Top-1 命中率 97.9%，验收者-ark 已复验通过。
知识内容为项目自编摘要，任课教师最终签字仍待完成。

M6 已通过验收：四状态掌握度与学习反馈、可追溯掌握证据、复习队列、日总结和周报均已交付。

M7 已加入评测、安全与稳定性能力：90 条已标注评测样本、提示注入识别、答案泄露扫描、
上下文超限保护、本地限流、模型异常降级、运营指标接口和全量学习数据删除接口。

M9.1 + M9.2 最小切片已完成：图片附件、人工裁剪、内部 OCR、单题/多题两阶段扫描、
多小问与标准答案建议、确认导入、附件清理和包含原图与裁剪图的备份恢复已可用。
多题 PR #53 的 `238/238` 自动化测试已通过，真实验收仍待执行。

电子墨水屏帧接口已完成：终端可直接读取到期队列和 48000 字节裸帧，服务端负责中文字体、
照片方向纠正、白纸区域裁剪、局部自适应二值化、排序和预览；照片缺失时自动回退文字页。

LLM 未配置时系统自动使用本地规则；配置方式、诊断链路和安全边界见
[LLM 接入说明](docs/06-LLM接入与诊断.md)。

根目录存在 `.env` 时，服务启动会自动加载；已有系统环境变量优先。

各阶段完成情况、完成日期和验证证据见
[实施进度表](docs/04-实施进度.md)。

## 运行

需要 Node.js 22.5 或更高版本和 pnpm。

```powershell
pnpm install --frozen-lockfile
node src/server.js
```

打开 <http://127.0.0.1:3000>。

如果当前环境通过 `pnpm start` 运行脚本，也可以使用等价命令：

```powershell
pnpm start
```

运行测试：

```powershell
node --test
```

等价脚本是 `pnpm test`。

## API 文档

服务启动后可直接打开交互式 API 文档：

- 文档页：<http://127.0.0.1:3000/api/docs>
- OpenAPI 3.1 契约：<http://127.0.0.1:3000/api/openapi.json>

文档页自带搜索、参数说明、请求/响应示例、Try it out 和 cURL 复制，
不依赖 CDN 或第三方运行时包。`/api/openapi.json` 可直接导入 Swagger Editor、
Postman 或 Insomnia，也可用于生成客户端代码。

当前 API 覆盖系统、教材、附件、错题、复习、知识库、反馈、墨水屏和运维共 45 条路径、
50 个操作。
正式路径不带尾斜杠；服务兼容 `/api/.../` 写法，并将 `/api`、`/api-docs`、`/docs`
重定向到 `/api/docs`，将 `/openapi.json` 重定向到 `/api/openapi.json`。
服务本身没有内置账号体系或 API Key，默认只监听 `127.0.0.1`；对第三方开放时，
请放在反向代理/API 网关之后，补充 TLS、鉴权、限流和访问日志。浏览器跨域调用
默认不被允许，第三方前端应使用同源代理或服务端调用。

写接口的幂等键放在 `Idempotency-Key` 请求头；错误统一返回
`{ "error": "...", "code": "..." }`。`DELETE /api/learning-data` 会不可逆删除
全部学习数据，调用前必须先备份。

## 电子墨水屏接口

三个接口均为匿名只读，不写学习数据：

- `GET /api/eink/queue?limit=20`：全部到期数量和最多 20 条最小摘要；
- `GET /api/eink/page?id=9&mode=question|answer`：恰好 48000 字节的设备帧；
- `GET /api/eink/preview?id=9&mode=question|answer`：与设备帧逐像素一致的 PNG。

设备帧每行 100 字节、共 480 行，MSB 在左，`0=黑`、`1=白`，不压缩。响应带强 `ETag`
和兼容头 `X-Etag`；再次请求带上 `If-None-Match` 时，内容未变化返回无 body 的 `304`。
照片题整页使用 `x=6..794、y=56..476` 的 788×420 区域，只保留页眉，不画分隔线和页脚。

运行画面验收材料生成脚本：

```powershell
node scripts/generate-eink-previews.mjs
```

预览和冷热耗时证据在本地生成、不入库。实现和已知限制见
[电子墨水屏接口说明](docs/墨水屏/02-帧接口.md)。

运行知识库检索评测：

```powershell
npm run evaluate:knowledge
```

运行 M7 评测与安全门禁：

```powershell
npm run evaluate:m7
```

历史 M7 报告已删除；稳定性与安全清单见 `docs/08-M7安全清单.md`。

历史评测报告已删除；评测结论以 `docs/知识库/02-审核清单.md` 和 Git 历史为准。

## 图片录题

在“录入错题”弹窗中可以直接拍照、从相册选择，或在桌面端把剪贴板里的图片粘贴到弹窗。
每道题最多 6 张，单张不超过 8 MB，支持 JPG、PNG 和 WebP；题目文字与图片至少填写一项。

图片卡片上的“裁剪”可以框出真正需要查看和识别的题目区域，支持拖动、八方向手柄、
90° 旋转和重置；保存后可“重新裁剪”或“查看原图”，也可以“恢复原图”回到整张图片。
裁剪不会覆盖原图，也不会重置掌握进度。

图片默认只保存在本机，OCR 调用同一部署环境内的内部服务，不上传外部多模态模型。
上传图片后不再显示同意勾选或二次确认。OCR 文字交给纯文本模型分析，完整结果只是候选，
必须由学生核对小问和标准答案后才能导入题库。

拍照选题默认单题模式。多题模式分两阶段：首轮只识别并标定题目边界和题号；用户勾选需要的题后，
系统逐题裁剪并分析小问、学生答案和标准答案建议。未完成逐题分析的边界候选不能导入。

OCR 或文本模型不可用时，可以直接手动填写文字并保存图片，不阻断录题。
接口、状态机、文件限制和隐私边界见 [M9 图片录题说明](docs/题库/08-图片录题契约.md)。

开发时自动重启：

```powershell
npm run dev
```

## CI/CD 部署（K3s）

仓库已提供 GitHub Actions 流程：Pull Request 执行测试；`dev`、`qa`、`main` 分支更新后
依次测试、构建 Docker 镜像并推送到 GHCR，再通过自托管 Runner 部署到对应 K3s 环境。
该流程使用
Dockerfile 构建镜像，不调用 Docker Compose，也不通过 SSH 上传源码。

流水线契约、Kubernetes 生产清单和首部署配置见
[docs/07-部署手册.md](docs/07-部署手册.md)。应用使用单副本和持久卷保存
SQLite、图片附件及备份；dev、QA、production 数据相互隔离，请勿把副本数调大。

## 手工 Docker Compose 部署（独立流程）

完整的目标机部署、更新、验证、备份与回滚步骤见
[docs/07-部署手册.md](docs/07-部署手册.md)。

镜像只包含程序。SQLite 数据库不放进镜像，而是挂载到**运行容器的那台主机**的持久目录。
重建镜像、升级版本或删除容器都不会影响数据。

> 重要：SQLite 必须和容器运行在同一台主机上，并使用本地文件系统。不要把实时数据库
> 放在 SMB/NFS 网络共享、跨主机同步目录或另一台电脑的磁盘上。SQLite 的 WAL 和文件锁
> 在跨主机文件系统上不可靠，可能导致锁错误或数据损坏。
>
> 如果程序部署在服务器或 NAS 上，数据库就挂载在那台服务器/NAS 的本地磁盘。
> 本机可以通过备份文件获取数据，但不要直接挂载正在使用的数据库。

### 数据库放容器内还是容器外？

| 位置 | 升级/重建容器后 | 直接备份 | 结论 |
| --- | --- | --- | --- |
| 镜像层 | 丢失 | 不能 | 禁止 |
| 容器可写层 | 通常丢失 | 困难 | 不要 |
| Docker 命名卷 | 保留 | 需要 Docker 命令 | 可用 |
| 宿主机目录（bind mount） | 保留 | 直接复制或运行备份脚本 | 推荐 |

本项目默认使用宿主机目录：容器内路径是 `/app/data/learning.sqlite`，
实际文件在 `${DATA_DIR}/learning.sqlite`。升级时只替换镜像和容器，数据目录不动。

本项目只需要一个应用容器。SQLite 是嵌入式数据库，随 Node 进程运行，不需要再启动
MySQL/PostgreSQL 容器；数据库文件通过目录挂载放在容器外。

### 目标主机准备

1. 安装 Docker Engine 和 Docker Compose。Windows/macOS 可用 Docker Desktop，
   Linux 使用发行版仓库或 Docker 官方仓库。
2. 准备固定的数据目录，放在项目目录之外：
   - Linux：`/srv/math-coach-data`
   - Windows：`D:/math-coach-data`
3. Linux 主机需要让运行容器的 uid/gid 对数据目录可写。默认容器用户是 uid 1000；
   如果宿主机登录用户不是 1000（例如 `deployer` 是 1001），用 `id -u` / `id -g`
   查询后写入 `.env` 的 `APP_UID` / `APP_GID`：

   ```bash
   sudo mkdir -p /srv/math-coach-data
   sudo chown -R "$(id -u):$(id -g)" /srv/math-coach-data
   ```

4. 在目标主机的项目目录准备 `.env`（从 `.env.example` 复制），填写模型参数，
   再追加数据目录和端口配置：

   ```dotenv
   DATA_DIR=/srv/math-coach-data
   APP_PORT=3000
   BIND_ADDRESS=127.0.0.1
   IMAGE_TAG=0.9
   APP_UID=1000
   APP_GID=1000
   ```

   Windows 主机的路径写成 `D:/math-coach-data`。如果前面有反向代理，保持
   `BIND_ADDRESS=127.0.0.1`；需要局域网直接访问时改为 `0.0.0.0`，并确认网络可信。
   当前版本没有账号隔离，不建议直接暴露到公网。

   `IMAGE_TAG` 建议使用明确的版本号，不要长期使用 `latest`。升级时保留旧标签，
   回滚会更容易。

5. 在目标主机构建并启动：

   ```bash
   docker-compose up -d --build
   # 使用 Docker Compose v2 时：
   docker compose up -d --build
   ```

6. 访问 `http://<目标主机IP>:<APP_PORT>`，或通过反向代理访问。

容器内数据库固定为 `/app/data/learning.sqlite`，对应 `DATA_DIR/learning.sqlite`。
迁移前的一致性备份会写入 `DATA_DIR/backups/`。

### 把镜像带到另一台机器

按目标环境选择一种：

- 目标机可以访问代码仓库：`git clone` 或 `git pull` 后直接
  `docker compose up -d --build`。
- 目标机不能构建：在开发机执行 `docker build -t math-mistake-coach:0.9 .`，
  然后 `docker save -o math-coach-0.9.tar math-mistake-coach:0.9`；
  复制到目标机后执行 `docker load -i math-coach-0.9.tar`，再用 Compose 启动。
- 有镜像仓库：把镜像推送到 GHCR/私有 registry，目标机执行
  `docker compose pull` 后 `docker compose up -d`。

`.env` 不会进入镜像（`.dockerignore` 已排除），需要在目标主机单独提供并妥善保管。

### 升级

```bash
git pull
docker-compose build
docker-compose up -d --force-recreate
```

重建同一镜像标签后，Compose 不一定会自动替换正在运行的容器；`--force-recreate`
确保新镜像生效。如果每次发布使用新的 `IMAGE_TAG`，执行 `docker compose up -d`
即可，因为镜像名已变化。使用镜像仓库或离线 tar 包时同理。
数据库文件在宿主机目录中，重建镜像和容器不会删除。启动时程序按版本执行迁移，
迁移前会自动把一致性备份写入 `DATA_DIR/backups/`。不要使用
`docker-compose down -v`，也不要删除数据目录。

升级前建议做包含原图的完整备份：

```bash
docker-compose exec app node scripts/backup-learning-data.mjs
```

本地运行时等价命令是 `npm run backup`。完整备份包含 SQLite `VACUUM INTO` 一致性快照、
附件目录和带 SHA-256 的 `manifest.json`。只需要数据库、不需要原图时，可使用
`npm run backup:db` 或 `node scripts/backup-database.mjs`。

恢复前必须停止服务。完整恢复命令为：

```powershell
npm run restore -- <备份目录>
npm run restore -- <备份目录> --force
```

`--force` 会覆盖现有数据库和附件目录。恢复脚本会先校验数据库和每个附件，再执行替换。

### Windows 一键更新

在项目根目录执行：

```powershell
.\scripts\deploy-remote.ps1
# 如果本机有 npm，也可以：
npm run deploy:remote
```

脚本会依次执行：本地测试 → 打包（排除 `.env`、`data`、`.git`）→ 上传 →
目标机部署前备份 → 构建镜像 → `up -d --force-recreate` → 健康检查。
默认目标是 `deployer@192.168.1.66:/var/www/student-start-ai-agent`，
可用参数覆盖：

```powershell
.\scripts\deploy-remote.ps1 `
  -Target deployer@host `
  -RemoteDir /srv/math-coach-app `
  -AppUrl http://host:3000
```

只同步代码、跳过本地测试时加 `-SkipTests`。脚本会把上一版镜像标记为
`math-mistake-coach:previous`，便于应急回滚。

### 回滚

数据库迁移是单向的：新版本数据库不能再被旧版本程序打开，旧镜像会拒绝启动。
需要回滚时：

1. 停止容器：`docker-compose down`
2. 把 `DATA_DIR/backups/` 中升级前的备份复制为 `learning.sqlite`
3. 删除同目录下的 `learning.sqlite-wal` 和 `learning.sqlite-shm`
4. 使用旧版本镜像启动

### 与本地 node 启动共存

开发时也可以不用 Docker：`git pull` 后直接运行 `node src/server.js`。两种方式可以
共用同一个数据目录，但不要同时启动，避免两个进程同时写同一个 SQLite 文件。

## 数据位置

默认数据库为 `data/learning.sqlite`，已加入 `.gitignore`。可通过环境变量覆盖：

```powershell
$env:DB_PATH = "D:\learning-data\math.sqlite"
npm start
```

原图默认保存在数据库同级的 `data/attachments/`，只保存随机文件名，不把磁盘路径写入数据库或
普通日志。可以用 `ATTACHMENTS_DIR` 指定附件目录，用 `BACKUP_DIR` 指定完整备份根目录；
三个目录都应在本地文件系统上，并随数据库一起保护和备份。

当已有数据库需要升级时，程序会在执行迁移前将一致性备份写入
`data/backups/`，并对备份执行 SQLite 完整性检查。迁移按版本执行，重复启动不会重复变更数据库。
Docker 部署时数据库位置由 `docker-compose.yml` 中的 `DB_PATH` 和
`${DATA_DIR:-./data}:/app/data` 挂载共同决定，数据实际保存在宿主机的 `DATA_DIR` 中。

首次进入空错题库时，页面可载入 5 道六年级数学示例题，便于体验完整复习流程。

## 错题搜索

- “我的错题”页顶部支持即时搜索，匹配题干、知识点、错因以及小问名称/小问题干。
- 多个关键词用空格分隔，全部命中才显示；英文搜索忽略大小写。
- 搜索框提示包含“图片”，纯图片错题可直接用“图片”检索。
- 搜索与状态筛选联动，筛选计数按搜索结果更新；搜索或清除后自动回到第 1 页。
- 命中来自小问时，结果卡显示“匹配小问”并高亮关键词；当前分类无结果但其他分类
  有匹配时，空状态提供“查看全部 N 道”入口。
- 搜索在已加载的错题数据上完成，不额外请求服务端；单学生错题超过 500 条时评估服务端搜索与分页。

## 错题列表分页

- 手机（≤560px）每页 5 条，平板（≤1100px）每页 8 条，桌面每页 10 条。
- 翻页后焦点落在首条错题；页码变化通过 `aria-live` 播报；禁用按钮同时设置
  `disabled` 与 `aria-disabled`。
- 吸底分页栏在宽度 ≤900px 或高度 ≤860px 时启用，并为列表预留等高的底部空白。
- 页面尺寸变化时按“当前首条错题”换算页码；切换筛选、删除错题后自动收敛到有效页。
- 当前为客户端分页，一次加载全部错题。单学生错题超过 500 条时评估服务端分页；
  超过 1000 条必须改为服务端分页。

## 项目结构

```text
public/              无构建步骤的网页界面
src/agent.js         知识点识别、错因诊断与答案等价判断
src/attachments.js   图片魔数校验、限制、文件存储和孤儿文件清理
src/attachment-service.js
                     内部 OCR 调用和失败降级
src/attachment-crop.js
                     裁剪元数据校验、派生图落盘和失败回滚
src/database.js      错题、复习记录、学习统计和 SQLite 访问
src/migrations.js    版本化数据库迁移、基线和完整性校验
src/knowledge/       知识点内容卡片、全文检索、覆盖判断和检索评测
src/evaluation/      M7 评测集、离线评测运行器和质量门槛
src/security/        不可信输入识别与提示注入检测
src/server.js        零依赖 HTTP API 与静态页面服务
src/tools/           工具注册、Schema 校验、权限、幂等和审计
test/                规则与学习数据流程测试
docs/05-工具契约.md
                     九项受控工具的输入、输出、权限和错误契约
docs/题库/08-图片录题契约.md
                     图片附件、人工裁剪、OCR、两阶段扫描、附件生命周期和备份恢复契约
docs/题库/           拍照批量导入、统一题库、产品设计、开发计划和 QA 验收计划
docs/06-LLM接入与诊断.md    LLM 环境配置、诊断链路和降级策略
docs/知识库/01-知识库.md
                     知识库结构、来源、检索策略和扩展方式
docs/知识库/02-审核清单.md
                     知识内容审核清单与逐知识点审核登记
docs/界面/02-验收清单.md
                     UI 字号、可读性、缩放和交互验收清单
docs/08-M7安全清单.md
                     M7 安全测试清单与发布门禁
docs/03-实施计划.md
                     项目实施基线、阶段计划与验收门禁
docs/04-实施进度.md
                     表格化实施进度、完成日期和验证证据
scripts/learning-backup.mjs
                     数据库 + 附件一致性备份与恢复实现
```

## 重要限制

- 目前是单学生、本机应用，没有账号和权限隔离。
- 多家庭、多孩子与多设备目前仅为设计，尚未实现；见 [多家庭产品设计](docs/多家庭/01-产品设计.md)。
- 图片题支持原图保存、人工裁剪、内部 OCR 和两阶段扫描；尚不做图形语义推理、复杂手写公式可靠识别或多图批注。
- 规则诊断依赖常见题干关键词，复杂应用题可能归入“综合应用”。
- 知识库内容为项目自编摘要，不是教材原文；任课教师最终复核尚未完成。
- 答案判断支持精确文本、简单数值、分数、小数和百分数互换，尚不能检查完整解题过程。
- 真实模型自测已完成；多供应商兼容性和成本仍需在 M7 评测阶段继续验证。

后续开发严格按 [实施计划](docs/03-实施计划.md) 分阶段推进。当前规则诊断会保留为模型失败时的降级方案和可确定性验证器。
