# Methodology

This document explains exactly what SkipCheck measures, how, and what the measurements
do **not** tell you.

## What is measured

SkipCheck observes two keyboard paths through the same URL, each in a fresh, isolated
browser context with the same viewport (default 1280×800), locale (en-US) and time
zone (UTC):

1. **Baseline path.** From page load, press Tab repeatedly without using any shortcut,
   until focus first lands on an element *inside* the main content region (not on the
   region itself).
2. **Assisted path.** From page load, press Tab until the selected skip-link candidate
   is focused, press Enter, then press Tab until focus lands inside main content, or
   until the evidence shows that it will not.

All key presses are real Playwright keyboard input. SkipCheck never calls `focus()`,
`click()` or `scrollIntoView()` on the page. After each key press it waits two animation
frames, so that focus handlers can run, and then reads `document.activeElement`.

### Keyboard effort

```
baseline effort  = Tab presses on the baseline path
assisted effort  = Tab presses on the assisted path + 1 (Enter)
keystrokes saved = baseline effort − assisted effort
reduction %      = keystrokes saved ÷ baseline effort × 100   (one decimal place)
```

Example from fixture 01: 8 navigation links sit between a skip link and main.
Baseline: skip link, 8 links, first content link = **10**.
Assisted: Tab (skip link), Enter, Tab (first content link) = **3**.
Saved **7**, reduction **70%**.

Savings are computed **only** when both paths end on the same element, compared by
structural selector. If the skip link targets a region deeper inside main, the two
destinations differ. Both counts are still reported, savings are marked unavailable,
and `INCOMPARABLE_NAVIGATION_PATHS` is emitted.

Negative savings are real measurements and are reported (`NO_EFFORT_REDUCTION`). On a
page with a short header, using a skip link can cost more than tabbing. That is not a
defect.

No composite "accessibility score" is computed. The raw measurements are the output.

## How main content is identified

Strategies are tried in order. The first tier that yields any candidate decides:

1. `--main-selector` (high confidence)
2. exactly one rendered `<main>` (high)
3. exactly one rendered `[role="main"]` (high)
4. the first existing id among `main`, `main-content`, `maincontent`, `mainContent`,
   `content` (low; emits `MAIN_CONTENT_INFERRED`)

