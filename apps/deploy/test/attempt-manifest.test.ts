import assert from "node:assert/strict";
import fs, { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readDeploymentAttemptManifest } from "../src/cli/attempts.js";

void test("manifest loading validates and reads the same opened file after path replacement", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "attempt-manifest-"));
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify({ original: true }));
  const originalStat = fs.fstatSync;
  const stat = t.mock.method(fs, "fstatSync", (fd: number) => {
    const result = originalStat(fd);
    renameSync(path, join(dir, "original.json"));
    writeFileSync(path, JSON.stringify({ replacement: true }));
    return result;
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(readDeploymentAttemptManifest(path), { original: true });
  } finally {
    stat.mock.restore();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("manifest loading caps actual bytes even if the file grows after its size check", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "attempt-manifest-"));
  const path = join(dir, "manifest.json");
  writeFileSync(path, "{}");
  const originalStat = fs.fstatSync;
  const stat = t.mock.method(fs, "fstatSync", (fd: number) => {
    const result = originalStat(fd);
    writeFileSync(path, " ".repeat(1_048_577));
    return result;
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => readDeploymentAttemptManifest(path), /Invalid manifest file/u);
  } finally {
    stat.mock.restore();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("manifest loading refuses symlinks, directories, oversized files and invalid JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "attempt-manifest-"));
  const path = join(dir, "manifest.json");
  try {
    writeFileSync(path, "{}");
    const link = join(dir, "manifest-link.json");
    symlinkSync(path, link);
    assert.throws(() => readDeploymentAttemptManifest(link));
    assert.throws(() => readDeploymentAttemptManifest(dir));
    writeFileSync(path, " ".repeat(1_048_577));
    assert.throws(() => readDeploymentAttemptManifest(path), /Invalid manifest file/u);
    writeFileSync(path, "{");
    assert.throws(() => readDeploymentAttemptManifest(path), SyntaxError);
    writeFileSync(path, JSON.stringify({ retry: true }));
    assert.deepEqual(readDeploymentAttemptManifest(path), { retry: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
