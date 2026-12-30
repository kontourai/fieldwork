import type { ExtractionProvider, ProviderExtractionInput, ProviderExtractionOutput } from "@kontourai/traverse";
import { FIELDWORK_LIMITS, deterministicPattern, type FieldworkTask } from "./contracts.js";

/** Offline provider for fixtures and repeatable local review; it never accesses credentials or the network. */
export function createDeterministicProvider(task: FieldworkTask): ExtractionProvider {
  return {
    name: "fieldwork-deterministic-v1",
    capabilities: { supported: ["structured-output", "exact-excerpts", "task-specifications", "usage", "warnings"] },
    async extract(input: ProviderExtractionInput): Promise<ProviderExtractionOutput> {
      const proposals = task.spec.projections.flatMap((projection) => {
        const { fieldPath, integerClauses } = projection;
        const pattern = deterministicPattern(projection.pattern, fieldPath);
        const field = input.targetSchema.find((candidate) => candidate.path === fieldPath);
        if (!field) throw new Error(`Projection ${fieldPath} is not declared by the Traverse task`);
        const matches = new Map<string, RegExpExecArray>();
        function add(match: RegExpExecArray) {
          const span = `${match.index}:${match[0].length}`;
          if (matches.has(span)) return;
          if (matches.size >= FIELDWORK_LIMITS.projections) throw new Error(`Too many matches for ${fieldPath}`);
          matches.set(span, match);
        }
        if (integerClauses) {
          // Preserve both the schedule and any competing terms for Survey.
          for (const match of input.content.matchAll(new RegExp(pattern.source, "gm"))) add(match);
          for (const clause of integerClauses) {
            for (const match of input.content.matchAll(integerClause(clause))) {
              const preceding = input.content.slice(0, match.index).trimEnd();
              if (!preceding || /[.!?]$/.test(preceding) || input.content.slice(preceding.length, match.index).includes("\n")) {
                add(match);
              }
            }
          }
        } else {
          const match = pattern.exec(input.content);
          if (match) add(match);
        }
        return Array.from(matches.values(), (match) => ({
          fieldPath, candidateValue: decodeDeterministicValue(match[1].trim(), field),
          confidence: 1, extractor: "fieldwork-deterministic-v1",
          fieldworkSort: { start: match.index, end: match.index + match[0].length },
          // Traverse verifies this excerpt and replaces any provisional locator.
          provenance: { excerpt: match[0], locator: "chars:0-0" }
        }));
      }).sort((left, right) =>
        left.fieldworkSort.start - right.fieldworkSort.start
        || left.fieldworkSort.end - right.fieldworkSort.end
        || compareCodeUnits(left.fieldPath, right.fieldPath)
      ).map(({ fieldworkSort: _fieldworkSort, ...proposal }) => proposal);
      return { proposals, raw: { response: "offline deterministic extraction", model: "fieldwork-deterministic-v1", tokensUsed: 0 } };
    }
  };
}

// Treat task text as literals. Only whitespace and the integer slot vary.
// The caller checks the preceding boundary. Wording alone never proves authority.
function integerClause(template: string): RegExp {
  const [before, after] = template.split("{integer}").map((part) =>
    part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"),
  );
  return new RegExp(`${before}([0-9]{1,15})${after}(?=\\s|$)`, "gi");
}

function decodeDeterministicValue(raw: string, field: ProviderExtractionInput["targetSchema"][number]): unknown {
  switch (field.type) {
    case "array": {
      const value = parseFixtureJson(raw, field.path, "array");
      if (Array.isArray(value)) return value;
      throw invalidFixtureType(field.path, "array");
    }
    case "boolean": {
      const value = parseFixtureJson(raw, field.path, "boolean");
      if (typeof value === "boolean") return value;
      throw invalidFixtureType(field.path, "boolean");
    }
    case "enum":
      if (field.enumValues?.includes(raw)) return raw;
      throw new Error(`Projection ${field.path} produced an invalid enum fixture value`);
    case "number": {
      const value = parseFixtureJson(raw, field.path, "number");
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw invalidFixtureType(field.path, "number");
    }
    case "object": {
      const value = parseFixtureJson(raw, field.path, "object");
      if (value !== null && typeof value === "object" && !Array.isArray(value)) return value;
      throw invalidFixtureType(field.path, "object");
    }
    case "date":
    case "string":
      return raw;
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseFixtureJson(raw: string, fieldPath: string, expectedType: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw invalidFixtureType(fieldPath, expectedType);
  }
}

function invalidFixtureType(fieldPath: string, expectedType: string): Error {
  return new Error(`Projection ${fieldPath} produced an invalid ${expectedType} JSON fixture value`);
}
