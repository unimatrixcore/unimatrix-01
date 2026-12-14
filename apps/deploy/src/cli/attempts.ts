import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  openDeploymentAttemptStore,
  type CancelUnusedCiReservationsInput,
  type DeploymentAttemptStore,
} from "../attempts/store.js";

import { abandonDeploymentAttemptSchema } from "../attempts/abandonment.js";
import { createRuntimeEvidenceReader } from "../attempts/runtime-evidence.js";
import { DEPLOY_DESIRED_STATE } from "../reconcile/desired-state.gen.js";
import type { DeployRuntimeEvidence } from "@unimatrix/shared";
import { createDokployClient, loadDokployApiKey, type DokployClient } from "../dokploy/client.js";
import { loadDeployRuntimeConfig } from "../config.js";
import { findComposeMatches } from "../reconcile/diff.js";
import { RECONCILE_EXPECTED_OWNER, RECONCILE_EXPECTED_REPOSITORY } from "../reconcile/apply.js";

const USAGE = "Usage: attempts <cancel-unused|abandon> --manifest <path>";
const MAX_MANIFEST_BYTES = 1_048_576;

export function readDeploymentAttemptManifest(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw new Error("Invalid manifest file.");
    const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > MAX_MANIFEST_BYTES) throw new Error("Invalid manifest file.");
    return JSON.parse(buffer.subarray(0, length).toString("utf8")) as unknown;
  } finally {
    closeSync(fd);
  }
}

export interface DeploymentAttemptsCliDeps {
  store: DeploymentAttemptStore;
  readManifest(path: string): unknown;
  now(): number;
  write(line: string): void;
}

export function runDeploymentAttemptsCli(
  argv: readonly string[],
  deps: DeploymentAttemptsCliDeps,
): number {
  if (
    argv.length !== 3 ||
    argv[0] !== "cancel-unused" ||
    argv[1] !== "--manifest" ||
    !argv[2]?.trim()
  ) {
    deps.write(USAGE);
    return 2;
  }
  try {
    const input = deps.readManifest(argv[2]) as CancelUnusedCiReservationsInput;
    const records = deps.store.cancelUnusedCi(input, deps.now());
    deps.write(
      JSON.stringify({ cancelled: records.length, apps: records.map((record) => record.app) }),
    );
    return 0;
  } catch {
    deps.write("Unused CI reservation cancellation refused.");
    return 1;
  }
}

export interface AbandonmentComposeMapping {
  composeProject: string;
  composeService: string;
}

export async function readAbandonmentComposeMapping(
  client: Pick<DokployClient, "getProjects" | "getCompose">,
  app: string,
): Promise<AbandonmentComposeMapping> {
  const matches = findComposeMatches(app, await client.getProjects());
  const [match] = matches;
  if (matches.length !== 1 || match === undefined) throw new Error("Ambiguous Compose mapping.");
  const compose = await client.getCompose(match.composeId);
  if (
    compose.composeId !== match.composeId ||
    compose.name !== app ||
    compose.owner !== RECONCILE_EXPECTED_OWNER ||
    compose.repository !== RECONCILE_EXPECTED_REPOSITORY ||
    compose.sourceType !== "github" ||
    compose.branch !== "main" ||
    compose.composePath.replace(/^\.\//u, "") !== `infra/docker/${app}-compose.yaml` ||
    !compose.appName ||
    !compose.githubId
  )
    throw new Error("Unverified Compose mapping.");
  return { composeProject: compose.appName, composeService: app };
}

export interface DeploymentAbandonmentCliDeps extends DeploymentAttemptsCliDeps {
  readEvidence(): Promise<DeployRuntimeEvidence[]>;
  declaredImages: ReadonlyMap<string, string>;
  readComposeMapping(app: string): Promise<AbandonmentComposeMapping>;
}

export async function runDeploymentAbandonmentCli(
  argv: readonly string[],
  deps: DeploymentAbandonmentCliDeps,
): Promise<number> {
  if (argv.length !== 3 || argv[0] !== "abandon" || argv[1] !== "--manifest" || !argv[2]?.trim()) {
    deps.write(USAGE);
    return 2;
  }
  try {
    const input = abandonDeploymentAttemptSchema.parse(deps.readManifest(argv[2]));
    if (deps.declaredImages.get(input.app) !== input.expectedRuntime.image.repository)
      throw new Error("Undeclared app or image.");
    const existing = deps.store.findAbandonment(input);
    if (existing !== undefined) {
      deps.write(JSON.stringify({ abandoned: 1, app: existing.app }));
      return 0;
    }
    const mapping = await deps.readComposeMapping(input.app);
    if (
      mapping.composeProject !== input.expectedRuntime.composeProject ||
      mapping.composeService !== input.expectedRuntime.composeService
    )
      throw new Error("Runtime does not match selected Compose mapping.");
    const record = deps.store.abandon(input, await deps.readEvidence(), () => deps.now());
    deps.write(JSON.stringify({ abandoned: 1, app: record.app }));
    return 0;
  } catch {
    deps.write("Deployment attempt abandonment refused.");
    return 1;
  }
}

async function main(): Promise<void> {
  let store: DeploymentAttemptStore | undefined;
  try {
    const path = process.env.DEPLOY_DATABASE_PATH ?? "local/deploy.sqlite";
    if (!path.trim()) throw new Error("Invalid database path.");
    store = openDeploymentAttemptStore(path);
    const deps: DeploymentAttemptsCliDeps = {
      store,
      readManifest: readDeploymentAttemptManifest,
      now: Date.now,
      write: (line) => process.stdout.write(`${line}\n`),
    };
    process.exitCode =
      process.argv[2] === "abandon"
        ? await runDeploymentAbandonmentCli(process.argv.slice(2), {
            ...deps,
            readEvidence: createRuntimeEvidenceReader(join(dirname(path), "runtime-images.json")),
            readComposeMapping: (app) => {
              const config = loadDeployRuntimeConfig();
              const client = createDokployClient({
                baseUrl: config.dokployBaseUrl,
                apiKey: loadDokployApiKey(),
              });
              return readAbandonmentComposeMapping(client, app);
            },
            declaredImages: new Map(
              DEPLOY_DESIRED_STATE.map((entry) => [entry.appDir, entry.image]),
            ),
          })
        : runDeploymentAttemptsCli(process.argv.slice(2), deps);
  } catch {
    process.stderr.write("Deployment attempts command failed.\n");
    process.exitCode = 2;
  } finally {
    store?.close();
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
