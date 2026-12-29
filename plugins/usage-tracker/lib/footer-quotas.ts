import type { SidebarProviderId } from "./preferences.ts";
import type { ProviderUsage, UsageWindow } from "./usage.ts";

export const MAX_FOOTER_QUOTAS = 32;

// Never bind a choice to account order, mutable percentages or reset timestamps.
export interface FooterQuota {
  providerId: SidebarProviderId;
  account: string;
  kind: NonNullable<UsageWindow["kind"]>;
  label: string;
  model: string | null;
}

export interface QuotaChoice {
  quota: FooterQuota;
  accountLabel: string;
  usedPercent: number;
}

export function quotaKey(quota: FooterQuota): string {
  return JSON.stringify([
    quota.providerId, quota.account, quota.kind, quota.label, quota.model,
  ]);
}

export function quotaLabel(quota: FooterQuota): string {
  return quota.model && !quota.label.toLowerCase().includes(quota.model.toLowerCase())
    ? `${quota.label} · ${quota.model}`
    : quota.label;
}

// Use only the latest response. The normal overview intentionally merges
// last-known and fallback windows, which could misattribute a pinned quota.
export function quotaChoices(
  providers: readonly ProviderUsage[],
  enabled: readonly SidebarProviderId[],
): Map<string, QuotaChoice> {
  const choices = new Map<string, QuotaChoice>();
  const ambiguous = new Set<string>();
  for (const providerId of enabled) {
    const provider = providers.find((row) => row.id === providerId);
    if (!provider) continue;
    const accounts = provider.accounts?.length ? provider.accounts : [provider];
    for (const row of accounts) {
      if (row.status !== "ok") continue;
      const email = row.accountEmail?.trim().toLowerCase();
      const account = email ? `email:${email}` : "label" in row ? `id:${row.id}` : "default";
      const accountLabel = [row.accountEmail || ("label" in row ? row.label : null), row.planLabel]
        .filter(Boolean).join(" · ");
      for (const window of row.windows) {
        if (!window.label.trim() || !Number.isFinite(window.usedPercent)) continue;
        const quota: FooterQuota = {
          providerId, account, kind: window.kind ?? "custom",
          label: window.label, model: window.model || null,
        };
        const key = quotaKey(quota);
        if (choices.has(key)) ambiguous.add(key);
        choices.set(key, { quota, accountLabel, usedPercent: window.usedPercent });
      }
    }
  }
  // Indistinguishable windows cannot be pinned reliably.
  for (const key of ambiguous) choices.delete(key);
  return choices;
}
