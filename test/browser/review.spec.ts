import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesystemSnapshotStore, type Snapshot } from "@kontourai/forage";
import { buildSnapshotSourceRef } from "@kontourai/forage/fetch";
import { reviewedExport, runFieldwork } from "../../src/fieldwork.js";
import { recheckFieldwork } from "../../src/recheck.js";
import { openRun } from "../../src/server.js";
import { tempRoot } from "../helpers.js";
import { partialRunWithProposals, recheckAfterPartialPrior, runFromOlderFieldwork, zeroProposalPartialRun } from "../helpers/incomplete-runs.js";
import { chunkCappedRun, realRunCopy, typedFieldRun } from "../helpers/real-run.js";
import {
  formatImageBytes,
  formatPdfBytes,
  formatSourceAdapters,
} from "../format-fixtures.js";

const visualSnapshotsEnabled = process.env.FIELDWORK_VISUAL_SNAPSHOTS !== "0";

test("review presents grounded vendor-renewal evidence and a durable decision", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/vendor-obligations/task.json", sourcePath: "examples/vendor-obligations/source.txt", root: await tempRoot("browser-vendor-renewal") });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url); await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.locator('[data-field="renewal.date"]').getByTestId("exact-excerpt")).toHaveText("Exact text match. This cannot resolve conflicting dates.");
    await expect(page.locator('[data-field="renewal.date"]').getByTestId("confidence-meter")).toHaveCount(0);
    const candidate = page.getByRole("button", { name: /vendor\.name .*fieldwork-deterministic-v1/ });
    await candidate.click();
    const reviewField = page.locator('[data-field="vendor.name"]');
    // Survey 2.3.0's return control is the painted mark itself — a real target
    // the width of the highlighted phrase, carrying role=button and tabindex.
    const highlight = page.getByRole("button", { name: /Highlighted for vendor\.name/ });
    await expect(highlight).toBeVisible();
    await expect(highlight).toHaveAttribute("data-review-state", "review");
    await highlight.focus();
    await expect(highlight).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(candidate).toBeFocused();
    await reviewField.getByTestId("use-proposed").click();
    await expect(page.getByLabel("Fieldwork status")).toContainText("Saved");
    await expect(reviewField.getByTestId("decided-chip")).toHaveText("Accepted");
    await expect(highlight).toHaveAttribute("data-review-state", "accepted");
    await page.reload();
    await expect(highlight).toHaveAttribute("data-review-state", "accepted");
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.locator('[data-field="vendor.name"]').getByTestId("decided-chip")).toHaveText("Accepted");
    await expect(page.locator('[data-field="renewal.date"]').getByTestId("exact-excerpt")).toContainText("conflicting dates");
    await expect(page.locator('[data-field="renewal.date"]').getByTestId("decided-chip")).toHaveText("Needs review");
    // Native select text/chevrons can vary slightly across otherwise identical
    // Chromium captures. Keep the allowance well below 0.1% of this full-page
    // image while structural and interaction assertions verify the controls.
    if (visualSnapshotsEnabled) {
      await expect(page).toHaveScreenshot("fieldwork-review.png", { fullPage: true, maxDiffPixels: 1_500 });
    }
  } finally { await server.close(); }
});

test("an unverified source or a different extractor cannot inherit the exact match label", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/vendor-obligations/task.json", sourcePath: "examples/vendor-obligations/source.txt", root: await tempRoot("browser-match-label") });
  const server = await openRun(run.runDirectory);
  try {
    for (const fixture of ["unverified", "other-provider", "unbound", "digest-mismatch"]) {
      await page.route("**/api/v1/run", async route => {
        const response = await route.fetch();
        const body = await response.json();
        if (fixture === "unverified") body.inspector.sources[0].importProvenance = "unverified";
        if (fixture === "other-provider") body.inspector.candidates.forEach((candidate: { provider: string }) => { candidate.provider = "model-provider"; });
        if (fixture === "unbound") delete body.review.extractionImport;
        if (fixture === "digest-mismatch") body.inspector.sources[0].actualDigest = "0".repeat(64);
        await route.fulfill({ response, json: body });
      }, { times: 1 });
      await page.goto(server.url);
      const date = page.locator('[data-field="renewal.date"]');
      await expect(date.getByTestId("confidence-meter")).toBeVisible();
      await expect(date.getByTestId("exact-excerpt")).toHaveCount(0);
    }
  } finally { await server.close(); }
});

test("a reviewer can decide every field, including typed ones, and export", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-full-review"),
  });
  const server = await openRun(run.runDirectory);
  const mutations: number[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/api/v1/review")) mutations.push(response.status());
  });
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const fields = await page.getByTestId("review-field")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-field")));
    // number and date fields were permanently undecidable: the click emitted no
    // request at all, so `export` could never be reached through the UI.
    expect(fields).toContain("commercial.annualFeeUsd");
    expect(fields).toContain("renewal.date");
    for (const field of fields) {
      const card = page.locator(`[data-field="${field}"]`);
      await card.getByTestId("use-proposed").click();
      await expect(card.getByTestId("decided-chip")).toHaveText("Accepted");
    }
    await expect(page.getByLabel("Fieldwork status")).toContainText("Saved");
    // One accepted mutation per decision: no decision may be silently dropped,
    // and none may be rejected as a spurious append-only conflict.
    expect(mutations).toEqual(fields.map(() => 200));
    await page.reload();
    await expect(page.getByTestId("decided-chip").first()).toHaveText("Accepted");
    await expect(page.getByTestId("decided-chip")).toHaveCount(fields.length);
    const { bundle: exported } = await reviewedExport(run.runDirectory);
    expect(exported.claims.map((claim) => claim.fieldOrBehavior).sort()).toEqual([...fields].sort());
  } finally { await server.close(); }
});

test("one 1440x900 frame carries the document, the evidence, and an open decision", async ({ page }) => {
  // The measured failure this replaces: a single fixed-width column at every
  // viewport, 4245px tall for seven fields, whose first screen reached a filter
  // bar and never a decision.
  await page.setViewportSize({ width: 1440, height: 900 });
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-first-screen"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const frame = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const source = box(".fieldwork-column-source");
      const review = box(".fieldwork-column-review");
      const document_ = box(".inspector-source pre");
      const highlights = [...document.querySelectorAll(".inspector-source mark")];
      const decision = box('[data-testid="use-proposed"]');
      return {
        sideBySide: source.right <= review.left + 1,
        documentTop: document_.top,
        documentShare: (document_.width * Math.min(document_.height, 900 - document_.top)) / (1440 * 900),
        highlightsInFrame: highlights.filter((mark) => mark.getBoundingClientRect().bottom <= 900).length,
        progressBottom: box(".rhead .progress").bottom,
        decisionBottom: decision.bottom,
        pageHeight: document.body.scrollHeight,
      };
    });
    expect(frame.sideBySide).toBe(true);
    // The document, its highlights, how far the review has got, and a decision
    // the reviewer can actually take — all above the fold.
    expect(frame.documentTop).toBeLessThan(400);
    expect(frame.highlightsInFrame).toBeGreaterThanOrEqual(7);
    expect(frame.progressBottom).toBeLessThan(900);
    expect(frame.decisionBottom).toBeLessThan(900);
    // The document was 3.5% of the screen. It is now the left column's subject.
    expect(frame.documentShare).toBeGreaterThan(0.15);
    expect(frame.pageHeight).toBeLessThan(3_000);
    // The frame itself is the acceptance criterion, so it gets a baseline of
    // its own — a viewport capture, not a full-page scroll.
    if (visualSnapshotsEnabled) {
      await expect(page).toHaveScreenshot("fieldwork-review-frame.png", { maxDiffPixels: 1_500 });
    }
  } finally {
    await server.close();
  }
});

