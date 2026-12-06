# Canvas student coursework

The protected status and course operations read the Admin-managed integration credential
and verify the configured Canvas account. HTTP and MCP invoke the same in-process
workflows. Course access requires current, verified student enrollment; a course ID alone
does not grant access.

Use the static contracts in `@unimatrix/shared` with the generic API client's
`request(canvasCoursesContract, { query: {} })` or
`request(canvasCourseContract, { query: { courseId } })`. HTTP uses
`GET /api/v1/courses` and `GET /api/v1/course`; identifiers stay in query parameters.
MCP exposes `canvas_list_courses` and `canvas_get_course` with the same arguments and
structured results. `canvas_status` and `canvas_connection_status` both verify account
access, as do `/api/v1/status` and `/api/v1/connection`.

Assignment, submission and grade contracts live in `packages/shared/src/contracts/canvas-assignments.ts`.
Their HTTP routes and MCP tools accept a verified `courseId`; detail and submission reads also
require `assignmentId`. Assignment dates come from Canvas with personal overrides applied.
The service preserves nullable availability dates, restrictions, rubric associations and
requested-include availability. An omitted include does not establish that no association exists.

Instructions are converted to bounded, untrusted Markdown. Pass the returned document continuation's
`documentId` and `offset` as `instructionDocumentId` and `instructionOffset` to the assignment
detail operation. Changed instructions invalidate the document continuation. Assignment lists
use the same opaque cursor pattern as courses.
List items report `omittedFields` and `warnings` when instructions cannot be converted or an
item must be reduced to fit the result budget. Missing instructions in that case are
`unavailable`; the original include flags still describe what Canvas returned. Source coverage
describes upstream retrieval, so complete coverage does not cancel per-item omissions.
Large association payloads cannot block later assignments. Detail reads retain the full declared
association fields and fail explicitly if they exceed the result budget. Association response
schemas select the fields the service exposes; undeclared Canvas fields are discarded.

Submissions preserve Canvas's attempt, workflow state, timestamps and missing/late/excused flags.
Offline and external-tool work can lack an online submission; the service does not infer missing
work. Scores and grades are returned only with a posting timestamp and no explicit hidden flag.
Explicit ungraded nulls remain null; absent posting information is unknown. Course grades preserve
Canvas's visible current/final scores and grades, including zero, null and omitted fields, and
never include unposted totals. `gradingPeriodId` selects a specific period; omission requests the
whole course. Incomplete grade enrollment pagination fails instead of presenting a complete result.

`GET /api/v1/agenda` and `canvas_get_agenda` share `canvasAgendaContract`. Supply explicit
`start` and `end` dates or offset timestamps, with an exclusive end and a maximum window of
93 × 24 hours after timezone resolution. Date-only boundaries use `timeZone`, falling back to
`CANVAS_TIME_ZONE`; the result reports `effectiveTimeZone` and `timeZoneSource`. Original timestamps and all-day dates remain
separate. Optional `courseIds` selects active student courses. The generic API client serializes
that array as JSON in the HTTP query; MCP accepts the array directly.

The agenda combines planner items, calendar events, calendar assignments and missing submissions.
Assignment references merge by course and assignment ID; evidence retains source dates and planner
completion/dismissal separately from hydrated submission state. Personal notes and independent
events retain their own identities. Missing-submission records remain in the agenda even when
their deadline precedes the window or has no date. A past deadline alone does not establish
missing work, and offline or external-tool submissions may have unknown overdue state.

Follow `continuation` with the same query and limit, retaining earlier chunks. Discovery and
hydration may return an empty partial chunk while gathering evidence before emitting deduplicated
items. `coverage: partial` and `nothingDue: null` prevent an empty chunk, failed source or unfinished
pagination from establishing that nothing is due. Complete coverage concerns these Canvas feeds,
not obligations in arbitrary course text or external applications. Source coverage and warnings
remain relevant even when some items are available. Agenda tests use synthetic upstream responses;
school endpoint permissions and real-account deadlines require the separate live acceptance task.

Reading contracts live in `packages/shared/src/contracts/canvas-reading.ts`; HTTP and MCP
share syllabus, announcements, page discovery/detail, module discovery/items and file
metadata workflows. These operations require `canvas:read` and verify student membership.
Announcement reads require `start`, `end` and `courseIds`; HTTP encodes `courseIds` as a
JSON array. Lists return source coverage and opaque continuation with the same filters.

Page detail requires `selector: "front_page"`, `selector: "id"` with `pageId`, or
`selector: "slug"` with `pageSlug`. A numeric slug remains a slug. Syllabus, page and
announcement text passes through `@unimatrix/document-text` as bounded untrusted Markdown.
Pass a document continuation's `documentId` and `offset` back to the same operation;
announcement continuation also requires its `announcementId`. Keep earlier text chunks.
Conversion limits and inaccessible content produce explicit availability and warnings;
missing text does not establish an empty readable document. An individual metadata record
that cannot fit the response budget fails with `CANVAS_BUDGET_EXHAUSTED`; metadata fields
are not silently shortened.

