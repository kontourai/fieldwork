import { z } from "zod";
import type { FieldworkRuntimeBinding } from "./runtime-contracts.js";

const TRANSPORT_LIMITS = {
  sourceBytes: 2 * 1024 * 1024,
  projections: 128,
  reviewItems: 10_000,
  events: 10_000,
} as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject { readonly [key: string]: JsonValue; }

export interface FieldworkPdfTextRange {
  readonly start: number;
  readonly end: number;
}
export interface FieldworkPdfBoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface FieldworkPdfPageGeometry {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  readonly unit: "points" | "pixels" | "normalized";
  readonly rotation?: 0 | 90 | 180 | 270;
}
export interface FieldworkPdfTextElement {
  readonly kind: "heading" | "paragraph" | "list" | "table" | "table-cell" | "figure" | "other";
  readonly providerType?: string;
  readonly pageNumber: number;
  readonly range: FieldworkPdfTextRange;
  readonly bounds?: FieldworkPdfBoundingBox;
}
export interface FieldworkPdfTableCell {
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly rowSpan?: number;
  readonly columnSpan?: number;
  readonly range: FieldworkPdfTextRange;
  readonly bounds?: FieldworkPdfBoundingBox;
}
export interface FieldworkPdfTable {
  readonly pageNumber: number;
  readonly bounds?: FieldworkPdfBoundingBox;
  readonly cells: FieldworkPdfTableCell[];
}
export interface FieldworkPdfLayout {
  readonly pages?: FieldworkPdfPageGeometry[];
  readonly elements: FieldworkPdfTextElement[];
  readonly tables?: FieldworkPdfTable[];
}
export interface FieldworkPdfExtractedText {
  readonly text: string;
  readonly pageOffsets?: number[];
  readonly layout?: FieldworkPdfLayout;
  readonly warnings?: string[];
}
export interface FieldworkImageExtractedText {
  readonly text: string;
  readonly warnings?: string[];
}
export interface FieldworkSourceAdapters {
  readonly pdf?: {
    readonly id: string;
    readonly extract: {
      extract(bytes: Uint8Array): FieldworkPdfExtractedText | Promise<FieldworkPdfExtractedText>;
    };
  };
  readonly image?: {
    readonly id: string;
    readonly extract: {
      extract(bytes: Uint8Array): Promise<FieldworkImageExtractedText>;
    };
  };
}

export interface RunOptions {
  readonly taskPath: string;
  readonly sourcePath?: string;
  readonly snapshotRef?: string;
  readonly snapshotRoot?: string;
  readonly sourceAdapters?: FieldworkSourceAdapters;
  readonly root?: string;
  readonly runtime?: FieldworkRuntimeBinding;
  readonly signal?: AbortSignal;
}
/**
 * Structurally mirrors Traverse's own `PortableExtractionOutcome`
 * (extraction-result-envelope.ts) field-for-field rather than importing it: a
 * type-only import from `@kontourai/traverse`'s public barrel here would pull
 * in modules that reference `linkedom`'s bundled (and `skipLibCheck`-unsafe)
 * type declarations into every consumer's type-check, which broke
 * `test:package`'s installed-package smoke check. `fieldworkRunOutcomeSchema`
 * below is the single source of truth this mirrors against — a shape drift
 * fails validation at runtime rather than silently diverging.
 */