test("every fact carries its locator and links to the source highlight it came from", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-locator"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const provenance = await page.evaluate(() => [...document.querySelectorAll('[data-testid="proposed-excerpt"] .from')]
      .map((from) => {
        const link = from.querySelector("a");
        const href = link?.getAttribute("href") ?? "";
        return {
          text: from.textContent ?? "",
          href,
          resolves: href.startsWith("#") && Boolean(document.getElementById(href.slice(1))),
        };
      }));
    expect(provenance).toHaveLength(7);
    for (const entry of provenance) {
      // The exact locator was sixth inside a collapsed audit accordion.
      expect(entry.text).toMatch(/chars:\d+-\d+/);
      expect(entry.text).toContain("Vendor renewal review");
      // ...and the 64-hex digest that used to print here belongs in the record.
      expect(entry.text).not.toMatch(/[0-9a-f]{32,}/);
      // The href is Survey's published `highlightElementId`, which names the
      // per-candidate source anchor in the live inspector.
      expect(entry.resolves).toBe(true);
    }
    // The digest is still one hover away, and still whole in the audit record.
    await expect(page.locator(".fieldwork-document-digest")).toHaveAttribute("title", /[0-9a-f]{64}/);
    await page.getByTestId("audit-details").first().click();
    await expect(page.getByTestId("audit-details").first()).toContainText("Raw Source ID");
  } finally {
    await server.close();
  }
});

test("selecting a fact shows it in the document, and selecting a span shows the fact", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-selection"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const card = page.locator('[data-field="renewal.date"]');
    await card.locator(".excerpt .from a").click();
    await expect(page.locator("mark[data-fw-active]")).toHaveText(/Renewal date: 2027-04-01/);
    // The fragment link must never navigate: the launch capability is the hash.
    expect(new URL(page.url()).hash).toContain("cap=");

    await page.locator("mark", { hasText: "Hosting region: United States" }).click();
    await expect(page.locator('[data-testid="review-field"][data-fw-active]'))
      .toHaveAttribute("data-field", "data.hostingRegion");

    // Clicking the fact itself is the obvious way to ask where it came from, and
    // it was the one gesture that did nothing: the link ran document-to-queue,
    // and queue-to-document only through the small `from` link inside a card.
    const posture = page.locator('[data-field="renewal.posture"]');
    await posture.locator(".fname").click();
    await expect(page.locator('[data-testid="review-field"][data-fw-active]'))
      .toHaveAttribute("data-field", "renewal.posture");
    await expect(page.locator("mark[data-fw-active]")).toHaveText(/Renewal posture: automatic/);

    // ...but a control inside the card still owns its own click.
    await posture.getByTestId("use-proposed").click();
    await expect(posture.getByTestId("decided-chip")).toHaveText("Accepted");

    // A decision rebuilds the queue; the selection has to survive that.
    await card.getByTestId("use-proposed").click();
    await expect(card.getByTestId("decided-chip")).toHaveText("Accepted");
    await expect(page.locator('[data-testid="review-field"][data-fw-active]')).toHaveCount(1);
    // Release the keep-alive socket the decision opened, so closing the loopback
    // server does not sit out Node's idle timeout.
    await page.close();
  } finally {
    await server.close();
  }
});

test("could not confirm asks for its reason instead of dying silently", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-unconfirmed"),
  });
  const server = await openRun(run.runDirectory);
  const mutations: number[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/api/v1/review")) mutations.push(response.status());
  });
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    // The example is written around this decision: the security assurance names
    // a report that has not been delivered, and export stays refused until the
    // reviewer resolves it.
    const card = page.locator('[data-field="security.assurance"]');
    const note = card.getByTestId("reviewer-note");
    await expect(note).toBeHidden();

    // Survey requires a reason for this decision and renders the reason field
    // inside the collapsed audit accordion, so the button focused a hidden
    // textarea, reported validity on it, and did nothing a reviewer could see.
    await card.getByTestId("could-not-confirm").click();
    await expect(note).toBeVisible();
    expect(mutations).toEqual([]);
    await expect(card.getByTestId("decided-chip")).toHaveText("Needs review");

    await note.fill("2026 SOC 2 report has not been delivered.");
    await card.getByTestId("could-not-confirm").click();
    await expect(card.getByTestId("decided-chip")).toHaveText("Could not confirm");
    await expect(card).toHaveAttribute("data-decision", "could-not-confirm");
    expect(mutations.every((status) => status === 200)).toBe(true);
    await page.close();
  } finally {
    await server.close();
  }
});

test("a field reads as a field name, not as the identifier it is stored under", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-labels"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const labels = await page.locator('[data-testid="review-field"] .fname').allTextContents();
    // Survey's humanizeIdentifier renders these as `Commercial.Annual Fee Usd`.
    expect(labels).toEqual([
      "Vendor name",
      "Commercial annual fee (USD)",
      "Renewal date",
      "Renewal posture",
      "Renewal notice (days)",
      "Security assurance",
      "Data hosting region",
    ]);
    // No dotted path, no camelCase seam, no Title Case On Every Word.
    for (const label of labels) {
      expect(label).not.toContain(".");
      expect(label.replace(/\(USD\)|\(days\)/g, "")).not.toMatch(/[a-z] [A-Z]/);
    }
  } finally {
    await server.close();
  }
});

test("audit details reads as an audit trail, not a database dump", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-audit"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const card = page.locator('[data-field="vendor.name"]');
    // The Surface projection preview only renders once a decision exists — that
    // is the state that grew to 27 rows and a 2KB payload.
    await card.getByTestId("use-proposed").click();
    await expect(card.getByTestId("decided-chip")).toHaveText("Accepted");
    await card.getByTestId("audit-details").click();

    const audit = await card.evaluate((node) => {
      const details = node.querySelector('[data-testid="audit-details"]')!;
      for (const nested of details.querySelectorAll("details")) nested.setAttribute("open", "");
      const shown = (el: Element) => el.getClientRects().length > 0;
      const rows = [...details.querySelectorAll<HTMLElement>(".kv")];
      return {
        rendered: rows.length,
        visible: rows.filter(shown).map((row) => row.dataset.auditRow ?? ""),
        sections: [...details.querySelectorAll("[data-testid^='surface-']")]
          .filter(shown).map((section) => section.getAttribute("data-testid")),
      };
    });

    // Survey emits the rows; the host decides which a reviewer reads. Every
    // pruned row is either printed again under another label in the same
    // accordion, already on the face of the card, or a constant saying a thing
    // is absent. All of them stay whole in `fieldwork inspect` and the export.
    expect(audit.rendered).toBeGreaterThan(audit.visible.length);
    for (const gone of ["locator", "model", "extracted-at", "excerpt", "history"]) {
      expect(audit.visible).not.toContain(gone);
    }
    // What an audit trail is: the claim, the evidence, who decided and when.
    for (const kept of ["claim-id", "source-reference", "observed", "actor", "reviewed-at", "outcome", "checksum"]) {
      expect(audit.visible).toContain(kept);
    }
    // Each identifier survives exactly once, where it used to print two or three
    // times under "Raw Source ID", "Source Reference" and "Raw source ID".
    expect(audit.visible.filter((row) => row === "raw-source-id")).toHaveLength(1);
    expect(audit.visible.filter((row) => row === "extraction-id")).toHaveLength(1);
    // Two rows to report that no authority trace is present is not a record.
    expect(audit.sections).not.toContain("surface-authority-trace");
    expect(audit.sections).not.toContain("surface-candidate-history");
    expect(audit.sections).toContain("surface-review-event");
    await page.close();
  } finally {
    await server.close();
  }
});

