import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Panel, StatusBar, Topbar } from "@kontourai/ui/react";
import { createPersistentReviewSessionEventStore, mountExtractionInspector, mountReviewWorkbench } from "@kontourai/survey/review-workbench";
import type { ExtractionEnvelopeImport, ExtractionInspectorModel, ReviewItem, ReviewSessionEvent } from "@kontourai/survey";
import type { ReviewPresentationAdapter, ReviewQueueSessionState } from "@kontourai/survey/review-workbench";
import "@kontourai/survey/review-workbench.css";
import "@kontourai/ui/tokens";
import "@kontourai/ui/react/styles.css";
import "./style.css";
import {
  fieldworkHostPresentationSchema, fieldworkRunViewSchema, reviewMutationResponseSchema,
  type FieldworkHostPresentationV1, type FieldworkRunViewV1
} from "../api-contracts.js";
import { candidateSchemaMismatch, schemaMismatchPhrase } from "../schema-match.js";

const capability = new URLSearchParams(location.hash.slice(1)).get("cap") ?? "";
const apiHeaders = { "x-fieldwork-capability": capability };

/* A seven-field run does not need eight filter controls in front of it. Below
   this many rows the filter bar is a disclosure the reviewer can open; above
   it, filtering is the only way through the queue, so it stays open. */
const FILTER_DISCLOSURE_THRESHOLD = 12;

const DIGEST_SEGMENT = /^[0-9a-f]{12,}$/i;
const VERSION_SEGMENT = /^v\d+(?:alpha\d*|beta\d*)?$/i;

/** Fieldwork refs read `fieldwork-source:v1:<name>:<digest>`; Forage snapshot
    refs read `forage-snapshot:<sourceId>?url=…&sha256=…&fetchedAt=…`. Reviewers
    need the name from either. Dropping the query first matters: without it every
    snapshot-backed run — which is every acquired source and every recheck round —
    printed its whole 200-character locator on the face of each card. */
function readableRefName(ref: string): string {
  const named = refPath(ref).split(":")
    .filter((segment) => segment && !DIGEST_SEGMENT.test(segment) && !VERSION_SEGMENT.test(segment));
  const name = (named[named.length - 1] ?? refPath(ref)).replace(/[-_]+/g, " ").trim();
  return name ? `${name[0].toUpperCase()}${name.slice(1)}` : ref;
}

/** "Vendor renewal review · cdecb02a": the name and a short id. The full ref
    stays in the title and in `fieldwork inspect`. */
function readableRunName(ref: string): string {
  const id = refDigest(ref)?.slice(0, 8);
  return id ? `${readableRefName(ref)} · ${id}` : readableRefName(ref);
}

function refPath(ref: string): string {
  return ref.split("?")[0] ?? ref;
}

function refDigest(ref: string): string | undefined {
  return refPath(ref).split(":").filter((segment) => DIGEST_SEGMENT.test(segment)).pop();
}

/** Forage records when a snapshot was taken in its ref; it is the only place a
    recheck round carries "when was this captured", so read it where it exists. */