export type FieldworkRunOutcome = z.infer<typeof fieldworkRunOutcomeSchema>;
export interface FieldworkRunResult {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "FieldworkRunResult";
  readonly runDirectory: string;
  readonly runResource: string;
  readonly proposalCount: number;
  /** Traverse's own outcome for this extraction, carried verbatim so a truncated run cannot read as a complete one. */
  readonly outcome: FieldworkRunOutcome;
}
export interface FieldworkAcquisitionOptions {
  readonly url: string;
  readonly snapshotRoot?: string;
  readonly maxPages?: number;
  readonly maxDepth?: number;
  readonly discovery?: "links" | "sitemap" | "both";
  readonly render?: "never" | "on-shell" | "always";
}
export interface FieldworkAcquisitionResult {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "FieldworkAcquisitionResult";
  readonly pages: readonly {
    readonly sourceRef: string;
    readonly status: number;
    readonly depth: number;
    readonly rendered: boolean;
    readonly warningCount: number;
  }[];
  readonly truncated: boolean;
  readonly warningCount: number;
}
export interface FieldworkBatchSource {
  readonly id: string;
  readonly sourcePath?: string;
  readonly snapshotRef?: string;
  readonly snapshotRoot?: string;
}
export interface FieldworkBatchOptions {
  readonly taskPath: string;
  readonly sources: readonly FieldworkBatchSource[];
  readonly root?: string;
  readonly runtime?: FieldworkRuntimeBinding;
  readonly sourceAdapters?: FieldworkSourceAdapters;
  readonly signal?: AbortSignal;
}
export interface FieldworkBatchRunResult {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "FieldworkBatchRunResult";
  readonly items: readonly ({
    readonly id: string;
    readonly ok: true;
    readonly run: FieldworkRunResult;
  } | {
    readonly id: string;
    readonly ok: false;
    readonly error: { readonly code: string; readonly message: string };
  })[];
  readonly succeeded: number;
  readonly failed: number;
}
export interface FieldworkFailure {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
}
export interface FieldworkHostNavigationItemV1 {
  readonly label: string;
  readonly href: string;
}
export interface FieldworkHostPresentationV1 {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "FieldworkHostPresentation";
  readonly eyebrow: string;
  readonly title: string;
  readonly theme: "light" | "dark";
  readonly navigation: readonly FieldworkHostNavigationItemV1[];
  readonly returnAction?: FieldworkHostNavigationItemV1;
}
export type FieldworkLifecycleEventType =
  | "run-created"
  | "run-opened"
  | "review-event-persisted"
  | "review-exported"
  | "run-closed";
export interface FieldworkLifecycleEventV1 {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "FieldworkLifecycleEvent";
  readonly sequence: number;
  readonly type: FieldworkLifecycleEventType;
  readonly runResource: string;
  readonly revision: number;
  readonly eventCount: number;
}
export type FieldworkLifecycleListener = (event: FieldworkLifecycleEventV1) => void;
/**
 * The reviewer a host vouches for. The server stamps it on every decision it
 * accepts, with its own clock; nothing a client sends replaces it. `agent`
 * records every decision as agent-made. Omit it and decisions are recorded
 * with the `unattributed` actor kind.
 */