If a tier has **several** candidates, SkipCheck stops and reports
`MULTIPLE_MAIN_CANDIDATES` instead of guessing. The
[HTML Standard](https://html.spec.whatwg.org/multipage/grouping-content.html#the-main-element)
states that "a document must not have more than one main element that does not have the
hidden attribute specified".

Identifying the main *region* is separate from reaching the first *focusable element
inside it*. If main contains no focusable elements, Tab-based effort cannot be measured,
and `MAIN_CONTENT_HAS_NO_FOCUSABLE_ELEMENTS` (manual review) is reported rather than a
failure.

## How skip links are detected

Every `<a href>` / `<area href>` whose URL resolves to the **same document** with a
fragment is a candidate, plus any element matching `--skip-link-selector`. Each is scored
with small integer weights, and every point is listed in the candidate's `signals`:

| Signal | Points |
| --- | --- |
| provided via `--skip-link-selector` | +10 |
| text matches a skip pattern (English, Spanish, French, German, Portuguese, Italian, Dutch, Japanese, Chinese, Korean, Russian) | +3 |
| target is or contains main | +3 |
| target is inside main | +2 |
| target is outside main | −1 |
| among the first 3 / first 10 focusable elements | +2 / +1 |
| link itself is inside main (likely table of contents) | −4 |
| target precedes the link (likely back-to-top) | −4 |
| fragment is `#top`, `#header`, … | −4 |

High ≥ 5, medium ≥ 3, low < 3. Text is never required: a link that comes early and points
at main scores high in any language. A link whose target is **missing** still scores
high from its text and position, which is what lets SkipCheck report it as broken.

Only the top candidate with at least medium confidence that is a same-document fragment
link is exercised. SkipCheck does not activate buttons, script-only controls or links to
other pages.

## How skip-link behaviour is judged

1. **Reachability.** Tab until the candidate itself is focused (compared by element
   equality in the page).
   - Reached → measured `tabsToSkipLink`.
   - Focus wrapped through the whole page or cycled first → **measured not reachable**
     (`SKIP_LINK_NOT_KEYBOARD_REACHABLE`, fail).
   - Tab limit or timeout first → **unknown** (`TAB_LIMIT_REACHED`, incomplete).
2. **Visibility while focused**, after any finite CSS animations or transitions finish
   (capped at 1 s). See *Visibility* below.
3. **Activation.** Press Enter. Record the URL fragment, scroll position and focused
   element before and after.
4. **Continuation.** This is the deciding evidence:
   - If Enter itself focused a Tab-reachable element inside main, the endpoint is reached
     with 0 extra Tabs.
   - Otherwise press Tab. If focus is inside main → `SKIP_LINK_NAVIGATION_SUCCESS`.
   - If the first Tab focuses the **same element that followed the skip link in the
     baseline trace**, activation did not change sequential navigation:
     `SKIP_LINK_SCROLL_ONLY` if the page scrolled, else `SKIP_LINK_ACTIVATION_FAILED`.
   - If the first Tab lands in header or navigation → `FOCUS_RETURNS_TO_HEADER`.
   - Otherwise keep pressing Tab (up to `postActivationTabLimit`, default 10). If main is
     still not reached → `SKIP_LINK_ACTIVATION_FAILED`, manual review.

Why step 4 instead of checking focus or scroll: browsers may move the *sequential focus
navigation starting point* to a fragment target without focusing it
([HTML Standard](https://html.spec.whatwg.org/multipage/interaction.html#sequential-focus-navigation-starting-point)).
This was verified in Chromium 161 (fixture 04): after Enter, `activeElement` is `<body>`,
yet the next Tab lands inside main. A scroll without such a move (fixture 07) looks
right on screen but does not help keyboard users.

## Visibility

A heuristic report with verdict `visible`, `hidden` or `uncertain` and the reasons:

| Strong signal (→ hidden) | Weak signal (→ uncertain) |
| --- | --- |
| not rendered (`display: none`, detached) | `clip-path` the tool does not recognise |
| `visibility` not `visible` | centre point covered by another element |
| effective opacity < 0.05 (product over ancestors) | |
| box smaller than 2×2 px | |
| `clip: rect(...)` with no area, `clip-path: inset(≥50%)` | |
| clipped away by an `overflow` ancestor (taking containing blocks into account) | |
| entirely outside the viewport | |

**Not evaluated:** colour contrast, text hidden with `text-indent`, whether the focus
indicator itself is distinguishable. Anything other than `hidden` that matters for a
decision should be confirmed visually.

## Focus cycles

Each Tab yields an element id (from the in-page WeakMap) or "none" (focus left the
document, e.g. into browser UI after the last element). After each step:

- **document wrap:** focus returned to the first element focused, meaning the whole tab
  order was traversed. This is normal.
- **focus stuck:** the same element stayed focused for 3 consecutive Tabs.
- **possible cycle:** the latest element was seen before, and at least 2 consecutive
  positions repeat with the same period, without including the first element.

Stuck and cycle cases are reported as `POSSIBLE_FOCUS_CYCLE`, **manual review**. An
intentionally modal dialog contains focus legitimately, and DOM replacement can create
new identities, so SkipCheck never declares a definitive keyboard trap.

## Scan status

- `completed`: every stage reached a conclusion. Conclusions such as "no main content"
  or "skip link unreachable" count.
- `partial`: a stage was cut short by a SkipCheck limit (`--max-tabs`, `--timeout`), an
  unexpected navigation, or an error in one path. **Partial results must not be counted
  as accessibility passes or failures.**
- `failed`: the page could not be scanned at all (load failure, internal error).

Findings use a separate status: `pass`, `fail`, `manual_review`, `incomplete` or
`observation`.

## What cannot be inferred

- **Conformance.** No WCAG or legal conclusion follows from these tests. A missing skip
  link alone is not a failure: SC 2.4.1 can also be met with landmarks or headings
  ([Understanding 2.4.1](https://www.w3.org/WAI/WCAG22/Understanding/bypass-blocks.html)).
  Guidance links in findings point to related material, not verdicts.
- **Screen-reader experience.** Screen-reader users often navigate by landmarks and
  headings, not Tab.
- **Other viewports, browsers or states.** Results hold for the recorded browser
  version, viewport and logged-out first visit.
- **Perceived visibility.** See *Visibility*.

## Limitations

- **Shadow DOM:** focus inside a shadow root is reported as its host element; selectors
  do not pierce shadow roots.
- **Iframes:** focus inside any iframe is reported as the `<iframe>` element; contents
  are not inspected.
- **Accessible name:** approximated (aria-labelledby, aria-label, label, text, alt, title)
  and truncated to 120 characters. It is not a full accname computation.
- **Cookie banners and modals** are not dismissed. They are part of what a keyboard user
  meets on a first visit, but they can dominate the measurement.
- **Positive tabindex**: real Tab order is always measured, but the DOM-order position
  used in scoring may differ from it.
- **Dynamic pages**: readiness waits are bounded (load ≤5 s, DOM quiet ≤2 s). Content
  that changes afterwards, or differs between the two page loads, can make paths
  incomparable. This is reported, not hidden.
- **Browsers**: Chromium only in this release.
- **Browser chrome**: Tab presses that move focus into browser UI are recorded as "none".

## Fixtures and expected results

| # | Fixture | Expected | Why |
| --- | --- | --- | --- |
| 01 | working skip link, `<main tabindex="-1">` | baseline 10, assisted 3, saved 7 (70%); SUCCESS (pass) | Enter focuses main; next Tab enters it |
| 02 | href `#main-content`, main is `#main` | TARGET_MISSING (fail) + ACTIVATION_FAILED (fail); no savings | next Tab = the element after the link, as in the baseline |
| 03 | visually-hidden clip pattern, no `:focus` rule | NOT_VISIBLE_ON_FOCUS (fail) + SUCCESS (pass) | functional but never perceivable; both are true |
| 04 | revealed on focus via transition; `<main>` without tabindex | hidden before focus, visible on focus, SUCCESS | the sequential starting point moves without DOM focus |
| 05 | no skip link; TOC inside main; back-to-top link | NOT_DETECTED (manual review); baseline 6; no failures | distractors score low; absence is not a failure |
| 06 | 30 nav links, no skip link | baseline 31; with `--max-tabs 20`: TAB_LIMIT_REACHED (incomplete), status `partial`, no failures | incomplete ≠ failure |
| 07 | script does `preventDefault()` + `scrollIntoView()` | SCROLL_ONLY (fail) | page scrolls, but the next Tab goes into the nav |
| — | `isolation-check.html` (test-only) | SUCCESS | fails if the two paths share storage |

## Interpreting results for research

- Always report the denominator, and exclude `partial` and `failed` scans from
  accessibility percentages. Report them separately.
- Record `tool.version`, `environment.browserVersion`, `environment.viewport`, the
  `config` block and `timestamp` from the JSON. They are included for this purpose.
- Repeat scans of dynamic sites and treat measurements that differ between runs as
  unstable.