function refFetchedAt(ref: string): string | undefined {
  const query = ref.slice(ref.indexOf("?") + 1);
  const value = ref.includes("?") ? new URLSearchParams(query).get("fetchedAt") : null;
  return value && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

const ACRONYMS = new Set(["id", "url", "uri", "api", "utc", "iso", "pdf", "html", "json", "csv", "sla", "vat", "kpi", "pii", "usd", "eur", "gbp", "jpy", "cad", "aud", "chf", "cny", "inr"]);
const UNIT_SUFFIXES = new Set(["usd", "eur", "gbp", "jpy", "cad", "aud", "chf", "cny", "inr", "pct", "days", "hours", "months", "years"]);

/** Survey's `humanizeIdentifier` renders `commercial.annualFeeUsd` as
    `Commercial.Annual Fee Usd` — the machine identifier with spaces pushed into
    it. A reviewer reads a field name, so write one: dotted segments joined,
    camelCase split, sentence case, known acronyms cased, a trailing unit
    parenthesised. `labelForTarget` is Survey's supported hook for exactly this. */
function humanizeFieldPath(target: string): string {
  const words = target.split(".")
    .flatMap((segment) => segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").split(/\s+/))
    .filter(Boolean)
    .map((word) => word.toLowerCase());
  if (words.length === 0) return target;
  const unit = words.length > 1 && UNIT_SUFFIXES.has(words[words.length - 1]!) ? words.pop()! : undefined;
  const cased = words.map((word, index) => ACRONYMS.has(word) ? word.toUpperCase()
    : index === 0 ? `${word[0]!.toUpperCase()}${word.slice(1)}`
    : word);
  const label = cased.join(" ");
  return unit ? `${label} (${ACRONYMS.has(unit) ? unit.toUpperCase() : unit})` : label;
}

/* --- Recheck ---------------------------------------------------------------
   `fieldwork recheck` builds its review round through Lookout's semantic
   transition, which stamps every item it emits with the kind of change that put
   it there. Nothing about that reached the screen: a re-review looked exactly
   like a first review, and a reviewer had no way to tell which of the seven
   highlighted spans were the two that actually moved. This reads the metadata
   the shipped CLI genuinely emits — no new run-store field, no invented shape. */
const SEMANTIC_TRANSITION = "lookout.kontourai.io/semantic-transition";

const CHANGE_LABELS: Record<string, string> = {
  "proposal-added": "New",
  // Lookout's kind for a value a partial prior lacked: it may be new, or may
  // have sat in text the prior never read, so it is not labelled "New".
  "proposal-newly-observed": "Newly seen",
  "proposal-removed": "Removed",
  "proposal-moved": "Moved",
  "proposal-value-changed": "Value changed",
  "proposal-provenance-changed": "Evidence changed",
  "coverage-gap": "Not covered",
  "provenance-gap": "No evidence",
};

interface RecheckChange {
  readonly itemName: string;
  readonly target: string;
  readonly label: string;
}

interface RecheckRound {
  readonly changes: readonly RecheckChange[];
  readonly fields: ReadonlySet<string>;
  readonly capturedAt?: string;
  readonly previouslyCapturedAt?: string;
}

function readRecheckRound(items: readonly ReviewItem[]): RecheckRound | undefined {
  const changes: RecheckChange[] = [];
  let capturedAt: string | undefined, previouslyCapturedAt: string | undefined;
  for (const item of items) {
    const transition = item.metadata.producer?.[SEMANTIC_TRANSITION] as { semanticKind?: string } | undefined;
    if (!transition?.semanticKind) continue;
    changes.push({
      itemName: item.metadata.name,
      target: item.spec.target,
      label: CHANGE_LABELS[transition.semanticKind] ?? "Changed",
    });
    for (const candidate of item.spec.candidates) {
      const at = refFetchedAt(candidate.source.sourceRef);
      if (!at) continue;
      if (candidate.role === "proposed") capturedAt = at;
      if (candidate.role === "current") previouslyCapturedAt = at;
    }
  }
  if (changes.length === 0) return undefined;
  return {
    changes,
    fields: new Set(changes.map((change) => change.target)),
    ...(capturedAt === undefined ? {} : { capturedAt }),
    ...(previouslyCapturedAt === undefined ? {} : { previouslyCapturedAt }),
  };
}

function readableInstant(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The inspector highlight each queued item's proposed value came from, keyed by
 * review item name.
 *
 * A first round's items are the inspector's own, so review-item identity joins
 * them. A recheck round's items are Lookout's (`lookout-semantic.…`) while the
 * inspector's candidates are the new extraction's (`extraction-envelope.…`), so
 * there the join is the proposed candidate's identity: its field, `chars:`
 * locator and excerpt against the inspector candidate's field, span and
 * excerpt. Joining on the field path alone picked one of the field's spans
 * whenever the new extraction stated the field twice, so a card could label
 * one locator and jump to another (fieldwork#138). An item with no matching
 * span gets no link rather than a guess.
 */
function highlightIdsByItem(
  items: readonly ReviewItem[],
  candidates: ExtractionInspectorModel["candidates"],
): ReadonlyMap<string, string> {
  const ids = new Map<string, string>();
  for (const item of items) {
    const own = candidates.find((candidate) => candidate.reviewItemName === item.metadata.name);
    const proposed = item.spec.candidates.find((candidate) => candidate.role === "proposed")?.locator;
    const match = own ?? (proposed ? candidates.find((candidate) => candidate.field === item.spec.target
      && `chars:${candidate.start}-${candidate.end}` === proposed.locator
      && candidate.excerpt === proposed.excerpt) : undefined);
    if (match?.highlightElementId) ids.set(item.metadata.name, match.highlightElementId);
  }
  return ids;
}

// The fixture matcher reports 1 for every regex capture. Describe only
// exact, verified source text. Model scores, rival proposals and rechecks
// keep Survey’s own presentation.
function exactExcerptLabels(items: readonly ReviewItem[], model: ExtractionInspectorModel) {
  const sources = new Map(model.sources.map(source => [source.key, source]));
  const byItem = new Map(items.map(item => [item.metadata.name, item]));
  const labels = new Map<string, string>();
  for (const candidate of model.candidates) {
    const source = sources.get(candidate.sourceKey);
    const item = byItem.get(candidate.reviewItemName);
    const proposed = item?.spec.candidates.filter(value => value.role === "proposed");
    if (proposed?.length !== 1 || item?.spec.target !== candidate.field
      || candidate.provider !== "fieldwork-deterministic-v1" || candidate.inferenceType !== "explicit"
      || candidate.alignment !== "aligned" || source?.importProvenance !== "verified" || source.alignment !== "aligned"
      || !source.actualDigest || source.actualDigest !== source.expectedDigest
      || !candidate.excerpt || source.artifactText?.slice(candidate.start, candidate.end) !== candidate.excerpt) continue;
    const proposal = proposed[0]!;
    if (proposal.extraction.extractor !== candidate.provider || proposal.extraction.confidence !== 1
      || proposal.extraction.model !== candidate.provider || candidate.model !== candidate.provider
      || proposal.locator?.locator !== `chars:${candidate.start}-${candidate.end}`
      || proposal.locator.excerpt !== candidate.excerpt) continue;
    labels.set(candidate.reviewItemName, candidate.valueType === "date"
      ? "Exact text match. This cannot resolve conflicting dates."
      : "Exact text match");
  }
  return labels;
}

/* --- Extraction coverage ---------------------------------------------------
   A run that lost content is still reviewable, but it must never look complete.
   Survey only raises an import diagnostic when nothing was proposed, so the
   host says it for every non-success outcome, before anyone decides a field. */
const PARTIAL_REASONS: Record<string, string> = {
  "cancelled": "the run was cancelled",
  "max-provider-calls": "the provider-call limit was reached",
  "max-total-tokens": "the token limit was reached",
  "max-chunks": "the source has more chunks than the chunk limit",
  "provider-failure": "a provider call failed",
  "content-truncated": "a chunk was cut at the content limit",
  "output-truncated": "an answer stopped at the output limit",
};

function stoppedShortReason(outcome: FieldworkRunViewV1["extraction"]["outcome"]): string | undefined {
  if (outcome.status === "success") return undefined;
  if (outcome.status === "partial") return PARTIAL_REASONS[outcome.reason] ?? outcome.reason;
  return `extraction failed (${outcome.category}/${outcome.code})`;
}

function ExtractionNotice({ extraction }: { readonly extraction: FieldworkRunViewV1["extraction"] }) {
  const reason = stoppedShortReason(extraction.outcome);
  if (!reason) return null;
  const { coverage } = extraction;
  return <div className="fieldwork-notice fieldwork-notice-caution" data-testid="extraction-incomplete" role="status">
    <p className="fieldwork-notice-lede">Extraction incomplete: {reason}.</p>
    <p className="fieldwork-notice-detail">
      {coverage ? <>{coverage.incompleteChunkCount} of {coverage.chunkCount} {coverage.chunkCount === 1 ? "chunk" : "chunks"} not read in full. </> : undefined}
      {coverage?.droppedChunkCount ? <>{coverage.droppedChunkCount === 1 ? "1 of them was" : `${coverage.droppedChunkCount} of them were`} dropped by the chunk limit, so that text is not in the document shown here. </> : undefined}
      Values in the unread text have no review item, so this run cannot be exported as reviewed. Re-run the source to cover it.
    </p>
  </div>;
}

/* --- Schema mismatches -----------------------------------------------------
   A model can answer a number field with the text "2.1", or a date field with
   "21 March 2013". Traverse records that on the proposal, and on a card the
   text "2.1" and the number 2.1 look the same, so a reviewer accepted it
   unknowingly and the export then refused its grounding. The card says it
   through Survey's `summarizeValue` hook; this notice names every such field
   and what accepting it does. */
function SchemaMismatchNotice({ mismatches }: { readonly mismatches: NonNullable<FieldworkRunViewV1["review"]["schemaMismatches"]> }) {
  const fields = [...new Set(mismatches.map((mismatch) => humanizeFieldPath(mismatch.fieldPath)))];
  return <div className="fieldwork-notice fieldwork-notice-caution" data-testid="schema-mismatch" role="status">
    <p className="fieldwork-notice-lede">
      {mismatches.length === 1 ? "1 proposed value does" : `${mismatches.length} proposed values do`} not match the field's type.
    </p>
    <p className="fieldwork-notice-detail">
      {fields.join(", ")}. A value accepted as proposed is exported as a disputed claim (schema-mismatch), not a verified one.
    </p>
  </div>;
}

/** Elements that own their own click. Selecting a card must not swallow these. */
const CARD_CONTROLS = "button, a, input, textarea, select, label, summary, [contenteditable]";

/** Keeps the document and the queue pointing at the same fact, in both directions. */
function linkDocumentAndQueue(
  inspectorHost: HTMLElement,
  workbenchHost: HTMLElement,
  candidates: ExtractionInspectorModel["candidates"],
  highlightByItem: ReadonlyMap<string, string>,
  recheck: RecheckRound | undefined,
  excerptLabels: ReadonlyMap<string, string>,
): () => void {
  const itemByHighlight = new Map(candidates.flatMap((candidate) =>
    candidate.highlightElementId ? [[candidate.highlightElementId, candidate.reviewItemName] as const] : []));
  let activeItemName: string | undefined;

  const cardFor = (itemName: string) =>
    workbenchHost.querySelector<HTMLElement>(`[data-testid="review-field"][data-item-name="${itemName}"]`);
  // The same join the card's provenance link uses, so a jump lands where the link says.
  const highlightIdFor = (itemName: string) => highlightByItem.get(itemName);
  /* The painted `<mark class="source-highlight">` is the visible, focusable
     return control (survey 2.3.0); `data-highlight-return-to` is its published
     reverse binding, a space-separated list of the `highlightElementId`s it
     covers — `~=` because two candidates can share one span. */
  const markFor = (itemName: string) => {
    const id = highlightIdFor(itemName);
    return id ? inspectorHost.querySelector<HTMLElement>(`mark[data-highlight-return-to~="${id}"]`) : null;
  };

  /* Survey rebuilds both surfaces wholesale, so everything the host stamps on
     their DOM has to be re-stamped rather than set once. Writes are guarded by
     an equality check: the MutationObserver that triggers this also watches it. */
  const decorate = () => {
    // Only show a decision on an unambiguous visible match. Filtering can
    // remove a row without changing its decision. Never infer that it is open.
    for (const mark of inspectorHost.querySelectorAll<HTMLElement>("mark[data-highlight-return-to]")) {
      const ids = mark.dataset.highlightReturnTo?.trim().split(/\s+/) ?? [];
      const name = ids.length === 1 ? itemByHighlight.get(ids[0]) : undefined;
      const status = name ? cardFor(name)?.dataset.state : undefined;
      if (status) mark.dataset.reviewState = status;
      else delete mark.dataset.reviewState;
    }
    // Survey only renders this meter for a visible score. Replace that
    // presentation in place without changing the queue, events or export.
    for (const meter of workbenchHost.querySelectorAll<HTMLElement>('[data-testid="confidence-meter"]')) {
      const name = meter.closest<HTMLElement>('[data-testid="review-field"]')?.dataset.itemName;
      const text = name && excerptLabels.get(name);
      if (!text) continue;
      const label = document.createElement("span");
      label.dataset.testid = "exact-excerpt";
      label.textContent = text;
      meter.replaceWith(label);
    }
    if (!recheck) return;
    for (const change of recheck.changes) {
      const kind = cardFor(change.itemName)?.querySelector<HTMLElement>(".fkind");
      // Two fields drifting can raise four items (a value change and a
      // provenance change each). Undifferentiated, the duplicate reads as a bug.
      if (kind && kind.textContent !== change.label) kind.textContent = change.label;
    }
    for (const candidate of candidates) {
      if (!candidate.highlightElementId) continue;
      const mark = inspectorHost.querySelector<HTMLElement>(`mark[data-highlight-return-to~="${candidate.highlightElementId}"]`);
      const changed = recheck.fields.has(candidate.field);
      if (!mark || mark.hasAttribute("data-fw-changed") === changed) continue;
      if (changed) mark.setAttribute("data-fw-changed", ""); else mark.removeAttribute("data-fw-changed");
    }
  };

  const paint = () => {
    for (const host of [inspectorHost, workbenchHost]) {
      host.querySelectorAll("[data-fw-active]").forEach((node) => node.removeAttribute("data-fw-active"));
    }
    decorate();
    if (!activeItemName) return;
    markFor(activeItemName)?.setAttribute("data-fw-active", "");
    cardFor(activeItemName)?.setAttribute("data-fw-active", "");
  };

  const select = (itemName: string | undefined, reveal: "card" | "source" | "none") => {
    if (!itemName) return;
    activeItemName = itemName;
    paint();
    // Instant, nearest-edge scrolling only: a smooth scroll would keep the
    // decision buttons moving under a reviewer (and under a test) mid-click.
    const reveals = { card: cardFor, source: markFor, none: () => null }[reveal];
    reveals(itemName)?.scrollIntoView({ block: "nearest", behavior: "auto" });
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest) return;
    /* "Could not confirm" requires a reason, and Survey renders the reviewer
       note inside the collapsed `Audit details` accordion. Pressing the button
       without one therefore focused a hidden textarea and called reportValidity
       on it: no request, no state change, no message — a permanently dead
       control, on the one decision the vendor-renewal example is written around
       ("the security assurance names a report that has not been delivered").
       This runs in capture, ahead of Survey's own handler, so the field the
       reviewer is about to be asked for is on screen before it is asked for. */
    const unconfirmed = target.closest<HTMLElement>('[data-testid="could-not-confirm"]');
    if (unconfirmed) {
      const card = unconfirmed.closest<HTMLElement>('[data-testid="review-field"]');
      const note = card?.querySelector<HTMLTextAreaElement>('[data-testid="reviewer-note"]');
      if (note && !note.value.trim()) card?.querySelector("details.audit-details")?.setAttribute("open", "");
      return;
    }
    const jump = target.closest<HTMLAnchorElement>('a[href^="#highlight-"]');
    if (jump) {
      // The launch capability lives in location.hash. A fragment navigation
      // would overwrite it and leave a reload unable to reach the server.
      event.preventDefault();
      const itemName = jump.closest<HTMLElement>('[data-testid="review-field"]')?.dataset.itemName;
      select(itemName, "source");
      if (itemName) markFor(itemName)?.focus();
      return;
    }
    // The painted mark is the click target now (survey 2.3.0); the anchor the
    // published id names is an inert zero-width span.
    const highlight = target.closest<HTMLElement>("[data-highlight-return-to]");
    if (highlight) {
      const bound = highlight.getAttribute("data-highlight-return-to")?.split(/\s+/, 1)[0];
      if (bound) {
        select(itemByHighlight.get(bound), "card");
        return;
      }
    }
    // Clicking the fact you are reading is the obvious way to ask "where did
    // this come from"; before this it was the one gesture that did nothing, and
    // the only way through was the small `from` link inside the card.
    const card = target.closest<HTMLElement>('[data-testid="review-field"]');
    if (card && !target.closest(CARD_CONTROLS)) select(card.dataset.itemName, "source");
  };

  // Survey stops propagation on its own inspector handlers, so listen in capture.
  inspectorHost.addEventListener("click", onClick, true);
  workbenchHost.addEventListener("click", onClick, true);

  const onActivate = (event: Event) => select((event as CustomEvent<{ reviewItemName?: string }>).detail?.reviewItemName, "card");
  inspectorHost.addEventListener("survey-extraction-candidate-activate", onActivate);

  const onFocusIn = (event: FocusEvent) => {
    const field = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-testid="review-field"]');
    // Focusing a decision control is part of a pointer click. Scrolling the
    // linked source here can move that control between mouse-down and mouse-up
    // inside a constrained host iframe, leaving the click with no target. Keep
    // the cross-surface selection, but reserve source scrolling for deliberate
    // card and evidence navigation.
    select(field?.dataset.itemName, "none");
  };
  workbenchHost.addEventListener("focusin", onFocusIn);

  // Both surfaces re-render themselves wholesale (a decision rebuilds the queue,
  // a filter rebuilds the source), so the selection and the host's own stamps
  // have to be repainted. Attribute writes are not observed and text writes are
  // equality-guarded, so this cannot drive itself.
  decorate();
  const observer = new MutationObserver(() => { decorate(); if (activeItemName) paint(); });
  observer.observe(inspectorHost, { childList: true, subtree: true });
  observer.observe(workbenchHost, { childList: true, subtree: true });

  return () => {
    observer.disconnect();
    inspectorHost.removeEventListener("click", onClick, true);
    workbenchHost.removeEventListener("click", onClick, true);
    inspectorHost.removeEventListener("survey-extraction-candidate-activate", onActivate);
    workbenchHost.removeEventListener("focusin", onFocusIn);
  };
}

function App() {
  const [state, setState] = useState<FieldworkRunViewV1>(); const [notice, setNotice] = useState("");
  const [upgradePending, setUpgradePending] = useState(false);
  const [upgradeError, setUpgradeError] = useState("");
  const upgrading = useRef(false);
  const [presentation, setPresentation] = useState<FieldworkHostPresentationV1>({
    apiVersion: "fieldwork.kontourai.io/v1", kind: "FieldworkHostPresentation",
    eyebrow: "Fieldwork", title: "Grounded review", theme: "dark", navigation: [],
  });
  const [hostTheme, setHostTheme] = useState<FieldworkHostPresentationV1["theme"]>();
  const theme = hostTheme ?? presentation.theme;
  const [evidenceFiltersOpen, setEvidenceFiltersOpen] = useState(false);
  const [queueFiltersOpen, setQueueFiltersOpen] = useState(false);
  // The document root carries the theme too, so the page canvas outside the
  // shell resolves the same tokens instead of painting an unthemed background.
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  // The embedding host may change theme while a review is open. Only the parent
  // window is heard, and a theme is all it can set.
  useEffect(() => {
    const onMessage = ({ source, data }: MessageEvent<unknown>) => {
      if (window.parent === window || source !== window.parent) return;
      const message = data as { kind?: unknown; theme?: unknown } | null;
      if (message?.kind !== "FieldworkHostTheme") return;
      if (message.theme === "dark" || message.theme === "light") setHostTheme(message.theme);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const inspector = useRef<HTMLDivElement>(null), workbench = useRef<HTMLDivElement>(null);
  const load = async () => {
    try {
      const [runResponse, hostResponse] = await Promise.all([
        fetch("/api/v1/run", { headers: apiHeaders }),
        fetch("/api/v1/host", { headers: apiHeaders }),
      ]);
      const loaded = fieldworkRunViewSchema.safeParse(await runResponse.json());
      if (!loaded.success) throw new Error("Invalid Fieldwork run response");
      const host = fieldworkHostPresentationSchema.safeParse(await hostResponse.json());
      if (!host.success) throw new Error("Invalid Fieldwork host presentation");
      setState(loaded.data);
      setPresentation(host.data);
    } catch { setNotice("Couldn't load this review"); }
  };
  useEffect(() => { void load(); }, []);
  const inspectorModel = useMemo(
    () => (state ? state.inspector as unknown as ExtractionInspectorModel : undefined),
    [state],
  );
  /* `review.items` is the extraction envelope's proposal list; the queue renders
     `review.snapshot.items`. On a first round they match, so the panel badge was
     right by coincidence. On a recheck they do not — the badge counted the new
     run's seven proposals beside a queue reading "4 fields to review". Count the
     queue a reviewer is actually looking at. */
  const queueItems = useMemo(
    () => (state ? (state.review.snapshot as unknown as ReviewQueueSessionState).items : []),
    [state],
  );
  const recheck = useMemo(() => readRecheckRound(queueItems), [queueItems]);
  useEffect(() => {
    if (!state || !inspectorModel) return;
    setEvidenceFiltersOpen(inspectorModel.candidates.length > FILTER_DISCLOSURE_THRESHOLD);
    setQueueFiltersOpen(queueItems.length > FILTER_DISCLOSURE_THRESHOLD);
  }, [state, inspectorModel, queueItems]);
  // The workbench is not mounted for a queue that can never be exported, or
  // for a run that stopped short before proposing anything: Survey's empty
  // queue would read as a filter result, not as an incomplete extraction.
  const stoppedShort = state ? stoppedShortReason(state.extraction.outcome) : undefined;
  const reviewable = Boolean(state && !state.reviewBlocked && !(queueItems.length === 0 && stoppedShort));
  useEffect(() => {
    if (!state || !inspectorModel || !inspector.current) return;
    const inspectorHost = inspector.current;
    inspectorHost.replaceChildren();
    const disposeInspector = mountExtractionInspector(inspectorHost, inspectorModel);
    if (!reviewable || !workbench.current) return () => { disposeInspector(); };
    const workbenchHost = workbench.current;
    workbenchHost.replaceChildren();
    // `highlightElementId` is Survey's published id for each candidate's source
    // anchor (2.3.0); the server builds the model with
    // `buildExtractionInspectorModel`, which always supplies it.
    const highlightByItem = highlightIdsByItem(queueItems, inspectorModel.candidates);
    // "Where did this come from" is the reviewer's question. Answer it on the
    // face of the card — readable source name plus the exact locator — and make
    // the answer a jump to the highlighted sentence. The 64-hex source digest
    // stays where a digest belongs: the audit record.
    const presentationAdapter: ReviewPresentationAdapter = {
      // A field is a thing a person reads, not an identifier they decode.
      labelForTarget: (target) => humanizeFieldPath(target),
      // Only the candidate's own value: the hook is also asked about other
      // values (an excluded rival's), which this candidate's record does not describe.
      summarizeValue: (value, context) => {
        const mismatch = value === context.candidate.value ? candidateSchemaMismatch(context.candidate) : undefined;
        if (!mismatch) return undefined;
        const text = typeof value === "string" ? value : JSON.stringify(value);
        return `${text} (${schemaMismatchPhrase(mismatch, value)})`;
      },
      linkForSource: (sourceRef, context) => {
        if (context.candidate.role !== "proposed") return undefined;
        const highlightElementId = highlightByItem.get(context.item.metadata.name);
        if (!highlightElementId || !sourceRef) return undefined;
        const locator = context.candidate.locator?.locator;
        const name = readableRefName(sourceRef);
        return { label: locator ? `${name} · ${locator}` : name, href: `#${highlightElementId}` };
      },
    };
    let revision = state.run.revision;
    const store = createPersistentReviewSessionEventStore({ initialEvents: state.review.events as unknown as ReviewSessionEvent[], persist: async (request) => {
      const response = await fetch("/api/v1/review", {
        method: "POST", headers: { ...apiHeaders, "content-type": "application/json" },
        body: JSON.stringify({ events: request.events, expectedEventCount: request.expectedEventCount, expectedRevision: revision })
      });
      const saved = reviewMutationResponseSchema.parse(await response.json());
      if (!saved.ok) throw new Error(saved.error.code);
      revision = saved.revision;
      return { events: saved.events as unknown as ReviewSessionEvent[], eventCount: saved.eventCount };
    }, onStatusChange: (status) => {
      if (status.status === "saving") setNotice("Saving review…");
      if (status.status === "saved") setNotice("Saved");
      if (status.status === "error") {
        setNotice("This review changed elsewhere. Showing the latest.");
        void load();
      }
    } });
    // The import the queue was built from, so Survey checks the stored queue
    // against it and refuses one that diverges instead of flagging it unverified.
    const extractionImport = state.review.extractionImport as unknown as ExtractionEnvelopeImport | undefined;
    mountReviewWorkbench(workbenchHost, state.review.snapshot as unknown as ReviewQueueSessionState, {
      eventStore: store, presentationAdapter, ...(extractionImport === undefined ? {} : { extractionImport }),
    });
    const labels = extractionImport && !recheck ? exactExcerptLabels(queueItems, inspectorModel) : new Map<string, string>();
    const disposeLinking = linkDocumentAndQueue(inspectorHost, workbenchHost, inspectorModel.candidates, highlightByItem, recheck, labels);
    return () => { disposeLinking(); disposeInspector(); workbenchHost.replaceChildren(); };
  }, [state, inspectorModel, queueItems, recheck, reviewable]);
  // The footer is derived from the run, not only from the last save: a closed
  // review or an extraction that lost content never reads as "ready".
  const footer = !state ? notice || "Loading"
    : state.reviewBlocked ? "Review closed"
    : stoppedShort ? `Extraction incomplete${notice ? ` · ${notice}` : ""}`
    : notice || "Ready";
  const sources = inspectorModel?.sources ?? [];
  const inspectorCount = inspectorModel?.candidates.length ?? 0;
  const singleSource = sources.length === 1 ? sources[0] : undefined;
  const documentName = singleSource ? readableRefName(singleSource.importName)
    : sources.length === 0 ? "Prepared source" : `${sources.length} prepared sources`;
  const documentDigest = singleSource?.expectedDigest ?? singleSource?.actualDigest ?? (singleSource ? refDigest(singleSource.importName) : undefined);
  const documentDigestTitle = singleSource ? [singleSource.importName, singleSource.artifactRef, documentDigest].filter(Boolean).join("\n") : undefined;
  const navigation = [...presentation.navigation, ...(presentation.returnAction ? [presentation.returnAction] : [])];
  const shellClasses = [
    "fieldwork-shell", "theme-survey",
    evidenceFiltersOpen ? "fw-evidence-filters-open" : "",
    queueFiltersOpen ? "fw-queue-filters-open" : "",
    recheck ? "fw-recheck" : "",
    inspectorModel && inspectorCount === 0 ? "fw-no-spans" : "",
  ].filter(Boolean).join(" ");
  const recheckFieldCount = recheck?.fields.size ?? 0;
  const filterToggle = (open: boolean, toggle: () => void, label: string) => (
    <button type="button" className="fieldwork-filter-toggle" aria-expanded={open} onClick={toggle}>{label}</button>
  );
  return <main className={shellClasses} data-theme={theme}>
    <Topbar eyebrow={presentation.eyebrow} title={presentation.title}
      meta={[{ label: "Run", value: state ? <span title={state.run.resource}>{readableRunName(state.run.resource)}</span> : "Loading…" }]}/>
    {navigation.length > 0 && <nav className="fieldwork-host-navigation" aria-label="Host navigation">{navigation.map((item) => <a key={`${item.label}:${item.href}`} href={item.href}>{item.label}</a>)}</nav>}
    {/* Blocking, so it comes before everything else on every width. */}
    {state?.reviewBlocked && <div className="fieldwork-notice fieldwork-notice-caution" data-testid="review-blocked" role="alert">
      <p className="fieldwork-notice-lede">{state.reviewBlocked.reason === "upgrade-required" ? "Upgrade this run to continue review." : "This run cannot be reviewed."}</p>
      <p className="fieldwork-notice-detail">{state.reviewBlocked.message}</p>
      {state.reviewBlocked.reason === "upgrade-required" && <>
        {upgradeError && <p role="alert">{upgradeError}</p>}
        <button type="button" disabled={upgradePending} onClick={() => void (async () => {
          if (upgrading.current) return;
          upgrading.current = true;
          setUpgradePending(true);
          setUpgradeError("");
          try {
            const response = await fetch("/api/v1/upgrade", { method: "POST", headers: { ...apiHeaders, "content-type": "application/json" }, body: JSON.stringify({ toProfile: "v2" }) });
            if (!response.ok) {
              const result: unknown = await response.json();
              const parsed = reviewMutationResponseSchema.safeParse(result);
              if (parsed.success && !parsed.data.ok) {
                const { code, message } = parsed.data.error;
                setUpgradeError(`${code}: ${message}. ${code === "REVIEW_BUSY" ? "Please retry." : "Check the run and retry."}`);
              } else setUpgradeError("Unable to upgrade this run. Please retry.");
              return;
            }
            await load();
          } catch { setUpgradeError("Unable to upgrade this run. Please retry."); }
          finally { upgrading.current = false; setUpgradePending(false); }
        })()}>Upgrade run</button>
      </>}
    </div>}
    {state && <ExtractionNotice extraction={state.extraction}/>}
    <div className="fieldwork-review">
      <Panel className="fieldwork-column fieldwork-column-source" title="Source document" count={inspectorCount}
        actions={filterToggle(evidenceFiltersOpen, () => setEvidenceFiltersOpen((open) => !open), "Filter evidence")}>
        <header className="fieldwork-document-head">
          <h3 className="fieldwork-document-name">{documentName}</h3>
          <p className="fieldwork-document-meta">
            {/* On a recheck the count a reviewer needs is not how many spans are
                grounded but how many of them moved. */}
            <span>{recheck
              ? `${recheckFieldCount} of ${inspectorCount} spans changed`
              : `${inspectorCount} grounded ${inspectorCount === 1 ? "span" : "spans"}`}</span>
            {documentDigest && <span className="fieldwork-document-digest" title={documentDigestTitle}>{documentDigest.slice(0, 12)}</span>}
          </p>
        </header>
        <div className="survey-workbench-embed theme-survey" data-theme={theme}
          data-fw-sources={sources.length} ref={inspector}/>
      </Panel>
      <Panel className="fieldwork-column fieldwork-column-review"
        title={recheck ? "What changed" : "Facts to decide"} count={state?.reviewBlocked ? 0 : queueItems.length}
        actions={filterToggle(queueFiltersOpen, () => setQueueFiltersOpen((open) => !open), "Find fields")}>
        {recheck && <aside className="fieldwork-recheck" data-testid="recheck-summary">
          <p className="fieldwork-recheck-lede">
            The source moved. {recheckFieldCount} {recheckFieldCount === 1 ? "field" : "fields"} changed,
            raising {recheck.changes.length} {recheck.changes.length === 1 ? "item" : "items"} to re-decide.
          </p>
          <p className="fieldwork-recheck-when">
            {recheck.capturedAt && recheck.previouslyCapturedAt
              ? <>Captured {readableInstant(recheck.capturedAt)}, previously {readableInstant(recheck.previouslyCapturedAt)}. </>
              : undefined}
            Everything else is unchanged, and the run you already reviewed is untouched.
          </p>
        </aside>}
        {state?.reviewBlocked && <p className="fieldwork-empty-queue" data-testid="review-closed">Review is closed for this run.</p>}
        {state && !state.reviewBlocked && queueItems.length === 0 && stoppedShort && <p className="fieldwork-empty-queue" data-testid="no-values-proposed">
          No values were proposed: extraction stopped short ({stoppedShort}).
        </p>}
        {reviewable && state?.review.schemaMismatches && <SchemaMismatchNotice mismatches={state.review.schemaMismatches}/>}
        {reviewable && <div className="survey-workbench-embed theme-survey" data-theme={theme} ref={workbench}/>}
      </Panel>
    </div>
    <StatusBar ariaLabel="Fieldwork status" start={reviewable && queueItems.length > 0 ? "Decisions save as you go" : undefined} items={[{ label: "Status", value: footer }]}/>
  </main>;
}
createRoot(document.getElementById("root")!).render(<App/>);
