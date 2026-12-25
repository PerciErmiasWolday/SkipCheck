# SkipCheck

**Behavioural keyboard-navigation testing.** SkipCheck drives a real browser with real
Tab and Enter key presses and measures how much keyboard effort it takes to reach a
page's main content — with and without its skip link — and whether that skip link
actually works.

> SkipCheck reports observed behaviour. It never claims a page is "accessible" or
> "WCAG compliant", and a missing skip link is not by itself reported as a failure.

## Why

Keyboard-only users often have to press Tab through headers, navigation menus, search
controls and banners before reaching the content they came for. Skip links exist to
shortcut this, but many skip links look correct in the HTML and still fail in use: the
target id is missing, the link never becomes visible, or a script scrolls the page
without moving keyboard focus, so the next Tab jumps straight back into the menu.

Structural checkers inspect markup. SkipCheck observes *behaviour*: where focus actually
goes after each key press.

## Install

Running SkipCheck requires Node.js 20 or newer. Developing it (running the tests) requires
Node.js 22.12 or newer, because of Vitest.

```sh
git clone <this repository> skipcheck && cd skipcheck
npm install
npx playwright install chromium   # downloads the browser build Playwright expects
npm run build
```

## Quick start

```sh
node dist/cli/index.js scan https://example.com
# or, after `npm link`:
skipcheck scan https://example.com
```

More examples:

```sh
skipcheck scan http://localhost:3000 --headed                 # watch it happen
skipcheck scan https://example.com --max-tabs 200             # long navigation
skipcheck scan https://example.com --main-selector "#content" # non-standard layout
skipcheck scan https://example.com --format json --output reports/home.json
skipcheck scan https://example.com --fail-on error,incomplete # CI gate
skipcheck scan https://example.com --verbose                  # full traces
```

Only scan sites you own or are permitted to test. SkipCheck only presses Tab, and presses
Enter only on a verified same-document fragment link. It never submits forms or follows
links to other pages.

## Example output

From [`tests/fixtures/02-missing-target.html`](tests/fixtures/02-missing-target.html)
(full file: [examples/sample-terminal-report.txt](examples/sample-terminal-report.txt)):

```
NAVIGATION METRICS

  Baseline effort       10 Tab presses
  Tabs to skip link     1
  Assisted effort       not available (skip link did not lead into main content: sequential start unchanged)
  ...
FAIL    SKIP_LINK_TARGET_MISSING
        The skip link points to "#main-content", but no element with that id or name exists.
FAIL    SKIP_LINK_ACTIVATION_FAILED [assisted]
        Activating the skip link with Enter did not change where keyboard navigation continues (only the URL fragment changed).
```

A JSON report for a working skip link: [examples/sample-report.json](examples/sample-report.json).
Unavailable numbers are never replaced with 0. They carry a reason instead:

```json
"keystrokesSaved": { "status": "measured", "value": 7 },
"effortReductionPercent": { "status": "unavailable", "reason": "the skip-link path did not reach main content" }
```

## What is measured

| Metric | Meaning |
| --- | --- |
| `baselineTabsToMain` | Tab presses from a fresh page to the first focusable element inside main content, without using a skip link |
| `tabsToSkipLink` | Tab presses until the skip link receives focus |
| `tabsToMainWithSkip` | All Tab presses on the skip-link path until focus is inside main |
| `totalKeystrokesWithSkip` | `tabsToMainWithSkip` + 1 (Enter) |
| `keystrokesSaved` | baseline − assisted; only computed when both paths end on the **same** element |
| `effortReductionPercent` | saved ÷ baseline × 100, one decimal place |

The full method, including what cannot be inferred, is in [docs/methodology.md](docs/methodology.md).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Scan finished; no `--fail-on` condition met |
| 1 | A finding matching `--fail-on` (`error` / `warning`) was observed: a site problem |
| 2 | Invalid input or configuration |
| 3 | Browser or execution failure: an environment problem, not a site result |
| 4 | Scan incomplete (`partial`) and `--fail-on` includes `incomplete` |

## Architecture

```
 CLI (parseArgs) ──► resolveConfig ──► scan() ──► reporters (terminal / JSON)
                                         │
             ┌───────────────────────────┼────────────────────────────┐
             ▼                           ▼                            ▼
   browser/ (Playwright)        detection/ (pure)             analysis/ (pure)
   session · navigator ·        main-content ·                focus-sequence ·
   in-page agent                skip-link scoring             metrics · findings
```

Browser-dependent code only *observes*. Every decision (which element is main, which
link is a skip link, whether focus is cycling, what the metrics and findings are) is a
pure function over plain data, unit-tested without a browser. See
[docs/architecture.md](docs/architecture.md).

## Supported browsers

Chromium (via Playwright) in this release. Firefox and WebKit handle Tab differently
(for example, Safari's default settings do not move focus to links with Tab), so they
will be added only after their behaviour is verified against the fixtures.

## Limitations

The main ones: shadow DOM and iframe contents are not inspected; the accessible name is
an approximation; colour contrast is not evaluated; and the scan cannot dismiss cookie
banners or modals. Full list: [docs/methodology.md#limitations](docs/methodology.md#limitations).

## Testing

```sh
npm test                 # build, then all unit + browser integration tests
npm run test:unit        # pure functions only, no browser (fast)
npm run test:integration # real Chromium against local fixtures
npm run typecheck
```

Integration tests serve [`tests/fixtures/`](tests/fixtures/) from a local HTTP server and
assert behaviour that is documented in each fixture's header comment.

## Contributing

Issues and pull requests are welcome. For behaviour changes:

1. Add or update a fixture that demonstrates the behaviour, with the expected result
   in its header comment.
2. Write the failing assertion first. Never change a test just to match new output.
3. Keep decisions in pure functions (`src/detection`, `src/analysis`) with unit tests.
4. `npm test` and `npm run typecheck` must pass.

## Roadmap

See [docs/roadmap.md](docs/roadmap.md).

## License

[MIT](LICENSE)
