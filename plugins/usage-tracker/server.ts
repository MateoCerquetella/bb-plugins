import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_FOOTER_QUOTAS, quotaKey } from "./lib/footer-quotas.ts";
import {
  consumeCodexRateLimitResetCredit,
  readCodexAccountEmail,
  readCodexResetCredits,
} from "./lib/codex-reset-credits.ts";
import { readClaudeUsageFromKeychain } from "./lib/claude-keychain-usage.ts";
import {
  loadDeepSeekProvider,
  parseDeepSeekBudget,
  resolveDeepSeekApiKey,
} from "./lib/deepseek-balance.ts";
import { loadUsageSnapshot } from "./lib/load-usage.ts";
import { getCachedAntigravityUsage } from "./lib/antigravity-probe.ts";
import { createResetActionGate, type ResetPrepareResult } from "./lib/reset-action-gate.ts";
import { PROVIDER_IDS, withCodexResetCredits } from "./lib/usage.ts";
import { createResetSources } from "./lib/reset-sources.ts";
import {
  loadPoolAccountRecords,
  poolOwnsProvider,
  switchPoolAccount,
} from "./lib/pool-routing.ts";
import {
  COMPACT_LIMIT_OPTIONS,
  enabledSidebarProviderIds,
  normalizeCompactLimitOption,
  SIDEBAR_PROVIDER_IDS,
} from "./lib/preferences.ts";

const FOOTER_QUOTAS_KEY = "footer-quotas-v1";
const footerQuotasSchema = z.array(z.object({
  providerId: z.enum(SIDEBAR_PROVIDER_IDS),
  account: z.string().min(1).max(512),
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]),
  label: z.string().min(1).max(256),
  model: z.string().min(1).max(256).nullable(),
}).strict()).max(MAX_FOOTER_QUOTAS).refine(
  (quotas) => new Set(quotas.map(quotaKey)).size === quotas.length,
  "Duplicate footer quota",
);

const costSchema = z
  .object({
    usedUsdCents: z.number().finite(),
    limitUsdCents: z.number().finite(),
  })
  .strict();

const resetCreditsSchema = z
  .object({
    availableCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    readOnly: z.boolean().optional(),
  })
  .strict();

const usageWindowSchema = z
  .object({
    model: z.string().optional(),
    label: z.string(),
    usedPercent: z.number().finite(),
    barPercent: z.number().finite().min(0).max(100),
    resetsAt: z.string().nullable(),
    cost: costSchema.nullable(),
    kind: z.enum(["five-hour", "daily", "weekly", "custom"]).optional(),
  })
  .strict();

const providerStatusSchema = z.enum(["ok", "not_installed", "unauthenticated", "expired", "error"]);

const providerBalanceSchema = z
  .object({
    currency: z.string().min(1),
    total: z.number().finite(),
    granted: z.number().finite(),
    toppedUp: z.number().finite(),
    available: z.boolean(),
    budget: z.number().finite().nullable(),
    usedPercent: z.number().finite().min(0).max(100).nullable(),
  })
  .strict();

const pooledAccountSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    status: providerStatusSchema,
    accountEmail: z.string().nullable(),
    planLabel: z.string().nullable(),
    message: z.string().nullable(),
    observedAt: z.string().nullable(),
    windows: z.array(usageWindowSchema),
    resetCredits: resetCreditsSchema.nullable().optional(),
  })
  .strict();

const providerSchema = z
  .object({
    id: z.enum(PROVIDER_IDS),
    name: z.string(),
    status: providerStatusSchema,
    accountEmail: z.string().nullable(),
    planLabel: z.string().nullable(),
    message: z.string().nullable(),
    windows: z.array(usageWindowSchema),
    balance: providerBalanceSchema.optional(),
    resetCredits: resetCreditsSchema.nullable().optional(),
    accounts: z.array(pooledAccountSchema).optional(),
    quotaResources: z.array(pooledAccountSchema).optional(),
    currentAccountId: z.string().optional(),
    defaultAccountId: z.string().optional(),
    selectableAccountIds: z.array(z.string()).optional(),
    inUse: z.boolean().optional(),
  })
  .strict();

const resetPrepareResultSchema: z.ZodType<ResetPrepareResult> = z.union([
  z
    .object({
      outcome: z.literal("ready"),
      confirmationToken: z.string().min(1),
      expiresAtMs: z.number().int().nonnegative(),
      availableCount: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      outcome: z.enum(["unavailable", "no-credit"]),
      message: z.string().min(1),
    })
    .strict(),
]);

