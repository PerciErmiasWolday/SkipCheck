# Architecture

## Principles

1. **Observation and decision are separate.** Browser code collects facts; pure
   functions interpret them. Interpretation can therefore be unit-tested exhaustively
   without a browser, and a future web UI or GitHub Action can reuse the same engine.
2. **Unknown is not false.** Every measurement is a tagged union
   (`Metric`, `Observation<T>`, `StopReason`, `ActivationOutcome`), so "not measured",
   "measured false", "untested" and "technical failure" can never be confused.
3. **Everything is bounded.** Tab loops, waits and post-activation exploration all have
   explicit limits, and the whole scan has a single time budget (`Deadline`).
4. **Resources are always released.** The browser is closed in a `finally` block, and each
   path's context is closed in its own `finally`. Integration tests check this.

## Components

```
src/
├── cli/
│   ├── index.ts         argv → config → scan → report → exit code (node:util parseArgs)
│   └── exit-codes.ts    pure exit-code policy
├── core/
│   ├── types.ts         the data model (single source of truth)
│   └── scanner.ts       orchestration, isolation, error capture, cleanup
├── browser/             ── only layer that imports Playwright ──
│   ├── session.ts       launch, isolated contexts, bounded page readiness, typed agent client
│   ├── agent.ts         code injected into the page (WeakMap identity, visibility, detection)
│   └── navigator.ts     real Tab/Enter loops: baseline and assisted paths
├── detection/           ── pure ──
│   ├── main-content.ts  ordered main-content selection with ambiguity handling
│   └── skip-links.ts    explainable candidate scoring
├── analysis/            ── pure ──
│   ├── focus-sequence.ts wrap / stuck / cycle classification
│   ├── metrics.ts       effort, savings, comparability
│   └── findings.ts      stable finding codes + evidence + remediation
├── reporters/           terminal.ts, json.ts
├── utils/               validation.ts, errors.ts
├── version.ts
└── index.ts             public programmatic API
```

The proposed end-state layout in the project brief has more files (separate
`focus-tracker`, `keyboard-controller`, `orchestrator` and so on). In the MVP those
responsibilities fit in one module each without becoming hard to read, so they were
consolidated. Splitting is cheap later, but speculative abstraction is costly to remove.

### Module dependencies

```
cli ──► core/scanner ──► browser/* ──► core/types
  │          │                └──► analysis/focus-sequence
  │          ├──► detection/*  ──► core/types
  │          └──► analysis/*   ──► core/types
  └──► reporters/* ──► analysis/findings (describeFocus), core/types
```

Nothing in `detection/` or `analysis/` imports Playwright, and nothing in the engine
imports the CLI.

## Execution flow

```
skipcheck scan URL
  │ parseArgs → resolveConfig          (ConfigError → exit 2)
  ▼
scan(config)
  ├─ launchBrowser                     (BrowserLaunchError → exit 3)
  ├─ Context A (baseline)
  │    ├─ about:blank: validate selectors with a real CSS parser
  │    ├─ loadPage: domcontentloaded → load (≤5 s) → DOM quiet 300 ms (≤2 s)
  │    ├─ agent.detectMainCandidates → selectMainContent()      [pure]
  │    ├─ agent.detectSkipLinks      → rankSkipLinks()          [pure]
  │    └─ runBaseline: Tab, observe, detectRepetition() …       until main / limit / wrap
  ├─ Context B (assisted, fresh cookies/storage/focus)
  │    ├─ loadPage, setMain(same selector)
  │    └─ runAssisted: Tab until candidate focused → visibility → Enter → Tab…
  ├─ computeMetrics()                                           [pure]
  ├─ deriveFindings()                                           [pure]
  └─ finally: browser.close()
  ▼
formatTerminalReport | formatJsonReport → stdout / --output
exitCodeFor(result, --fail-on)
```

## Key engineering decisions

