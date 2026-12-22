# M2 伙伴记忆领域

- v35 新增 `companion_memories`，只允许兴趣、偏好、目标和重要经历四类。
- 新记忆为 `proposed`，确认前 Agent 不可读取；修改已确认内容会退回待确认。
- 浏览器家庭接口用于列表、创建、修改/确认/归档和永久删除。
- Agent 内部读取/提议接口必须通过服务令牌、Family/Child/Device 头和设备绑定校验。
- 删除为硬删除；家庭审计只记录分类和状态，不复制记忆正文。
- 验证：`node --test test/companion-memory-http.test.js`，完整回归 419/419。