Module metadata preserves prerequisites and progress. Read a module's items separately;
missing or incomplete embedded items fall back to paginated item reads. Locks and
completion requirements remain visible. File operations expose metadata and stable Canvas
UI links, excluding signed download URLs and file contents. Reading coverage uses synthetic
fixtures and local socket tests; actual school endpoint permissions and materials require
the separate live acceptance task.

Course queries default to active enrollments. Set `concluded: true` to include completed
enrollments and courses. Lists accept `limit` (1–100), `cursor`, and `fresh`; pass returned
`continuation` as `cursor` with the same filters and limit. Keep earlier chunks. A cursor
is single-use, expires after five minutes, and is bound to the caller and credential
generation. Do not combine `fresh` and `cursor`. Results are limited to 16 KiB across both
interfaces; lists may continue before reaching `limit`. A single course that exceeds the
result budget fails with `CANVAS_BUDGET_EXHAUSTED` instead of returning truncated facts.

Results retain source coverage, timestamps, cache age, warnings and source links. An empty
list establishes empty enrollments only when coverage is complete. Membership is reread
even when course metadata comes from cache or continuation. An inaccessible or incomplete
membership read fails closed. Course metadata preserves the upstream timezone and reports
the effective timezone and its source; `CANVAS_TIME_ZONE` supplies the fallback and defaults
to `America/Phoenix`.

Build dependencies with `pnpm exec turbo run --concurrency=1 build --filter=@unimatrix/canvas-app...`,
then run `pnpm --filter @unimatrix/canvas-app start` with environment supplied by the operator.
The process does not load `.env` files. Keep credentials out of command arguments and shell history.

Required boot settings:

| Setting | Value |
| --- | --- |
| `CANVAS_USER_ID` | Exact positive decimal Canvas user ID, independent of the Clerk subject; preserve it as a string |
| `SECRETS_BASE_URL` | HTTPS origin of the private secrets service |
| `SECRETS_CANVAS_READ_TOKEN` | Dedicated store token with `read` capability scoped to `integrations/canvas/` |
| `SECRETS_TLS_CERT_BASE64` | Base64 PEM certificate pinned for the secrets service, with matching hostname |
| `CANVAS_OWNER_USER_ID` | Stable Clerk `user_…` subject |
| `CANVAS_RESOURCE_URL` | Canonical external HTTPS URL ending in `/mcp` |
| `CANVAS_ALLOWED_HOSTS` | Comma-separated hostnames, including the resource hostname |
| `CANVAS_ALLOWED_ORIGINS` | Comma-separated browser origin hostnames, without scheme or port |
| `CLERK_ISSUER` | Exact signed OAuth issuer, including any trailing slash |
| `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_JWT_KEY` | Matching instance credentials and JWT verification key |

`HOST` defaults to loopback and `PORT` to 3020. TLS termination must preserve an allowlisted
raw Host. Forwarded headers are not trusted. Clients without Origin are supported.

HTTP and MCP share an in-memory limit of 60 requests per peer IP per minute, enforced before
authentication and body parsing. Behind a proxy, its traffic shares that budget because
forwarded IPs are not trusted. Liveness is exempt. Exhaustion returns a safe `RATE_LIMITED`
429 response with `Retry-After` and request correlation.

`GET /health` is anonymous liveness. Protected-resource metadata is anonymous. Detailed
status is protected. HTTP contracts and response schemas live in `@unimatrix/shared`.
The tool definitions in `src/app.ts` own capability requirements and annotations.

HTTP accepts only provider-managed API keys; MCP accepts only resource-bound OAuth access
tokens. An API key must have a backend-issued `claims.resource` equal to
`CANVAS_RESOURCE_URL`. An account UI that cannot attach that claim cannot issue a usable key
for this service. Use existing account UI for supported account/consent operations; use the
provider backend for scoped, resource-bound issuance when required.

The configured Clerk instance must support signed `at+jwt` access tokens with this resource
audience, signed scopes, and online verification. Opaque tokens fail closed. The live trial
found that an already-issued JWT remains usable after its refresh grant is revoked; see
[the acceptance evidence](PROOF.md) before adding coursework workflows. Changing provider,
token format or substituting local keys requires an owner decision.

## Call the HTTP API

Use `GET /api/v1/openapi.json` with a resource-bound API key carrying `canvas:read` to
retrieve the OpenAPI 3.1 document from the service. Supply the service origin as
`CANVAS_API_URL` and load `CANVAS_API_KEY` from your credential store. The key identifies
the caller to this service. It is separate from the Canvas integration token.

