import assert from "node:assert/strict";
import test from "node:test";
import { inUseProviderIdsFromPool } from "../lib/load-usage.ts";
import {
  currentPoolAccountId,
  parsePoolAccountList,
  poolOwnsProvider,
  preferredPoolAccountIds,
  switchPoolAccount,
} from "../lib/pool-routing.ts";

const payload = {
  accounts: [
    {
      id: "disabled",
      provider: "claude",
      email: "old@example.com",
      label: "Old",
      enabled: false,
      status: "disabled",
      priority: 100,
      lastUsedAt: null,
      inFlight: 0,
    },
    {
      id: "current",
      provider: "claude",
      email: "now@example.com",
      label: "Now",
      enabled: true,
      active: true,
      status: "ready",
      priority: 50,
      lastUsedAt: 50,
      inFlight: 1,
    },
    {
      id: "codex-a",
      provider: "codex",
      email: "codex@example.com",
      label: "Codex",
      enabled: true,
      active: true,
      status: "ready",
      priority: 25,
      lastUsedAt: 10,
      inFlight: 0,
    },
  ],
};

test("uses the active pool default independently of in-flight traffic", () => {
  const accounts = parsePoolAccountList(payload);
  assert.equal(currentPoolAccountId(accounts, "claude"), "current");
  assert.deepEqual(preferredPoolAccountIds(accounts), {
    claudeCode: "current",
    codex: "codex-a",
  });
  assert.deepEqual([...inUseProviderIdsFromPool(accounts)], ["claudeCode"]);
  assert.equal(poolOwnsProvider(accounts, "codex"), true);
  assert.equal(poolOwnsProvider(accounts, "claude"), true);
  assert.equal(poolOwnsProvider([], "codex"), false);
});

test("serializes overlapping account switches", async () => {
  const accounts = parsePoolAccountList({
    accounts: [
      payload.accounts[2],
      {
        ...payload.accounts[2],
        id: "codex-b",
        label: "Codex B",
        enabled: true,
      },
    ],
  });
  let active = 0;
  let maximumActive = 0;
  const run = async (): Promise<string> => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    return JSON.stringify({ config: { accountSelection: "first" } });
  };

  await Promise.all([
    switchPoolAccount("codex", "codex-a", {
      loadAccounts: async () => accounts,
      run,
    }),
    switchPoolAccount("codex", "codex-b", {
      loadAccounts: async () => accounts,
      run,
    }),
  ]);

  assert.equal(maximumActive, 1);
});

test("manual preference reorders once without disabling fallback accounts", async () => {
  const accounts = parsePoolAccountList({
    accounts: [payload.accounts[2], { ...payload.accounts[2], id: "b", active: false, inFlight: 2 }],
  });
  assert.equal(currentPoolAccountId(accounts, "codex"), "codex-a");
  const calls: string[][] = [];
  const dependencies = {
    loadAccounts: async () => accounts,
    run: async (args: string[]) => {
      calls.push(args);
      return JSON.stringify({ config: { accountSelection: "first" } });
    },
  };
  await switchPoolAccount("codex", "b", dependencies);
  assert.deepEqual(calls, [
    ["config", "--json"], ["account", "reorder", "codex", "b", "codex-a"],
  ]);
  accounts[1]!.active = true;
  assert.equal(currentPoolAccountId(accounts, "codex"), null);
  accounts[1]!.enabled = false;
  await assert.rejects(switchPoolAccount("codex", "b", dependencies), /Enable/u);
  assert.equal(calls.length, 2);
});

test("rotation mode is preserved", async () => {
  const accounts = parsePoolAccountList(payload);
  await assert.rejects(switchPoolAccount("codex", "codex-a", {
    loadAccounts: async () => accounts,
    run: async (args) => {
      assert.deepEqual(args, ["config", "--json"]);
      return JSON.stringify({ config: { accountSelection: "stay" } });
    },
  }), /first mode/u);
});
