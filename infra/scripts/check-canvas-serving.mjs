#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rootCertificates } from "node:tls";
import { setTimeout } from "node:timers/promises";

const image = process.argv[2] ?? "unimatrix-canvas:ci";
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 30_000 }).trim();
const env = {
  CANVAS_USER_ID: "123",
  CANVAS_OWNER_USER_ID: "user_synthetic_owner",
  CANVAS_RESOURCE_URL: "https://canvas.example/mcp",
  CANVAS_ALLOWED_HOSTS: "canvas.example,127.0.0.1",
  CANVAS_ALLOWED_ORIGINS: "client.example",
  SECRETS_BASE_URL: "https://secrets:3001/",
  SECRETS_CANVAS_READ_TOKEN: "synthetic-store-reader",
  SECRETS_TLS_CERT_BASE64: Buffer.from(rootCertificates[0]).toString("base64"),
  CLERK_SECRET_KEY: "sk_test_synthetic",
  CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("clerk.example$").toString("base64")}`,
  CLERK_JWT_KEY: "synthetic-public-key",
  CLERK_ISSUER: "https://identity.example",
};
let container;
try {
  // No network access: boot and anonymous denials must not depend on either upstream.
  container = docker(
    "run",
    "--detach",
    "--network",
    "none",
    ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    image,
  );
  const healthCommand = JSON.parse(
    docker("inspect", "--format", "{{json .Config.Healthcheck.Test}}", container),
  );
  assert.equal(healthCommand[0], "CMD-SHELL");
  let started = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      docker("exec", container, "sh", "-c", healthCommand[1]);
      started = true;
      break;
    } catch {
      await setTimeout(500);
    }
  }
  assert.ok(started, "Canvas image healthcheck did not succeed");
  assert.notEqual(docker("exec", container, "id", "-u"), "0");
  docker(
    "exec",
    container,
    "node",
    "--input-type=module",
    "-e",
    `
    import assert from 'node:assert/strict';
    const base = 'http://127.0.0.1:' + process.env.PORT;
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
    const metadata = await fetch(base + '/.well-known/oauth-protected-resource/mcp');
    assert.equal(metadata.status, 200);
    assert.equal((await metadata.json()).resource, process.env.CANVAS_RESOURCE_URL);
    for (const path of ['/api/v1/status', '/api/v1/connection', '/api/v1/courses', '/api/v1/openapi.json', '/mcp']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 401, path);
      if (path === '/mcp') assert.match(response.headers.get('www-authenticate'), /resource_metadata=/);
    }
  `,
  );
  console.log(
    "Canvas image: non-root startup, healthcheck, discovery and anonymous HTTP/MCP denials passed (network disabled).",
  );
} finally {
  if (container) docker("rm", "--force", container);
}