```sh
printf 'Authorization: Bearer %s\n' "$CANVAS_API_KEY" |
  curl --silent --show-error --fail-with-body --header @- \
    "$CANVAS_API_URL/api/v1/courses?limit=1"
```

The generic API client validates the response against the same contract used by the service:

```ts
import { createApiClient } from "@unimatrix/api-client";
import { canvasCoursesContract } from "@unimatrix/shared";

const client = createApiClient({
  baseUrl: process.env.CANVAS_API_URL!,
  getAuthToken: () => process.env.CANVAS_API_KEY,
});
const first = await client.request(canvasCoursesContract, { query: { limit: 1 } });
if (first.continuation) {
  const next = await client.request(canvasCoursesContract, {
    query: { limit: 1, cursor: first.continuation },
  });
  console.log(next.courses);
}
```

Continue with the same filters and limit, keeping earlier chunks. HTTP 200 can contain
partial coverage, warnings or truncated documents. Use the returned document ID and offset
to continue text, and check sources before inferring that an empty list means no results.
Send `courseIds` as one URL-encoded JSON array of ID strings. Query refinements such as
selector-dependent page IDs and paired document continuation fields are enforced by the
service in addition to the parameter schemas. The generic client encodes query arrays for you.

Inspect `error.code` and `requestId` on failure (`code` and `requestId` on `ApiClientError`).
A 401 rejects the caller API key. A 403 denies access; distinguish caller capability denial
from `CANVAS_COURSE_FORBIDDEN` by code. A 502 with `CANVAS_CREDENTIAL_REJECTED` indicates
Canvas rejected the stored integration token. On 429, respect `Retry-After` before retrying.

## Connection access and replacement

Provision and rotate `integrations/canvas/access-token` through Admin Secrets, in the
Integrations tier. Preserve the existing entry's name. Issue the bootstrap store token
using the secrets service's `service-token issue` command with a distinct operator name,
`--scope integrations/canvas/ --capability read`; deliver its output through deployment
secret configuration. Never use an Admin management token or the API's integration-read
token here. Token scope is enforced by the store; Canvas requests only the declared name.
The bootstrap token, Clerk caller credentials and Canvas access token have separate
revocation paths.

Every connection operation reads the current value and calls the fixed HTTPS
`https://learn.maricopa.edu/api/v1/users/self` endpoint, requesting string IDs and rejecting
redirects. The returned ID must equal `CANVAS_USER_ID`. No Canvas credential or account
verification is cached between operations. The domain connection retains only a keyed
in-memory fingerprint to invalidate future content caches when the value changes; neither
the fingerprint nor credential is returned. Cache callbacks run after current store access
and account verification, including on content-cache hits. Operations share serial admission
and a ten-second deadline, including queue time.

`/health` reports process liveness independently. Caller authentication failures remain
401/403. A course outside verified student memberships returns `CANVAS_COURSE_FORBIDDEN`
(403). Connection errors use safe codes: `CREDENTIAL_DENIED`, `CREDENTIAL_MISSING` and
`CREDENTIAL_UNAVAILABLE` (503), `CANVAS_ACCOUNT_MISMATCH` (409), and upstream rejection,
unavailability or malformed-response errors (502). MCP tool errors carry the same codes.
A store 404 can mean either absence or an out-of-scope name. Neither response bodies nor
nested causes from the store or Canvas are exposed. Recovery requires repairing the scoped
store token, rotating the Canvas entry, or correcting the configured account binding;
there is no second token-entry UI.

Local synthetic responses exercise replacement, mismatched accounts, expiry/revocation,
store denial and serialization. Actual Canvas permissions remain unverified until authorized
representative live reads and comparison with the owner's Canvas UI. Deployment and school
API requests require their separate release task.

## Deployment preparation

The selected production resource is `https://canvas.unimatrix-01.dev/mcp`.
Set `CANVAS_RESOURCE_URL` to that exact value and include `canvas.unimatrix-01.dev`
in `CANVAS_ALLOWED_HOSTS`. Set `CANVAS_ALLOWED_ORIGINS` to the hostnames of the
browser clients being admitted. Preserve the raw Host through the HTTPS proxy;
the service does not trust forwarded headers. Route to container port 3001.
Configure the same resource in Clerk issuance and client registration.

Use the generated `infra/docker/canvas-compose.yaml` with a published immutable
image tag. The external `dokploy-network` carries proxy traffic and
`unimatrix-secrets` carries pinned HTTPS store access. Both must exist before
startup. The generated store URL uses the secrets service's certificate hostname.
The Canvas service does not publish host ports or mount persistent storage;
credential replacement remains in Admin Secrets, while restart invalidates
in-memory caches and continuations. Its health is private in the deployment catalog.

