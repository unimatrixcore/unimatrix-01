import { createHash } from "node:crypto";
import { z } from "zod";
import {
  deployAttemptIntentSchema,
  deployRuntimeEvidenceSchema,
  type DeployAttemptRecord,
  type DeployRuntimeEvidence,
} from "@unimatrix/shared";

import { RUNTIME_EVIDENCE_MAX_AGE_MS } from "./runtime-evidence.js";

export const abandonDeploymentAttemptSchema = z.strictObject({
  version: z.literal(1),
  app: deployAttemptIntentSchema.shape.app,
  attemptId: z.uuid(),
  repository: z.literal("unimatrixcore/unimatrix-01"),
  runId: deployAttemptIntentSchema.shape.runId,
  runAttempt: deployAttemptIntentSchema.shape.runAttempt,
  reporterId: z.string().trim().min(1).max(128),
  recordSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  operator: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(512),
  expectedRuntime: z.strictObject({
    containerId: deployRuntimeEvidenceSchema.shape.containerId,
    composeProject: z.string().min(1).max(256),
    composeService: deployAttemptIntentSchema.shape.app,
    image: deployRuntimeEvidenceSchema.shape.image,
    commit: deployAttemptIntentSchema.shape.image.shape.commit,
  }),
  attestation: z.strictObject({
    checkedAt: z.number().int().nonnegative(),
    originatingWorkflowFinished: z.literal(true),
    noRequestsInFlight: z.literal(true),
    noQueuedOrRunningDeployments: z.literal(true),
  }),
});

export type AbandonDeploymentAttemptInput = z.output<typeof abandonDeploymentAttemptSchema>;

export const deploymentAbandonmentAuditSchema = z.strictObject({
  at: z.number().int().nonnegative(),
  input: abandonDeploymentAttemptSchema,
  originalRecord: z.string().min(1),
  evidence: deployRuntimeEvidenceSchema,
});

export function deploymentRecordSha256(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function isAbandonmentEligible(
  record: DeployAttemptRecord,
  input: AbandonDeploymentAttemptInput,
  evidence: DeployRuntimeEvidence,
  now: number,
): boolean {
  return (
    record.operatorAbandonment === undefined &&
    record.id === input.attemptId &&
    record.app === input.app &&
    record.repository === input.repository &&
    record.runId === input.runId &&
    record.runAttempt === input.runAttempt &&
    record.reporterId === input.reporterId &&
    record.trigger === "ci" &&
    record.outcome === "timed-out" &&
    now >= record.deadlineAt &&
    record.tagWrite === "acknowledged" &&
    record.queue === "acknowledged" &&
    record.queueClaimedAt !== null &&
    record.correlation === "pending" &&
    record.baseline !== null &&
    record.image !== null &&
    record.after === null &&
    record.landedAt === null &&
    record.lateLandedAt === null &&
    record.recreatedAt == null &&
    input.attestation.checkedAt <= now &&
    now - input.attestation.checkedAt <= 300_000 &&
    evidence.app === record.app &&
    evidence.observedAt <= now &&
    now - evidence.observedAt < RUNTIME_EVIDENCE_MAX_AGE_MS &&
    evidence.metadata?.health === "healthy" &&
    input.expectedRuntime.composeService === input.app &&
    evidence.metadata.composeProject === input.expectedRuntime.composeProject &&
    evidence.metadata.composeService === input.expectedRuntime.composeService &&
    evidence.metadata.startedAt !== null &&
    evidence.metadata.startedAt > record.deadlineAt &&
    evidence.metadata.startedAt <= evidence.observedAt &&
    evidence.containerId !== record.baseline.containerId &&
    evidence.image.repository === record.image.repository &&
    evidence.image.platform === "linux/amd64" &&
    evidence.image.digestKind === "manifest" &&
    evidence.image.digest !== record.image.digest &&
    evidence.metadata.commit !== record.image.commit &&
    evidence.containerId === input.expectedRuntime.containerId &&
    JSON.stringify(evidence.image) === JSON.stringify(input.expectedRuntime.image) &&
    evidence.metadata.commit === input.expectedRuntime.commit
  );
}
