import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import type { DeployAttemptIntent, DeployRuntimeEvidence } from "@unimatrix/shared";

import { deploymentRecordSha256, isAbandonmentEligible } from "../src/attempts/abandonment.js";
import { ATTEMPT_DEADLINE_MS } from "../src/attempts/model.js";
import { openDeploymentAttemptStore } from "../src/attempts/store.js";

void test("abandonment samples freshness after waiting for a competing SQLite writer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "abandonment-clock-"));
  const path = join(dir, "deploy.sqlite");
  const store = openDeploymentAttemptStore(path);
  const sql = new Database(path);
  const initial = Date.now();
  const start = initial - ATTEMPT_DEADLINE_MS - 60_000;
  const before = { containerId: "a".repeat(64), observedAt: start };
  const intent: DeployAttemptIntent = {
    repository: "unimatrixcore/unimatrix-01",
    app: "api",
    trigger: "ci",
    runId: "123",
    runAttempt: 1,
    image: {
      repository: "ghcr.io/unimatrixcore/unimatrix-api",
      tag: "old-target",
      commit: "b".repeat(40),
      platform: "linux/amd64",
      digestKind: "manifest",
      digest: `sha256:${"c".repeat(64)}`,
    },
  };
  let worker: Worker | undefined;
  try {
    const record = store.intent(intent, "reporter", before, start);
    store.claimExecution("api", record.id, "reporter", start + 1, before);
    store.report(
      { attemptId: record.id, stage: "tag-write", result: "acknowledged" },
      "reporter",
      start + 2,
    );
    store.report(
      { attemptId: record.id, stage: "queue", result: "started" },
      "reporter",
      start + 3,
    );
    store.report(
      { attemptId: record.id, stage: "queue", result: "acknowledged" },
      "reporter",
      start + 4,
    );
    const expired = store.get("api", record.id, initial);
    assert.ok(expired);
    const raw = () =>
      (
        sql.prepare("SELECT record FROM deployment_attempts WHERE id = ?").get(record.id) as {
          record: string;
        }
      ).record;
    const original = raw();
    const signal = new Int32Array(new SharedArrayBuffer(8));
    worker = new Worker(
      `
      const {workerData}=require('node:worker_threads');
      const Database=require(workerData.modulePath);
      const db=new Database(workerData.path);
      const signal=new Int32Array(workerData.signal);
      db.exec('BEGIN IMMEDIATE');
      Atomics.store(signal,0,1);Atomics.notify(signal,0);
      Atomics.wait(signal,1,0,400);
      db.exec('COMMIT');db.close();
    `,
      {
        eval: true,
        workerData: {
          path,
          signal: signal.buffer,
          modulePath: createRequire(import.meta.url).resolve("better-sqlite3"),
        },
      },
    );
    Atomics.wait(signal, 0, 0, 5000);
    assert.equal(Atomics.load(signal, 0), 1, "competing writer acquired its lock");
    const sampledBeforeLock = Date.now();
    const evidence: DeployRuntimeEvidence = {
      app: "api",
      containerId: "d".repeat(64),
      observedAt: sampledBeforeLock - 29_900,
      image: {
        repository: intent.image.repository,
        platform: "linux/amd64",
        digestKind: "manifest",
        digest: `sha256:${"e".repeat(64)}`,
      },
      metadata: {
        name: "project-api-api-1",
        startedAt: sampledBeforeLock - 50_000,
        health: "healthy",
        imageTag: "f".repeat(40),
        commit: "f".repeat(40),
        commitSubject: "Recovery replacement",
        composeProject: "project-api",
        composeService: "api",
      },
    };
    const input = {
      version: 1 as const,
      app: "api",
      attemptId: record.id,
      repository: intent.repository as "unimatrixcore/unimatrix-01",
      runId: intent.runId,
      runAttempt: intent.runAttempt,
      reporterId: "reporter",
      recordSha256: deploymentRecordSha256(original),
      operator: "test-operator",
      reason: "Superseded after investigation",
      expectedRuntime: {
        containerId: evidence.containerId,
        image: evidence.image,
        commit: "f".repeat(40),
        composeProject: "project-api",
        composeService: "api",
      },
      attestation: {
        checkedAt: sampledBeforeLock,
        originatingWorkflowFinished: true as const,
        noRequestsInFlight: true as const,
        noQueuedOrRunningDeployments: true as const,
      },
    };
    assert.equal(isAbandonmentEligible(expired, input, evidence, sampledBeforeLock), true);
    let clockReads = 0;
    assert.throws(() =>
      store.abandon(input, [evidence], () => {
        clockReads++;
        return Date.now();
      }),
    );
    assert.equal(clockReads, 1);
    assert.equal(raw(), original);
    assert.equal(
      (
        sql.prepare("SELECT count(*) AS count FROM deployment_attempt_abandonments").get() as {
          count: number;
        }
      ).count,
      0,
    );
  } finally {
    await worker?.terminate();
    sql.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
