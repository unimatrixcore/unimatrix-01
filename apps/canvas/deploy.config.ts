import { internalServiceUrl, nodeApiApp } from "@unimatrix/deploy-config";
import {
  CLERK_JWT_KEY_SECRET,
  CLERK_PUBLISHABLE_KEY_SECRET,
  CLERK_SECRET_KEY_SECRET,
} from "@unimatrix/shared/secrets-registry";

export default nodeApiApp({
  appDir: "canvas",
  packageName: "@unimatrix/canvas-app",
  dockerfileEnv: [
    { name: "NODE_ENV", value: "production" },
    { name: "HOST", value: "0.0.0.0" },
    { name: "PORT", value: "3001" },
  ],
  composeEnv: [
    { name: "NODE_ENV", value: { kind: "literal", value: "production" } },
    { name: "HOST", value: { kind: "literal", value: "0.0.0.0" } },
    { name: "PORT", value: { kind: "literal", value: "3001" } },
    { name: "CANVAS_OWNER_USER_ID", value: { kind: "variable", name: "CANVAS_OWNER_USER_ID" } },
    { name: "CANVAS_USER_ID", value: { kind: "variable", name: "CANVAS_USER_ID" } },
    { name: "CANVAS_TIME_ZONE", value: { kind: "literal", value: "America/Phoenix" } },
    { name: "CANVAS_RESOURCE_URL", value: { kind: "variable", name: "CANVAS_RESOURCE_URL" } },
    { name: "CANVAS_ALLOWED_HOSTS", value: { kind: "variable", name: "CANVAS_ALLOWED_HOSTS" } },
    { name: "CANVAS_ALLOWED_ORIGINS", value: { kind: "variable", name: "CANVAS_ALLOWED_ORIGINS" } },
    {
      name: "SECRETS_BASE_URL",
      value: { kind: "generated", name: "SECRETS_BASE_URL", value: internalServiceUrl("secrets") },
    },
    {
      name: "SECRETS_CANVAS_READ_TOKEN",
      value: { kind: "variable", name: "SECRETS_CANVAS_READ_TOKEN", bootstrap: true },
    },
    {
      name: "SECRETS_TLS_CERT_BASE64",
      value: { kind: "variable", name: "SECRETS_TLS_CERT_BASE64" },
    },
    { name: "CLERK_ISSUER", value: { kind: "variable", name: "CLERK_ISSUER" } },
    {
      name: "CLERK_SECRET_KEY",
      value: { kind: "secrets-store", name: "CLERK_SECRET_KEY", secret: CLERK_SECRET_KEY_SECRET },
    },
    {
      name: "CLERK_PUBLISHABLE_KEY",
      value: {
        kind: "secrets-store",
        name: "CLERK_PUBLISHABLE_KEY",
        secret: CLERK_PUBLISHABLE_KEY_SECRET,
      },
    },
    {
      name: "CLERK_JWT_KEY",
      value: { kind: "secrets-store", name: "CLERK_JWT_KEY", secret: CLERK_JWT_KEY_SECRET },
    },
  ],
  volumes: [],
  networks: [
    { name: "unimatrix-secrets", external: true },
    { name: "dokploy-network", external: true },
  ],
});