export interface FieldworkReviewerIdentity {
  readonly id: string;
  readonly kind: "human" | "agent";
}
export interface OpenRunOptions {
  readonly port?: number;
  readonly reviewer?: FieldworkReviewerIdentity;
  readonly presentation?: FieldworkHostPresentationV1;
  /**
   * Exact HTTP(S) origin allowed to embed the review UI. Omit to deny framing.
   * Paths, credentials, query strings, and fragments are rejected.
   *
   * The embedding page can change an open review's theme by posting
   * `{ kind: "FieldworkHostTheme", theme: "light" | "dark" }` to the frame.
   * Nothing else is read from that message, and decisions are kept.
   */
  readonly embeddingOrigin?: string;
  readonly onLifecycleEvent?: FieldworkLifecycleListener;
}
export interface OpenRunService {
  readonly url: string;
  readonly baseUrl: string;
  readonly capabilityToken: string;
  readonly presentation: FieldworkHostPresentationV1;
  view(): Promise<FieldworkRunViewV1>;
  subscribe(listener: FieldworkLifecycleListener): () => void;
  close(): Promise<void>;
}
export interface FieldworkRunViewV1 {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "FieldworkRunView";
  readonly ok: true;
  readonly run: { readonly resource: string; readonly revision: number };
  /** Survey-owned inspector payload, transported as validated JSON. */
  readonly inspector: JsonObject;
  /**
   * What the extraction behind this review covered. `outcome` is Traverse's own;
   * `coverage` counts its per-chunk coverage and is present exactly when
   * Traverse recorded it (a partial outcome), so the workbench can say how much
   * of the source went unread before anyone reviews it.
   */
  readonly extraction: {
    readonly outcome: FieldworkRunOutcome;
    readonly coverage?: {
      readonly chunkCount: number;
      readonly incompleteChunkCount: number;
      /** Chunks a chunk cap dropped whose text is not in the prepared artifact; counted in both totals. */
      readonly droppedChunkCount?: number;
    };
  };
  /** Present when review is blocked; a run awaiting upgrade can still have a historical export. */
  readonly reviewBlocked?: { readonly reason: "created-by-older-fieldwork" | "unbound-envelope" | "upgrade-required"; readonly message: string };
  readonly review: {
    /** Survey-owned snapshot, transported as validated JSON and validated semantically before serving. */
    readonly snapshot: JsonObject;
    readonly items: readonly JsonObject[];
    readonly events: readonly JsonObject[];
    readonly apply: JsonObject;
    /**
     * Survey's extraction import record the queue was built from, rebuilt from
     * the run's stored envelope. Present for a first review round; absent for a
     * recheck round, whose items are Lookout's transitions rather than the
     * import's. The workbench checks the queue against it on every load.
     */
    readonly extractionImport?: JsonObject;
    /**
     * Queue items whose proposed value does not satisfy its field's declared
     * schema (Traverse's `evidenceMatch.schema` is not `ok`): a number field
     * proposed as text, a date not in `YYYY-MM-DD` form. Present only when
     * there is one. Accepting such a value exports its claim under
     * `reviewRound.groundingRefused` with a `schema-mismatch` gap.
     */
    readonly schemaMismatches?: readonly {
      readonly reviewItemName: string;
      readonly fieldPath: string;
      readonly candidateId: string;
      readonly schema: string;
      readonly valueType?: string;
    }[];
  };
}
export interface ReviewMutationSuccessV1 {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "ReviewMutationResult";
  readonly ok: true;
  readonly events: readonly JsonObject[];
  readonly eventCount: number;
  readonly revision: number;
  readonly apply: JsonObject;
}
export type ReviewMutationResponseV1 = ReviewMutationSuccessV1 | (FieldworkFailure & { readonly eventCount?: number });
export interface PreparedArtifactViewV1 {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "PreparedArtifactView";
  readonly ok: true;
  readonly text: string;
  readonly artifact: {
    readonly ref: string;
    readonly digest: string;
    readonly contentLength: number;
    readonly file: "prepared.txt";
  };
}
/**
 * A reviewed export. `bundle` is a Surface trust bundle that validates on its
 * own; Fieldwork's grounding evaluation and round scope travel beside it
 * rather than as extra top-level bundle keys, which Surface 4 refuses.
 */
export interface ReviewedExportV1 {
  readonly apiVersion: "fieldwork.kontourai.io/v1";
  readonly kind: "ReviewedExport";
  readonly bundle: JsonObject;
  readonly reviewedGrounding: JsonObject;
  readonly reviewRound: JsonObject;
}

export interface ReviewedExportV2 {
  readonly apiVersion: "fieldwork.kontourai.io/v2";
  readonly kind: "ReviewedExport";
  readonly exportProfile: "fieldwork.reviewed-export.v2/survey9";
  readonly bundle: JsonObject;
  readonly reviewedGrounding: JsonObject;
  readonly reviewRound: JsonObject;
}
export type ReviewedExport = ReviewedExportV1 | ReviewedExportV2;

