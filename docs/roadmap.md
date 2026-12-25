# Product requirements and roadmap

## Product requirements (concise)

**Problem.** Keyboard users may need dozens of Tab presses to reach main content, and
skip links that look correct in markup often fail in use.

**Users.** Frontend, accessibility and QA engineers; administrators of public-sector,
university and transit sites; accessibility researchers.

**Core job.** Given a URL, report (a) the measured keyboard effort to reach main
content, (b) whether a skip mechanism exists, is reachable, is visible on focus and
actually moves keyboard navigation, and (c) how much effort it saves, together with the
evidence for each claim.

**Requirements**

| ID | Requirement | Status |
| --- | --- | --- |
| R1 | Single-command scan of an http(s) URL, including localhost, with no account or backend | ✅ v0.1 |
| R2 | Real Tab/Enter input only; no programmatic focus | ✅ |
| R3 | Separate "measured false", "unknown", "untested" and "technical failure" in data and exit codes | ✅ |
| R4 | Stable finding codes with evidence and remediation; no conformance claims | ✅ |
| R5 | Terminal and versioned JSON output | ✅ |
| R6 | Deterministic results on controlled fixtures | ✅ (7 fixtures + isolation) |
| R7 | Bounded execution (tabs, time) and guaranteed browser cleanup | ✅ |
| R8 | Batch scanning, CSV, aggregate statistics | Phase 3 |
| R9 | Regression comparison between reports | Phase 4 |
| R10 | Firefox and WebKit | Phase 2 |

**Non-goals.** Overall accessibility scoring, WCAG conformance verdicts,
hosted service, accounts.

## Roadmap

### Phase 1: Working MVP ✅ (v0.1.0)

TypeScript project, Chromium, single-URL scan, main and skip-link detection, real
keyboard simulation, baseline and assisted paths, metrics, findings, terminal and JSON
reporters, 7 fixtures, 96 tests, README and docs.

### Phase 2: Engineering hardening

- Fixtures 08–20 from the brief: focus returning to the header via script, focus
  cycling, multiple mains, no landmark, non-focusable fragment target, dynamic main,
  modal boundary, non-English skip link, main with no focusables, broken target after
  client-side routing, same-origin iframe, positive tabindex, short baseline.
- Firefox and WebKit, each verified against the fixture suite first.
- Iframe and shadow-DOM-aware focus inspection.
- Shift+Tab and Escape probes for possible cycles (to tell modal containment from traps).
- Optional screenshots of the focused skip link (off by default).
- `--fail-on` per finding code.

### Phase 3: Research functionality

- `skipcheck batch urls.txt` with conservative concurrency (default 2), per-domain
  pacing, bounded retries for transient load errors, resumable JSONL output.
- CSV export, aggregate statistics (median, p90, with denominators), repeated-run
  stability.
- Standalone HTML report.

### Phase 4: Developer infrastructure

- npm publish (the public API is already in `src/index.ts`).
- `skipcheck compare before.json after.json` with compatibility checks (browser, viewport,
  config, endpoint) and thresholds.
- GitHub Action wrapper; release automation.

### Phase 5: Optional web interface

Only if there is demonstrated demand. It must reuse the engine unchanged and add SSRF
protection (block private and link-local addresses), per-scan resource limits, and
browser sandboxing.

## Technical risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Tab semantics differ across browsers and OS settings | Wrong or unportable measurements | Chromium only until each engine passes the fixture suite; record browser version in every report |
| Non-deterministic pages (A/B tests, ads, rotating banners) | Baseline and assisted paths see different DOMs | Fresh contexts, bounded readiness, endpoint comparability check, `INCOMPARABLE_NAVIGATION_PATHS`; repeated runs in Phase 3 |
| Visibility heuristics produce false "hidden" or "visible" | Misleading findings | Strong and weak signals, an `uncertain` verdict, reasons always listed, manual-review status |
| Cookie banners and modals dominate first-visit navigation | Inflated baselines | Reported as observed (it is real first-visit effort); optional pre-dismiss config in Phase 2 |
| Shadow DOM and iframes hide focus | Under-reporting | Documented limitation; Phase 2 work |
| Sites that block headless browsers | Scan failures | Clear `failed` status and exit code 3; never counted as an accessibility result |
| Scanning sites you don't own | Ethical and legal exposure | Read-only behaviour, no form submission, docs require permission |

## Components to implement yourself

These are good learning exercises. Each is small, self-contained and has an existing
test or fixture to validate against. Try each first, then compare with the existing
code.

1. **`detectRepetition`** (`src/analysis/focus-sequence.ts`): delete the body and make
   `tests/unit/focus-sequence.test.ts` pass. Then try an O(1)-per-step incremental
   version using a `Map<id, lastIndex>`.
2. **`effortReduction` and the comparability rules in `computeMetrics`**: rewrite them
   from the methodology document alone.
3. **The skip-link scoring table** (`scoreSkipLink`): add a new signal, such as "link
   becomes visible on focus", and add the unit tests for it first.
4. **Fixture 08: focus returns to the header.** Write the HTML (a script moves focus to
   the logo on `focus` inside main), document the expected result in the header comment,
   write the failing integration test, then check that `FOCUS_RETURNS_TO_HEADER` fires.
5. **CSV reporter**: one row per scan, flattening `Metric` into `value` / `reason`
   columns. Decide how to escape commas and newlines, and test it.
6. **`compare` command** (Phase 4): define "compatible reports" before writing any code.
