import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

import type { DashboardConfig, MachineSnapshot } from "../contract.ts";
import { defaultDashboardConfig } from "../dashboard-config.ts";
import { HostMonitorStore, hostMonitorMigrations, MAX_RENDER_POINTS } from "../store.ts";

function snapshot(sampledAtMs: number, cpuPercent: number): MachineSnapshot {
  const capacity = { totalBytes: 100, usedBytes: 50, availableBytes: 50, usagePercent: 50 };
  return {
    sampledAtMs,
    durationMs: 300,
    system: {
      hostname: "fixture",
      osName: "Fixture Linux",
      platform: "linux",
      arch: "x64",
      kernelRelease: "6.0",
      kernelVersion: "fixture",
      uptimeSeconds: 100,
      bootedAtMs: Math.max(0, sampledAtMs - 100_000),
    },
    network: { receiveBytesPerSecond: 1000, sendBytesPerSecond: 500 },
    cpu: { model: "Fixture CPU", logicalCores: 8, usagePercent: cpuPercent, loadAverage: [1, 2, 3] },
    memory: capacity,
    swap: null,
    disk: { path: "/", ...capacity },
    issues: [],
  };
}

test("append-only migrations upgrade the prior single-machine schema", () => {
  const db = new Database(":memory:");
  try {
    for (const migration of hostMonitorMigrations.slice(0, 9)) db.exec(migration);
    for (const migration of hostMonitorMigrations.slice(9)) db.exec(migration);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>;
    assert.ok(tables.some((table) => table.name === "machine_samples"));
    assert.ok(tables.some((table) => table.name === "fleet_samples"));
    assert.ok(tables.some((table) => table.name === "host_dashboard_configs"));
  } finally {
    db.close();
  }
});

test("dashboard configuration persists independently per host and corrupt rows fall back", () => {
  const db = new Database(":memory:");
  try {
    for (const migration of hostMonitorMigrations) db.exec(migration);
    const store = new HostMonitorStore(db);
    const alpha: DashboardConfig = defaultDashboardConfig();
    alpha.panels.reverse();
    alpha.panels[0]!.visible = false;
    const bravo: DashboardConfig = defaultDashboardConfig();
    bravo.panels[0]!.visible = false;
    assert.deepEqual(store.dashboardConfig("host-alpha"), defaultDashboardConfig());
    store.saveDashboardConfig("host-alpha", alpha, 1);
    store.saveDashboardConfig("host-bravo", bravo, 2);
    assert.deepEqual(new HostMonitorStore(db).dashboardConfig("host-alpha"), alpha);
    assert.deepEqual(store.dashboardConfig("host-bravo"), bravo);

    db.prepare("UPDATE host_dashboard_configs SET config_json = ? WHERE host_id = ?").run(
      JSON.stringify({ version: 1, panels: [{ metric: "network", visualization: "timeseries" }] }),
      "host-bravo",
    );
    const migrated = store.dashboardConfig("host-bravo");
    assert.equal(migrated.version, 2);
    assert.equal(migrated.panels[0]?.metric, "network");
    assert.equal(migrated.panels[0]?.visible, true);

    db.prepare("UPDATE host_dashboard_configs SET config_json = ? WHERE host_id = ?").run("not json", "host-alpha");
    assert.deepEqual(store.dashboardConfig("host-alpha"), defaultDashboardConfig());
  } finally {
    db.close();
  }
});

test("history is isolated per host and never exceeds 720 relative buckets", () => {
  const db = new Database(":memory:");
  try {
    for (const migration of hostMonitorMigrations) db.exec(migration);
    const store = new HostMonitorStore(db);
    const since = 1_001;
    const until = since + 30 * 24 * 60 * 60_000;
    for (let index = 0; index <= 900; index += 1) {
      const at = Math.round(since + (until - since) * index / 900);
      store.insert("host-alpha", snapshot(0, index % 100), at);
    }
    store.insert("host-bravo", snapshot(0, 99), until);

    const alpha = store.history("host-alpha", since, until);
    const bravo = store.history("host-bravo", since, until);
    assert.ok(alpha.length > 0);
    assert.ok(alpha.length <= MAX_RENDER_POINTS);
    assert.ok(alpha.every((point) => point.collectedAtMs >= since));
    assert.deepEqual(bravo.map((point) => point.cpuPercent), [99]);
    assert.equal(bravo[0]?.collectedAtMs, until);
  } finally {
    db.close();
  }
});

test("pruning seeks expired samples by time instead of scanning every host's history", () => {
  const db = new Database(":memory:");
  try {
    for (const migration of hostMonitorMigrations) db.exec(migration);
    const store = new HostMonitorStore(db);
    for (const hostId of ["host-alpha", "host-bravo"]) {
      for (let collectedAtMs = 1_000; collectedAtMs <= 10_000; collectedAtMs += 1_000) {
        store.insert(hostId, snapshot(collectedAtMs, 10), collectedAtMs);
      }
    }
    const plan = db.prepare("EXPLAIN QUERY PLAN DELETE FROM fleet_samples WHERE collected_at < ?").all(5_000) as Array<{ detail: string }>;
    assert.deepEqual(
      plan.map((step) => step.detail),
      ["SEARCH fleet_samples USING INDEX fleet_samples_collected_at (collected_at<?)"],
    );
    store.prune(5_000);
    const kept = db.prepare("SELECT host_id AS hostId, min(collected_at) AS oldest, count(*) AS samples FROM fleet_samples GROUP BY host_id ORDER BY host_id").all();
    assert.deepEqual(kept, [
      { hostId: "host-alpha", oldest: 5_000, samples: 6 },
      { hostId: "host-bravo", oldest: 5_000, samples: 6 },
    ]);
  } finally {
    db.close();
  }
});