export interface FieldworkTask {
  readonly apiVersion: "fieldwork.kontourai.io/v1alpha1";
  readonly kind: "FieldworkTask";
  readonly metadata: { readonly name: string };
  readonly spec: {
    readonly traverse: {
      readonly version: string;
      readonly targetSchema: readonly {
        readonly path: string;
        readonly type: "string" | "number" | "boolean" | "date" | "enum" | "array" | "object";
        readonly enumValues?: readonly string[];
        readonly description?: string;
        readonly required?: boolean;
        readonly inferenceType?: "explicit" | "inferred";
      }[];
      readonly guidance?: string;
    };
    readonly projections: readonly {
      readonly fieldPath: string;
      readonly pattern: string;
      /** Literal fixture sentences containing one {integer} placeholder. */
      readonly integerClauses?: readonly string[];
      readonly claim: {
        readonly subjectType: string;
        readonly subjectId: string;
        readonly facet: string;
        readonly claimType: string;
        readonly impactLevel: "low" | "medium" | "high" | "critical";
      };
    }[];
  };
}

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().finite(), z.string(),
  z.array(jsonValueSchema),
  z.record(z.string(), jsonValueSchema)
]));
export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), jsonValueSchema);
const failureSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }).strict()
}).strict();
const hostNavigationItemSchema: z.ZodType<FieldworkHostNavigationItemV1> = z.object({
  label: z.string().min(1).max(128),
  href: z.string().min(1).max(2_048).superRefine((value, context) => {
    try {
      const protocol = new URL(value).protocol;
      if (protocol !== "http:" && protocol !== "https:") throw new Error("unsupported protocol");
    } catch {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "host navigation must use an absolute HTTP(S) URL" });
    }
  }),
}).strict();
export const fieldworkHostPresentationSchema: z.ZodType<FieldworkHostPresentationV1> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("FieldworkHostPresentation"),
  eyebrow: z.string().min(1).max(128),
  title: z.string().min(1).max(256),
  theme: z.enum(["light", "dark"]),
  navigation: z.array(hostNavigationItemSchema).max(8),
  returnAction: hostNavigationItemSchema.optional(),
}).strict();
export const fieldworkLifecycleEventSchema: z.ZodType<FieldworkLifecycleEventV1> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("FieldworkLifecycleEvent"),
  sequence: z.number().int().positive(),
  type: z.enum(["run-created", "run-opened", "review-event-persisted", "review-exported", "run-closed"]),
  runResource: z.string().min(1).max(512),
  revision: z.number().int().nonnegative(),
  eventCount: z.number().int().nonnegative().max(TRANSPORT_LIMITS.events),
}).strict();
/**
 * Mirrors Traverse's PortableExtractionOutcome exactly (extraction-result-envelope.ts):
 * a distinct discriminated shape per status so a partial or failed run cannot be
 * mistaken for `success` by anything reading FieldworkRunResult alone.
 */
export const fieldworkRunOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("success") }).strict(),
  z.object({
    status: z.literal("partial"),
    // The first four are early stops; the last three are content lost on a
    // dispatched chunk (Traverse 3). `fieldwork.ts` checks this list against
    // Traverse's exported `ExtractionPartialReason` in both directions, so a
    // reason added or removed upstream fails the build rather than a parse.
    reason: z.enum([
      "cancelled", "max-provider-calls", "max-total-tokens", "max-chunks",
      "provider-failure", "content-truncated", "output-truncated",
    ]),
  }).strict(),
  z.object({
    status: z.literal("failure"),
    category: z.enum(["invalid-config", "invalid-task", "preparation", "provider", "unexpected"]),
    code: z.string(),
  }).strict(),
]);
export const fieldworkRunResultSchema: z.ZodType<FieldworkRunResult> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("FieldworkRunResult"),
  runDirectory: z.string(),
  runResource: z.string(),
  proposalCount: z.number().int().nonnegative(),
  outcome: fieldworkRunOutcomeSchema,
}).strict();
export const fieldworkAcquisitionResultSchema: z.ZodType<FieldworkAcquisitionResult> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("FieldworkAcquisitionResult"),
  pages: z.array(z.object({
    sourceRef: z.string(),
    status: z.number().int().min(100).max(599),
    depth: z.number().int().nonnegative(),
    rendered: z.boolean(),
    warningCount: z.number().int().nonnegative(),
  }).strict()).max(500),
  truncated: z.boolean(),
  warningCount: z.number().int().nonnegative(),
}).strict();
export const fieldworkBatchRunResultSchema: z.ZodType<FieldworkBatchRunResult> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("FieldworkBatchRunResult"),
  items: z.array(z.discriminatedUnion("ok", [
    z.object({ id: z.string(), ok: z.literal(true), run: fieldworkRunResultSchema }).strict(),
    z.object({ id: z.string(), ok: z.literal(false), error: z.object({
      code: z.string(),
      message: z.string(),
    }).strict() }).strict(),
  ])).min(1).max(128),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
}).strict().superRefine((value, context) => {
  if (value.succeeded + value.failed !== value.items.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "batch counts do not match item count" });
  }
});