Provision every required setting above before starting the stack. The compose
file declares Clerk values through the existing platform secret registry; apply
those declarations through the deployment service's scoped secrets workflow.
Supply the dedicated `SECRETS_CANVAS_READ_TOKEN` as bootstrap configuration,
independently of the platform secrets being resolved. Never provision the upstream
Canvas token into container environment variables: only the store contains
`integrations/canvas/access-token`.

Recover a rejected Canvas token by rotating that Admin Integrations entry while
preserving the configured Canvas user ID. If the replacement belongs to another
account, connection reads fail with `CANVAS_ACCOUNT_MISMATCH`. Recover store denial
by issuing a replacement read token scoped to `integrations/canvas/`, updating
bootstrap configuration and restarting the service. Revoking that store token
stops subsequent credential reads; revoking an HTTP API key stops that caller;
revoking the upstream token stops Canvas access for every caller. OAuth grant
revocation has the issued-JWT limitation recorded in [PROOF.md](PROOF.md).
These actions are independent; none substitutes for the others.

Build and exercise the container locally with synthetic configuration:

```sh
docker build --file apps/canvas/Dockerfile --tag unimatrix-canvas:ci .
node infra/scripts/check-canvas-serving.mjs unimatrix-canvas:ci
```

The image check starts the production entrypoint without network access and
checks non-root execution, the image healthcheck, resource discovery and anonymous
HTTP/MCP rejection. It does not establish provider authentication or Canvas access.
`Images (canvas)` runs that check in CI; publication runs on the existing release path.

Production deployment and acceptance remain pending. Before activation, record
the stable Clerk owner and Canvas account IDs, proxy Host/Origin settings and
institution/policy status. Then separately authorize deployment and school reads.
Compare representative coursework and reading results with the owner's Canvas UI,
exercise both real MCP clients and scripts through the production proxy, and
verify rotation, revocation, account mismatch and restart recovery. Keep those
observations separate from synthetic socket and image results in `PROOF.md`.

Onboard the Canvas Compose service before merging deployment activation. CI's
release executor refuses the entire selected release if any app lacks a unique
Dokploy mapping. Follow [Reconcile create](../deploy/README.md#reconcile-create)
with declarations containing Canvas, then provision its runtime values and route.
Creating the declaration or publishing the image does not create that mapping.

## External acceptance

Choose the temporary HTTPS endpoint before configuring external infrastructure. Bind its
canonical URL into both provider issuance and service configuration. Keep the endpoint
synthetic throughout these checks.

Record client/version, UTC time, endpoint, requested/granted scopes, sanitized status/result
and request ID. Never record tokens, authorization codes, raw JWT claims, callback URLs with
codes, or school data. Record each client's results independently:

| Caller | Required observation | Result |
| --- | --- | --- |
| ChatGPT | Discovery, owner sign-in/consent, `canvas_list_courses` call, renewal, revocation | Consent and all tools passed; renewal unobserved; issued JWT remained usable after grant revocation |
| Codex | Discovery, owner sign-in/consent, `canvas_list_courses` call, renewal, revocation | All tools and renewal passed; issued JWT remained usable after grant revocation |
| Script | Scoped API-key issuance, HTTP courses/status, expiry, revocation, insufficient scope | Passed through temporary HTTPS endpoint |
| Negative callers | Wrong owner/resource, missing scope, API key on MCP, OAuth on HTTP | Live wrong-owner 403, API-key resource/scope denials and Codex reduced catalog passed; other OAuth cases pending |
| Browser | Account/consent flows and any supported existing account UI | Both clients' owner consent passed; account UI cannot attach required API-key claims |
| Provider | Enabled OAuth/API-key features and instance billing/limits | Required features and Hobby plan confirmed; usage allowance not measured |

Call `synthetic_echo` with a harmless message to exercise the unrelated tool. Compare HTTP
courses and status with the corresponding MCP structured results. Revoke a working credential
and repeat the same request; repeat with an expired key, a different owner, a different resource
and reduced scopes. Check denials after a successful call to expose accidental principal caching.

On 2026-11-01, [Clerk's API-key documentation](https://clerk.com/docs/guides/development/machine-auth/api-keys)
listed 1,000 monthly creations and 100,000 verifications free, then $0.001 per creation and
$0.00001 per verification, with Hobby limited to the free allowance. The trial confirmed the
required instance features and Hobby plan; remaining usage allowance was not measured.
Recheck allowance before further trials; verification runs on every request.

Local socket tests inject synthetic verifier responses. They establish adapter behavior and
HTTP/MCP parity, not Clerk issuance, consent, renewal, or actual ChatGPT/Codex compatibility.
Run `pnpm --filter @unimatrix/canvas-app test` after building dependencies. The shared auth
tests separately exercise signed synthetic tokens and mocked provider verification.