| Decision | Why |
| --- | --- |
| **In-page agent via `context.addInitScript`** | Element identity needs state that lasts across many `evaluate` calls. A `WeakMap<Element, number>` in the page gives stable ids within a document without keeping removed nodes alive. CSS selectors alone cannot tell apart elements that are re-created or have identical attributes. |
| **Typed wrapper per agent method, no eval bridge** | A generic `new Function(source)` bridge is shorter, but it breaks on pages whose Content-Security-Policy forbids `unsafe-eval`, which is common on government and university sites. |
| **Structural selector for cross-page comparison** | Baseline and assisted paths run in different documents, where WeakMap ids mean nothing. A path anchored at the nearest unique id (`#main > a:nth-of-type(2)`) identifies "the same element" across identical loads. If the selectors differ, the result is reported as incomparable rather than guessed. |
| **Two browser contexts, sequential** | Isolation means the assisted path cannot inherit dismissed banners, storage or focus state from the baseline. `tests/fixtures/isolation-check.html` would fail if they did. Running the paths one after the other keeps results deterministic and load on the target low. |
| **The next Tab decides success, not focus after Enter** | Verified in Chromium 161: activating `href="#main"` where `<main>` has no tabindex leaves `document.activeElement` on `<body>`, yet the next Tab lands inside main, because the HTML [sequential focus navigation starting point](https://html.spec.whatwg.org/multipage/interaction.html#sequential-focus-navigation-starting-point) moved. Checking only focus, or only scroll, would misjudge both directions. |
| **"Natural next" comparison** | After Enter, if the next Tab focuses the same element that followed the skip link in the baseline trace, activation provably did not change sequential navigation. This test does not depend on language, landmarks or heuristics. |
| **Bounded readiness, no network-idle** | Analytics beacons and long polling can stop `networkidle` from ever firing. DOMContentLoaded, then a capped `load`, then a capped DOM-quiet window gives predictable timing, and each limit that is hit is recorded in `limitations`. |
| **`node:util parseArgs`, not Commander** | One `scan` command with flat options needs no dependency. Revisit when `batch` and `compare` exist. |
| **Vitest for integration tests too** | The scanner launches and owns its browser, so Playwright Test's browser fixtures would duplicate that. One runner, one config, and the CLI is tested as a real subprocess. |
| **TypeScript 5.9, strict + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`** | These catch the "undefined slipped into a number" class of bugs, which matters most in a measurement tool. No `any` anywhere. |

## Error handling

| Failure | Where it surfaces | Exit |
| --- | --- | --- |
| Bad URL, number, selector length | `ConfigError` from `resolveConfig` | 2 |
| Selector syntax error | `ConfigError` thrown by `scan` after parsing in about:blank | 2 |
| Browser missing / cannot launch | `BrowserLaunchError` with install hint | 3 |
| Page cannot load (DNS, refused, timeout) | `result.status = 'failed'`, `errors[stage=load]` | 3 |
| Error during one path | `errors[stage=baseline|assisted]`, `status = 'partial'` | 0 / 4 |
| Tab limit, scan timeout, page navigated away | `StopReason` + incomplete finding, `status = 'partial'` | 0 / 4 |
| JS dialogs | auto-dismissed, recorded in `limitations` | – |
| Popups | closed immediately | – |

Errors are never silently swallowed. The only `catch` blocks that do not rethrow either
record the problem in the result, or are the cleanup of a popup or dialog that is
already being discarded.

## Complexity

Let *n* be the number of DOM elements, *t* the number of Tab presses (≤ `maxTabs`),
*s* the number of fragment links, and *d* the DOM depth.

| Operation | Cost |
| --- | --- |
| Main-candidate detection | O(n) per strategy, plus O(n) focusable count per candidate |
| Skip-link detection | O(n) for the tab-order list, then O(s · d) for candidates; target lookups are O(1) via `getElementById` |
| One Tab observation | 1 key press + 2 animation frames + O(d) for region, visibility and selector. Building a selector checks id uniqueness per ancestor, so the worst case is O(d · n), and O(d) in typical pages where ids are rare along a path |
| Repetition detection | O(t) per step, called each step → O(t²) per path (t ≤ 1000, negligible next to one browser round trip, roughly milliseconds) |
| Metrics, findings | O(t) |
| Memory | O(t) snapshots per path; the WeakMap does not retain detached nodes |

In practice, wall-clock time is dominated by page load and one round trip per key press,
not by these algorithms.

## Extension points

- **New finding:** add a code to `FindingCode` and a rule in `analysis/findings.ts`, with
  a unit test and, if it is behavioural, a fixture.
- **New reporter:** a function `(ScanResult) => string` in `src/reporters/`.
- **New browser:** extend `SUPPORTED_BROWSERS` and `launchBrowser`, *after* running the
  fixture suite on that engine and documenting its Tab semantics.
- **Batch / compare:** consume the public `scan()` API and the versioned JSON schema.
  No engine changes are needed.