export const fieldworkRunViewSchema: z.ZodType<FieldworkRunViewV1> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("FieldworkRunView"),
  ok: z.literal(true),
  run: z.object({ resource: z.string(), revision: z.number().int().nonnegative() }).strict(),
  inspector: jsonObjectSchema,
  extraction: z.object({
    outcome: fieldworkRunOutcomeSchema,
    coverage: z.object({
      chunkCount: z.number().int().positive(),
      incompleteChunkCount: z.number().int().nonnegative(),
      droppedChunkCount: z.number().int().positive().optional(),
    }).strict().refine((value) => value.incompleteChunkCount <= value.chunkCount
      && (value.droppedChunkCount ?? 0) <= value.incompleteChunkCount).optional(),
  }).strict(),
  reviewBlocked: z.object({
    reason: z.enum(["created-by-older-fieldwork", "unbound-envelope", "upgrade-required"]),
    message: z.string().min(1).max(512),
  }).strict().optional(),
  review: z.object({
    snapshot: jsonObjectSchema,
    items: z.array(jsonObjectSchema).max(TRANSPORT_LIMITS.reviewItems),
    events: z.array(jsonObjectSchema).max(TRANSPORT_LIMITS.events),
    apply: jsonObjectSchema,
    extractionImport: jsonObjectSchema.optional(),
    schemaMismatches: z.array(z.object({
      reviewItemName: z.string().min(1).max(512),
      fieldPath: z.string().min(1).max(512),
      candidateId: z.string().min(1).max(512),
      schema: z.string().min(1).max(64),
      valueType: z.string().min(1).max(64).optional(),
    }).strict()).min(1).optional(),
  }).strict()
}).strict();
const reviewMutationSuccessSchema: z.ZodType<ReviewMutationSuccessV1> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("ReviewMutationResult"),
  ok: z.literal(true),
  events: z.array(jsonObjectSchema).max(TRANSPORT_LIMITS.events),
  eventCount: z.number().int().nonnegative().max(TRANSPORT_LIMITS.events),
  revision: z.number().int().nonnegative(),
  apply: jsonObjectSchema
}).strict();
export const reviewMutationResponseSchema: z.ZodType<ReviewMutationResponseV1> = z.union([
  reviewMutationSuccessSchema,
  failureSchema.extend({ eventCount: z.number().int().nonnegative().optional() }).strict()
]);
export const preparedArtifactViewSchema: z.ZodType<PreparedArtifactViewV1> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("PreparedArtifactView"),
  ok: z.literal(true),
  text: z.string().max(TRANSPORT_LIMITS.sourceBytes),
  artifact: z.object({
    ref: z.string(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    contentLength: z.number().int().nonnegative().max(TRANSPORT_LIMITS.sourceBytes),
    file: z.literal("prepared.txt")
  }).strict()
}).strict();
export const reviewedExportV1Schema: z.ZodType<ReviewedExportV1> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1"),
  kind: z.literal("ReviewedExport"),
  bundle: jsonObjectSchema,
  reviewedGrounding: jsonObjectSchema,
  reviewRound: jsonObjectSchema,
}).strict();

export const reviewedExportV2Schema: z.ZodType<ReviewedExportV2> = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v2"),
  kind: z.literal("ReviewedExport"),
  exportProfile: z.literal("fieldwork.reviewed-export.v2/survey9"),
  bundle: jsonObjectSchema, reviewedGrounding: jsonObjectSchema, reviewRound: jsonObjectSchema,
}).strict();
export const reviewedExportSchema: z.ZodType<ReviewedExport> = z.union([reviewedExportV1Schema, reviewedExportV2Schema]);

export function parseReviewMutationSuccess(value: unknown): ReviewMutationSuccessV1 {
  return reviewMutationSuccessSchema.parse(toWireJson(value));
}
export function parseFieldworkRunView(value: unknown): FieldworkRunViewV1 {
  return fieldworkRunViewSchema.parse(toWireJson(value));
}
export function parsePreparedArtifactView(value: unknown): PreparedArtifactViewV1 {
  return preparedArtifactViewSchema.parse(toWireJson(value));
}
export function parseReviewedExportV1(value: unknown): ReviewedExportV1 {
  return reviewedExportV1Schema.parse(toWireJson(value));
}
export function parseReviewedExportV2(value: unknown): ReviewedExportV2 {
  return reviewedExportV2Schema.parse(toWireJson(value));
}
export function parseReviewedExport(value: unknown): ReviewedExport {
  return reviewedExportSchema.parse(toWireJson(value));
}

function toWireJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
