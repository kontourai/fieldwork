import { z } from "zod";
import { createExtractionTaskSpec, validateExtractionTaskSpec, type ExtractionTaskSpec } from "@kontourai/traverse";
import { FIELDWORK_SOURCE_BYTES } from "./fieldwork-limits.js";

export const FIELDWORK_LIMITS = {
  taskBytes: 256 * 1024,
  sourceBytes: FIELDWORK_SOURCE_BYTES,
  requestBodyBytes: 16 * 1024 * 1024,
  artifactBytes: 32 * 1024 * 1024,
  /**
   * Ceiling on a reviewed export's estimated size: the serialized extraction
   * envelope times the number of first-round review items. Each item's
   * reviewed-extraction evidence embeds the whole import record, so export size
   * grows with the square of the proposal count until Surface's evidence
   * profile has a compact form (fieldwork#141). At large proposal counts (N=128
   * in testing) the actual export runs about 1.5x this estimate; at small N the
   * estimate is dominated by fixed envelope overhead and the ratio does not
   * hold. Either way this ceiling keeps a refused export far below V8's maximum
   * string length.
   */
  reviewedExportEstimateBytes: 32 * 1024 * 1024,
  projections: 128,
  reviewItems: 10_000,
  events: 10_000,
  string: 4_096,
  pattern: 512
} as const;

const bounded = z.string().min(1).max(FIELDWORK_LIMITS.string);

export const fieldworkTaskSchema = z.object({
  apiVersion: z.literal("fieldwork.kontourai.io/v1alpha1"),
  kind: z.literal("FieldworkTask"),
  metadata: z.object({ name: z.string().max(128).regex(/^[a-z0-9][a-z0-9-]*$/) }).strict(),
  spec: z.object({
    traverse: z.object({ version: bounded, targetSchema: z.array(z.object({
      path: bounded, type: z.enum(["string", "number", "boolean", "date", "enum", "array", "object"]),
      enumValues: z.array(bounded).max(256).optional(), description: bounded.optional(), required: z.boolean().optional(),
      inferenceType: z.enum(["explicit", "inferred"]).optional()
    }).strict()).min(1).max(FIELDWORK_LIMITS.projections), guidance: bounded.optional() }).strict(),
    projections: z.array(z.object({
      fieldPath: bounded, pattern: z.string().min(1).max(FIELDWORK_LIMITS.pattern),
      integerClauses: z.array(z.string().max(FIELDWORK_LIMITS.pattern)
        .regex(/^[^{}\r\n]+\{integer\}[^{}\r\n]+$/).refine((clause) => clause === clause.trim())).min(1).max(8).optional(),
      claim: z.object({
        subjectType: bounded, subjectId: bounded, facet: bounded,
        claimType: bounded, impactLevel: z.enum(["low", "medium", "high", "critical"])
      }).strict()
    }).strict()).min(1).max(FIELDWORK_LIMITS.projections)
  }).strict()
}).strict();

export type FieldworkTask = z.infer<typeof fieldworkTaskSchema>;

export function parseFieldworkTask(value: unknown): FieldworkTask {
  const task = fieldworkTaskSchema.parse(value);
  const extractionTask = createExtractionTaskSpec(task.spec.traverse);
  const issue = validateExtractionTaskSpec(extractionTask, extractionTask.targetSchema);
  if (issue) throw new Error(`Invalid Traverse task: ${issue}`);
  const projectionFieldPaths = new Set<string>();
  for (const projection of task.spec.projections) {
    if (projectionFieldPaths.has(projection.fieldPath)) {
      throw new Error(`Projection ${projection.fieldPath} is declared more than once`);
    }
    projectionFieldPaths.add(projection.fieldPath);
    if (!extractionTask.targetSchema.some((field) => field.path === projection.fieldPath)) {
      throw new Error(`Projection ${projection.fieldPath} is not declared by the Traverse task`);
    }
    if (projection.integerClauses && !extractionTask.targetSchema.some(
      (field) => field.path === projection.fieldPath && field.type === "number",
    )) throw new Error(`Projection ${projection.fieldPath} requires a number field for integer clauses`);
    deterministicPattern(projection.pattern, projection.fieldPath);
  }
  return task;
}

export function deterministicPattern(pattern: string, fieldPath = "projection"): RegExp {
  // Deterministic Fieldwork fixtures support literal labels followed by exactly
  // one line-bounded capture. This excludes nested/repeated groups, lookarounds,
  // backreferences, dot-stars, and other catastrophic-backtracking surfaces.
  const match = /^([A-Za-z0-9 _./-]+): \(\[\^\\n\]\+\)$/.exec(pattern);
  if (!match) {
    throw new Error(`Projection ${fieldPath} uses an unsupported deterministic pattern`);
  }
  const literalLabel = match[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${literalLabel}: ([^\\n]+)`, "m");
}

export function traverseTask(task: FieldworkTask): ExtractionTaskSpec {
  return createExtractionTaskSpec(task.spec.traverse);
}

/**
 * Order-independent JSON serialization. Two values that carry the same content
 * serialize identically no matter what order their keys were produced in, so
 * content equality can be decided without depending on key order. Key order is
 * not a contract: the same Survey event reaches Fieldwork through several
 * schemas (wire, persisted, Survey's own), and each emits its own key order.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export interface FieldworkFailure {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
}

export function failure(code: string, message: string): FieldworkFailure {
  return { ok: false, error: { code, message } };
}