test("the filter bar stays behind a disclosure until the queue needs it", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-filters"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    // Eight select elements filtering seven fields used to be the largest
    // visual mass on the screen.
    await expect(page.locator("select:visible")).toHaveCount(0);
    await page.getByRole("button", { name: "Filter evidence" }).click();
    await expect(page.locator(".inspector-filters select:visible")).toHaveCount(7);
    await page.getByRole("button", { name: "Find fields" }).click();
    await expect(page.getByTestId("queue-disposition")).toBeVisible();
    await page.getByRole("button", { name: "Filter evidence" }).click();
    await expect(page.locator(".inspector-filters select:visible")).toHaveCount(0);
  } finally {
    await server.close();
  }
});

test("the review surface resolves shared @kontourai/ui tokens", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-tokens"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const measured = await page.evaluate(() => {
      const read = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      const root = getComputedStyle(document.documentElement);
      const embed = read(".survey-workbench-embed");
      const mark = read(".inspector-source mark");
      const markElement = document.querySelector(".inspector-source mark")!;
      const anchorElement = document.querySelector(".highlight-anchor")!;
      return {
        rootBrand: root.getPropertyValue("--k-brand").trim(),
        shellBrand: read(".fieldwork-shell").getPropertyValue("--k-brand").trim(),
        embedBrand: embed.getPropertyValue("--k-brand").trim(),
        embedFont: embed.fontFamily,
        markBackground: mark.backgroundColor,
        markUnderline: mark.boxShadow,
        markRole: markElement.getAttribute("role"),
        markTabindex: markElement.getAttribute("tabindex"),
        anchorRole: anchorElement.getAttribute("role"),
        anchorTabindex: anchorElement.getAttribute("tabindex"),
        panelRadius: read(".panel").borderRadius,
        pageBackground: root.backgroundColor,
      };
    });
    // One brand across the page: the host shell, the Kontour shell tokens, and
    // the embedded Survey surface must all resolve the same value.
    expect(measured.embedBrand).not.toBe("");
    expect(measured.embedBrand).toBe(measured.shellBrand);
    expect(measured.shellBrand).toBe(measured.rootBrand);
    expect(measured.embedFont).toContain("Hanken Grotesk");
    // The grounded highlight is the product; it must actually be painted.
    expect(measured.markBackground).not.toBe("rgba(0, 0, 0, 0)");
    expect(measured.markBackground).not.toBe("transparent");
    expect(measured.markUnderline).not.toBe("none");
    // Survey 2.3.0: the painted mark is the focusable return control, and the
    // anchor the published highlight id names is an inert zero-width span.
    expect(measured.markRole).toBe("button");
    expect(measured.markTabindex).toBe("0");
    expect(measured.anchorRole).toBeNull();
    expect(measured.anchorTabindex).toBeNull();
    expect(measured.panelRadius).not.toBe("0px");
    expect(measured.pageBackground).not.toBe("rgba(0, 0, 0, 0)");
  } finally { await server.close(); }
});

test("the embed survives @kontourai/ui's unscoped global class names", async ({ page }) => {
  // `.progress`, `.empty` and `.eyebrow` are generic names that @kontourai/ui's
  // React primitives claim as unscoped globals and Survey's workbench uses for
  // different elements. This is a host-composition collision, not a Survey
  // defect: it is unaffected by survey#202/#203 and still live on survey 2.2.3.
  // Without src/browser/style.css's containment, ui's `.progress` collapses the
  // decided-count row to its own 8px determinate bar — with an opaque
  // background and a border — and the apply button overflows its container.
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-global-collisions"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const measured = await page.evaluate(() => {
      const el = (selector: string) => document.querySelector(selector);
      const progress = el(".survey-workbench-embed .progress")!;
      const apply = el(".survey-workbench-embed .apply")!;
      const style = getComputedStyle(progress);
      // A first-round `.val.current.empty` is hidden — the `New` chip already
      // says the field has no prior value. Force it back into flow before
      // measuring, or this assertion passes on a display:none element and stops
      // proving anything about ui's padding.
      const empty = el(".survey-workbench-embed .val.empty") as HTMLElement | null;
      if (empty) empty.style.display = "block";
      const eyebrow = el(".survey-workbench-embed .eyebrow");
      return {
        progressHeight: progress.getBoundingClientRect().height,
        progressBackground: style.backgroundColor,
        progressBorder: style.borderTopWidth,
        applyOverflow: apply.getBoundingClientRect().bottom - progress.getBoundingClientRect().bottom,
        emptyRendered: empty ? empty.getBoundingClientRect().height > 0 : false,
        emptyPadding: empty ? getComputedStyle(empty).padding : undefined,
        eyebrowFont: eyebrow ? getComputedStyle(eyebrow).fontFamily : undefined,
      };
    });
    // Survey's header row, not ui's 8px bar.
    expect(measured.progressHeight).toBeGreaterThan(24);
    expect(measured.progressBackground).toBe("rgba(0, 0, 0, 0)");
    expect(measured.progressBorder).toBe("0px");
    // The apply button must sit inside the row that holds it.
    expect(measured.applyOverflow).toBeLessThanOrEqual(0);
    expect(measured.emptyRendered).toBe(true);
    expect(measured.emptyPadding).toBe("0px");
    expect(measured.eyebrowFont).not.toMatch(/Mono/i);
  } finally {
    await server.close();
  }
});

test("a host can brand the selected run and inject bounded navigation", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/generic/task.json",
    sourcePath: "examples/generic/source.txt",
    root: await tempRoot("browser-host"),
  });
  const server = await openRun(run.runDirectory, {
    presentation: {
      apiVersion: "fieldwork.kontourai.io/v1",
      kind: "FieldworkHostPresentation",
      eyebrow: "Station",
      title: "Evidence review",
      theme: "light",
      navigation: [{ label: "Task overview", href: "https://station.kontourai.io/tasks/fixture" }],
      returnAction: { label: "Return to Station", href: "https://station.kontourai.io/" },
    },
  });
  try {
    await page.goto(server.url);
    await expect(page.getByRole("heading", { name: "Evidence review" })).toBeVisible();
    const navigation = page.getByRole("navigation", { name: "Host navigation" });
    await expect(navigation.getByRole("link", { name: "Task overview" }))
      .toHaveAttribute("href", "https://station.kontourai.io/tasks/fixture");
    await expect(navigation.getByRole("link", { name: "Return to Station" }))
      .toHaveAttribute("href", "https://station.kontourai.io/");
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
  } finally {
    await server.close();
  }
});

