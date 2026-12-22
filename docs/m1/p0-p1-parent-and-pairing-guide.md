# P0 数学闭环与 P1 家长端操作说明

## 部署配置

- 后端新增 `PUBLIC_WEB_URL`，用于生成终端二维码中的家长确认地址；默认
  `http://192.168.1.66`。本机使用其他端口或域名时在 ConfigMap/环境变量中覆盖。
- 后端需升级到 schema v36；迁移为加法迁移，不删除旧错题、听写、家庭和设备数据。
- Agent、Web、固件需一起更新。Agent 继续只访问后端；终端只访问 Agent 的
  `18100` 端口。

## 家长端入口

登录家长账号后，从“家长中心”进入：

- **孩子管理** `/parent/children`：新增、编辑、归档；当前孩子可在顶栏切换；
- **设备管理** `/parent/devices`：在线状态、绑定孩子、改绑、吊销和手动配对码；
- **学习进度** `/parent/progress`：知识点阶段、稳定知识点、到期复习和建议缺口；
- **学习周报** `/parent/weekly`：真实作答、独立正确、提示使用、优先缺口和家长行动。

## 数学闭环

学生首页“数学基础”进入 `/practice?kind=math&subject=math`。后端按确定性规则
执行：

1. 从当前孩子的数学题和知识卡前置关系选择最小知识缺口；
2. 生成诊断题；
3. 未独立答对则修补该缺口，再要求独立练习；
4. 独立、无提示、答案未揭示且答对后，必须选择同一知识点的**另一道题**作为变式；
5. 变式成功进入 `TRANSFER` 并写入下次复习；到期保持成功进入 `RETAINED`。

同一知识点只有一道题时，系统不会把原题换标签伪装成变式，会提示继续录入同知识点
题目。语文、英语听写仍使用已验收的原链路。

## 扫码动态绑定

1. 在终端 NVS 中保留 `study_m1.agent_origin` 和 Wi-Fi；首次或吊销后可没有
   `device_id`/`device_token`。
2. 终端联网后向 Agent 创建短时绑定申请，并显示后端生成的二维码页面帧。
3. 家长用手机扫码打开 `/pair?claim=...`，登录并选择孩子后确认。
4. 终端使用只保存在 RAM/受控存储中的轮询密钥，单次领取 `device_id` 与
   `device_token`，写入 NVS 后自动重启。
5. 二维码默认 10 分钟有效，二维码中不含长期令牌；重复领取返回 409。家长可在
   设备页查看在线、改绑或吊销；遇到撤销时终端长按 BOOT 清除旧凭据并重新显示二维码。

手动配对码接口仍保留，供离线或调试场景使用。

## 验证顺序

1. 后端：`pnpm test`，重点确认 `math-learning-flow.test.js`、
   `device-pairing-claim-http.test.js`、`learning-core-http.test.js`；
2. Agent：`pytest tests/test_learning_api_client.py tests/test_app_m1.py`；
3. Web：`pnpm check && pnpm test && pnpm build`；
4. 固件：在 ESP-IDF 6.1 环境构建 `study-ai/study-s3-epaper75-simplex`，烧录后验证
   扫码确认、在线心跳、断网恢复、改绑/吊销与长按重新配对。