const resetConsumptionOutcomeSchema = z.enum([
  "reset",
  "nothingToReset",
  "noCredit",
  "alreadyRedeemed",
  "confirmation-invalid",
  "confirmation-expired",
]);

export const usageRpcContract = defineRpcContract({
  getPreferences: {
    input: z.null(),
    output: z
      .object({
        enabledProviderIds: z.array(z.enum(SIDEBAR_PROVIDER_IDS)),
        compactLimit: z.enum(COMPACT_LIMIT_OPTIONS),
        footerQuotas: footerQuotasSchema,
      })
      .strict(),
  },
  setFooterQuotas: {
    input: footerQuotasSchema,
    output: z.literal(true),
  },
  threadBinding: {
    input: z.object({ threadId: z.string().min(1).max(128) }).strict(),
    output: z.object({ providerId: z.string(), resourceId: z.string() }).nullable(),
  },
  getUsage: {
    input: z.null(),
    output: z
      .object({
        fetchedAt: z.string(),
        host: z
          .object({
            id: z.string().nullable(),
            name: z.string().nullable(),
          })
          .strict(),
        providers: z.array(providerSchema),
      })
      .strict(),
  },
  prepareReset: {
    input: z.null(),
    output: resetPrepareResultSchema,
  },
  selectAccount: {
    input: z
      .object({
        providerId: z.enum(PROVIDER_IDS),
        accountId: z.string().trim().min(1),
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  consumeReset: {
    input: z
      .object({
        confirmationToken: z.string().trim().min(1).max(128),
      })
      .strict(),
    output: z.object({ outcome: resetConsumptionOutcomeSchema }).strict(),
  },
});

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    enableClaudeCode: {
      type: "boolean",
      label: "Enable Claude Code",
      description: "Show Claude Code usage in the sidebar footer.",
      default: true,
    },
    claudeKeychainService: {
      type: "string",
      label: "Claude Keychain service",
      description:
        "macOS only. Set when Claude Code runs with CLAUDE_CONFIG_DIR, which stores credentials under `Claude Code-credentials-<hash>` instead of BB's default `Claude Code-credentials`. Leave empty to use BB's usage data.",
      default: "",
    },
    enableCodex: {
      type: "boolean",
      label: "Enable Codex",
      description: "Show Codex usage in the sidebar footer.",
      default: true,
    },
    enableCursor: {
      type: "boolean",
      label: "Enable Cursor",
      description: "Show Cursor usage in the sidebar footer.",
      default: true,
    },
    enableGrok: {
      type: "boolean",
      label: "Enable Grok",
      description: "Show Grok usage in the sidebar footer.",
      default: true,
    },
    enableOpenCode: {
      type: "boolean",
      label: "Enable OpenCode",
      description: "Show OpenCode usage in the sidebar footer.",
      default: true,
    },
    enableAntigravity: {
      type: "boolean",
      label: "Enable Antigravity",
      description: "Show Google Antigravity usage in the sidebar footer.",
      default: false,
    },
    enableDeepSeek: {
      type: "boolean",
      label: "Enable DeepSeek",
      description: "Show the DeepSeek API balance in the sidebar footer.",
      default: false,
    },
    deepSeekApiKey: {
      type: "string",
      label: "DeepSeek API key",
      description:
        "Stored in BB's plugin secrets and read only by the plugin server. Leave empty to use DEEPSEEK_API_KEY.",
      secret: true,
      default: "",
    },
    deepSeekBudget: {
      type: "string",
      label: "Amount topped up",
      description:
        "How much you paid in, in the currency DeepSeek reports (for example 5). The bar is 0% at that amount and 100% when the balance reaches 0. Leave empty to show the balance only.",
      default: "",
    },
    compactLimit: {
      type: "select",
      label: "Compact limit",
      description: "Choose which limit the compact percentage and bar show.",
      options: [...COMPACT_LIMIT_OPTIONS],
      default: "Weekly",
    },
  });

  const resetGate = createResetActionGate(consumeCodexRateLimitResetCredit);

  const resetSources = createResetSources(bb);

  let lastKnownCodexResetCount: number | null = null;
  let lastKnownCodexAccountEmail: string | null = null;

  bb.rpc.register(usageRpcContract, {
    async getPreferences() {
      const preferences = await settings.get();
      const stored = footerQuotasSchema.safeParse(await bb.storage.kv.get(FOOTER_QUOTAS_KEY));
      return {
        enabledProviderIds: enabledSidebarProviderIds(preferences),
        compactLimit: normalizeCompactLimitOption(preferences.compactLimit),
        footerQuotas: stored.success ? stored.data : [],
      };
    },
    async setFooterQuotas(quotas) {
      if (quotas.length === 0) await bb.storage.kv.delete(FOOTER_QUOTAS_KEY);
      else await bb.storage.kv.set(FOOTER_QUOTAS_KEY, quotas);
      return true as const;
    },
    async threadBinding({ threadId }) {
      // Older Poolers only expose provider-wide usage. Never infer a thread
      // binding from activity elsewhere on the machine.
      const method = "account-pool.v1.threadBinding";
      const sources = await bb.sdk.plugins.experimental_discoverRpc({ method });
      const source = sources.find((entry) => entry.pluginId === "account-pool") ??
        sources.find((entry) => entry.pluginId === "account-pool-indicator");
      if (!source) return null;
      const binding = await bb.sdk.plugins.callRpc({
        pluginId: source.pluginId,
        method,
        input: { threadId },
        outputSchema: z.object({
          state: z.string(), providerId: z.string().nullable(), resourceId: z.string().nullable(),
        }),
      }).catch(() => null);
      if (binding?.state !== "confirmed" || !binding.resourceId || !binding.providerId) return null;
      return { providerId: binding.providerId, resourceId: binding.resourceId };
    },
    async getUsage() {
      const preferences = await settings.get();
      const claudeKeychainService = preferences.claudeKeychainService.trim();
      const routedAccounts = loadPoolAccountRecords();
      const deepSeekKey = resolveDeepSeekApiKey(
        preferences.deepSeekApiKey,
        process.env.DEEPSEEK_API_KEY,
      );
      const deepSeekBudget = parseDeepSeekBudget(preferences.deepSeekBudget);
      const [snapshot, deepSeek] = await Promise.all([
        loadUsageSnapshot(
          bb.sdk,
          new Date(),
          claudeKeychainService === ""
            ? Promise.resolve({})
            : readClaudeUsageFromKeychain(claudeKeychainService).then((usage) => ({
                "claude-code": usage,
              })),
          routedAccounts,
        ),
        preferences.enableDeepSeek
          ? loadDeepSeekProvider({
              apiKey: deepSeekKey,
              budget: deepSeekBudget,
            })
          : Promise.resolve(null),
      ]);
      const providers = [
        ...snapshot.providers.filter(
          (provider) =>
            provider.id !== "antigravity" && provider.id !== "deepSeek",
        ),
        ...(preferences.enableAntigravity ? [getCachedAntigravityUsage()] : []),
        ...(deepSeek === null ? [] : [deepSeek]),
      ];
      const codexIsAvailable =
        snapshot.providers.some(
          (provider) =>
            provider.id === "codex" &&
            provider.status === "ok",
        ) && !poolOwnsProvider(await routedAccounts, "codex");
      if (codexIsAvailable) {
        try {
          lastKnownCodexResetCount = await readCodexResetCredits();
        } catch {
          bb.log.warn("Codex usage reset availability could not be loaded.");
        }
        lastKnownCodexAccountEmail = await readCodexAccountEmail().catch(() => null);
      } else {
        lastKnownCodexResetCount = null;
        lastKnownCodexAccountEmail = null;
      }
      resetGate.setAvailableCount(lastKnownCodexResetCount);
      return resetSources.apply(
        withCodexResetCredits(
          { ...snapshot, providers },
          lastKnownCodexResetCount,
          lastKnownCodexAccountEmail,
        ),
      );
    },
    prepareReset(): ResetPrepareResult {
      return resetGate.prepare();
    },
    async consumeReset({ confirmationToken }) {
      return {
        outcome: await resetGate.consume(confirmationToken),
      };
    },
    async selectAccount({ providerId, accountId }) {
      if (providerId === "codex") {
        lastKnownCodexResetCount = null;
        resetGate.setAvailableCount(null);
      }
      await switchPoolAccount(providerId, accountId);
      return { ok: true as const };
    },
  });
}