test("an explicitly allowed host origin can persist a non-editable proposed decision", async ({ page }) => {
  let fieldworkUrl = "";
  const host = createServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'self'; frame-src http://127.0.0.1:*",
    }).end(`<!doctype html><title>Host</title><iframe title="Hosted Fieldwork" src="${fieldworkUrl}"></iframe>`);
  });
  await new Promise<void>((resolvePromise, reject) => {
    host.once("error", reject);
    host.listen({ host: "127.0.0.1", port: 0 }, resolvePromise);
  });
  const address = host.address() as AddressInfo;
  const hostOrigin = `http://127.0.0.1:${address.port}`;
  const run = await runFieldwork({
    taskPath: "examples/generic/task.json",
    sourcePath: "examples/generic/source.txt",
    root: await tempRoot("browser-embedded-host"),
  });
  const fieldwork = await openRun(run.runDirectory, { embeddingOrigin: hostOrigin });
  fieldworkUrl = fieldwork.url;
  const mutations: number[] = [];
  page.on("response", (response) => {
    if (response.url().startsWith(fieldwork.baseUrl) && new URL(response.url()).pathname === "/api/v1/review") {
      mutations.push(response.status());
    }
  });
  const otherHost = createServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'self'; frame-src http://127.0.0.1:*",
    }).end(`<!doctype html><title>Other host</title><iframe title="Hosted Fieldwork" src="${fieldworkUrl}"></iframe>`);
  });
  await new Promise<void>((resolvePromise, reject) => {
    otherHost.once("error", reject);
    otherHost.listen({ host: "127.0.0.1", port: 0 }, resolvePromise);
  });
  const otherAddress = otherHost.address() as AddressInfo;
  const otherHostOrigin = `http://127.0.0.1:${otherAddress.port}`;
  try {
    const deniedFrameRequest = page.waitForRequest((request) => request.url().startsWith(fieldwork.baseUrl));
    await page.goto(otherHostOrigin);
    await deniedFrameRequest;
    expect(page.frames().some((frame) => frame.url().startsWith(fieldwork.baseUrl))).toBe(false);

    await page.goto(hostOrigin);
    const frame = page.frameLocator('iframe[title="Hosted Fieldwork"]');
    await expect(frame.getByRole("heading", { name: "Grounded review" })).toBeVisible();
    await expect(frame.getByTestId("review-workbench-shell")).toBeVisible();
    const reviewField = frame.locator('[data-field="record.status"]');
    // Envelope-imported Fieldwork proposals are intentionally non-editable: the
    // review action must persist the proposed value without an editor to read.
    await expect(reviewField.getByTestId("edit-proposed-value")).toHaveCount(0);
    await reviewField.getByTestId("use-proposed").click();
    await expect(reviewField.getByTestId("decided-chip")).toHaveText("Accepted");
    await expect(frame.getByLabel("Fieldwork status")).toContainText("Saved");
    expect(mutations).toEqual([200]);
  } finally {
    await fieldwork.close();
    await new Promise<void>((resolvePromise, reject) => {
      otherHost.close((error) => error ? reject(error) : resolvePromise());
    });
    await new Promise<void>((resolvePromise, reject) => {
      host.close((error) => error ? reject(error) : resolvePromise());
    });
  }
});

test("composed Survey workbench bounds and searches a thousand review items", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/generic/task.json",
    sourcePath: "examples/generic/source.txt",
    root: await tempRoot("browser-large-review"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.route("**/api/v1/run", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const template = body.review.snapshot.items[0];
      const items = Array.from({ length: 1_005 }, (_, index) => ({
        ...structuredClone(template),
        metadata: {
          ...structuredClone(template.metadata),
          name: `large-item-${String(index).padStart(4, "0")}`,
        },
        spec: {
          ...structuredClone(template.spec),
          target: index === 1_004 ? "needle-field" : `large.field.${index}`,
        },
      }));
      body.review.snapshot = {
        ...body.review.snapshot,
        items,
        activeItemName: items[0].metadata.name,
      };
      body.review.items = items;
      // These items are synthesized for scale, so they cannot match the run's
      // extraction import, and the workbench rightly refuses a queue checked
      // against it. Dropping the import leaves the queue unverified instead.
      delete body.review.extractionImport;
      await route.fulfill({ response, json: body });
    });
    await page.goto(server.url);
    await expect(page.getByTestId("review-field")).toHaveCount(50);
    // A long queue is the case where filtering is the only way through, so the
    // disclosure opens itself rather than hiding the only usable control.
    await expect(page.getByTestId("queue-disposition")).toBeVisible();
    await expect(page.getByText("1–50 of 1005")).toBeVisible();
    await page.getByTestId("queue-search").fill("needle");
    await expect(page.getByTestId("review-field")).toHaveCount(1);
    await expect(page.locator('[data-field="needle-field"]')).toBeVisible();
  } finally {
    await server.close();
  }
});

const STATION_PRESENTATION = {
  apiVersion: "fieldwork.kontourai.io/v1", kind: "FieldworkHostPresentation",
  eyebrow: "Station", title: "Fieldwork review", theme: "dark", navigation: [],
} as const;

