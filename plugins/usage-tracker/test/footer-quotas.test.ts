import assert from "node:assert/strict";
import test from "node:test";
import { quotaChoices, quotaKey, quotaLabel } from "../lib/footer-quotas.ts";
import { normalizeUsage, type ProviderUsage, type UsageWindow } from "../lib/usage.ts";

const weekly: UsageWindow = {
  label: "Weekly limit", kind: "weekly", usedPercent: 0,
  barPercent: 0, resetsAt: null, cost: null,
};
const opus = { ...weekly, model: "Opus", usedPercent: 19 };
const claude: ProviderUsage = {
  id: "claudeCode", name: "Claude Code", status: "ok",
  accountEmail: "first@example.org", planLabel: "Pro", message: null,
  windows: [weekly, opus],
};
const choices = (...providers: ProviderUsage[]) => quotaChoices(providers, ["claudeCode", "codex"]);

test("lists only reported windows, retaining zero and distinguishing model scope", () => {
  const [general, specific] = [...choices(claude).values()];
  assert.equal(general.usedPercent, 0);
  assert.equal(quotaLabel(general.quota), "Weekly limit");
  assert.equal(quotaLabel(specific.quota), "Weekly limit · Opus");
  const next = choices({ ...claude, windows: [weekly] });
  assert.equal(next.size, 1);
  assert.equal(next.has(quotaKey(specific.quota)), false);
  assert.equal(choices({ ...claude, windows: [{ ...weekly, kind: "five-hour" }] })
    .has(quotaKey(general.quota)), false);
});

test("normalizing raw adapter data keeps explicit model scope", () => {
  const { providers } = normalizeUsage({
    "claude-code": {
      status: "ok", planLabel: null, accountEmail: "account@example.org",
      windows: [{ label: "Weekly", usedPercent: 15, model: "Opus", resetsAt: null }],
    },
  }, { id: null, name: null });
  assert.equal([...choices(...providers).values()][0].quota.model, "Opus");
});

test("bindings survive resets and reordering but never change accounts or providers", () => {
  const key = [...choices(claude).keys()][0];
  const updated = { ...weekly, usedPercent: 45, resetsAt: "2027-01-01T00:00:00Z" };
  const other = { ...claude, accountEmail: "other@example.org" };
  const codex = { ...claude, id: "codex" as const };
  assert.equal(choices(codex, other).has(key), false);
  const pooled = {
    ...claude,
    accounts: [
      { ...other, id: "b", label: "Other", observedAt: null },
      { ...claude, accountEmail: "First@example.org", id: "a", label: "First",
        observedAt: null, windows: [opus, updated] },
    ],
  };
  const resourceKey = [...choices(pooled)].find(([, choice]) => choice.usedPercent === 45)![0];
  assert.equal(choices({ ...pooled, accounts: [...pooled.accounts].reverse() }).get(resourceKey)?.usedPercent, 45);
  assert.equal(choices({ ...pooled, accounts: pooled.accounts.slice(0, 1) }).has(resourceKey), false);
});

test("anonymous accounts bind to their resource instead of the current default", () => {
  const accounts = ["a", "b"].map((id) => ({
    ...claude, id, accountEmail: null, label: id, observedAt: null, windows: [weekly],
  }));
  const key = [...choices({ ...claude, accounts }).keys()][0];
  assert.equal(choices({ ...claude, accounts: [accounts[1]] }).has(key), false);
});

test("unavailable, disabled and ambiguous windows never supply a pinned reading", () => {
  assert.equal(choices().size, 0);
  assert.equal(quotaChoices([claude], ["codex"]).size, 0);
  assert.equal(choices({ ...claude, status: "expired" }).size, 0);
  assert.equal(choices({ ...claude, windows: [weekly, weekly] }).size, 0);
  assert.equal(choices({ ...claude, windows: [{ ...weekly, usedPercent: NaN }] }).size, 0);
});

test("same login on different resources never inherits a pin", () => {
  const accounts = ["a", "b"].map((id) => ({
    ...claude, id, label: "Shared", observedAt: null, windows: [weekly],
  }));
  const all = choices({ ...claude, accounts });
  assert.equal(all.size, 2);
  const [key] = all.keys();
  assert.equal(choices({ ...claude, accounts: [accounts[1]] }).has(key), false);
  assert.equal(choices({ ...claude, accounts: [{ ...accounts[0], accountEmail: "new@example.org" }] }).has(key), false);
  const anonymous = accounts.map((row) => ({ ...row, accountEmail: null }));
  const labels = [...choices({ ...claude, accounts: anonymous }).values()].map((row) => row.accountLabel);
  assert.deepEqual(labels, ["Shared · Pro · ID a", "Shared · Pro · ID b"]);
  assert.equal(choices({ ...claude, accountEmail: null }).size, 0);
});
