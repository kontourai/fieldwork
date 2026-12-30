---
status: current
subject: Deterministic fixture oracles
decided: 2026-07-23
evidence:
  - kind: commit
    ref: b92f2733f4d3b7fd8de45b11e33213d2c13942d8
  - kind: commit
    ref: 293f305b7f597af8457d99d9ff2e7b230233607d
  - kind: pr
    ref: https://github.com/kontourai/fieldwork/pull/10
  - kind: issue
    ref: https://github.com/kontourai/fieldwork/issues/9
  - kind: issue
    ref: https://github.com/kontourai/dispatch/issues/28
---

# Deterministic fixture oracles

Status: accepted

The offline deterministic provider is a fixture adapter, not a model simulator. It orders proposals by their actual prepared-source spans. Equal starts sort by span end and then field path, so declaration order cannot change replay order. String and date captures remain literal strings, enum captures must be declared values, and boolean, number, array, and object captures must be unambiguous JSON literals of the declared runtime type. Invalid JSON or a mismatched runtime type fails the run closed.

Each projected field path is unique within a task. Fieldwork rejects duplicates before a run is created so proposal-to-claim ownership cannot depend on declaration order or first-match lookup.

A numeric projection may declare up to eight literal `integerClauses` templates with one `{integer}` placeholder each. The offline provider then collects repeated labels and matching sentences under that one projection. It keeps the original excerpts in source order and deduplicates identical spans. Survey groups competing proposals for a reviewer to resolve. The fixture recognizes specified wording only and cannot establish contractual precedence.

The comparison-neutral corpus fixtures each retain a checked-in `oracle.json`. Tests compare the production `run → Survey events → reviewed export` result to those independent frozen expectations. The oracle pins ordered typed proposals, exact excerpts and `chars:` locators, non-overlap, occurrence resolution, provider and replay metadata, diagnostics and warnings posture, and reviewed claims with their evidence. A source, task, Traverse, Survey, or Surface change that alters these public observations therefore requires an intentional oracle review.

The compact example corpus remains bounded groundwork. A separate generated long-input tier freezes a 25,018-character source, three default Traverse provider calls, overlap deduplication, exact full-text offsets, a late-document proposal, Survey review, and grounded export. The checked-in source specification is complete and non-overlapping so a large opaque filler file is unnecessary.

Runtime conformance separately proves durable authorization, bounded concurrent completion, deterministic ordering, classified chunk failure, call ceilings, and cancellation mechanics. A document-format tier adds an ordered collection of independent child runs from replayable HTML, WebVTT, PDF-layout, and OCR snapshots. Its frozen oracle covers source/snapshot identity, exact prepared-text locators, PDF page/element/table-cell context, OCR posture, source-local failure containment, Survey review, and portable Surface output. Browser evidence covers the shared inspector rendering.

Provider-quality measurement remains follow-up scope in [issue #9](https://github.com/kontourai/fieldwork/issues/9). Traverse and Relay now prove provider-native batching; Dispatch #28 owns preserving that capability through Fieldwork's routed, authorization-bearing runtime composition. Synthetic fixtures do not establish live-provider quality or justify a new extraction pass.