test("the header fits every width a host frame can have", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/vendor-obligations/task.json", sourcePath: "examples/vendor-obligations/source.txt", root: await tempRoot("browser-header-widths") });
  const server = await openRun(run.runDirectory, { presentation: STATION_PRESENTATION });
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    for (const width of [332, 390, 701, 816, 1000, 1080, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const measured = await page.evaluate(() => {
        const text = document.createRange();
        text.selectNodeContents(document.querySelector(".topbar h1")!);
        const title = text.getBoundingClientRect(), run = document.querySelector(".topbar-meta")!.getBoundingClientRect();
        const heads = [...document.querySelectorAll(".panel-head")].map((head) => {
          const name = head.querySelector("h2")!.getBoundingClientRect(), count = head.querySelector(":scope > span")!.getBoundingClientRect();
          return count.left - name.right;
        });
        return { clear: title.right <= run.left || title.bottom <= run.top, heads, spill: document.documentElement.scrollWidth - innerWidth };
      });
      expect(measured.clear, `title clear of the run at ${width}px`).toBe(true);
      for (const gap of measured.heads) expect(gap, `count beside its title at ${width}px`).toBeLessThanOrEqual(12);
      expect(measured.spill, `no sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
    // The readable name stands in for the ref, which stays one hover away.
    await expect(page.locator(".topbar-meta")).toContainText(/Vendor renewal review · [0-9a-f]{8}$/);
    await expect(page.locator(".topbar-meta [title]")).toHaveAttribute("title", /^fieldwork-run:v1:/);
  } finally { await server.close(); }
});

test("an open review follows its host's theme and ignores everything else", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot("browser-host-theme") });
  let fieldworkUrl = "";
  const host = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(`<!doctype html><title>Host</title><iframe title="Hosted Fieldwork" style="width:900px;height:700px" src="${fieldworkUrl}"></iframe>`);
  });
  await new Promise<void>((resolvePromise) => { host.listen({ host: "127.0.0.1", port: 0 }, resolvePromise); });
  const origin = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
  const fieldwork = await openRun(run.runDirectory, { embeddingOrigin: origin, presentation: STATION_PRESENTATION });
  fieldworkUrl = fieldwork.url;
  const tell = (message: unknown) => page.evaluate((data) => {
    document.querySelector("iframe")!.contentWindow!.postMessage(data, "*");
  }, message);
  try {
    await page.goto(origin);
    const frame = page.frameLocator('iframe[title="Hosted Fieldwork"]');
    const shell = frame.getByRole("main");
    await expect(shell).toHaveAttribute("data-theme", "dark");
    const field = frame.locator('[data-field="record.status"]');
    await field.getByTestId("use-proposed").click();
    await expect(field.getByTestId("decided-chip")).toHaveText("Accepted");

    await tell({ kind: "FieldworkHostTheme", theme: "light" });
    await expect(shell).toHaveAttribute("data-theme", "light");
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(field.getByTestId("decided-chip")).toHaveText("Accepted");

    for (const ignored of [{ kind: "FieldworkHostTheme", theme: "sepia" }, { theme: "dark" }, null, "dark"]) await tell(ignored);
    // The review's own window is not its host.
    await shell.evaluate(() => { window.postMessage({ kind: "FieldworkHostTheme", theme: "dark" }, "*"); });
    await tell({ kind: "FieldworkHostTheme", theme: "light" });
    await expect(shell).toHaveAttribute("data-theme", "light");
  } finally {
    await fieldwork.close();
    await new Promise((resolvePromise) => { host.close(resolvePromise); });
  }
});

test("review has a responsive mobile layout and optional visual baseline", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const run = await runFieldwork({ taskPath: "examples/vendor-obligations/task.json", sourcePath: "examples/vendor-obligations/source.txt", root: await tempRoot("browser-mobile-vendor-renewal") });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url); await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.getByTestId("review-field")).toHaveCount(7);
    const primary = [page.getByTestId("keep-current").first(), page.getByTestId("use-proposed").first()];
    for (const control of primary) {
      await expect(control).toBeVisible();
      const visual = await control.evaluate((node) => ({ background: getComputedStyle(node).backgroundColor, box: node.getBoundingClientRect().toJSON() }));
      expect(visual.background).not.toBe("rgba(0, 0, 0, 0)"); expect(visual.background).not.toBe("transparent");
      expect(visual.box.x).toBeGreaterThanOrEqual(0); expect(visual.box.x + visual.box.width).toBeLessThanOrEqual(390);
    }
    await expect(page.getByTestId("could-not-confirm").first()).toBeVisible();
    const geometry = await page.evaluate(() => { const copy = document.querySelector(".topbar-copy")!.getBoundingClientRect(), meta = document.querySelector(".topbar-meta")!.getBoundingClientRect(); return { body: document.body.scrollWidth === document.body.clientWidth, doc: document.documentElement.scrollWidth === document.documentElement.clientWidth, overlap: !(copy.bottom <= meta.top || meta.bottom <= copy.top || copy.right <= meta.left || meta.right <= copy.left), brand: getComputedStyle(document.documentElement).getPropertyValue("--k-brand").trim(), topbar: getComputedStyle(document.querySelector(".topbar")!).backgroundColor }; });
    expect(geometry.body).toBe(true); expect(geometry.doc).toBe(true); expect(geometry.overlap).toBe(false); expect(geometry.brand).not.toBe(""); expect(geometry.topbar).not.toBe("rgba(0, 0, 0, 0)");
    // Stacked, not side by side, and in the same order the story is told: the
    // document first, bounded so it cannot push the queue off the page.
    const stacked = await page.evaluate(() => {
      const source = document.querySelector(".fieldwork-column-source")!.getBoundingClientRect();
      const review = document.querySelector(".fieldwork-column-review")!.getBoundingClientRect();
      const prepared = document.querySelector(".inspector-source pre")!;
      return { order: source.bottom <= review.top + 1, boundedDocument: prepared.getBoundingClientRect().height <= 844 * 0.5 };
    });
    expect(stacked.order).toBe(true);
    expect(stacked.boundedDocument).toBe(true);
    if (visualSnapshotsEnabled) {
      await expect(page).toHaveScreenshot("fieldwork-review-mobile.png", { fullPage: true, maxDiffPixels: 500 });
    }
  }
  finally { await server.close(); }
});

test("a stale page surfaces the conflict and reconciles to server-owned review state", async ({ browser }) => {
  const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot("browser-conflict") });
  const server = await openRun(run.runDirectory);
  const context = await browser.newContext();
  const first = await context.newPage(), stale = await context.newPage();
  try {
    await Promise.all([first.goto(server.url), stale.goto(server.url)]);
    await Promise.all([
      expect(first.getByTestId("review-workbench-shell")).toBeVisible(),
      expect(stale.getByTestId("review-workbench-shell")).toBeVisible()
    ]);
    await first.getByTestId("use-proposed").click();
    await expect(first.getByLabel("Fieldwork status")).toContainText("Saved");
    await stale.getByTestId("wrong-toggle").check();
    await stale.getByTestId("use-proposed").click();
    await expect(stale.getByLabel("Fieldwork status")).toContainText("changed elsewhere");
    await expect(stale.getByTestId("decided-chip")).toContainText("Accepted");
  } finally {
    await context.close();
    await server.close();
  }
});

test("format-native PDF and OCR context is visible in the shared inspector", async ({ page }) => {
  const sourceRoot = await mkdtemp(join(tmpdir(), "fieldwork-format-browser-"));
  const pdfPath = join(sourceRoot, "source.pdf");
  const imagePath = join(sourceRoot, "source.png");
  await writeFile(pdfPath, formatPdfBytes);
  await writeFile(imagePath, formatImageBytes);

  const pdfRun = await runFieldwork({
    taskPath: "conformance/formats/task.json",
    sourcePath: pdfPath,
    sourceAdapters: formatSourceAdapters,
    root: await tempRoot("browser-format-pdf"),
  });
  const pdfServer = await openRun(pdfRun.runDirectory);
  try {
    await page.goto(pdfServer.url);
    const candidate = page.getByRole("button", {
      name: /record\.status .*PDF page 2 .*1 layout element .*1 table cell/,
    });
    await expect(candidate).toBeVisible();
    await expect(page.getByLabel(/Prepared source for fieldwork-import:format-conformance/))
      .toContainText("Status: Active");
    if (visualSnapshotsEnabled) {
      await expect(page).toHaveScreenshot("fieldwork-format-inspection.png", {
        fullPage: true,
        maxDiffPixels: 1_500,
      });
    }
  } finally {
    await pdfServer.close();
  }

  const imageRun = await runFieldwork({
    taskPath: "conformance/formats/task.json",
    sourcePath: imagePath,
    sourceAdapters: formatSourceAdapters,
    root: await tempRoot("browser-format-image"),
  });
  const imageServer = await openRun(imageRun.runDirectory);
  try {
    await page.goto(imageServer.url);
    await expect(page.getByRole("button", { name: /record\.status .*OCR-derived/ })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Prepared text is OCR-derived");
  } finally {
    await imageServer.close();
  }
});

/**
 * Builds a real recheck round: the shipped vendor-renewal brief, then its
 * amended revision, run through `recheckFieldwork` exactly as the CLI does. The
 * only substitution is the Lookout check itself, because a genuine one needs a
 * registered HTTPS source. Everything the screen reads — the semantic-transition
 * metadata, the current/proposed candidate pair, the Forage snapshot refs — is
 * what the shipped command produces.
 */
async function recheckedRun(
  label: string,
  bodies?: { readonly prior: string; readonly current: string },
): Promise<{ runDirectory: string; itemCount: number }> {
  const root = await tempRoot(label);
  const snapshotRoot = join(root, "snapshots");
  const store = createFilesystemSnapshotStore({ root: snapshotRoot });
  const task = JSON.parse(await readFile("examples/vendor-obligations/task.json", "utf8"));
  const snapshot = (body: string, fetchedAt: string): Snapshot => ({
    sourceId: "northstar-renewal-brief",
    url: "https://example.invalid/vendor-renewal",
    status: 200,
    fetchedAt,
    body,
    bodyHash: createHash("sha256").update(body).digest("hex"),
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
  const prior = snapshot(bodies?.prior ?? await readFile("examples/vendor-obligations/source.txt", "utf8"), "2026-07-25T08:00:00.000Z");
  const current = snapshot(bodies?.current ?? await readFile("examples/vendor-obligations/source-revised.txt", "utf8"), "2026-07-25T09:00:00.000Z");
  await store.put(prior);
  const priorRef = buildSnapshotSourceRef(prior), currentRef = buildSnapshotSourceRef(current);
  const first = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    snapshotRef: priorRef,
    snapshotRoot,
    root: join(root, "runs"),
  });
  const recheck = await recheckFieldwork({
    source: {
      id: "northstar-renewal-brief",
      url: "https://example.invalid/vendor-renewal",
      kind: "web-page",
      cadenceHint: "manual",
      renderPolicy: "never",
      targetSchema: task.spec.traverse.targetSchema,
    },
    priorRunDirectory: first.runDirectory,
    taskPath: "examples/vendor-obligations/task.json",
    root: join(root, "runs"),
    observationRoot: join(root, "observations"),
    snapshotRoot,
    acquisition: {
      check: async () => {
        await store.put(current);
        return {
        sourceId: "northstar-renewal-brief",
        sourceUrl: "https://example.invalid/vendor-renewal",
        checkedAt: "2026-07-25T09:00:30.000Z",
        warnings: [],
        kind: "changed",
        priorSnapshotRef: priorRef,
        currentSnapshotRef: currentRef,
        changeBasis: "hash",
        };
      },
    },
  });
  if (!recheck.run) throw new Error(`recheck produced no run (${recheck.classification})`);
  return { runDirectory: recheck.run.runDirectory, itemCount: recheck.review.itemCount };
}

test("a recheck round says what changed, and shows it in the document", async ({ page }) => {
  const { runDirectory, itemCount } = await recheckedRun("browser-recheck");
  const server = await openRun(runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();

    // One changed field is one item, so two fields are two decisions. Lookout
    // used to raise a second, provenance-changed item for each.
    expect(itemCount).toBe(2);
    const summary = page.getByTestId("recheck-summary");
    await expect(summary).toContainText("The source moved");
    await expect(summary).toContainText("2 fields changed");
    await expect(summary).toContainText("2 items to re-decide");
    // The one fact a reviewer asks first: when did I last look at this?
    await expect(summary).toContainText(/Captured .+, previously .+/);

    // The panel badge used to count the new extraction's seven proposals, not
    // the items in the queue beside it.
    await expect(page.locator(".fieldwork-column-review .panel-head")).toContainText("2");
    await expect(page.locator(".fieldwork-column-review .panel-head")).toContainText("What changed");
    await expect(page.locator(".fieldwork-document-meta")).toContainText("2 of 7 spans changed");

    // Each item says why it is here, and there is one per field.
    const kinds = await page.locator('[data-testid="review-field"] .fkind').allTextContents();
    expect(kinds).toEqual(["Value changed", "Value changed"]);

    // The document has to answer "which of these seven spans moved".
    const spans = await page.evaluate(() => [...document.querySelectorAll(".inspector-source mark")]
      .map((mark) => ({ text: mark.textContent ?? "", changed: mark.hasAttribute("data-fw-changed") })));
    expect(spans).toHaveLength(7);
    expect(spans.filter((span) => span.changed).map((span) => span.text)).toEqual([
      "Annual renewal fee USD: 52500",
      "Notice period days: 60",
    ]);

    // Stage 3's provenance link joined the two surfaces on review-item identity.
    // A recheck round's items are Lookout's and the inspector's are the new
    // extraction's, so every link resolved to nothing and the label fell back to
    // the raw 200-character Forage ref.
    const provenance = await page.evaluate(() => [...document.querySelectorAll('[data-testid="proposed-excerpt"] .from')]
      .map((from) => {
        const href = from.querySelector("a")?.getAttribute("href") ?? "";
        return { text: from.textContent ?? "", href, resolves: href.startsWith("#") && Boolean(document.getElementById(href.slice(1))) };
      }));
    expect(provenance).toHaveLength(2);
    for (const entry of provenance) {
      expect(entry.resolves).toBe(true);
      expect(entry.text).toContain("Northstar renewal brief");
      expect(entry.text).toMatch(/chars:\d+-\d+/);
      // No sha256, no percent-encoded url, no fetchedAt.
      expect(entry.text).not.toMatch(/[0-9a-f]{32,}|%3A|sha256/);
    }
  } finally {
    await server.close();
  }
});

/* When the new extraction states one field twice, the field path alone cannot
   say which span a recheck card's proposed value came from. Before fieldwork#138
   every card for the field linked to the field's last span, so the 52500 cards
   jumped to the historical 48000 line while their label read the header's
   locator. Each card has to link to its own proposed candidate's span. */
test("a recheck card links to its own proposed span when the field has two", async ({ page }) => {
  const brief = await readFile("examples/vendor-obligations/source.txt", "utf8");
  // Enough filler that the historical line lands in a later Traverse chunk,
  // where the deterministic provider proposes the fee a second time.
  const filler = "Filler paragraph for chunking.\n".repeat(600);
  const { runDirectory } = await recheckedRun("browser-recheck-two-spans", {
    prior: `${brief}${filler}`,
    current: `${brief.replace("Annual renewal fee USD: 48000", "Annual renewal fee USD: 52500")}${filler}Historical note. Annual renewal fee USD: 48000\n`,
  });
  const server = await openRun(runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const cards = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="review-field"]')]
      .filter((card) => card.dataset.field === "commercial.annualFeeUsd")
      .map((card) => {
        const from = card.querySelector('[data-testid="proposed-excerpt"] .from');
        const id = from?.querySelector("a")?.getAttribute("href")?.slice(1) ?? "";
        return {
          itemName: card.dataset.itemName ?? "",
          locator: /chars:\d+-\d+/.exec(from?.textContent ?? "")?.[0],
          linked: id ? document.querySelector(`mark[data-highlight-return-to~="${id}"]`)?.textContent ?? "" : "",
        };
      }));
    // The value change proposes the header's 52500; the added item proposes
    // the historical 48000.
    expect(cards.map((card) => card.linked).sort()).toEqual([
      "Annual renewal fee USD: 48000",
      "Annual renewal fee USD: 52500",
    ]);
    const spanOf = (text: string) => {
      const start = `${brief.replace("48000", "52500")}${filler}Historical note. Annual renewal fee USD: 48000\n`.indexOf(text);
      return `chars:${start}-${start + text.length}`;
    };
    for (const card of cards) {
      // The link lands where the card's own label says it does.
      expect(card.locator).toBe(card.linked.endsWith("52500")
        ? spanOf("Annual renewal fee USD: 52500")
        : spanOf("Annual renewal fee USD: 48000"));
      // Following the link selects that same span, not the field's other one.
      await page.locator(`[data-testid="review-field"][data-item-name="${card.itemName}"] .excerpt .from a`).click();
      await expect(page.locator("mark[data-fw-active]")).toHaveText(card.linked);
    }
    await page.close();
  } finally {
    await server.close();
  }
});

/* The dead end fieldwork#59 recorded: every item of a recheck round decided in
   the browser, four HTTP 200s, decisions surviving a reload — and then `export`
   refusing, because it rebuilt its items from the new extraction's seven
   proposals instead of the four the reviewer actually decided. */
test("a decided recheck round exports a receipt of the round", async ({ page }) => {
  const { runDirectory, itemCount } = await recheckedRun("browser-recheck-export");
  const server = await openRun(runDirectory);
  const mutations: number[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/api/v1/review")) mutations.push(response.status());
  });
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const items = await page.getByTestId("review-field")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-item-name")!));
    expect(items).toHaveLength(itemCount);
    for (const item of items) {
      const card = page.locator(`[data-item-name="${item}"][data-testid="review-field"]`);
      await card.getByTestId("use-proposed").click();
      await expect(card.getByTestId("decided-chip")).toHaveText("Accepted");
    }
    // One accepted mutation per decision: no decision may be dropped, and none
    // may be rejected as a spurious append-only conflict.
    await expect.poll(() => mutations.length).toBe(itemCount);
    expect(mutations).toEqual(items.map(() => 200));
    await page.reload();
    await expect(page.getByTestId("decided-chip")).toHaveCount(itemCount);

    const exported = (await reviewedExport(runDirectory)).bundle as unknown as {
      claims: { id: string; fieldOrBehavior: string; value: unknown }[];
      evidence: { claimId: string; method: string; excerptOrSummary?: string; metadata?: { producer?: Record<string, Record<string, string>> } }[];
    };
    // The round, not the document: the new extraction still carries seven
    // proposals, and five of them were never re-decided.
    expect(exported.claims).toHaveLength(itemCount);
    expect([...new Set(exported.claims.map((claim) => claim.fieldOrBehavior))].sort())
      .toEqual(["commercial.annualFeeUsd", "renewal.noticeDays"]);
    for (const claim of exported.claims) {
      const sourceEvidence = exported.evidence.filter((entry) => entry.claimId === claim.id && entry.method === "extraction"
        && entry.metadata?.producer?.["fieldwork.kontourai.io/recheck-round"] !== undefined);
      expect(sourceEvidence).toHaveLength(1);
      const evidence = sourceEvidence[0]!;
      const round = evidence.metadata?.producer?.["fieldwork.kontourai.io/recheck-round"];
      expect(round?.evidenceObservation).toBe("current");
      expect(round?.priorObservationId).not.toBe(round?.currentObservationId);
      expect(evidence.excerptOrSummary).toContain(String(claim.value));
    }
  } finally { await server.close(); }
});

test("a value a partial prior never read is labelled newly seen, not new or merely changed", async ({ page }) => {
  const result = await recheckAfterPartialPrior("browser");
  const server = await openRun(result.run!.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.locator('[data-testid="review-field"] .fkind')).toHaveText(["Newly seen"]);
  } finally {
    await server.close();
  }
});

test("a first round is not dressed as a recheck", async ({ page }) => {
  const run = await runFieldwork({
    taskPath: "examples/vendor-obligations/task.json",
    sourcePath: "examples/vendor-obligations/source.txt",
    root: await tempRoot("browser-first-round"),
  });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.getByTestId("recheck-summary")).toHaveCount(0);
    await expect(page.locator(".fieldwork-column-review .panel-head")).toContainText("Facts to decide");
    await expect(page.locator(".fieldwork-document-meta")).toContainText("7 grounded spans");
    // Nothing is dimmed when every span is news.
    await expect(page.locator(".inspector-source mark[data-fw-changed]")).toHaveCount(0);
    // "Current — Not set" is what the `New` chip already says.
    await expect(page.locator(".val.current:visible")).toHaveCount(0);
    await expect(page.locator('[data-testid="review-field"] .fkind').first()).toHaveText("New");
  } finally {
    await server.close();
  }
});

test("a partial run that proposed values says what it did not read before anything is decided", async ({ page }) => {
  const run = await partialRunWithProposals("browser");
  const server = await openRun(run);
  try {
    await page.goto(server.url);
    const notice = page.getByTestId("extraction-incomplete");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Extraction incomplete: a provider call failed.");
    await expect(notice).toContainText("1 of 2 chunks not read in full.");
    await expect(notice).toContainText("cannot be exported as reviewed");
    // The values it did propose are still reviewable.
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.getByTestId("review-field")).toHaveCount(1);
    await expect(page.getByLabel("Fieldwork status")).toContainText("Extraction incomplete");
    await expect(page.getByLabel("Fieldwork status")).not.toContainText("ready");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(notice).toBeVisible();
    const box = await notice.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  } finally { await server.close(); }
});

test("a complete run shows no extraction notice", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot("browser-complete-notice") });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    await expect(page.getByTestId("extraction-incomplete")).toHaveCount(0);
    await expect(page.getByLabel("Fieldwork status")).toContainText("StatusReady");
  } finally { await server.close(); }
});

test("a run that stopped short before proposing anything says so, not that a filter matched nothing", async ({ page }) => {
  const run = await zeroProposalPartialRun("browser");
  const server = await openRun(run);
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("extraction-incomplete")).toContainText("Extraction incomplete: the run was cancelled.");
    await expect(page.getByTestId("no-values-proposed")).toHaveText("No values were proposed: extraction stopped short (the run was cancelled).");
    await expect(page.getByText("No review fields match")).toHaveCount(0);
    await expect(page.getByText("No candidates match these filters")).toBeHidden();
    await expect(page.getByTestId("review-workbench-shell")).toHaveCount(0);
    await expect(page.getByLabel("Fieldwork status")).toContainText("Extraction incomplete");
    await expect(page.getByLabel("Fieldwork status")).not.toContainText("save as you go");
    await expect(page.getByLabel("Fieldwork status")).not.toContainText("ready");
  } finally { await server.close(); }
});

test("a run from an older Fieldwork opens with a blocking notice instead of a review queue", async ({ page }) => {
  const run = await runFromOlderFieldwork("browser");
  const server = await openRun(run);
  try {
    await page.goto(server.url);
    const blocked = page.getByTestId("review-blocked");
    await expect(blocked).toBeVisible();
    await expect(blocked).toContainText("created by an older Fieldwork");
    await expect(blocked).toContainText("re-run the source");
    await expect(page.getByTestId("review-workbench-shell")).toHaveCount(0);
    await expect(page.getByTestId("use-proposed")).toHaveCount(0);
    // Nothing on the page may count facts left to decide on a closed review.
    await expect(page.locator(".fieldwork-column-review .panel-head > span")).toHaveText("0");
    await expect(page.getByLabel("Fieldwork status")).toContainText("Review closed");
    await expect(page.getByLabel("Fieldwork status")).not.toContainText("ready");
  } finally { await server.close(); }
});

/* Survey 7: a conflict card lists every proposed value and lets the reviewer
   choose one. The choice persists through the server, every value stays on the
   card marked chosen or not, and the queue is checked against its extraction
   import rather than flagged unverified. */
for (const viewport of [{ label: "desktop", width: 1280, height: 800 }, { label: "mobile", width: 390, height: 844 }]) {
  test(`a reviewer chooses one value of a conflict on ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const root = await tempRoot(`browser-conflict-choice-${viewport.label}`);
    const sourcePath = join(root, "source.txt");
    // Two chunks, each stating a different status: one conflict item.
    await writeFile(sourcePath, `Status: Active\n${"filler line of text.\n".repeat(700)}Status: Paused\n`);
    const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath, root });
    const server = await openRun(run.runDirectory);
    try {
      await page.goto(server.url);
      await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
      await expect(page.getByTestId("queue-attestation")).toHaveCount(0);
      const card = page.locator('[data-field="record.status"]');
      await expect(card.getByTestId("conflicting-value")).toHaveCount(2);
      await card.getByRole("button", { name: /^Use Paused for / }).click();
      await expect(page.getByLabel("Fieldwork status")).toContainText("Saved");
      await page.reload();
      await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
      const reloaded = page.locator('[data-field="record.status"]');
      await expect(reloaded.getByTestId("decided-chip")).toHaveText("Chose 1 of 2 values");
      await expect(reloaded.locator('[data-testid="conflicting-value"][data-chosen="true"]')).toContainText("Paused");
      await expect(reloaded.locator('[data-testid="conflicting-value"][data-chosen="false"]')).toContainText("Active");
      await expect(page.getByTestId("queue-attestation")).toHaveCount(0);
      const width = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      expect(width).toBe(true);
      const { bundle } = await reviewedExport(run.runDirectory);
      expect(bundle.claims.map((claim) => [claim.fieldOrBehavior, claim.value])).toEqual([["record.status", "Paused"]]);
    } finally { await server.close(); }
  });
}

