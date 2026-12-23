export const PLATFORM_FEATURE_FLAGS = Object.freeze([
  {
    key: "companion",
    defaultEnabled: true,
    label: "伙伴与记忆能力",
    description: "控制可选伙伴记忆接口；关闭后不影响数学、听写、设备认证和安全策略。"
  },
  {
    key: "legacy_eink_compat",
    defaultEnabled: true,
    label: "旧墨水屏兼容入口",
    description: "控制旧 /api/eink/* 兼容接口；M1 Agent 学习链路不依赖这些接口。"
  }
]);

const FLAG_BY_KEY = new Map(
  PLATFORM_FEATURE_FLAGS.map((definition) => [definition.key, definition])
);

export function getPlatformFeatureFlagDefinition(key) {
  return FLAG_BY_KEY.get(String(key || "")) || null;
}

function normalizeEnabled(value) {
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  return null;
}

export function createFeatureFlagService({ repository } = {}) {
  if (!repository) throw new TypeError("repository 必填");

  function decorate(row, definition) {
    return {
      key: definition.key,
      enabled: row ? Boolean(row.enabled) : definition.defaultEnabled,
      defaultEnabled: definition.defaultEnabled,
      label: definition.label,
      description: definition.description,
      updatedByAdminId: row?.updatedByAdminId ?? null,
      updatedAt: row?.updatedAt ?? null
    };
  }

  return {
    definitions() {
      return PLATFORM_FEATURE_FLAGS.map((definition) => ({ ...definition }));
    },

    list() {
      const rows = new Map(
        repository
          .listPlatformFeatureFlags()
          .map((row) => [row.key, row])
      );
      return PLATFORM_FEATURE_FLAGS.map((definition) =>
        decorate(rows.get(definition.key), definition)
      );
    },

    get(key) {
      const definition = getPlatformFeatureFlagDefinition(key);
      if (!definition) return null;
      return decorate(repository.getPlatformFeatureFlag(definition.key), definition);
    },

    isEnabled(key) {
      const definition = getPlatformFeatureFlagDefinition(key);
      if (!definition) return false;
      const row = repository.getPlatformFeatureFlag(definition.key);
      return row ? Boolean(row.enabled) : definition.defaultEnabled;
    },

    set(key, enabled, { adminId = null } = {}) {
      const definition = getPlatformFeatureFlagDefinition(key);
      if (!definition) {
        throw new TypeError("未知的平台功能开关");
      }
      const normalized = normalizeEnabled(enabled);
      if (normalized === null) {
        throw new TypeError("功能开关 enabled 必须是布尔值");
      }
      return decorate(
        repository.setPlatformFeatureFlag({
          key: definition.key,
          enabled: normalized,
          adminId
        }),
        definition
      );
    }
  };
}
