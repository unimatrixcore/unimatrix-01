import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  hasUnresolvedDeploymentWork,
  deployAttemptResponseSchema,
  type DeployAttemptIntent,
  type DeployRuntimeEvidence,
} from "@unimatrix/shared";

import {
  deploymentRecordSha256,
  deploymentAbandonmentAuditSchema,
} from "../src/attempts/abandonment.js";
import { ATTEMPT_DEADLINE_MS, ATTEMPT_RETENTION_MS } from "../src/attempts/model.js";
import { openDeploymentAttemptStore } from "../src/attempts/store.js";
import { runDeploymentAbandonmentCli, readAbandonmentComposeMapping } from "../src/cli/attempts.js";
import { selectDeploymentBaseline } from "../src/modules/deployment/baselines.js";

const start = 1_000_000;
const now = start + ATTEMPT_DEADLINE_MS + 1000;
const intent: DeployAttemptIntent = {
  repository: "unimatrixcore/unimatrix-01",
  runId: "123",
  runAttempt: 1,
  app: "api",
  trigger: "ci",
  image: {
    repository: "ghcr.io/unimatrixcore/unimatrix-api",
    tag: "main",
    commit: "b".repeat(40),
    platform: "linux/amd64",
    digestKind: "manifest",
    digest: `sha256:${"c".repeat(64)}`,
  },
};
const before = { containerId: "a".repeat(64), observedAt: start };
const evidence: DeployRuntimeEvidence = {
  app: "api",
  containerId: "d".repeat(64),
  observedAt: now,
  image: {
    repository: intent.image.repository,
    platform: "linux/amd64",
    digestKind: "manifest",
    digest: `sha256:${"e".repeat(64)}`,
  },
  metadata: {
    name: "api",
    composeProject: "project-api",
    composeService: "api",
    startedAt: now - 100,
    health: "healthy",
    imageTag: "f".repeat(40),
    commit: "f".repeat(40),
    commitSubject: "fix: recover service",
  },
};
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "abandon-attempt-"));
  const path = join(dir, "deploy.sqlite");
  const store = openDeploymentAttemptStore(path);
  const record = store.intent(intent, "reporter", before, start);
  store.claimExecution("api", record.id, "reporter", start + 1, before);
  store.report(
    { attemptId: record.id, stage: "tag-write", result: "acknowledged" },
    "reporter",
    start + 2,
  );
  store.report({ attemptId: record.id, stage: "queue", result: "started" }, "reporter", start + 3);
  store.report(
    { attemptId: record.id, stage: "queue", result: "acknowledged" },
    "reporter",
    start + 4,
  );
  store.get("api", record.id, now);
  const sql = new Database(path);
  const raw = () =>
    (
      sql.prepare("SELECT record FROM deployment_attempts WHERE id = ?").get(record.id) as {
        record: string;
      }
    ).record;
  const manifest = () => ({
    version: 1 as const,
    app: "api",
    attemptId: record.id,
    repository: "unimatrixcore/unimatrix-01" as const,
    runId: "123",
    runAttempt: 1,
    reporterId: "reporter",
    recordSha256: deploymentRecordSha256(raw()),
    operator: "test-operator",
    reason: "Superseded after confirming no active deployment.",
    expectedRuntime: {
      containerId: evidence.containerId,
      composeProject: "project-api",
      composeService: "api",
      image: evidence.image,
      commit: evidence.metadata!.commit!,
    },
    attestation: {
      checkedAt: now,
      originatingWorkflowFinished: true as const,
      noRequestsInFlight: true as const,
      noQueuedOrRunningDeployments: true as const,
    },
  });
  return {
    dir,
    path,
    store,
    sql,
    record,
    raw,
    manifest,
    close() {
      store.close();
      sql.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

void test("abandonment preserves exact history, unlocks a fresh batch and baseline, and cannot replay old operations", () => {
  const f = fixture();
  const second = openDeploymentAttemptStore(f.path);
  try {
    const raw = f.raw();
    const input = f.manifest();
    assert.equal(f.store.hasUnresolvedWork("api", now), true);
    const abandoned = second.abandon(input, [evidence], () => now);
    assert.deepEqual(abandoned.operatorAbandonment, {
      at: now,
      operator: input.operator,
      reason: input.reason,
    });
    assert.equal(f.raw(), raw);
    assert.equal(abandoned.outcome, "timed-out");
    assert.equal(abandoned.queue, "acknowledged");
    assert.equal(abandoned.tagWrite, "acknowledged");
    assert.equal(abandoned.after, null);
    assert.equal(abandoned.correlation, "pending");
    assert.equal(hasUnresolvedDeploymentWork(abandoned), false);
    assert.equal(f.store.hasUnresolvedWork("api", now), false);
    assert.notEqual(
      selectDeploymentBaseline(
        "api",
        evidence.image.repository,
        [evidence],
        f.store.hasUnresolvedWork("api", now),
        now,
      ),
      null,
    );
    assert.deepEqual(f.store.get("api", f.record.id, now), abandoned);
    assert.deepEqual(
      second.abandon(input, [], () => now + 900_000),
      abandoned,
    );
    assert.throws(() => second.abandon({ ...input, reason: "different" }, [evidence], () => now));
    assert.throws(() => f.store.intent(intent, "reporter", before, now));
    assert.throws(() => f.store.claimExecution("api", f.record.id, "reporter", now, before));
    assert.throws(() =>
      f.store.report(
        { attemptId: f.record.id, stage: "queue", result: "acknowledged" },
        "reporter",
        now,
      ),
    );
    assert.throws(() =>
      f.store.resolveAlreadyCurrent("api", f.record.id, "reporter", now, evidence),
    );
    f.store.observe(
      [
        {
          ...evidence,
          image: { ...evidence.image, digest: intent.image.digest },
          metadata: { ...evidence.metadata!, commit: intent.image.commit },
        },
      ],
      now,
    );
    f.store.recoverInterruptedQueues(now);
    assert.equal(f.raw(), raw);
    const batch = f.store.intentBatch(
      [{ ...intent, runAttempt: 2 }],
      "reporter",
      new Map([["api", { containerId: evidence.containerId, observedAt: now }]]),
      now,
    );
    assert.equal(batch.length, 1);
    const audit = deploymentAbandonmentAuditSchema.parse(
      JSON.parse(
        (
          f.sql
            .prepare("SELECT audit FROM deployment_attempt_abandonments WHERE attempt_id = ?")
            .get(f.record.id) as { audit: string }
        ).audit,
      ),
    );
    assert.equal(audit.originalRecord, raw);
    assert.deepEqual(audit.input, input);
    assert.deepEqual(audit.evidence, evidence);
    assert.equal(
      (
        f.sql.prepare("SELECT count(*) AS n FROM deployment_attempt_abandonments").get() as {
          n: number;
        }
      ).n,
      1,
    );
  } finally {
    second.close();
    f.close();
  }
});

void test("abandonment and request identity survive reopen and retention without rewriting original JSON", () => {
  const f = fixture();
  try {
    const raw = f.raw();
    f.store.abandon(f.manifest(), [evidence], () => now);
    const reopened = openDeploymentAttemptStore(f.path);
    try {
      assert.ok(
        reopened
          .list("api", 100, now + ATTEMPT_RETENTION_MS * 2)
          .some((r) => r.id === f.record.id && r.operatorAbandonment),
      );
      assert.equal(f.raw(), raw);
      assert.throws(() =>
        reopened.intent(intent, "reporter", null, now + ATTEMPT_RETENTION_MS * 2),
      );
    } finally {
      reopened.close();
    }
  } finally {
    f.close();
  }
});

void test("abandonment refuses mismatched manifests and leaves all history and reservations intact", () => {
  const f = fixture();
  try {
    const input = f.manifest();
    const raw = f.raw();
    for (const invalid of [
      { ...input, recordSha256: "0".repeat(64) },
      { ...input, app: "web" },
      { ...input, reporterId: "other" },
      { ...input, runId: "124" },
      { ...input, runAttempt: 2 },
      { ...input, operator: " " },
      { ...input, reason: " " },
      { ...input, version: 2 },
      { ...input, repository: "other/repo" },
      { ...input, attestation: { ...input.attestation, checkedAt: now + 1 } },
      { ...input, attestation: { ...input.attestation, checkedAt: now - 300001 } },
      { ...input, attestation: { ...input.attestation, noRequestsInFlight: false } },
      { ...input, expectedRuntime: { ...input.expectedRuntime, commit: "0".repeat(40) } },
      { ...input, expectedRuntime: { ...input.expectedRuntime, containerId: "0".repeat(64) } },
    ])
      assert.throws(() => f.store.abandon(invalid as typeof input, [evidence], () => now));
    assert.equal(f.raw(), raw);
    assert.equal(f.store.hasUnresolvedWork("api", now), true);
    assert.equal(
      (
        f.sql.prepare("SELECT count(*) AS n FROM deployment_attempt_abandonments").get() as {
          n: number;
        }
      ).n,
      0,
    );
  } finally {
    f.close();
  }
});

void test("abandonment requires one fresh healthy verified post-deadline replacement with a different target", () => {
  const f = fixture();
  try {
    for (const observations of [
      [],
      [evidence, evidence],
      [{ ...evidence, app: "web" }],
      [{ ...evidence, observedAt: now + 1 }],
      [{ ...evidence, observedAt: now - 30000 }],
      [{ ...evidence, containerId: before.containerId }],
      [
        {
          ...evidence,
          metadata: { ...evidence.metadata!, composeProject: null, composeService: null },
        },
      ],
      [
        {
          ...evidence,
          metadata: { ...evidence.metadata!, composeProject: undefined, composeService: undefined },
        },
      ],
      [{ ...evidence, metadata: { ...evidence.metadata!, composeProject: "other-project" } }],
      [{ ...evidence, metadata: { ...evidence.metadata!, composeService: "other-service" } }],
      [{ ...evidence, metadata: { ...evidence.metadata!, health: "unhealthy" as const } }],
      [{ ...evidence, metadata: { ...evidence.metadata!, startedAt: null } }],
      [{ ...evidence, metadata: { ...evidence.metadata!, startedAt: start } }],
      [{ ...evidence, metadata: { ...evidence.metadata!, startedAt: now + 1 } }],
      [{ ...evidence, metadata: { ...evidence.metadata!, commit: intent.image.commit } }],
      [{ ...evidence, image: { ...evidence.image, digest: intent.image.digest } }],
      [{ ...evidence, image: { ...evidence.image, repository: "ghcr.io/other/api" } }],
      [{ ...evidence, image: { ...evidence.image, platform: "linux/arm64" as const } }],
    ])
      assert.throws(() => f.store.abandon(f.manifest(), observations, () => now));
  } finally {
    f.close();
  }
});

for (const patch of [
  { tagWrite: "started" },
  { tagWrite: "unknown" },
  { tagWrite: null },
  { queue: "started" },
  { queue: "unknown" },
  { queue: null },
  { queueClaimedAt: null },
  { trigger: "manual" },
  { outcome: "queued" },
  { deadlineAt: now + 1 },
  { baseline: null },
  { image: null },
  { correlation: "ambiguous" },
  { landedAt: now },
  { lateLandedAt: now },
  { recreatedAt: now },
  { after: { containerId: evidence.containerId, observedAt: now, image: evidence.image } },
])
  void test(`abandonment refuses unsafe original state ${JSON.stringify(patch)}`, () => {
    const f = fixture();
    try {
      const record = deployAttemptResponseSchema.parse(JSON.parse(f.raw()));
      f.sql
        .prepare("UPDATE deployment_attempts SET record=? WHERE id=?")
        .run(JSON.stringify({ ...record, ...patch }), f.record.id);
      const raw = f.raw();
      assert.throws(() => f.store.abandon(f.manifest(), [evidence], () => now));
      assert.equal(f.raw(), raw);
    } finally {
      f.close();
    }
  });

void test("corrupt audit fails closed instead of making a reservation disappear", () => {
  const f = fixture();
  try {
    f.store.abandon(f.manifest(), [evidence], () => now);
    f.sql.prepare("UPDATE deployment_attempt_abandonments SET audit=?").run("{}");
    assert.throws(() => f.store.hasUnresolvedWork("api", now));
    assert.throws(() => f.store.list(undefined, 100, now));
  } finally {
    f.close();
  }
});

void test("CLI validates declaration and manifest, hides failed input, and performs explicit abandonment", async () => {
  const f = fixture();
  const lines: string[] = [];
  const deps = {
    store: f.store,
    readManifest: () => f.manifest(),
    readEvidence: () => Promise.resolve([evidence]),
    declaredImages: new Map([["api", intent.image.repository]]),
    readComposeMapping: () =>
      Promise.resolve({ composeProject: "project-api", composeService: "api" }),
    now: () => now,
    write: (s: string) => lines.push(s),
  };
  try {
    assert.equal(await runDeploymentAbandonmentCli([], deps), 2);
    assert.equal(await runDeploymentAbandonmentCli(["abandon", "--other", "file"], deps), 2);
    assert.equal(
      await runDeploymentAbandonmentCli(["abandon", "--manifest", "file"], {
        ...deps,
        declaredImages: new Map(),
      }),
      1,
    );
    assert.equal(
      await runDeploymentAbandonmentCli(["abandon", "--manifest", "file"], {
        ...deps,
        readManifest() {
          throw Error("private-input");
        },
      }),
      1,
    );
    assert.equal(lines.at(-1), "Deployment attempt abandonment refused.");
    for (const mapping of [
      { composeProject: "other-project", composeService: "api" },
      { composeProject: "project-api", composeService: "other-service" },
    ])
      assert.equal(
        await runDeploymentAbandonmentCli(["abandon", "--manifest", "file"], {
          ...deps,
          readComposeMapping: () => Promise.resolve(mapping),
        }),
        1,
      );
    assert.equal(await runDeploymentAbandonmentCli(["abandon", "--manifest", "file"], deps), 0);
    assert.deepEqual(JSON.parse(lines.at(-1)!), { abandoned: 1, app: "api" });
    assert.equal(
      await runDeploymentAbandonmentCli(["abandon", "--manifest", "file"], {
        ...deps,
        readComposeMapping: () => Promise.reject(Error("Dokploy unavailable")),
        readEvidence: () => Promise.reject(Error("Evidence unavailable")),
      }),
      0,
    );
  } finally {
    f.close();
  }
});

void test("real abandonment CLI verifies selected Compose through read-only Dokploy requests", async () => {
  const f = fixture();
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.method + " " + req.url);
    assert.equal(req.method, "GET");
    assert.equal(req.headers["x-api-key"], "read-key");
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/project.all")
      res.end(
        JSON.stringify([
          {
            projectId: "p",
            name: "p",
            environments: [
              {
                environmentId: "e",
                name: "production",
                compose: [{ composeId: "compose-api", composeStatus: "done", name: "api" }],
              },
            ],
          },
        ]),
      );
    else if (req.url === "/api/compose.one?composeId=compose-api")
      res.end(
        JSON.stringify({
          composeId: "compose-api",
          appName: "project-api",
          githubId: "provider",
          name: "api",
          environmentId: "e",
          composePath: "infra/docker/api-compose.yaml",
          sourceType: "github",
          branch: "main",
          autoDeploy: false,
          owner: "unimatrixcore",
          repository: "unimatrix-01",
          env: "",
        }),
      );
    else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw Error("Server did not listen");
  try {
    const time = Date.now();
    const record = deployAttemptResponseSchema.parse(JSON.parse(f.raw()));
    const raw = JSON.stringify({ ...record, deadlineAt: time - 1000, completedAt: time - 1000 });
    f.sql.prepare("UPDATE deployment_attempts SET record=? WHERE id=?").run(raw, f.record.id);
    const observed = {
      ...evidence,
      observedAt: time,
      metadata: { ...evidence.metadata!, startedAt: time - 500 },
    };
    const manifest = {
      ...f.manifest(),
      attestation: { ...f.manifest().attestation, checkedAt: time },
    };
    const manifestPath = join(f.dir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(
      join(f.dir, "runtime-images.json"),
      JSON.stringify({ observedAt: time, evidence: [observed] }),
    );
    const cli = fileURLToPath(new URL("../src/cli/attempts.ts", import.meta.url));
    const done = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", cli, "abandon", "--manifest", manifestPath],
          {
            env: {
              PATH: process.env.PATH,
              DEPLOY_DATABASE_PATH: f.path,
              DOKPLOY_BASE_URL: `http://127.0.0.1:${address.port}`,
              DOKPLOY_API_KEY: "read-key",
            },
          },
        );
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (chunk) => (stdout += String(chunk)));
        child.stderr.on("data", (chunk) => (stderr += String(chunk)));
        child.once("error", reject);
        child.once("close", (status) => {
          resolve({ status, stdout, stderr });
        });
      },
    );
    assert.equal(done.status, 0, done.stderr + done.stdout);
    assert.deepEqual(calls, ["GET /api/project.all", "GET /api/compose.one?composeId=compose-api"]);
    assert.deepEqual(JSON.parse(done.stdout), { abandoned: 1, app: "api" });
    assert.equal(f.raw(), raw);
    assert.ok(readFileSync(manifestPath, "utf8").length);
  } finally {
    f.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      }),
    );
  }
});