test("a proposed value that does not match its field's type says so on its card and above the queue", async ({ page }) => {
  // The model's answers as the real run recorded them (fieldwork#170), in the
  // spellings Traverse does not rewrite: a number field as the text "2.10", a
  // date field in the document's numeric wording.
  const server = await openRun(await typedFieldRun("browser"));
  try {
    await page.goto(server.url);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const version = page.locator('[data-field="doc.versionNumber"]');
    await expect(version.getByTestId("proposed-value")).toHaveText("2.10 (text, not a number)");
    await expect(page.locator('[data-field="doc.publicationDate"]').getByTestId("proposed-value")).toHaveText("14/03/2026 (not a YYYY-MM-DD date)");
    // A value that matches its field is shown as it was.
    await expect(page.locator('[data-field="doc.title"]').getByTestId("proposed-value")).toHaveText("Harbor Telemetry Exchange Format");
    const notice = page.getByTestId("schema-mismatch");
    await expect(notice).toContainText("2 proposed values do not match the field's type.");
    await expect(notice).toContainText("Doc version number");
    await expect(notice).toContainText("Doc publication date");
    await expect(notice).toContainText("exported as a disputed claim (schema-mismatch)");
    // Accepting is still the reviewer's call, and the card keeps saying what was accepted.
    await version.getByTestId("use-proposed").click();
    await expect(version.getByTestId("decided-chip")).toHaveText("Accepted");
    await expect(version.getByTestId("proposed-value")).toHaveText("2.10 (text, not a number)");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(notice).toBeVisible();
    const box = await notice.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBeTruthy();
    await expect(version.getByTestId("proposed-value")).toBeVisible();
  } finally {
    await server.close();
  }
});

