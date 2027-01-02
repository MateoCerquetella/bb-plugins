import {
  MAX_FOOTER_QUOTAS,
  quotaChoices,
  quotaKey,
  quotaLabel,
  type FooterQuota,
  type QuotaChoice,
} from "./footer-quotas.ts";
import { forThread, type ThreadBinding } from "./sidebar-usage.ts";
import {
  formatCost,
  formatCurrencyAmount,
  formatResetCredits,
  formatResetTime,
  formatUsedPercent,
  providerStatusLabel,
  usageLevel,
  type ProviderBalance,
  type ProviderUsage,
  type UsageSnapshot,
  type UsageWindow,
} from "./usage.ts";

import {
  normalizeCompactLimitOption,
  SIDEBAR_PROVIDER_IDS,
  type CompactLimitOption,
  type SidebarProviderId,
} from "./preferences.ts";
import { providerMark } from "./provider-marks.ts";
import {
  accountUsageRows,
  averageProviderUsage,
  totalResetCredits,
  itemsWithUsageData,
  mergeLastKnownWindows,
  selectSidebarUsagePrimary,
  sidebarUsageDetailRows,
  sidebarUsagePrimaryAccessibleText,
  sidebarUsagePrimaryReading,
  type SidebarUsageOverviewItem,
} from "./sidebar-usage.ts";

const ROOT_ATTRIBUTE = "data-usage-tracker-sidebar";
const CACHE_KEY = "bb:usage-tracker:sidebar:last-known";
const PREFERENCES_CACHE_KEY = "bb:usage-tracker:sidebar:enabled-providers";
const COMPACT_LIMIT_CACHE_KEY = "bb:usage-tracker:sidebar:compact-limit";
const AUTO_REFRESH_MS = 5 * 60_000;
const PREFERENCES_REFRESH_MS = 5_000;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const DETAILS_ID_PREFIX = "usage-tracker-sidebar-details";
const OVERVIEW_DETAILS_ID = "usage-tracker-sidebar-overview";

interface RpcEnvelope<T> {
  ok: boolean;
  result?: T;
  error?: { message?: string };
}

interface PreferencesResult {
  enabledProviderIds: SidebarProviderId[];
  footerQuotas?: FooterQuota[];
  compactLimit: CompactLimitOption;
}

interface ResetPrepareResult {
  outcome: "ready" | "unavailable" | "no-credit";
  confirmationToken?: string;
  expiresAtMs?: number;
  availableCount?: number;
  message?: string;
}

interface ResetConfirmation {
  confirmationToken: string;
  availableCount: number;
  expiresAtMs: number;
}

interface ResetMessage {
  kind: "info" | "success" | "error";
  text: string;
}

type ResetConsumptionOutcome =
  | "reset"
  | "nothingToReset"
  | "noCredit"
  | "alreadyRedeemed"
  | "confirmation-invalid"
  | "confirmation-expired";

type UsageRpcMethod = "setFooterQuotas" | "prepareReset" | "consumeReset";