void test("abandonment mapping is uniquely selected from the expected GitHub Compose source", async () => {
  const project = {
    projectId: "p",
    name: "p",
    environments: [
      {
        environmentId: "e",
        name: "production",
        compose: [{ composeId: "compose-api", composeStatus: "done", name: "api" }],
      },
    ],
  };
  const compose = {
    composeId: "compose-api",
    appName: "project-api",
    githubId: "provider",
    name: "api",
    environmentId: "e",
    composePath: "infra/docker/api-compose.yaml",
    sourceType: "github",
    branch: "main",
    autoDeploy: false,
    owner: "unimatrixcore",
    repository: "unimatrix-01",
    env: [],
  };
  const client = {
    getProjects: () => Promise.resolve([project]),
    getCompose: () => Promise.resolve(compose),
  };
  assert.deepEqual(await readAbandonmentComposeMapping(client, "api"), {
    composeProject: "project-api",
    composeService: "api",
  });
  for (const patch of [
    { composeId: "other" },
    { name: "web" },
    { owner: "other" },
    { repository: "other" },
    { sourceType: "raw" },
    { branch: "feature" },
    { composePath: "other.yaml" },
    { appName: undefined },
    { githubId: null },
  ])
    await assert.rejects(
      readAbandonmentComposeMapping(
        { ...client, getCompose: () => Promise.resolve({ ...compose, ...patch }) },
        "api",
      ),
    );
  await assert.rejects(
    readAbandonmentComposeMapping({ ...client, getProjects: () => Promise.resolve([]) }, "api"),
  );
  await assert.rejects(
    readAbandonmentComposeMapping(
      { ...client, getProjects: () => Promise.resolve([project, project]) },
      "api",
    ),
  );
});
