# Fieldwork

**Turn documents into reviewed, source-grounded evidence you can recheck and export as a portable trust bundle.**

[![npm version](https://img.shields.io/npm/v/%40kontourai%2Ffieldwork)](https://www.npmjs.com/package/@kontourai/fieldwork)
[![CI](https://github.com/kontourai/fieldwork/actions/workflows/ci.yml/badge.svg)](https://github.com/kontourai/fieldwork/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-kontourai.github.io-blue)](https://kontourai.github.io/fieldwork/)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[Documentation](https://kontourai.github.io/fieldwork/) · [kontourai.io/fieldwork](https://kontourai.io/fieldwork/)

Fieldwork turns contracts, reports, transcripts, and records into reviewed structured evidence. Every proposed value stays linked to the exact source passage that supports it, so a reviewer can accept or correct the result before exporting a portable trust bundle.

Run the same task again when a source changes and Fieldwork opens a focused review round for values or evidence that moved, changed, appeared, or disappeared. The earlier reviewed run remains intact.

## Quickstart

Requires Node 22 or newer.

**Try a renewal review.** From a built checkout, run `node dist/cli.js demo`.
With a package containing the demo command, use `fieldwork demo`.
Open the private URL printed in your terminal. Compare April 1 in the schedule
with May 15 in the signature page note. Leave the date open if you cannot
resolve it. Try accepting the vendor name, then reload to see your saved choice.
Ctrl+C removes the temporary review. No model account or private documents needed.

To use the published package, install it with `npm install @kontourai/fieldwork`. It provides the `fieldwork` command (run it as `npm exec -- fieldwork …`), and the examples below ship in the package under `node_modules/@kontourai/fieldwork/examples/`.

From a source checkout:

```sh
pnpm install
npm run build
node dist/cli.js run \
  --task examples/vendor-obligations/task.json \
  --source examples/vendor-obligations/source.txt --json
# Copy runDirectory from the JSON response:
node dist/cli.js open /path/from/runDirectory
```

Review an item in the loopback browser, then export it:

```sh
node dist/cli.js export /path/from/runDirectory --output reviewed.json --json
```

The example prepares a vendor-renewal review with a typed annual fee, renewal date, renewal posture, notice period, security assurance, and hosting region. In the browser you can inspect each exact source excerpt, make the review decision, reload the durable decision, and export only the reviewed result.

The brief is written to give the review something to do. The vendor, posture, and hosting region confirm cleanly. The renewal date is genuinely contested — the brief's own open-questions section records a different date on the signature page — so the reviewer has to judge which one the schedule supports. The security assurance names a report that has not been delivered, which is what `Could not confirm` is for; until that item is decided, the export leaves it out and says so. `examples/vendor-obligations/source-revised.txt` is the amended brief: pass it to `fieldwork recheck` and the second round opens on the uplifted fee and the longer notice period, with the first reviewed run left intact.

The vendor task also recognizes eight ways to state a notice period. For example, add `Signed rider overrides the schedule. Give 60 days of notice.` on a new line alongside the 45-day schedule. Inspect both passages and choose the supported value or mark it unconfirmed. The matcher cannot decide which term governs or recognize arbitrary amendments.

**Exact text match** means the quoted passage matches the prepared source. It cannot tell you which date governs. The deterministic matcher records `1.00` for a capture, which measures no probability of correctness. Fieldwork leaves that record intact and keeps model confidence scores separate.

The checked-in provider is deterministic and offline, so the complete example requires no credential, network, or private configuration. For different scenarios, try the [incident postmortem](examples/incident-postmortem) or [grant eligibility](examples/grant-eligibility) examples.

## Sources and replay

`fieldwork run` accepts a local file with `--source`, or an exact Forage snapshot with `--snapshot` and `--snapshot-root`. Repeated source arguments create an ordered batch of independent runs; each source keeps its own extraction and review authority, and one source failure does not discard successful siblings.

```sh
# Acquire SSRF-checked web snapshots, then replay an exact returned sourceRef:
npm exec -- fieldwork acquire --url https://example.com \
  --snapshot-root .fieldwork/sources --max-pages 20 --max-depth 2 --json
npm exec -- fieldwork run --task task.json \
  --snapshot 'forage-source:v1:…' --snapshot-root .fieldwork/sources --json

# Ordered, failure-contained multi-source execution:
npm exec -- fieldwork run --task task.json \
  --source first.txt --source second.vtt --json
```

Forage owns acquisition policy, SSRF-safe fetching, content-addressed snapshots, and exact replay resolution. Fieldwork selects the application-owned snapshot store and returns portable snapshot references rather than source bodies or machine paths. Traverse owns HTML, transcript, PDF, and image preparation and locator grounding. Programmatic PDF and image runs require explicit host-supplied parser/OCR adapters; their bounded identifiers participate in run identity. The CLI fails with a typed adapter-required error when those capabilities are absent.

## Source rechecks and review rounds

Register a source with Lookout, then recheck it against an existing Fieldwork run:

```sh
npm exec -- fieldwork recheck \
  --source-id example-home --registry lookout.json \
  --prior-run .fieldwork/runs/run-… --task task.json \
  --snapshot-root .fieldwork/sources --json
```

When `--snapshot-root` is omitted for a recheck, Fieldwork uses its own local
`.fieldwork/lookout/snapshots` store. Hosts may always supply a different
application-owned path.

Lookout owns conditional source checks, proposal-observation continuity, concurrent-writer exclusion, and semantic proposal comparison. Fieldwork supplies the extraction capability and owns the application policy:

- unchanged source bytes skip Traverse and the selected model runtime;
- an unavailable source preserves the previous run and review history;
- task or preparation identity changes are reported separately from source semantics;
- changed source bytes with stable proposals normally create no review work;
- if a field configured with `integerClauses` has competing current values, changed bytes open the full current extraction for review even when both values were already present;
- added, removed, moved, value-changed, or provenance-changed evidence creates a new Survey review round in a new run.

After a terminal acquisition failure, restore the source and repeat the ordinary
recheck with the same stores. Fieldwork records a failed check without making it
current, then permits a new attempt only if both source-owner heads and the
receipt token still match. Earlier decisions are never renewed. Unknown pending
writers, including pending checks left by older versions, remain blocked; do not
edit or delete their stores to force recovery. This retry covers acquisition
failures, not interrupted extraction or a partially committed review round.

A prior observation stored by Lookout 0.7 from a partial run does not record that the run was incomplete, so it no longer matches the selected prior run and recheck refuses it with `RECHECK_CONFLICT` (reason `prior-observation-unmarked-incomplete`). Re-running the source does not change the observation store. Recover by rechecking with a new, empty `--observation-root`, or by moving that source's directory out of the current one; the prior is then re-established from the selected run.

The prior run is immutable. The comparison carries exact old and new snapshot references, observation identities, locators, excerpts, values, and extraction times. Replaying the same observation pair yields the same transition and item identities. Fieldwork persists proposal observations under the selected observation root and rejects a stale concurrent writer with `RECHECK_CONFLICT`.

`FieldworkRecheckResult` uses `apiVersion: "fieldwork.kontourai.io/v2"`; other
facade result kinds retain their own versions. Its `acquisition.kind` separates
`not-run` (task-drift preflight), `completed`, and `failed`. A preflight refusal
does not fetch or create an observation. `check` is `null` for that refusal or a
thrown acquisition; otherwise it contains the actual owner check. A missing
prior observation remains `null`, not an invented receipt.

Acquisition and proposal heads are distinct. A fresh same-byte capture can
advance Forage's head without extraction or a new Lookout proposal observation;
a conditional 304 retains the capture's original time while recording the new
check time. Capture hashes and times come from authenticated owner records.
Legacy references retain their lower assurance without a synthesized envelope
digest. None of these checks renews a Survey review or proves a claim true.

Fieldwork publishes a successful check receipt only after the required review
round is usable. Replacing an initial queue takes the existing review lock and
rechecks persisted decisions, so a concurrent accepted review is preserved.
Conflicts or incomplete round/receipt publication refuse with typed errors
instead of returning semantic success; `RECHECK_OBSERVATION_FAILED` can require
recovery after partial completion. Head checks are conservative as-of fences,
not a transaction across Forage, Lookout, and Survey stores. Consumers must not
treat the command result alone as a continuously current source assessment.

`fieldwork export` exports one run's own review authority. A first round's queue is the whole extraction, so its reviewed output covers every field. An ordinary recheck round's queue is the transition, so its reviewed output covers the fields that moved — decisions from the earlier round stay in the earlier run's export rather than being copied forward under a second run identity. A `conflicting-proposals` recheck uses the first-round export rules for the new extraction. Each claim in a transition export carries its round: the transition and observation identities, the change kind, and whether the reviewed value was carried forward from the prior observation or affirmed against the new one. Two kinds of claim are left out rather than exported: a field whose round accepts two different values (rejecting or leaving unconfirmed all but one is exportable), and a decision resolved onto a proposal that is absent from its observation, which has no source span to cite. In a full extraction round, two values stated for one field are a single review item holding both (a Survey conflict set). The reviewer can choose one of them: the chosen value exports as the field's verified claim, cited on its own source span, with every stated value listed on the claim and reviewed evidence in Surface's choice profile (`surface.reviewed-extraction-evidence/v3`) that records the values it was chosen over. Rejecting every value or recording could-not-confirm exports one claim for the field with no value (`rejected` or `disputed`), and every stated value is listed on that claim as a candidate, never as the reviewed value.

## Runtime choice

The task file does not name a provider or runtime. Choose execution when the run starts, so the same task can move between a credential-free fixture, an already-authenticated local harness, a Datum-resolved SDK target, or a host-supplied Relay runtime.

```sh
# Native structured output through local harness authentication:
npm exec -- fieldwork run --task task.json --source source.txt --runtime codex:gpt-5 --json
npm exec -- fieldwork run --task task.json --source source.txt --runtime claude-code:sonnet --json

# Ordered local fallback:
npm exec -- fieldwork run --task task.json --source source.txt \
  --runtime codex:gpt-5 --runtime claude-code:sonnet \
  --max-attempts 4 --concurrency 2 --max-provider-calls 8 --json

# OpenCode exposes prompted rather than native schema enforcement, so opt in:
npm exec -- fieldwork run --task task.json --source source.txt \
  --runtime opencode:zai/glm-5 --allow-prompted-structured-output --json
```

Direct SDK mode resolves a role through Datum. It currently supports `anthropic-compatible` targets, requires the optional `@anthropic-ai/sdk` peer, and requires both a cost ceiling and an explicit rate assumption; other provider kinds can be supplied through the typed Relay runtime API.

```sh
npm install @anthropic-ai/sdk
npm exec -- fieldwork run --task task.json --source source.txt \
  --datum-role extraction-default \
  --max-cost-usd 1 --max-tokens-per-attempt 12000 \
  --estimated-usd-per-1k-tokens 0.003 --json
```

Relay owns invocation portability, Dispatch owns ordered fallback and durable authorization-wide capacity, and Traverse still owns the extraction prompt, schema, proposal interpretation, and exact grounding. Runtime selection participates in run identity. Before a provider launch, Dispatch records a crash-safe reservation under the Fieldwork run root; a successful attempt settles measured usage, while a failed or interrupted launch stays conservatively reserved until an explicit reconciliation. A restarted process cannot silently replay the same invocation. Attempt capacity is always durable. Token and cost ceilings additionally require `--max-tokens-per-attempt`; cost ceilings also require an explicit rate and native output-limit fidelity for every candidate.

Portable Dispatch receipts are stored in `run.json`; they retain candidate, model-runtime, capability fidelity, usage, failure category, reservation state, and estimated-cost evidence without request content, credentials, raw diagnostics, or the machine-local ledger path. Provider-reported and estimated costs remain distinct. Elapsed time remains a per-session measured limit rather than durable capacity.

`--concurrency` bounds chunk-level work in flight; completed chunks are normalized back into source order, and stored receipts are ordered by deterministic invocation sequence rather than scheduler completion. `--batch-size` asks Traverse to group chunks when the selected primary Relay runtime truthfully exposes a provider-native batch operation; the runtime's declared maximum still caps it. Dispatch authorizes and reserves every launched item before the one physical call, preserves positional outcomes, and applies explicit item-local fallback without relabeling concurrent single calls as batching. `--max-provider-calls` counts physical Traverse operations and stops later waves while retaining already grounded results as a typed partial result. One item can still use multiple Dispatch fallback attempts, so durable `--max-attempts` remains the model-launch ceiling. Cancellation likewise retains completed work. A failed chunk is preserved as a classified provider failure while successful chunks remain reviewable, and the run reports `{ status: "partial", reason: "provider-failure" }`; a chunk cut at Traverse's content limit or an answer stopped at the output cap reports `content-truncated` or `output-truncated` the same way. `fieldwork inspect` carries Traverse's per-chunk `coverage` for a partial run, the review workbench opens with a notice naming the reason and how many chunks were not read in full, and a run that lost content is never exported as reviewed. `fieldwork run --json` reports `ok: true` for any run it extracted and persisted, and a top-level `complete` that is `false` for a partial run (for a batch, unless every source ran and read its whole source); the exit status stays 0 because the run is real and reviewable, and export is where completeness is enforced. A batch in which a source failed outright, producing no run, is still printed with its successful children but exits 3. `--max-chunks` raises or lowers Traverse's own ceiling on prepared chunks (`40` by default); a source that crosses it is truncated the same way — `FieldworkRunResult.outcome` and the stored envelope both report `{ status: "partial", reason: "max-chunks" }`, distinct from the benign multi-chunk splitting every longer source already does, and `fieldwork inspect` surfaces the same outcome and its `content-truncated` warning classification. An untruncated run always reports `{ status: "success" }` in both places. When every runtime attempt fails, the run fails with `RUNTIME_INVOCATION_FAILED` and names the last attempt's runtime, its error code (for example `RATE_LIMITED` or `AUTHENTICATION_FAILED`) and the runtime's own message. A CLI runtime such as `codex` or `opencode` that reports a usage or rate limit fails with `RATE_LIMITED` and a message such as `Codex rate limited: usage limit reached; resets in 2 hours`, and the run moves on to its next `--runtime`; that runtime starts the chunk again from the beginning. The runtime id and error code are always reported. The message is shown only when it reads as plain prose, and is otherwise replaced by "details withheld": it must be at most 200 characters; use only letters, digits, spaces and `, . ' ( ) : ; - _` (so no path, URL, assignment or header); contain none of "key", "token", "secret", "password", "passwd", "authorization", "bearer", "cookie", "session" (except in the phrase "session limit"), "credential" or the word "sig"; and have no word of 12 or more characters mixing letters and digits, nor any word of 24 or more.

## Examples

- `examples/vendor-obligations`: prepares a vendor-renewal decision with typed commercial, renewal, security, and data-residency evidence, plus a revised-source recheck.
- `examples/incident-postmortem`: extracts incident timeline, impact, root cause, and corrective action into a review queue.
- `examples/grant-eligibility`: extracts eligibility, required materials, deadline, and evaluation criterion from a synthetic RFP.
- `examples/ordered-relationships`: extracts ordered entities, attributes, and a relationship from meeting notes.
- `examples/medication-review`: extracts synthetic medication, dose, route, frequency, reason, and negation evidence.
- `examples/multilingual-alignment`: extracts Japanese and Spanish values with exact character locators.
- `examples/schema-first`: exercises enum, JSON array, boolean, number, string, and JSON object field declarations.
- `examples/occurrence-resolution`: covers repeated mentions, punctuation, spacing, and source-order selection metadata.
- `examples/document-sections`: keeps two record sections ordered within one prepared source.
- `examples/long-form-groundwork`: provides a CI-sized repeated-section fixture for locator and occurrence groundwork.

Each is verified through the same `run → Survey events → reviewed export` contract, including its expected claims. Eight corpus fixtures carry checked-in comparison-neutral `oracle.json` files. Together they freeze typed values, proposal order, exact excerpts and `chars:` offsets, occurrence metadata, diagnostics and warnings posture, deterministic replay metadata, reviewed claim evidence, and the vendor-renewal changed-source outcome.

The separate `conformance/long-input` tier deterministically assembles a 25,018-character source from a compact checked-in specification. Its independent oracle proves three default Traverse chunk calls, one deduplicated proposal in the overlap region, a late-document proposal, exact full-prepared-text locators, Survey review, and grounded export. Run it with `npm run test:conformance`.

The provider conformance tier additionally proves a single routed physical batch with positional item fallback and durable batch receipts, two-call bounded concurrency, out-of-order completion with source-ordered proposals and invocation-ordered receipts, exact locators across three chunks, classified partial provider failure with conservative reservation, physical-call ceilings, and cancellation before launch. These are deterministic mechanics tests, not live-provider quality evidence.

The `conformance/formats` tier freezes an ordered batch of replayable HTML, WebVTT, PDF-layout, and OCR snapshots plus one format-local failure. Its oracle proves exact prepared text and locators, independent snapshot and child-run authority, PDF page/element/table-cell inspection, explicit OCR posture, Survey review, portable Surface output, and redacted failure diagnostics. A browser baseline verifies that the shared Survey inspector visibly presents the PDF region while the Fieldwork shell remains themed by `@kontourai/ui`.

The replay-and-drift tier additionally freezes unchanged-source provider skipping, unavailable-source preservation, task drift, cosmetic source changes with stable proposals, changed/moved/removed evidence, deterministic semantic replay, portable old/new observations, and concurrent continuity conflicts. These deterministic tiers do not establish provider-native batching or live-provider quality. Those evidence tiers remain explicit in [issue #9](https://github.com/kontourai/fieldwork/issues/9). Run a small example by passing its `task.json` and `source.txt` to `fieldwork run`.

### Historical reviewed exports

New runs export ReviewedExport v2 with Survey's review policy and attestations. Existing storage v1 runs retain their historical export format. To add decisions to an older run, use `fieldwork upgrade <run> --to-profile v2` or the review screen's upgrade action. Upgrade preserves the original private run record; export that revision with `fieldwork export <run> --output <file> --historical-revision <n>`. Review attribution, source grounding and policy verification are separate facts; inferred reviewer kinds do not authenticate a human.


## Boundaries

Forage owns safe acquisition and immutable source snapshots. Traverse owns extraction proposals and verifies each `chars:` locator against the exact prepared text. Fieldwork persists that prepared text and its digest locally, and rejects a mismatched artifact. Survey owns review items, decisions, replay, canonical reviewed input, and the accessible Review Workbench and extraction inspector. Fieldwork mounts those shared Survey surfaces rather than implementing a second decision UI. `@kontourai/ui` supplies the application shell, visual tokens, and theme layer. The loopback server validates and persists Workbench-produced Survey events before deriving review state. Surface validates the final trust bundle.

Run directories contain the literal files `run.json`, `prepared.txt`, and `extraction-envelope.json`. Fieldwork validates their versioned schemas, rejects symlinks and containment escapes, and binds the actual prepared bytes back to the Traverse digest, length, ref, source ref, and portable envelope before review or export. `run.json` also records the envelope's digest and the verified import status when the run is created, and every read refuses an envelope that no longer matches. Survey checks each excerpt against the prepared text at import and leaves out a proposal whose span does not match, showing it as an excluded rival; export's grounding refuses a claim with an unresolved excluded rival. Runs created before this binding open with a notice and cannot be decided or exported. An identical rerun reuses a valid run and preserves its event history; it fails closed without rewriting an invalid collision.

The run resource, prepared artifact identity, proposals, excerpts, and `chars:` locators are byte-stable for byte-identical inputs. Survey review-item names are not: Survey derives them from an identity hash that includes the per-invocation extraction run id Traverse mints, so the same inputs extracted into a fresh run root produce new `extraction-envelope.<hash>` item names. Reusing a run root keeps them stable, and recheck replay of the same observation pair keeps transition and item identities stable. Removing the per-invocation input from a content identity is upstream work; it is tracked in [issue #52](https://github.com/kontourai/fieldwork/issues/52).

Portable export rejects any root-anchored POSIX path plus home-relative, Windows, UNC, and file-URI machine paths; credential names and maintained credential-value families including GitHub tokens and AWS access keys/secrets; private suite references; and raw diagnostics. Portable resource refs such as `fieldwork-source:v1:…` and `chars:…` remain valid. Local source text stays in the run directory; export is a reviewed trust artifact, not a source archive.

## Public contracts

`fieldwork run --task <file> (--source <file> | --snapshot <ref>)… [--snapshot-root <dir>] [--root <dir>] [--json]` creates one stable run or an ordered batch result. `fieldwork acquire --url <url> --snapshot-root <dir> [--json]` returns portable exact snapshot references. `fieldwork open <run> [--port <port>] [--theme dark|light] [--reviewer <id> [--reviewer-kind human|agent]]` binds only `127.0.0.1` and prints a launch URL whose fragment carries a random per-launch capability. Browser API requests send that capability in a header. The server allowlists loopback Host values; requires same-origin `Origin` plus `application/json` for review mutations; bounds bodies and timeouts; and returns stable public error codes without local paths. Do not share the launch URL. The server stamps every decision it accepts with the reviewer given by `--reviewer` (or a host's `reviewer` open option) and its own clock, and ignores the actor and time the client sent; with no reviewer configured, decisions are recorded with the `unattributed` actor kind. A request that decides more than one item is recorded as a `batch` decision, and an `agent` reviewer's decisions as `agent` decisions.

Review writes use a canonical run-directory storage lock held across read, prefix/revision comparison, Survey validation, and atomic commit. Its content-free PID record is fully written and synced before atomic, non-replacing publication, so no empty or partial live lock is exposed. Concurrent stale writers receive `REVIEW_CONFLICT`. A dead owning process or old corrupt bounded record is recovered without following links; live or ambiguous contention fails closed as `REVIEW_BUSY`.

`fieldwork export <run> --output <file> [--json]` writes a strict `ReviewedExport` object (v2 for new runs, v1 for historical storage). `bundle` is a Surface trust bundle that validates on its own, so a tool that reads trust bundles takes `bundle` (for example `jq .bundle reviewed.json`). `reviewedGrounding` is Fieldwork's evaluation of Surface's reviewed-grounding policy over that bundle's reviewed evidence: `allowed`, `refused` with typed gaps, or `not-evaluated` for a recheck round. `reviewRound` is the round scope described below. Earlier releases wrote `reviewedGrounding` and `reviewRound` as extra top-level keys on the bundle itself, which Surface 4 rejects. The export carries each reviewed claim whose item is decided, grounded, projectable, and uncontested. Every other claim is left out and listed under `reviewRound.excluded` with a typed reason (`EXPORT_UNDECIDED`, `EXPORT_FIELD_UNSETTLED` for decided items whose field still has an undecided item, `EXPORT_UNGROUNDED_SELECTION`, `EXPORT_CONFLICTING_DECISIONS`, `EXPORT_NOT_PROJECTABLE`); nothing left out becomes a claim. `reviewRound` also records the review revision, `complete` (true exactly when nothing was left out), and each exported claim's decision attribution: actor id and kind, review mode, and server acceptance time. A partial export is written but exits with status 3 and reports what it left out. So is an export stating a claim the review accepted but whose reviewed grounding was refused: `reviewRound.groundingRefused` names each such claim with its gap kinds. A claim contested by an unresolved rival value (for example one excluded at import because its excerpt did not verify) is `disputed` rather than `verified`, both on the claim and through a `disputed` verification event the export adds, so Surface's trust report counts it as disputed. A claim whose accepted value does not satisfy its field's declared schema is listed there with a `schema-mismatch` gap and, when Traverse recorded one, `schemaMatch` (`type-mismatch`, `enum-mismatch` or `format-invalid`): a `number` field accepted as the text "2.10", or a `date` field accepted as "21/03/2013". Traverse rewrites the two spellings it can rewrite without loss before the check, a plain decimal such as "2.1" to the number and a written date such as "21 March 2013" to `2013-03-21`, so those are not mismatches; `fieldwork inspect` lists one `normalization` / `proposal-normalization` entry under `extraction.warningClassifications` for each value rewritten. Like a contested claim, it is `disputed` rather than `verified` in the bundle, through a `disputed` verification event noting `schema-mismatch` and the rule; the claim keeps the value the reviewer accepted and the reviewer's own event. Surface accepts any string as a date, so `reviewedGrounding` carries Fieldwork's `schema-mismatch` gap beside Surface's own and reads `refused` even when the date is the only mismatch. The workbench shows the mismatch on the review item before it is decided, and the run view lists the same items under `review.schemaMismatches`. An `array` or `object` field, whose structure Surface does not validate, stays `verified` and is listed separately under `reviewRound.groundingUnchecked`; it does not change the exit status. The whole export is still refused for stale, malformed, tampered, or unattested review state, an ungrounded or incompletely covered extraction, a field whose every proposal failed its excerpt check, a mismatched excerpt in a recheck round, a run created before the extraction binding (`EXPORT_UNBOUND_ENVELOPE`), an oversize export, or a round with no exportable claim. Runs decided before decisions were server-stamped still export; their decisions are marked `legacy-synthetic-actor`. A first-round run created by an earlier Fieldwork release cannot be exported (`EXPORT_RUN_FROM_OLDER_FIELDWORK`): every earlier release used Survey 3 or older, whose review queue has one item per proposal, and Survey 5 introduced one item per claim. The workbench opens such a run with a blocking notice and refuses new decisions on it, and `inspect` marks it with `reviewBlocked`; re-run the source.

`fieldwork inspect <run> --output <file> [--include-prepared-text] [--include-excerpts] [--json]` writes a canonical read-only inspection artifact. Prepared text and excerpts are redacted unless each disclosure is explicitly requested. The artifact is independent of review disposition and contains no provider credentials, raw diagnostics, or machine paths. For a run that did not read its whole source, `spec.extraction` carries Traverse's outcome, per-chunk `coverage`, its `partial` progress record, and `coverageSummary`: the chunk count and the number not read in full. Both include chunks a chunk cap dropped (`droppedChunkCount`), whose text is not in the prepared artifact and which `coverage` therefore does not list.

The typed TypeScript API exports `acquireFieldwork`, `runFieldwork`, `runFieldworkBatch`, `recheckFieldwork`, `openRun`, `inspectionExport`, `reviewedExport`, task validation, `fieldworkHostDescriptor`, source adapter types, and versioned Fieldwork-owned acquisition, batch, recheck, run, view, mutation, prepared-artifact, and reviewed-export contracts. `createFieldworkApplication()` is the executable host facade: it launches runs, opens and reads a selected run, publishes content-free lifecycle events, accepts bounded title/theme/HTTP(S) navigation presentation, optionally permits one exact validated HTTP(S) embedding origin while denying framing by default, returns the Surface-validated reviewed output, and closes its sessions. The CLI and standalone loopback browser use the same underlying operations, and a host never imports Fieldwork internals. `recheckFieldwork` accepts an injected Lookout-compatible acquisition capability, so tests and hosts can retain their own registry and network authority. `@kontourai/fieldwork/runtime` exports the runtime-binding factories and stored-execution schema; programmatic callers may supply any Relay `ModelRuntime`, including SDK or framework adapters already owned by their host. The transport schemas validate their full advertised JSON shape. Survey inspector, snapshot, item, event, and apply sections remain explicitly opaque JSON at this public boundary; Fieldwork validates their persisted structure internally and delegates semantic replay/apply validation to Survey rather than republishing Survey's declaration graph or business vocabulary. No host dependency is required.

### Read-only reviewed web sources

A host can configure `createFieldworkApplication({ reviewedWebSourceOwner: { runDirectory, snapshotRoot, authorize } })` to inspect a reviewed web source without opening its browser session. The directories are trusted host configuration, never client-selected paths. The host supplies `authorize({ operation, exactRef })`; authorization is checked before reads and again before publication, and authorization errors return `restricted` without diagnostics.

- `listReviewedWebSourceRefs(cursor?)` returns bounded, opaque owner-issued refs for the configured run. Follow `nextCursor`; do not manufacture refs from URLs or excerpt text.
- `describeReviewedWebSource(ref)` reads only metadata. It identifies the exact retained capture, prepared artifact, current review revision, and the Surface-restored reviewed evidence/claim identity (S/E), while explicitly reporting byte integrity as `unchecked`. It is not an answer assessment or source-currentness result.
- `inspectReviewedWebSource(ref, cursor?)` verifies the retained Forage capture, Traverse prepared artifact/occurrence and Surface-restored reviewed evidence before returning inert text pages. Each response contains at most eight 16,384-character pages, with `totalPages`, `nextCursor` and `truncated` indicating remaining pages. Render text as text, not HTML.

Browser or plugin consumers should import `@kontourai/fieldwork/reviewed-web-source-contract` and parse every untrusted descriptor, inspection, or ref response before use. Its pure parsers reject malformed versions, unknown fields, incoherent identities, and invalid continuation metadata.

These operations never fetch upstream or write a review. A committed rejection during a read withholds the old reviewed result. Missing, restricted or invalid sources do not silently select another proposal or capture. A reviewed-source ref is not an answer assessment, a policy-satisfaction result, or a claim that the upstream website is unchanged; explicit source rechecks remain separate.

### Currentness of a reviewed web source

A host that also owns the local recheck stores can opt in to an as-of metadata
read. This remains separate from `authorize`: its borrowed lease authorizes both
the historical reviewed metadata and the later capture/history lookup. The lease
is checked again before publication; it is not disposed, renewed, or inferred
from `describe` permission.

```ts
import { createFieldworkApplication } from "@kontourai/fieldwork";
import { parseReviewedWebSourceCurrentness } from "@kontourai/fieldwork/reviewed-web-source-contract";

const app = createFieldworkApplication({
  reviewedWebSourceOwner: {
    runDirectory,                 // host-selected accepted historical run
    snapshotRoot,                 // host-selected Forage filesystem owner
    authorize: authorizeInspection,
    sourceChecks: {
      receiptRoot,                // Fieldwork's private completed-check receipts
      observationRoot,            // host-selected Lookout filesystem owner
      authorizeCurrentness: ({ operation, exactRef }) => ({
        isCurrent: () => operation === "currentness" && canReadCurrentness(exactRef),
      }),
    },
  },
});

const currentness = parseReviewedWebSourceCurrentness(
  await app.readReviewedWebSourceCurrentness(exactRef),
);
```

`available` returns only bounded metadata: the frozen historical evidence ID and
review revision, the actual owner-issued `checkedAt`, an opaque observation ref,
and a Surface source-observation input. It does not read a Forage snapshot body,
Traverse prepared text, or Lookout proposal body; it does not acquire network
data, write/repair storage, call a provider, or renew a Survey review. Its
`captureIntegrity: "not-rechecked"` is intentional: the answer is an as-of
owner-head comparison, not a fresh body-integrity assertion.

Fieldwork never adds a `current` flag here. Resolve the returned `evidenceId`
against the same frozen reviewed Surface evidence and call Surface's
`buildReviewedExtractionSourceState(evidence, sourceObservation, checkedAt)` to
derive `current`, `drifted`, or `unknown` under the consumer's Surface policy.
An unavailable, legacy, missing-digest, incompatible-source, raced, or denied
read is a closed result, never a substitute observation or a review-renewal
signal.

## Limits

Fieldwork accepts task files up to 256 KiB, source text up to 2 MiB, mutation bodies up to 16 MiB, stored structured artifacts up to 32 MiB, 128 projections/target fields, 10,000 Survey review items, 10,000 review events, 4,096 characters per general task string, and 512 characters per extraction pattern. Review-item capacity is intentionally separate from target-field capacity because a provider may ground repeated or alternative proposals for one field. A reviewed export is refused with `EXPORT_TOO_LARGE` when its estimated size (serialized extraction envelope times first-round review items) exceeds 32 MiB: each item's reviewed evidence currently embeds the whole extraction, so export size grows with the square of the proposal count. For short-excerpt proposals this ceiling bites at around 270 proposals in one run; a task with longer excerpts or larger per-field values hits it sooner. Deterministic patterns intentionally support only a literal label followed by one line-bounded capture, for example `Status: ([^\n]+)`. Lookarounds, backreferences, nested/repeated groups, and arbitrary regular expressions are rejected.

A number projection can opt into repeated label matches and one to eight extra literal sentence templates in `integerClauses`. Each template is a single trimmed line up to 512 characters with text on both sides of one `{integer}` slot. The offline matcher accepts a nonnegative JSON integer of up to 15 digits, ignores case and tolerates whitespace changes. A clause must start at a line or sentence boundary. It preserves the exact match for review and refuses more than 128 distinct spans per projection per provider call. Without this option the original first-label behavior applies.

## Verification

Run `npm run verify` for type, unit, example, long-input, provider, and document-format conformance; CLI and API behavior; rendered keyboard accessibility; browser visual/conflict checks; build; pack/install/bin smoke; content-boundary and decision checks; and Veritas readiness. Install Chromium first with `npx playwright install chromium` when it is not already available.

Pixel snapshots are controlled-renderer evidence, not a portable Linux-distro
contract. The default browser suite compares the committed macOS baselines.
Release runners set `FIELDWORK_VISUAL_SNAPSHOTS=0`; they still execute every
browser journey and its accessibility, interaction, responsive geometry,
persistence, security, and content assertions while avoiding font-package
rendering noise.

`npm audit` currently reports three linked moderate development-only entries under `@kontourai/veritas@1.5.3` through `@modelcontextprotocol/sdk` and `@hono/node-server`. npm offers only an incompatible Veritas `0.3.0` downgrade, so Fieldwork does not apply it. `npm audit --omit=dev` is clean. The packed runtime does not install Veritas, Playwright, Vite, tsx, `@kontourai/ui`, React, or React DOM; the latter three are bundled browser build inputs. This is an explicit upstream tooling residual, not a zero-advisory claim.

## Releasing

Publishing to npm needs approval for that exact version. Set the version in `package.json`, merge it, push the matching `v*` tag, and run the **Publish NPM** workflow at that tag. It publishes only a commit that is on `main`, after the full checks pass. Then check the version, the `latest` tag and the provenance on npm.

A fix release for an older line, such as 0.15.x while `main` holds breaking work, takes three steps:

1. **Branch** from the older tag, commit the fix and the version there, and run `npm run verify:static`.
2. **Join** it to `main`: merge the branch with `git merge -s ours --no-ff`, open that as a pull request, and merge it with a merge commit, never a squash. `main`'s files stay the same. Then tag and publish.
3. **Port** the fix to `main` in its own pull request. The join carries only history, so without a port the next release from `main` brings the old fault back. The release is not finished until the port has merged.

## License

Apache-2.0.
