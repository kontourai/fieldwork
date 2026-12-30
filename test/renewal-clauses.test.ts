import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createFilesystemSnapshotStore } from "@kontourai/forage";
import { buildSnapshotSourceRef } from "@kontourai/forage/fetch";
import { buildReviewSessionEvents } from "@kontourai/survey/review-workbench";
import { parseFieldworkTask } from "../src/contracts.js";
import { runFieldwork, reviewedExport } from "../src/fieldwork.js";
import { recheckFieldwork } from "../src/recheck.js";
import type { FieldworkRunViewV1 } from "../src/api-contracts.js";
import type { ReviewQueueSessionState } from "@kontourai/survey/review-workbench";
import type { ReviewItem } from "@kontourai/survey";
import { readRun } from "../src/run-store.js";
import { openRun } from "../src/server.js";
import { apiFetch, tempRoot } from "./helpers.js";

const taskPath = "examples/vendor-obligations/task.json";
const schedule = "Notice period days: 34";
const rider = "Signed rider overrides the schedule. Give 44 days of notice.";
const field = "renewal.noticeDays";

test("numeric clause templates stay literal, bounded and restricted to numeric fields", async () => {
  const task = JSON.parse(await readFile(taskPath, "utf8"));
  const projection = task.spec.projections.find((p: { fieldPath: string }) => p.fieldPath === field);
  for (const invalid of [[], ["{}"], [" {integer} days."], ["Give {integer} days. "], ["a{integer} b {integer}."], ["a{integer}\nb"], Array(9).fill("Give {integer} days.")]) {
    projection.integerClauses = invalid;
    assert.throws(() => parseFieldworkTask(task));
  }
  delete projection.integerClauses;
  task.spec.projections[0].integerClauses = ["Give {integer} days."];
  assert.throws(() => parseFieldworkTask(task), /requires a number field/);
});

test("alternate wording, repeated labels and multiple riders preserve exact alternatives without guessing precedence", async () => {
  const root = await tempRoot("notice-clause");
  const sourcePath = join(root, "brief.txt");
  const text = [
    "Notwithstanding the schedule, give 68 days of notice.", schedule,
    "Notice period days: 35", "THE NOTICE PERIOD IS AMENDED TO 70 DAYS.",
    "This amendment supersedes the schedule. Give 71 days of notice.",
    "Proposal only: The notice period is 500 days.", "Give 99 days of notice.",
  ].join("\n");
  await writeFile(sourcePath, text);
  const result = await runFieldwork({ root, taskPath, sourcePath });
  const stored = await readRun(result.runDirectory);
  assert.deepEqual(stored.run.review.snapshot.items[0].spec.candidates.map((c) => c.value), [68, 34, 35, 70, 71]);
  for (const proposal of stored.envelope.result.proposals) {
    const { start, end } = proposal.provenance.occurrence!.selected;
    assert.equal(text.slice(start, end), proposal.provenance.excerpt);
  }
});

for (const [name, original, revised] of [
  ["unchanged rider", schedule + "\n" + rider, schedule + "\n" + rider + "\nCopy reissued."],
  ["new rider alongside a removal", schedule + "\nHosting region: Canada", schedule + "\n" + rider],
]) test(name + " remains actionable after recheck and exports only the chosen passage", async () => {
  const root = await tempRoot("rider-recheck");
  const snapshotRoot = join(root, "snapshots");
  const store = createFilesystemSnapshotStore({ root: snapshotRoot });
  const source = {
    id: "renewal", url: "https://example.invalid/renewal", kind: "web-page" as const,
    cadenceHint: "manual", renderPolicy: "never" as const,
    targetSchema: parseFieldworkTask(JSON.parse(await readFile(taskPath, "utf8"))).spec.traverse.targetSchema,
  };
  async function capture(body: string, fetchedAt: string) {
    const snapshot = {
      sourceId: source.id, url: source.url, status: 200, fetchedAt, body,
      bodyHash: createHash("sha256").update(body).digest("hex"),
      headers: { "content-type": "text/plain; charset=utf-8" },
    };
    await store.put(snapshot);
    return buildSnapshotSourceRef(snapshot);
  }
  const priorSnapshotRef = await capture(original, "2026-07-25T08:00:00.000Z");
  const prior = await runFieldwork({ taskPath, snapshotRef: priorSnapshotRef, snapshotRoot, root });
  if (original.includes(rider)) {
    // A real incorrect earlier selection must not resolve the next conflict.
    await choose(prior.runDirectory, 34);
    assert.deepEqual((await reviewedExport(prior.runDirectory)).bundle.claims.map((c) => c.value), [34]);
  }
  const priorFile = join(prior.runDirectory, "run.json");
  const before = await readFile(priorFile);
  const result = await recheckFieldwork({
    source, priorRunDirectory: prior.runDirectory, taskPath, snapshotRoot, root,
    observationRoot: join(root, "observations"), now: () => "2026-07-25T09:01:00.000Z",
    acquisition: { check: async () => ({
      kind: "changed", changeBasis: "hash", sourceId: source.id, sourceUrl: source.url,
      checkedAt: "2026-07-25T09:00:30.000Z", warnings: [], priorSnapshotRef,
      currentSnapshotRef: await capture(revised, "2026-07-25T09:00:00.000Z"),
    }) },
  });
  assert.equal(result.classification, "conflicting-proposals");
  assert.equal(result.review.transitionId, null);
  assert.ok(result.changes?.transitionId);
  if (original.includes(rider)) assert.equal(result.changes.items.length, 0);
  else assert.ok((result.changes.items as unknown as ReviewItem[]).some((item) => item.spec.target === "data.hostingRegion"));
  const run = result.run!.runDirectory;
  await assert.rejects(() => reviewedExport(run), { code: "EXPORT_UNDECIDED" });
  await choose(run, 44, result.review.items);
  const { bundle } = await reviewedExport(run);
  assert.deepEqual(bundle.claims.map((c) => c.value), [44]);
  assert.ok(bundle.evidence.some((e) => e.excerptOrSummary === rider));
  assert.deepEqual(await readFile(priorFile), before);
});

async function choose(run: string, days: number, expected?: readonly unknown[]) {
  const server = await openRun(run);
  try {
    const view = await apiFetch(server, "/api/v1/run").then((r) => r.json()) as FieldworkRunViewV1;
    const snapshot = view.review.snapshot as unknown as ReviewQueueSessionState;
    if (expected) assert.deepEqual(snapshot.items, expected);
    const [conflict] = snapshot.items;
    assert.equal(conflict.spec.target, field);
    assert.equal(conflict.spec.candidateSetStatus, "conflict");
    const [printed, signed] = conflict.spec.candidates;
    assert.deepEqual([printed.value, signed.value], [34, 44]);
    const selected = conflict.spec.candidates.find((c) => c.value === days)!;
    const events = buildReviewSessionEvents({
      ...snapshot,
      decisionsByItemName: { [conflict.metadata.name]: "select-proposed" },
      selectedCandidateIdsByItemName: { [conflict.metadata.name]: selected.id },
    });
    const response = await apiFetch(server, "/api/v1/review", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ events, expectedRevision: 0, expectedEventCount: 0 }),
    });
    assert.equal(response.ok, true);
  } finally { await server.close(); }
}
