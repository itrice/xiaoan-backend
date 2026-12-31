# 平台管理台后端实现说明

> 日期：2026-12-19  
> 上游：[产品开发指导](../../../xiaoan/docs/PRODUCT_DEVELOPMENT_GUIDE.md)、[管理员与家庭接入手册](../../../xiaoan/docs/operations/admin-and-family-onboarding.md)  
> 范围：家庭运营、设备吊销、公共题库下架、功能开关与平台审计

## 1. 产品目标与安全边界

本功能为内部运营人员提供最小管理能力，不改变家庭、孩子或学习领域的掌握规则。平台管理员不能读取聊天原文、作答正文或设备令牌，也不能代替家长操作家庭数据，更不能关闭数学、听写、认证、租户隔离、内容审核或未成年人安全策略。

平台管理员令牌使用独立的 `X-Platform-Session` 请求头；家长令牌使用 `X-Family-Session`，两者不能混用。

## 2. 新增能力

| 能力 | 接口 | 约束 |
|---|---|---|
| 家庭列表与详情 | `GET /api/admin/families`、`GET /api/admin/families/{id}` | 只返回运营所需元数据，不返回密码哈希或设备令牌哈希 |
| 家庭启停 | `PATCH /api/admin/families/{id}/status` | 停用后家庭会话立即失效；保留历史数据 |
| 家庭配额 | `PATCH /api/admin/families/{id}/quota` | 同时约束孩子数与活动设备数 |
| 设备吊销 | `POST /api/admin/devices/{id}/revoke` | 吊销后绑定与长期令牌立即失效，家庭设备列表不再展示；平台审计详情保留吊销记录 |
| 公共题库运营 | `GET /api/admin/question-bank`、`POST /api/admin/question-bank/{id}/retire` | 只允许对已发布公共题执行下架 |
| 功能开关 | `GET /api/admin/feature-flags`、`PATCH /api/admin/feature-flags/{key}` | 仅开放可选能力，不控制核心学习与安全 |
| 平台审计 | `GET /api/admin/audit` | 只返回操作者、动作、目标及安全摘要 |

新增迁移 v39 `platform_operator_controls` 只增加 `platform_feature_flags` 表，不改写已有家庭、设备、题库或学习证据。

## 3. 功能开关

当前仅开放两个开关：

- `companion`（默认开启）：关闭后 `/api/companion/*` 与 `/internal/v1/companion/*` 返回 `403 FEATURE_DISABLED`；
- `legacy_eink_compat`（默认开启）：关闭后旧 `/api/eink/*` 返回 `403 FEATURE_DISABLED`。

`/api/learning/v2/*`、Agent 认证、设备绑定、内容审核与安全策略不受这两个开关影响。开关修改会写入平台审计，不能用环境变量静默覆盖。

## 4. 降级与回滚

- 风险 AI 或旧兼容能力可通过功能开关快速停用；
- 家庭停用时保留数据，恢复状态即可重新访问；
- 设备吊销为安全撤销，不提供“恢复同一令牌”；终端清除旧凭据后可重新扫码，生成新的设备记录和新令牌；
- 公共题下架保留记录与引用，不物理删除；
- 代码回滚不会删除 v39 新增表，旧版本可忽略该表；若需关闭菜单，直接回退 Web 部署即可，数据库无需降级。

## 5. 验证

定向验证命令：

```text
node --test test/platform-admin-http.test.js test/api-docs.test.js test/migrations.test.js
```

测试覆盖管理员/家庭令牌隔离、家庭停用与恢复、孩子和设备配额、设备吊销、公共题发布/下架、功能开关实际生效、平台审计，以及 v38 → v39 迁移。
