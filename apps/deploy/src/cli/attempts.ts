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

export interface DeploymentAbandonmentCliDeps extends DeploymentAttemptsCliDeps {
  readEvidence(): Promise<DeployRuntimeEvidence[]>;
  declaredImages: ReadonlyMap<string, string>;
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
    const record = deps.store.abandon(input, await deps.readEvidence(), deps.now());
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