test("the run a real model produced shows the type warning on its decided card", async ({ page }) => {
  const runDirectory = await realRunCopy("browser");
  const original = await readFile(join(runDirectory, "run.json"));
  const server = await openRun(runDirectory);
  try {
    await page.goto(server.url);
    const blocked = page.getByTestId("review-blocked");
    await expect(blocked).toContainText("Upgrade this run to continue review.");
    await expect(page.getByTestId("review-workbench-shell")).toHaveCount(0);
    const response = page.waitForResponse((entry) => entry.url().includes("/api/v1/upgrade") && entry.request().method() === "POST");
    await page.getByRole("button", { name: "Upgrade run" }).click();
    expect((await response).ok()).toBe(true);
    await expect(blocked).toHaveCount(0);
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    expect(await readFile(join(runDirectory, "legacy-run-v1.json"))).toEqual(original);
    await expect(page.locator('[data-field="doc.versionNumber"]').getByTestId("proposed-value")).toHaveText("2.1 (text, not a number)");
    await expect(page.getByTestId("schema-mismatch")).toContainText("1 proposed value does not match the field's type.");
    await expect(page.locator('[data-field="doc.editorCount"]').getByTestId("proposed-value")).toHaveText("3");
  } finally {
    await server.close();
  }
});

test("a run that dropped chunks at the chunk limit counts them in what it did not read", async ({ page }) => {
  const run = await chunkCappedRun("browser", "html");
  const server = await openRun(run);
  try {
    const { coverage } = (await server.view()).extraction;
    expect(coverage?.droppedChunkCount).toBeGreaterThan(1);
    await page.goto(server.url);
    const notice = page.getByTestId("extraction-incomplete");
    await expect(notice).toContainText("Extraction incomplete: the source has more chunks than the chunk limit.");
    // Coverage alone lists two complete chunks, which used to read "0 of 2".
    await expect(notice).toContainText(`${coverage!.droppedChunkCount} of ${2 + coverage!.droppedChunkCount!} chunks not read in full.`);
    await expect(notice).toContainText(`${coverage!.droppedChunkCount} of them were dropped by the chunk limit, so that text is not in the document shown here.`);
    await expect(notice).not.toContainText("0 of 2");
  } finally {
    await server.close();
  }
});