type SidebarFocusTarget =
  | { kind: "provider"; providerId: SidebarProviderId }
  | { kind: "pin"; key: string }
  | { kind: "checkbox"; key: string }
  | { kind: "summary" }
  | { kind: "close" }
  | { kind: "windows" }
  | { kind: "refresh" }
  | { kind: "reset" }
  | null;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function callUsageRpc<T>(
  method: UsageRpcMethod,
  body: unknown,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(
    `/api/v1/plugins/usage-tracker/rpc/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      signal,
    },
  );
  const payload = (await response.json()) as RpcEnvelope<T>;
  if (!response.ok || !payload.ok || payload.result === undefined) {
    throw new Error(payload.error?.message ?? "Usage reset is unavailable.");
  }
  return payload.result;
}

function providerGlyph(providerId: SidebarProviderId): SVGSVGElement {
  const mark = providerMark(providerId);
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", mark.viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (mark.fillRule !== undefined) svg.setAttribute("fill-rule", mark.fillRule);
  const paths =
    mark.paths ?? (mark.path === undefined ? [] : [{ d: mark.path }]);
  for (const definition of paths) {
    const path = document.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", definition.d);
    if (definition.fillOpacity !== undefined) {
      path.setAttribute("fill-opacity", String(definition.fillOpacity));
    }
    svg.append(path);
  }
  return svg;
}

function summaryGlyph(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute(
    "d",
    "M4 19h16v2H4zm1-7h3v6H5zm5-5h3v11h-3zm5 3h3v8h-3z",
  );
  svg.append(path);
  return svg;
}

function refreshGlyph(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute("d", "M20 6v5h-5M4 18v-5h5M6.1 9a7 7 0 0 1 11.7-2.5L20 11M4 13l2.2 4.5A7 7 0 0 0 18 15");
  svg.append(path);
  return svg;
}

function closeGlyph(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  const first = document.createElementNS(SVG_NAMESPACE, "path");
  first.setAttribute("d", "M7 7l10 10");
  const second = document.createElementNS(SVG_NAMESPACE, "path");
  second.setAttribute("d", "M17 7L7 17");
  svg.append(first, second);
  return svg;
}

function emptyProvider(providerId: SidebarProviderId): ProviderUsage {
  const names: Readonly<Record<SidebarProviderId, string>> = {
    claudeCode: "Claude Code",
    codex: "Codex",
    cursor: "Cursor",
    grok: "Grok",
    openCode: "OpenCode",
    antigravity: "Antigravity",
    deepSeek: "DeepSeek",
  };
  return {
    id: providerId,
    name: names[providerId],
    status: "error",
    accountEmail: null,
    planLabel: null,
    message: "Usage is loading.",
    windows: [],
  };
}

function readCachedSnapshot(): UsageSnapshot | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    if (
      value === null ||
      typeof value !== "object" ||
      !Array.isArray((value as Partial<UsageSnapshot>).providers)
    ) {
      return null;
    }
    return value as UsageSnapshot;
  } catch {
    return null;
  }
}

function cacheSnapshot(snapshot: UsageSnapshot): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage is an optimization. The live strip still works without it.
  }
}

function isSidebarProviderId(value: unknown): value is SidebarProviderId {
  return SIDEBAR_PROVIDER_IDS.some((providerId) => providerId === value);
}

function detailsId(providerId: string): string {
  return `${DETAILS_ID_PREFIX}-${providerId}`;
}

function activeSidebarFocusTarget(root: HTMLElement): SidebarFocusTarget {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !root.contains(active)) return null;
  if (active.dataset.quota) {
    return { kind: active instanceof HTMLInputElement ? "checkbox" : "pin", key: active.dataset.quota };
  }
  if (active.classList.contains("usage-tracker-sidebar__close")) {
    return { kind: "close" };
  }
  if (active.classList.contains("usage-tracker-sidebar__windows")) {
    return { kind: "windows" };
  }
  if (active.classList.contains("usage-tracker-sidebar__refresh")) {
    return { kind: "refresh" };
  }
  if (active.classList.contains("usage-tracker-sidebar__reset-action")) {
    return { kind: "reset" };
  }
  if (active.classList.contains("usage-tracker-sidebar__summary")) {
    return { kind: "summary" };
  }
  if (isSidebarProviderId(active.dataset.provider)) {
    return { kind: "provider", providerId: active.dataset.provider };
  }
  return null;
}

function focusSidebarTarget(
  root: HTMLElement,
  target: Exclude<SidebarFocusTarget, null>,
): boolean {
  let element: HTMLElement | null;
  switch (target.kind) {
    case "pin":
    case "checkbox": {
      const candidates = root.querySelectorAll<HTMLElement>(
        target.kind === "pin" ? "button[data-quota]" : "input[data-quota]",
      );
      element = Array.from(candidates).find((node) => node.dataset.quota === target.key)
        ?? candidates[0] ?? root.querySelector(".usage-tracker-sidebar__close");
      element?.scrollIntoView({ block: "nearest", inline: "nearest" });
      break;
    }
    case "provider":
      element =
        Array.from(
          root.querySelectorAll<HTMLElement>(
            ".usage-tracker-sidebar__provider, .usage-tracker-sidebar__overview-provider",
          ),
        ).find((candidate) => candidate.dataset.provider === target.providerId) ??
        null;
      break;
    case "summary":
      element = root.querySelector<HTMLElement>(
        ".usage-tracker-sidebar__summary",
      );
      break;
    case "close":
      element = root.querySelector<HTMLElement>(
        ".usage-tracker-sidebar__close",
      );
      break;
    case "windows":
      element = root.querySelector<HTMLElement>(
        ".usage-tracker-sidebar__windows",
      );
      break;
    case "refresh":
      element = root.querySelector<HTMLElement>(
        ".usage-tracker-sidebar__refresh",
      );
      break;
    case "reset":
      element = root.querySelector<HTMLElement>(
        ".usage-tracker-sidebar__reset-confirm",
      );
      if (element === null) {
        element = root.querySelector<HTMLElement>(
          ".usage-tracker-sidebar__reset-start",
        );
      }
      break;
  }
  element?.focus({ preventScroll: true });
  return element !== null && document.activeElement === element;
}

function readCachedProviderIds(): SidebarProviderId[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(PREFERENCES_CACHE_KEY) ?? "null",
    );
    if (
      !Array.isArray(value) ||
      value.some((providerId) => !isSidebarProviderId(providerId)) ||
      new Set(value).size !== value.length
    ) {
      return [...SIDEBAR_PROVIDER_IDS];
    }
    return SIDEBAR_PROVIDER_IDS.filter((providerId) =>
      value.includes(providerId),
    );
  } catch {
    return [...SIDEBAR_PROVIDER_IDS];
  }
}

function cacheProviderIds(providerIds: readonly SidebarProviderId[]): void {
  try {
    localStorage.setItem(PREFERENCES_CACHE_KEY, JSON.stringify(providerIds));
  } catch {
    // Storage is an optimization. Preferences are still refreshed live.
  }
}

function readCachedCompactLimit(): CompactLimitOption {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(COMPACT_LIMIT_CACHE_KEY) ?? "null",
    );
    return normalizeCompactLimitOption(value);
  } catch {
    return "Weekly";
  }
}

function cacheCompactLimit(compactLimit: CompactLimitOption): void {
  try {
    localStorage.setItem(COMPACT_LIMIT_CACHE_KEY, JSON.stringify(compactLimit));
  } catch {
    // Storage is an optimization. Preferences are still refreshed live.
  }
}

function mergeSnapshot(
  current: UsageSnapshot,
  previous: UsageSnapshot | null,
): UsageSnapshot {
  return {
    ...current,
    providers: current.providers.map((provider) =>
      mergeLastKnownWindows(
        provider,
        previous?.providers.find((candidate) => candidate.id === provider.id),
      ),
    ),
  };
}

function progressRail(window: UsageWindow | null): HTMLSpanElement {
  const rail = element("span", "usage-tracker-sidebar__rail");
  rail.dataset.level = usageLevel(window?.usedPercent ?? null);
  const fill = element("span", "usage-tracker-sidebar__fill");
  fill.style.width = `${window?.barPercent ?? 0}%`;
  if (window === null) rail.dataset.empty = "true";
  rail.append(fill);
  return rail;
}

function detailWindowRow(
  label: string,
  window: UsageWindow | null,
): HTMLDivElement {
  const row = element("div", "usage-tracker-sidebar__window");
  row.dataset.level = usageLevel(window?.usedPercent ?? null);
  const heading = element("div", "usage-tracker-sidebar__window-heading");
  heading.append(
    element("span", undefined, label),
    element(
      "strong",
      undefined,
      window === null ? "—" : `${formatUsedPercent(window.usedPercent)}%`,
    ),
  );
  row.append(heading, progressRail(window));
  row.append(
    element(
      "span",
      "usage-tracker-sidebar__reset",
      window === null ? "No limit reported" : formatResetTime(window.resetsAt),
    ),
  );
  if (window?.cost !== null && window?.cost !== undefined) {
    row.append(
      element(
        "span",
        "usage-tracker-sidebar__cost",
        `Credits ${formatCost(window.cost)}`,
      ),
    );
  }
  return row;
}

interface ResetCardActions {
  confirmation: ResetConfirmation | null;
  message: ResetMessage | null;
  isPreparing: boolean;
  isConsuming: boolean;
  onPrepare: () => void;
  onCancel: () => void;
  onConsume: () => void;
}

function resetActionButton(
  label: string,
  className: string,
  disabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const button = element(
    "button",
    `usage-tracker-sidebar__reset-action ${className}`,
    label,
  );
  button.type = "button";
  button.disabled = disabled;
  button.setAttribute("aria-disabled", String(disabled));
  button.addEventListener("click", onClick);
  return button;
}

function resetSection(
  provider: ProviderUsage,
  actions: ResetCardActions,
): HTMLDivElement {
  const section = element("div", "usage-tracker-sidebar__resets");
  const heading = element("div", "usage-tracker-sidebar__reset-heading");
  const count = provider.resetCredits?.availableCount ?? null;
  heading.append(element("span", undefined, "Usage resets"));
  section.append(heading);

  const summary = element(
    "p",
    "usage-tracker-sidebar__reset-summary",
    count === null
      ? "Reset availability unavailable."
      : formatResetCredits(count),
  );
  section.append(summary);

  if (count !== null && count > 0 && provider.resetCredits?.readOnly !== true) {
    if (actions.confirmation === null) {
      section.append(
        resetActionButton(
          actions.isPreparing
            ? "Checking reset availability…"
            : "Use a reset…",
          "usage-tracker-sidebar__reset-start",
          actions.isPreparing || actions.isConsuming,
          actions.onPrepare,
        ),
      );
    } else {
      const confirmation = element(
        "div",
        "usage-tracker-sidebar__reset-confirmation",
      );
      confirmation.setAttribute("role", "alertdialog");
      confirmation.setAttribute("aria-label", "Confirm usage reset");
      confirmation.append(
        element(
          "p",
          undefined,
          `Use one of your ${actions.confirmation.availableCount} usage resets? This consumes one reset and immediately resets an eligible Codex usage window.`,
        ),
      );
      const confirmationActions = element(
        "div",
        "usage-tracker-sidebar__reset-actions",
      );
      confirmationActions.append(
        resetActionButton(
          "Cancel",
          "usage-tracker-sidebar__reset-cancel",
          actions.isConsuming,
          actions.onCancel,
        ),
        resetActionButton(
          actions.isConsuming ? "Using reset…" : "Yes, use reset",
          "usage-tracker-sidebar__reset-confirm",
          actions.isConsuming,
          actions.onConsume,
        ),
      );
      confirmation.append(confirmationActions);
      section.append(confirmation);
    }
  }

  if (actions.message !== null) {
    const message = element(
      "p",
      "usage-tracker-sidebar__reset-message",
      actions.message.text,
    );
    message.dataset.kind = actions.message.kind;
    message.setAttribute(
      "role",
      actions.message.kind === "error" ? "alert" : "status",
    );
    section.append(message);
  }

  return section;
}

function appendDeepSeekBalanceRow(
  container: HTMLElement,
  balance: ProviderBalance,
): void {
  const used = balance.usedPercent;
  const row = element("div", "usage-tracker-sidebar__window");
  row.dataset.level = usageLevel(used);
  const heading = element("div", "usage-tracker-sidebar__window-heading");
  heading.append(
    element(
      "span",
      undefined,
      used === null ? "Account balance" : "Topped up used",
    ),
    element(
      "strong",
      undefined,
      used === null
        ? formatCurrencyAmount(balance.total, balance.currency)
        : `${formatUsedPercent(used)}%`,
    ),
  );
  row.append(heading);
  if (used !== null) {
    row.append(
      progressRail({
        label: "Topped up balance",
        usedPercent: used,
        barPercent: used,
        resetsAt: null,
        cost: null,
      }),
    );
  }
  row.append(
    element(
      "span",
      "usage-tracker-sidebar__cost",
      used === null
        ? `Available ${formatCurrencyAmount(balance.total, balance.currency)}`
        : `${formatCurrencyAmount(balance.total, balance.currency)} left of ${formatCurrencyAmount(balance.budget ?? 0, balance.currency)} topped up`,
    ),
    element(
      "span",
      "usage-tracker-sidebar__reset",
      `Granted ${formatCurrencyAmount(balance.granted, balance.currency)} · Topped up ${formatCurrencyAmount(balance.toppedUp, balance.currency)}`,
    ),
  );
  if (!balance.available) {
    row.append(
      element(
        "span",
        "usage-tracker-sidebar__message",
        "Balance is insufficient for API calls.",
      ),
    );
  }
  container.append(row);
}

function appendDetailRows(container: HTMLElement, provider: ProviderUsage): void {
  if (provider.id === "deepSeek" && provider.balance !== undefined) {
    container.dataset.hasFiveHour = "false";
    appendDeepSeekBalanceRow(container, provider.balance);
    return;
  }
  const detailRows = sidebarUsageDetailRows(provider);
  container.dataset.hasFiveHour = String(
    detailRows.some((row) => row.label === "5-hour limit"),
  );
  container.append(
    ...detailRows.map(({ label, window }) => detailWindowRow(label, window)),
  );
}

function accountIdentity(provider: ProviderUsage): string | null {
  if (provider.accountEmail !== null && provider.accountEmail.length > 0) {
    return provider.accountEmail;
  }
  const current = provider.accounts?.find(
    (account) => account.id === provider.currentAccountId,
  );
  return current?.label ?? current?.accountEmail ?? null;
}

function accountSection(
  title: string,
  subtitle: string | null,
  usage: ProviderUsage,
  onSelect: (() => void) | null,
): HTMLDivElement {
  const section = element("div", "usage-tracker-sidebar__account");
  section.dataset.status = usage.status;
  const heading = element("div", "usage-tracker-sidebar__account-heading");
  heading.append(element("strong", undefined, title));
  if (subtitle !== null) heading.append(element("span", undefined, subtitle));
  const rows = element("div", "usage-tracker-sidebar__account-windows");
  if (usage.status === "ok" || usage.windows.length > 0) {
    appendDetailRows(rows, usage);
  }
  if (onSelect !== null) {
    const action = element(
      "button",
      "usage-tracker-sidebar__account-switch",
      "Prefer for new threads",
    );
    action.type = "button";
    action.addEventListener("click", () => {
      if (window.confirm("Prioritize " + title + " for new threads and failover? Existing accounts stay enabled. Requires first mode.")) onSelect();
    });
    section.append(heading, rows, action);
  } else {
    section.append(heading, rows);
  }
  if (usage.status !== "ok" && usage.message !== null) {
    section.append(
      element("p", "usage-tracker-sidebar__account-message", usage.message),
    );
  }
  return section;
}

function detailsCard(
  provider: ProviderUsage,
  onClose: () => void,
  refresh: HTMLButtonElement,
  resetActions: ResetCardActions,
  onSelectAccount: ((accountId: string) => void) | null,
): HTMLDivElement {
  const accounts = provider.accounts ?? [];
  // Only Account Pooler accounts can be switched; machine accounts are read-only.
  const pooled = provider.currentAccountId !== undefined;
  const card = element("div", "usage-tracker-sidebar__details");
  card.id = detailsId(provider.id);
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", `${provider.name} usage limits`);

  const header = element("div", "usage-tracker-sidebar__details-header");
  const identity = element("div", "usage-tracker-sidebar__details-identity");
  const mark = element("span", "usage-tracker-sidebar__details-mark");
  mark.dataset.provider = provider.id;
  mark.append(providerGlyph(provider.id as SidebarProviderId));
  const title = element("div");
  title.append(
    element("strong", undefined, provider.name),
    element(
      "span",
      undefined,
      pooled && accounts.length > 0
        ? `Account Pooler · ${accounts.length} account${accounts.length === 1 ? "" : "s"}`
        : accounts.length > 1
          ? `${accounts.length} accounts across machines`
          : provider.status === "ok"
            ? provider.id === "deepSeek"
              ? "API balance"
              : "Subscription usage"
            : providerStatusLabel(provider.status),
    ),
  );
  identity.append(mark, title);

  const close = element("button", "usage-tracker-sidebar__close");
  close.type = "button";
  close.setAttribute("aria-label", "Close usage details");
  close.append(closeGlyph());
  close.addEventListener("click", onClose);
  // The strip drops its own refresh button on a narrow sidebar, so the card
  // carries one and keeps the action reachable at any width.
  const actions = element("div", "usage-tracker-sidebar__details-actions");
  actions.append(refresh, close);
  header.append(identity, actions);

  const windows = element("div", "usage-tracker-sidebar__windows");
  windows.tabIndex = 0;
  windows.setAttribute("role", "region");
  windows.setAttribute("aria-label", `${provider.name} usage windows`);
  if (accounts.length > 1 || (pooled && accounts.length === 1)) {
    windows.dataset.pooled = "true";
    const ordered = [...accounts].sort((left, right) => {
      const leftCurrent = left.id === provider.currentAccountId ? 0 : 1;
      const rightCurrent = right.id === provider.currentAccountId ? 0 : 1;
      return leftCurrent - rightCurrent;
    });
    windows.append(
      ...ordered.map((account) => {
        const isCurrent = pooled && account.id === provider.currentAccountId;
        return accountSection(
          account.accountEmail ?? account.label,
          account.id === provider.threadAccountId
            ? "This thread"
            : account.id === provider.defaultAccountId
              ? "New threads"
              : isCurrent
                ? "Displayed account"
                : account.status === "ok"
                  ? account.planLabel
                  : providerStatusLabel(account.status),
          { ...provider, ...account, id: provider.id, accounts: undefined },
          account.id === provider.defaultAccountId ||
          !provider.selectableAccountIds?.includes(account.id) ||
          account.status !== "ok" || !pooled || onSelectAccount === null
            ? null
            : () => onSelectAccount(account.id),
        );
      }),
    );
  } else {
    appendDetailRows(windows, provider);
  }
  card.append(header, windows);

  if (provider.id === "codex" || provider.resetCredits != null) {
    card.append(resetSection(provider, resetActions));
  }

  if (provider.status !== "ok" && provider.message !== null) {
    const message = element(
      "p",
      "usage-tracker-sidebar__message",
      provider.message,
    );
    if (provider.windows.length > 0 || provider.balance !== undefined) {
      message.prepend("Last known values · ");
    }
    card.append(message);
  }

  return card;
}

function overviewCard(
  items: readonly SidebarUsageOverviewItem[],
  compactLimit: CompactLimitOption,
  onClose: () => void,
  onSelect: (item: SidebarUsageOverviewItem) => void,
  refresh: HTMLButtonElement,
): HTMLDivElement {
  const card = element(
    "div",
    "usage-tracker-sidebar__details usage-tracker-sidebar__overview",
  );
  card.id = OVERVIEW_DETAILS_ID;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Agent usage overview");

  const header = element("div", "usage-tracker-sidebar__details-header");
  const identity = element("div", "usage-tracker-sidebar__details-identity");
  const mark = element("span", "usage-tracker-sidebar__details-mark");
  mark.append(summaryGlyph());
  const title = element("div");
  title.append(
    element("strong", undefined, "Agent usage"),
    element("span", undefined, `${items.length} ${items.length === 1 ? "account" : "accounts"}`),
  );
  identity.append(mark, title);

  const close = element("button", "usage-tracker-sidebar__close");
  close.type = "button";
  close.setAttribute("aria-label", "Close usage overview");
  close.append(closeGlyph());
  close.addEventListener("click", onClose);
  const actions = element("div", "usage-tracker-sidebar__details-actions");
  actions.append(refresh, close);
  header.append(identity, actions);

  const list = element("div", "usage-tracker-sidebar__overview-list");
  list.setAttribute("role", "region");
  list.setAttribute("aria-label", "Provider usage");
  for (const item of items) {
    const providerId = item.provider.id as SidebarProviderId;
    const row = element("button", "usage-tracker-sidebar__overview-provider");
    row.type = "button";
    row.dataset.provider = providerId;
    row.dataset.status = item.provider.status;
    row.dataset.level = usageLevel(item.selection.window?.usedPercent ?? null);
    row.setAttribute("aria-haspopup", "dialog");
    row.setAttribute("aria-controls", detailsId(providerId));
    row.setAttribute(
      "aria-label",
      sidebarUsagePrimaryAccessibleText(
        item.provider.name,
        compactLimit,
        item.selection,
        false,
        item.provider,
      ),
    );

    const providerMark = element("span", "usage-tracker-sidebar__details-mark");
    providerMark.dataset.provider = providerId;
    providerMark.append(providerGlyph(providerId));
    const copy = element("span", "usage-tracker-sidebar__overview-copy");
    copy.append(
      element(
        "span",
        "usage-tracker-sidebar__overview-name",
        item.provider.name,
      ),
    );
    const identity = accountIdentity(item.provider);
    if (identity !== null) {
      copy.append(
        element("span", "usage-tracker-sidebar__overview-account", identity),
      );
    }
    const reading = element(
      "span",
      "usage-tracker-sidebar__reading",
      sidebarUsagePrimaryReading(item.provider, item.selection),
    );
    row.append(providerMark, copy);
    if (!(item.provider.id === "deepSeek" && item.selection.window === null)) {
      row.append(progressRail(item.selection.window));
    }
    row.append(reading);
    row.addEventListener("click", () => onSelect(item));
    list.append(row);
  }

  card.append(header, list);
  return card;
}

const PICKER_ID = "usage-tracker-sidebar-quotas";

function savedAccountLabel(account: string): string {
  if (/^(email|id):/u.test(account)) return account.slice(account.indexOf(":") + 1);
  if (account.startsWith("resource:")) {
    try {
      const value: unknown = JSON.parse(account.slice("resource:".length));
      if (Array.isArray(value) && typeof value[0] === "string") {
        const email = typeof value[1] === "string" ? value[1] : null;
        return [email, `ID ${value[0]}`].filter(Boolean).join(" · ");
      }
    } catch {
      // An unreadable selection can still be removed from the picker.
    }
  }
  return "Unidentified account";
}

function quotaTitle(quota: FooterQuota, choice?: QuotaChoice): string {
  const account = choice?.accountLabel ?? savedAccountLabel(quota.account);
  return [emptyProvider(quota.providerId).name, account, quotaLabel(quota)]
    .filter(Boolean).join(" · ");
}

function quotaAction(text: string, action: () => void): HTMLButtonElement {
  const button = element("button", "usage-tracker-sidebar__quota-action", text);
  button.type = "button";
  button.addEventListener("click", action);
  return button;
}

function quotaPicker(
  choices: Map<string, QuotaChoice>,
  draft: Map<string, FooterQuota>,
  refresh: HTMLButtonElement,
  saving: boolean,
  error: string | null,
  close: () => void,
  overview: () => void,
  save: (quotas: FooterQuota[]) => void,
): HTMLDivElement {
  const card = element("div", "usage-tracker-sidebar__details usage-tracker-sidebar__picker");
  card.id = PICKER_ID;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Footer quotas");
  const header = element("div", "usage-tracker-sidebar__details-header");
  const actions = element("div", "usage-tracker-sidebar__details-actions");
  const cancel = element("button", "usage-tracker-sidebar__close");
  cancel.type = "button";
  cancel.setAttribute("aria-label", "Close footer quotas");
  cancel.append(closeGlyph());
  cancel.addEventListener("click", close);
  actions.append(refresh, cancel);
  header.append(element("strong", undefined, "Footer quotas"), actions);
  card.append(header);

  const list = element("div", "usage-tracker-sidebar__overview-list");
  const options = new Map(Array.from(choices, ([key, choice]) => [key, choice.quota]));
  for (const [key, quota] of draft) options.set(key, quota);
  if (!choices.size) {
    list.append(element("p", "usage-tracker-sidebar__message", "No live quotas with an account ID or email."));
  }
  for (const [key, quota] of options) {
    const choice = choices.get(key);
    const row = element("label", "usage-tracker-sidebar__quota-option");
    const check = element("input");
    check.type = "checkbox";
    check.checked = draft.has(key);
    check.disabled = saving;
    check.dataset.quota = key;
    check.setAttribute("aria-label", quotaTitle(quota, choice));
    check.addEventListener("change", () => {
      if (check.checked) draft.set(key, quota);
      else draft.delete(key);
      update();
    });
    const copy = element("span", "usage-tracker-sidebar__quota-copy");
    const account = choice?.accountLabel ?? savedAccountLabel(quota.account);
    const provider = element("strong");
    const mark = element("span", "usage-tracker-sidebar__summary-mark");
    mark.dataset.provider = quota.providerId;
    mark.append(providerGlyph(quota.providerId));
    provider.append(mark, emptyProvider(quota.providerId).name);
    copy.append(
      provider,
      element("span", undefined, quotaLabel(quota)),
    );
    if (account) copy.append(element("small", undefined, account));
    row.append(check, copy, element("span", undefined,
      choice ? `${formatUsedPercent(choice.usedPercent)}%` : "—"));
    if (!choice) check.setAttribute("aria-label", quotaTitle(quota) + " · Unavailable");
    list.append(row);
  }
  const footer = element("div", "usage-tracker-sidebar__quota-actions");
  const reset = quotaAction("Use default", () => save([]));
  const apply = quotaAction("Save", () => save([...draft.values()]));
  const more = quotaAction("Overview", overview);
  reset.disabled = more.disabled = saving;
  const update = () => {
    apply.disabled = saving || draft.size === 0;
    for (const input of Array.from(list.querySelectorAll("input"))) {
      input.disabled = saving || (!input.checked && draft.size >= MAX_FOOTER_QUOTAS);
    }
  };
  update();
  footer.append(more, reset, apply);
  card.append(list);
  if (error) {
    const message = element("p", "usage-tracker-sidebar__message", error);
    message.setAttribute("role", "alert");
    card.append(message);
  }
  card.append(footer);
  return card;
}

function visibleSidebarFooterMenu(): HTMLElement | null {
  const footers = Array.from(
    document.querySelectorAll<HTMLElement>('[data-sidebar="footer"]'),
  );
  const footer =
    footers.find((footer) => footer.getClientRects().length > 0) ??
    footers[0] ??
    null;
  return footer?.querySelector<HTMLElement>('[data-sidebar="menu"]') ?? null;
}

export function mountSidebarUsageStrip(signal: AbortSignal): () => void {
  let root: HTMLLIElement | null = null;
  let lastKnownSnapshot = readCachedSnapshot();
  let currentSnapshot: UsageSnapshot | null = null;
  let enabledProviderIds = readCachedProviderIds();
  let compactLimit = readCachedCompactLimit();
  let selectedProviderId: SidebarProviderId | null = null;
  let selectedRowName: string | null = null;
  let isOverviewOpen = false;
  let footerQuotas: FooterQuota[] = [];
  let draft: Map<string, FooterQuota> | null = null;
  let activePin = "";
  let saving = false;
  let saveError: string | null = null;
  let preferenceRevision = 0;
  let isLoading = false;
  let refreshQueued = false;
  let isLoadingPreferences = false;
  let lastError: string | null = null;
  let lastLoadedAt = 0;
  let requestController: AbortController | null = null;
  let preferencesRequestController: AbortController | null = null;
  let resetRequestController: AbortController | null = null;
  let resetConfirmation: ResetConfirmation | null = null;
  let resetMessage: ResetMessage | null = null;
  let isPreparingReset = false;
  let isConsumingReset = false;
  let ensureFrame: number | null = null;
  let requestedFocus: SidebarFocusTarget = null;
  let disposed = false;

  let binding: ThreadBinding | null = null;
  let route: string | null = null;
  let bindingRequest = 0;
  let lastPath = location.pathname;
  async function syncBinding(force = false) {
    const threadId = location.pathname.match(/\/threads\/([^/]+)/u)?.[1] ?? null;
    if (!force && threadId === route) return;
    if (threadId !== route) {
      binding = null;
      route = threadId;
      render();
    }
    const request = ++bindingRequest;
    if (!threadId) return;
    let next: ThreadBinding | null = null;
    try {
      const response = await fetch("/api/v1/plugins/usage-tracker/rpc/threadBinding", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId }), credentials: "same-origin", signal,
      });
      const payload = (await response.json()) as RpcEnvelope<ThreadBinding | null>;
      if (response.ok && payload.ok) next = payload.result ?? null;
    } catch {
      // A missing binding leaves only the explicit pool-wide selection.
    }
    if (disposed || request !== bindingRequest) return;
    if (next?.resourceId !== binding?.resourceId || next?.providerId !== binding?.providerId) {
      binding = next;
      render();
    }
  }

  const providerFor = (providerId: SidebarProviderId): ProviderUsage =>
    forThread(
      lastKnownSnapshot?.providers.find((provider) => provider.id === providerId) ??
        emptyProvider(providerId),
      binding,
    );

  const overviewItems = (): SidebarUsageOverviewItem[] =>
    enabledProviderIds.map((providerId) => {
      const provider = providerFor(providerId);
      const current = currentSnapshot?.providers.find((candidate) => candidate.id === providerId);
      return {
        provider,
        selection: selectSidebarUsagePrimary(
          current && forThread(current, binding),
          provider,
          compactLimit,
        ),
      };
    });

  const accountItems = (
    items: readonly SidebarUsageOverviewItem[],
  ): SidebarUsageOverviewItem[] =>
    items.flatMap(({ provider, selection }) =>
      accountUsageRows(provider).map((row) => ({
        provider: row,
        selection:
          row === provider
            ? selection
            : selectSidebarUsagePrimary(row, undefined, compactLimit),
      })),
    );

  const refreshButton = (): HTMLButtonElement => {
    const refresh = element("button", "usage-tracker-sidebar__refresh");
    refresh.type = "button";
    refresh.setAttribute("aria-disabled", String(isLoading));
    refresh.dataset.loading = String(isLoading);
    if (lastError !== null) refresh.dataset.error = "true";
    refresh.setAttribute(
      "aria-label",
      isLoading ? "Refreshing agent usage" : "Refresh agent usage",
    );
    refresh.title = lastError ?? "Refresh agent usage";
    refresh.append(refreshGlyph());
    refresh.addEventListener("click", () => void load());
    return refresh;
  };

  async function selectPooledAccount(
    providerId: SidebarProviderId,
    accountId: string,
  ): Promise<void> {
    try {
      await fetch("/api/v1/plugins/usage-tracker/rpc/selectAccount", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerId, accountId }),
        credentials: "same-origin",
      }).then(async (response) => {
        const payload = (await response.json()) as RpcEnvelope<{ ok: true }>;
        if (!response.ok || !payload.ok) {
          throw new Error(payload.error?.message ?? "Could not switch account.");
        }
      });
      await load();
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : "Could not switch account.";
      render();
    }
  }

  async function prepareReset(): Promise<void> {
    if (
      selectedProviderId !== "codex" ||
      isPreparingReset ||
      isConsumingReset ||
      disposed
    ) {
      return;
    }

    isPreparingReset = true;
    resetMessage = null;
    render();
    const controller = new AbortController();
    resetRequestController = controller;
    const abortRequest = () => controller.abort();
    signal.addEventListener("abort", abortRequest, { once: true });

    try {
      const result = await callUsageRpc<ResetPrepareResult>(
        "prepareReset",
        null,
        controller.signal,
      );
      if (
        result.outcome === "ready" &&
        typeof result.confirmationToken === "string" &&
        result.confirmationToken.length > 0 &&
        typeof result.availableCount === "number" &&
        Number.isSafeInteger(result.availableCount) &&
        result.availableCount > 0 &&
        typeof result.expiresAtMs === "number" &&
        Number.isSafeInteger(result.expiresAtMs)
      ) {
        resetConfirmation = {
          confirmationToken: result.confirmationToken,
          availableCount: result.availableCount,
          expiresAtMs: result.expiresAtMs,
        };
        requestedFocus = { kind: "reset" };
      } else {
        resetConfirmation = null;
        resetMessage = {
          kind: "error",
          text: result.message ?? "Usage reset is unavailable.",
        };
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        resetConfirmation = null;
        resetMessage = {
          kind: "error",
          text:
            error instanceof Error
              ? error.message
              : "Usage reset is unavailable.",
        };
      }
    } finally {
      signal.removeEventListener("abort", abortRequest);
      if (resetRequestController === controller) {
        resetRequestController = null;
      }
      isPreparingReset = false;
      render();
    }
  }

  function cancelResetConfirmation(): void {
    if (isConsumingReset) return;
    resetConfirmation = null;
    resetMessage = null;
    requestedFocus = { kind: "reset" };
    render();
  }

  async function consumeReset(): Promise<void> {
    if (
      selectedProviderId !== "codex" ||
      resetConfirmation === null ||
      isConsumingReset ||
      disposed
    ) {
      return;
    }

    const confirmationToken = resetConfirmation.confirmationToken;
    isConsumingReset = true;
    resetMessage = {
      kind: "info",
      text: "Sending usage reset…",
    };
    render();
    const controller = new AbortController();
    resetRequestController = controller;
    const abortRequest = () => controller.abort();
    signal.addEventListener("abort", abortRequest, { once: true });

    try {
      const result = await callUsageRpc<{ outcome: ResetConsumptionOutcome }>(
        "consumeReset",
        { confirmationToken },
        controller.signal,
      );
      resetConfirmation = null;
      switch (result.outcome) {
        case "reset":
          resetMessage = {
            kind: "success",
            text: "Usage reset. Refreshing limits.",
          };
          break;
        case "alreadyRedeemed":
          resetMessage = {
            kind: "success",
            text: "Usage reset was already applied. Refreshing limits.",
          };
          break;
        case "nothingToReset":
          resetMessage = {
            kind: "info",
            text: "No eligible usage window needed a reset.",
          };
          break;
        case "noCredit":
          resetMessage = {
            kind: "error",
            text: "No usage resets are available now.",
          };
          break;
        case "confirmation-expired":
          resetMessage = {
            kind: "error",
            text: "That reset confirmation expired. Choose Use a reset again.",
          };
          break;
        case "confirmation-invalid":
          resetMessage = {
            kind: "error",
            text: "That reset confirmation is no longer valid.",
          };
          break;
      }
      void load();
    } catch (error) {
      if (!controller.signal.aborted) {
        resetMessage = {
          kind: "error",
          text:
            error instanceof Error
              ? error.message
              : "Usage reset is unavailable.",
        };
      }
    } finally {
      signal.removeEventListener("abort", abortRequest);
      if (resetRequestController === controller) {
        resetRequestController = null;
      }
      isConsumingReset = false;
      render();
    }
  }

  const visiblePins = () => footerQuotas.filter((quota) => enabledProviderIds.includes(quota.providerId));

  const returnFocus = (): SidebarFocusTarget => visiblePins().length
    ? { kind: "pin", key: activePin }
    : enabledProviderIds.length > 2 ? { kind: "summary" }
    : { kind: "provider", providerId: enabledProviderIds[0]! };

  const openPicker = (key = "") => {
    if (isConsumingReset || saving) return;
    activePin = key;
    draft ??= new Map(footerQuotas.map((quota) => [quotaKey(quota), quota]));
    saveError = null;
    selectedProviderId = null;
    isOverviewOpen = false;
    resetConfirmation = null;
    resetMessage = null;
    requestedFocus = key ? { kind: "checkbox", key } : { kind: "close" };
    render();
  };

  const closePicker = () => {
    draft = null;
    requestedFocus = returnFocus();
    render();
  };

  const saveQuotas = async (quotas: FooterQuota[]) => {
    if (saving) return;
    saving = true;
    saveError = null;
    preferenceRevision++;
    render();
    try {
      await callUsageRpc<true>("setFooterQuotas", quotas, signal);
      footerQuotas = quotas;
      if (draft) requestedFocus = returnFocus();
      draft = null;
    } catch {
      saveError = "Could not save footer quotas. Try again.";
    } finally {
      saving = false;
      if (!disposed) render();
    }
  };

  const render = (): void => {
    if (root === null) return;
    const focusTarget = requestedFocus ?? activeSidebarFocusTarget(root);
    requestedFocus = null;
    const previousPickerScroll = root.querySelector(".usage-tracker-sidebar__picker .usage-tracker-sidebar__overview-list")?.scrollTop ?? 0;
    const previousStripScroll = root.querySelector(".usage-tracker-sidebar__strip")?.scrollLeft ?? 0;
    const previousDialog = root.querySelector<HTMLElement>(
      ".usage-tracker-sidebar__details",
    );
    const previousWindows = root.querySelector<HTMLElement>(
      ".usage-tracker-sidebar__windows",
    );
    const previousScrollTop =
      selectedProviderId !== null &&
      previousDialog?.id === detailsId(selectedProviderId)
        ? (previousWindows?.scrollTop ?? 0)
        : 0;
    root.dataset.providerCount = String(enabledProviderIds.length);
    root.dataset.threadBinding = "supported";
    root.hidden = enabledProviderIds.length === 0;
    if (enabledProviderIds.length === 0) {
      root.replaceChildren();
      return;
    }
    const items = overviewItems();
    const pins = visiblePins();
    const choices = quotaChoices(lastError ? [] : currentSnapshot?.providers ?? [], enabledProviderIds);
    root.toggleAttribute("data-summary", items.length > 2 || pins.length > 0);
    root.toggleAttribute("data-pinned", pins.length > 0);
    const accountRows = accountItems(items);
    const content: HTMLElement[] = [];

    if (draft) {
      content.push(quotaPicker(choices, draft, refreshButton(), saving, saveError,
        closePicker, () => {
          draft = null;
          isOverviewOpen = true;
          requestedFocus = { kind: "close" };
          render();
        }, (quotas) => void saveQuotas(quotas)));
    } else if (selectedProviderId !== null) {
      const providerId = selectedProviderId;
      content.push(
        detailsCard(
          providerFor(providerId).currentAccountId !== undefined
            ? providerFor(providerId)
            : accountRows.find(
                (item) =>
                  item.provider.id === providerId &&
                  item.provider.name === selectedRowName,
              )?.provider ?? providerFor(providerId),
          () => {
            selectedProviderId = null;
            resetConfirmation = null;
            resetMessage = null;
            requestedFocus = { kind: "provider", providerId };
            render();
          },
          refreshButton(),
          {
            confirmation: resetConfirmation,
            message: resetMessage,
            isPreparing: isPreparingReset,
            isConsuming: isConsumingReset,
            onPrepare: () => void prepareReset(),
            onCancel: cancelResetConfirmation,
            onConsume: () => void consumeReset(),
          },
          (accountId) => {
            void selectPooledAccount(providerId, accountId);
          },
        ),
      );
    } else if (isOverviewOpen) {
      content.push(
        overviewCard(
          accountRows.filter((item) => item.selection.window !== null || item.provider.balance !== undefined),
          compactLimit,
          () => {
            isOverviewOpen = false;
            requestedFocus = returnFocus();
            render();
          },
          (item) => {
            selectedProviderId = item.provider.id as SidebarProviderId;
            selectedRowName = item.provider.name;
            resetConfirmation = null;
            resetMessage = null;
            requestedFocus = { kind: "close" };
            render();
          },
          refreshButton(),
        ),
      );
    }

    if (!draft && content[0]) {
      content[0].append(quotaAction("Footer quotas", () => openPicker()));
    }

    const strip = element("div", "usage-tracker-sidebar__strip");
    strip.dataset.providerCount = String(enabledProviderIds.length);
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "Agent usage limits");

    if (pins.length) {
      strip.toggleAttribute("data-scroll", pins.length > 2);
      if (pins.length > 2) {
        strip.setAttribute("aria-label", "Agent usage limits. Scroll or tab for more quotas.");
      }
      for (const quota of pins) {
        const key = quotaKey(quota);
        const choice = choices.get(key);
        const reading = choice ? `${formatUsedPercent(choice.usedPercent)}%` : "—";
        const button = element("button", "usage-tracker-sidebar__provider");
        button.type = "button";
        button.dataset.quota = key;
        button.dataset.provider = quota.providerId;
        button.dataset.level = usageLevel(choice?.usedPercent ?? null);
        button.setAttribute("aria-haspopup", "dialog");
        button.setAttribute("aria-controls", PICKER_ID);
        button.setAttribute("aria-expanded", String(draft !== null && activePin === key));
        button.title = `${quotaTitle(quota, choice)} · ${choice ? reading + " used" : "Unavailable"}`;
        button.setAttribute("aria-label", button.title);
        const mark = element("span", "usage-tracker-sidebar__mark");
        mark.append(providerGlyph(quota.providerId));
        button.append(mark, element("span", "usage-tracker-sidebar__reading", reading));
        button.addEventListener("click", () => {
          if (draft && activePin === key) closePicker();
          else openPicker(key);
        });
        strip.append(button);
      }
    } else if (items.length > 2) {
      const average = averageProviderUsage(accountRows);
      const unavailableCount = accountRows.length - average.count;
      const resetTotal = totalResetCredits(accountRows.map((item) => item.provider));
      const primaryReading =
        average.percent === null
          ? "Usage"
          : `${formatUsedPercent(average.percent)}%`;
      const primarySummary = average.count > 1 ? `Avg ${primaryReading}` : primaryReading;
      const overviewIsVisible = isOverviewOpen && selectedProviderId === null;
      const action = overviewIsVisible ? "Close" : "Open";
      const readingSource = average.count > 1
        ? `average across ${average.names.join(" and ")}`
        : `used by ${average.names[0]}`;
      const accessibleText =
        average.percent === null
          ? `Agent usage overview: no provider usage data available. ${action} usage overview.`
          : `Agent usage overview: ${primaryReading} ${readingSource}; ${unavailableCount} provider${unavailableCount === 1 ? "" : "s"} without usage data; ${resetTotal} usage reset${resetTotal === 1 ? "" : "s"} available. ${action} usage overview.`;
      const summary = element("button", "usage-tracker-sidebar__summary");
      summary.type = "button";
      summary.dataset.level = usageLevel(average.percent);
      summary.setAttribute("aria-haspopup", "dialog");
      summary.setAttribute("aria-controls", OVERVIEW_DETAILS_ID);
      summary.setAttribute("aria-expanded", String(overviewIsVisible));
      summary.setAttribute("aria-label", accessibleText);
      summary.title = accessibleText;

      const mark = element("span", "usage-tracker-sidebar__summary-mark");
      const contributor = average.count === 1 ? accountRows.find(
        (item) => item.selection.window !== null && item.provider.balance === undefined,
      ) : undefined;
      if (contributor) {
        const providerId = contributor.provider.id as SidebarProviderId;
        mark.dataset.provider = providerId;
        mark.append(providerGlyph(providerId));
      } else {
        mark.append(summaryGlyph());
      }
      summary.append(
        mark,
        element(
          "span",
          "usage-tracker-sidebar__reading",
          isLoading && lastKnownSnapshot === null ? "…" : primarySummary,
        ),
      );
      if (resetTotal > 0) {
        summary.append(element("span", "usage-tracker-sidebar__summary-count", `+${resetTotal}`));
      }
      summary.addEventListener("click", () => {
        if (draft) return closePicker();
        const cardOpen = selectedProviderId !== null || isOverviewOpen;
        if (cardOpen) {
          selectedProviderId = null;
          isOverviewOpen = false;
          resetConfirmation = null;
          resetMessage = null;
          requestedFocus = { kind: "summary" };
        } else {
          isOverviewOpen = true;
          requestedFocus = { kind: "close" };
        }
        render();
      });
      strip.append(summary);
    } else {
      const shown = itemsWithUsageData(items);
      strip.dataset.providerCount = String(shown.length);
      for (const item of shown) {
        const providerId = item.provider.id as SidebarProviderId;
        const provider = item.provider;
        const primary = item.selection;
        const primaryAccessibleText = sidebarUsagePrimaryAccessibleText(
          provider.name,
          compactLimit,
          primary,
          selectedProviderId === providerId,
          provider,
        );
        const button = element("button", "usage-tracker-sidebar__provider");
        button.type = "button";
        button.dataset.provider = providerId;
        button.dataset.status = provider.status;
        button.dataset.level = usageLevel(primary.window?.usedPercent ?? null);
        button.setAttribute("aria-haspopup", "dialog");
        button.setAttribute("aria-controls", detailsId(providerId));
        button.setAttribute(
          "aria-expanded",
          String(selectedProviderId === providerId),
        );
        const identity = accountIdentity(item.provider);
        const context = item.provider.threadAccountId ? "This thread" :
          item.provider.defaultAccountId ? "New threads" : "Displayed account";
        button.title = identity ? context + " · " + identity + " · " + primaryAccessibleText : primaryAccessibleText;
        button.setAttribute("aria-label", button.title);

        const mark = element("span", "usage-tracker-sidebar__mark");
        mark.append(providerGlyph(providerId));
        const primarySummary = sidebarUsagePrimaryReading(provider, primary);
        const reading = element(
          "span",
          "usage-tracker-sidebar__reading",
          isLoading && lastKnownSnapshot === null ? "…" : primarySummary,
        );
        button.append(mark);
        if (!(provider.id === "deepSeek" && primary.window === null)) {
          button.append(progressRail(primary.window));
        }
        button.append(reading);
        button.addEventListener("click", () => {
          if (isConsumingReset) return;
          draft = null;
          isOverviewOpen = false;
          const isClosing = selectedProviderId === providerId;
          selectedProviderId = isClosing ? null : providerId;
          selectedRowName = null;
          resetConfirmation = null;
          resetMessage = null;
          requestedFocus = isClosing
            ? { kind: "provider", providerId }
            : { kind: "close" };
          render();
        });
        strip.append(button);
      }
    }

    if (!pins.length) strip.append(refreshButton());
    content.push(strip);
    root.replaceChildren(...content);
    strip.scrollLeft = previousStripScroll;
    const pickerList = root.querySelector(".usage-tracker-sidebar__picker .usage-tracker-sidebar__overview-list");
    if (pickerList) pickerList.scrollTop = previousPickerScroll;
    const nextWindows = root.querySelector<HTMLElement>(
      ".usage-tracker-sidebar__windows",
    );
    if (nextWindows !== null) nextWindows.scrollTop = previousScrollTop;
    if (focusTarget !== null) focusSidebarTarget(root, focusTarget);
  };

  const ensureMounted = (): void => {
    if (disposed) return;
    const footerMenu = visibleSidebarFooterMenu();
    if (footerMenu === null) {
      root?.remove();
      root = null;
      return;
    }
    if (root !== null && root.parentElement === footerMenu) return;
    root?.remove();
    root = element("li", "usage-tracker-sidebar");
    root.setAttribute(ROOT_ATTRIBUTE, "");
    root.setAttribute("data-sidebar", "menu-item");
    footerMenu.append(root);
    render();
  };

  const scheduleEnsureMounted = (): void => {
    if (ensureFrame !== null || disposed) return;
    ensureFrame = requestAnimationFrame(() => {
      ensureFrame = null;
      ensureMounted();
    });
  };

  const load = async (): Promise<void> => {
    if (disposed) return;
    if (isLoading) {
      refreshQueued = true;
      return;
    }
    isLoading = true;
    lastError = null;
    render();
    requestController = new AbortController();
    const abortRequest = () => requestController?.abort();
    signal.addEventListener("abort", abortRequest, { once: true });

    try {
      const response = await fetch(
        "/api/v1/plugins/usage-tracker/rpc/getUsage",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(null),
          credentials: "same-origin",
          signal: requestController.signal,
        },
      );
      const payload = (await response.json()) as RpcEnvelope<UsageSnapshot>;
      if (!response.ok || !payload.ok || payload.result === undefined) {
        throw new Error(payload.error?.message ?? "Usage is unavailable.");
      }
      currentSnapshot = payload.result;
      lastKnownSnapshot = mergeSnapshot(currentSnapshot, lastKnownSnapshot);
      cacheSnapshot(lastKnownSnapshot);
      lastLoadedAt = Date.now();
    } catch (error) {
      if (!requestController.signal.aborted) {
        lastError = error instanceof Error ? error.message : "Usage is unavailable.";
      }
    } finally {
      signal.removeEventListener("abort", abortRequest);
      requestController = null;
      isLoading = false;
      const shouldRefresh = refreshQueued;
      refreshQueued = false;
      render();
      if (shouldRefresh && !disposed) void load();
    }
  };

  const syncPreferences = async (): Promise<void> => {
    if (isLoadingPreferences || disposed || saving) return;
    const revision = preferenceRevision;
    isLoadingPreferences = true;
    preferencesRequestController = new AbortController();
    const abortRequest = () => preferencesRequestController?.abort();
    signal.addEventListener("abort", abortRequest, { once: true });

    try {
      const response = await fetch(
        "/api/v1/plugins/usage-tracker/rpc/getPreferences",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "null",
          credentials: "same-origin",
          signal: preferencesRequestController.signal,
        },
      );
      const payload = (await response.json()) as RpcEnvelope<PreferencesResult>;
      if (!response.ok || !payload.ok || payload.result === undefined) return;

      if (revision !== preferenceRevision) return;
      const nextQuotas = payload.result.footerQuotas ?? [];
      const nextProviderIds = SIDEBAR_PROVIDER_IDS.filter((providerId) =>
        payload.result?.enabledProviderIds.includes(providerId),
      );
      const nextCompactLimit = normalizeCompactLimitOption(
        payload.result.compactLimit,
      );
      const newlyEnabled = nextProviderIds.some(
        (providerId) => !enabledProviderIds.includes(providerId),
      );
      const changed =
        JSON.stringify(nextQuotas) !== JSON.stringify(footerQuotas) ||
        nextCompactLimit !== compactLimit ||
        nextProviderIds.length !== enabledProviderIds.length ||
        nextProviderIds.some(
          (providerId, index) => providerId !== enabledProviderIds[index],
        );
      if (!changed) return;

      footerQuotas = nextQuotas;
      enabledProviderIds = nextProviderIds;
      compactLimit = nextCompactLimit;
      if (enabledProviderIds.length <= 2 && !visiblePins().length) isOverviewOpen = false;
      if (
        selectedProviderId !== null &&
        !enabledProviderIds.includes(selectedProviderId)
      ) {
        selectedProviderId = null;
        resetConfirmation = null;
        resetMessage = null;
        requestedFocus =
          enabledProviderIds.length > 2
            ? { kind: "summary" }
            : { kind: "refresh" };
      }
      cacheProviderIds(enabledProviderIds);
      cacheCompactLimit(compactLimit);
      render();
      if (newlyEnabled) void load();
    } catch {
      // Keep the last-known preference while the local server reconnects.
    } finally {
      signal.removeEventListener("abort", abortRequest);
      preferencesRequestController = null;
      isLoadingPreferences = false;
    }
  };

  const observer = new MutationObserver(() => {
    scheduleEnsureMounted();
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      void syncBinding();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  ensureMounted();
  void load();
  void syncBinding();
  void syncPreferences();

  const refreshInterval = window.setInterval(() => void load(), AUTO_REFRESH_MS);
  const preferencesRefreshInterval = window.setInterval(
    () => { void syncPreferences(); if (!document.hidden) void syncBinding(true); },
    PREFERENCES_REFRESH_MS,
  );
  const refreshIfStale = (): void => {
    void syncBinding(true);
    void syncPreferences();
    if (Date.now() - lastLoadedAt > 60_000) void load();
  };
  window.addEventListener("focus", refreshIfStale, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) refreshIfStale();
    },
    { signal },
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (
        (draft !== null || selectedProviderId !== null || isOverviewOpen) &&
        root !== null &&
        event.target instanceof Node &&
        !root.contains(event.target)
      ) {
        draft = null;
        selectedProviderId = null;
        isOverviewOpen = false;
        resetConfirmation = null;
        resetMessage = null;
        render();
      }
    },
    { signal },
  );
  window.addEventListener(
    "keydown",
    (event) => {
      const active = document.activeElement;
      const belongsToUsageTracker =
        root !== null &&
        ((event.target instanceof Node && root.contains(event.target)) ||
          (active instanceof Node && root.contains(active)));
      if (
        event.key === "Escape" &&
        (draft !== null || selectedProviderId !== null || isOverviewOpen) &&
        belongsToUsageTracker
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (draft) {
          closePicker();
          return;
        }
        if (selectedProviderId !== null) {
          const providerId = selectedProviderId;
          selectedProviderId = null;
          resetConfirmation = null;
          resetMessage = null;
          requestedFocus = { kind: "provider", providerId };
        } else {
          isOverviewOpen = false;
          requestedFocus = returnFocus();
        }
        render();
      }
    },
    { capture: true, signal },
  );

  return () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    if (ensureFrame !== null) cancelAnimationFrame(ensureFrame);
    window.clearInterval(refreshInterval);
    window.clearInterval(preferencesRefreshInterval);
    requestController?.abort();
    preferencesRequestController?.abort();
    resetRequestController?.abort();
    root?.remove();
    root = null;
  };
}
