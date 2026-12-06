# UI Design Simplification

**Status:** Planning — Round 1 complete, next: **Layer 0 (Root shell)**
**Specs:** [PRD](../specs/PRD.md) · [DESIGN](../specs/DESIGN.md) · [GLOSSARY](../../GLOSSARY.md)

## Goal

Redesign the App UI (`src/ui/`) and, where helpful, its UI-facing server contracts (`src/shared/ui-api.ts`, `src/server/http/ui-routes.ts`) **from scratch** so the frontend is small, explicit, and easy to reason about.

- Preserve current user-visible behaviors for now, but explicitly flag any UX detail that creates disproportionate complexity so we can decide whether to simplify or drop it.
- Keep the core invariants from [DESIGN.md](../specs/DESIGN.md): frozen diff until explicit Reload, snapshot-pinned file/tree reads, live thread state pinned to loaded-diff positions until Reload, Draft semantics, and strict CSP/read-only boundaries.

## Why Simplify (Examples)

- **Centralized root & prop drilling:** [App.tsx](../../src/ui/App.tsx) owns all queries, mutations, modal states, a manual `loadedDiffFiles` cache, and a global `isThreadMutationBusy` lock, drilling callbacks down through intermediate components.
- **Monolithic diff viewer & imperative coupling:** [DiffView.tsx](../../src/ui/components/DiffView.tsx) (~1,300 LOC) mixes file fetching, context expansion, syntax highlighting, line selection, virtualization, and inline composers, while `App` drives it via an imperative `DiffViewHandle` ref (including a `queueMicrotask` workaround across file switches).
- **Duplicated state projections:** Distant components (`App`, `FileSidebar`, `DiffView`, `ThreadPanel`) each independently reconcile live Threads with loaded-diff `positions`.
- **API-induced client complexity:** Shapes like `POST ui/threads` force the client to build synthetic hunks (`composerFile`, `effectiveHunks`) and extract line/context anchors ([Composer.tsx](../../src/ui/components/Composer.tsx)) from data the server already holds via the pinned `snapshot`.

## Approach

We decided on a **clean-slate, top-down redesign of the component hierarchy** (not an incremental refactor of `App` / `DiffView`):

1. **Walk the tree top-down**, one layer at a time, deferring lower-level implementation details until their layer is reached.
2. **At each layer, align on:** component responsibilities, data flow, every piece of local state/hook (preferring derived values, conditional mounting, and keyed remounts over `useEffect` sync), and how distant components share state cleanly.
3. **Keep `ui/*` API changes on the table** whenever reshaping a server endpoint removes awkward client state or synthetic transforms.

## How to Resume

Run a `grilling` session (round-by-round frontier questions with recommended answers worded so "yes" accepts). Start at the current frontier below, **update this document after each round** with settled decisions and the next frontier, and **do not edit application code** until the full design tree is aligned.

| Layer | Focus | Status |
|---|---|---|
| **Layer 0** | Root shell, top-level screen regions, global lifecycles, cross-region shared state | **Next** |
| **Layer 1** | Shell regions (top bar, banners, file sidebar, workspace threads, thread panel, modals, shortcuts) | Pending |
| **Layer 2** | Active file / diff viewer (file loading model, unified/split layout, context gaps, highlighting, selection, virtualization) | Pending |
| **Layer 3** | Leaf components (`ThreadCard`, `Composer`, `SubmitBar`, `CompleteReview`, `FuzzyFinder`) & mutation/API contracts | Pending |

### Next Frontier — Layer 0 (Root Shell)

1. **Top-level regions & tree shape:** What are the distinct top-level regions of the app, and which are siblings vs nested?
2. **Root queries & global lifecycles:** Which queries (`ui/state`, `ui/diff`, `ui/tree`) and lifecycles (SSE `EventSource`, `disk-changed` reload flag, `document.title`) belong at the root vs inside specific regions?
3. **Minimal shared UI state:** What client state truly spans distant regions (selected file, focused thread, diff layout, open overlays), and how should it be represented and shared?
4. **Canonical read model:** How should distant regions read shared projections of `(reviewState, diff)` — especially Threads joined with loaded-diff `positions` — without duplicating that logic?
5. **Cross-region navigation & shortcuts:** How should actions like "jump to thread X", hunk stepping, starting a comment, and global keyboard shortcuts work cleanly without an imperative `DiffViewHandle` ref?

## Decisions Aligned On

- **Round 1 (2026-12-06):** Preserve current user-visible behaviors unless flagged during alignment; do a clean-slate, top-down hierarchy redesign rather than refactoring existing components.