test("legacy upgrade failure is visible and retry does not double submit", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot("browser-upgrade-error") });
  const path = join(run.runDirectory, "run.json");
  const record = JSON.parse(await readFile(path, "utf8"));
  record.schemaVersion = 1;
  delete record.exportProfile;
  await writeFile(path, JSON.stringify(record));
  const server = await openRun(run.runDirectory);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.route("**/api/v1/upgrade", async (route) => {
    requests++;
    await held;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "REVIEW_BUSY", message: "Review storage is temporarily busy" } }) });
  });
  try {
    await page.goto(server.url);
    const button = page.getByRole("button", { name: "Upgrade run" });
    await button.click();
    expect(requests).toBe(1);
    release();
    await expect(page.getByText(/REVIEW_BUSY.*retry/i)).toBeVisible();
    await expect(button).toBeEnabled();
  } finally { release(); await server.close(); }
});

test("legacy upgrade disables duplicate submission while pending", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot("browser-upgrade-pending") });
  const path = join(run.runDirectory, "run.json");
  const record = JSON.parse(await readFile(path, "utf8"));
  record.schemaVersion = 1;
  delete record.exportProfile;
  await writeFile(path, JSON.stringify(record));
  const server = await openRun(run.runDirectory);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/upgrade", async (route) => {
    await held;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "REVIEW_BUSY", message: "Review storage is temporarily busy" } }) });
  });
  try {
    await page.goto(server.url);
    const button = page.getByRole("button", { name: "Upgrade run" });
    await button.click();
    await expect(button).toBeDisabled();
  } finally { release(); await server.close(); }
});
