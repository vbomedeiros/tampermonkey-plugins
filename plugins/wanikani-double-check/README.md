# WaniKani Double-Check (vbomedeiros)

Retype an answer after a typo, or mark it right or wrong, before WaniKani records it.

This is Robin Findley's [Wanikani Double-Check](https://greasyfork.org/en/scripts/35063-wanikani-double-check)
3.2.10 (MIT) with a rewritten install, so it works without refreshing the page.

## Install

1. **Disable the original Wanikani Double-Check** in Tampermonkey. Both replace the
   same submit handler. If both are on, this one shows a notice and does nothing.
2. [Install wanikani-double-check.user.js](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-double-check/wanikani-double-check.user.js)

Existing Double-Check settings carry over: both use Open Framework's `doublecheck`
settings. Without [Open Framework](https://community.wanikani.com/t/instructions-installing-wanikani-open-framework/28549)
the script still works, with default settings and no settings menu.

## What it does

- **Re-type** button, `Escape`, or `Backspace`: discard the answer and try again.
- `+` / `-` or **Mark Right / Wrong**, if allowed in the settings.
- Everything else from the original: mistake delay, Lightning Mode, typo and
  wrong-reading warnings, automatic item info.
- Runs in reviews, extra study, and recent mistakes. Like the original, it stays out of
  the quiz at the end of a lesson. That page has no score counters, which this code
  needs, and mistakes there are not recorded: WaniKani only stores that the lesson was
  started.

## What was wrong with 3.2.10

It installs its buttons on every page-load callback, 500 ms later, without checking
whether they are already there. If that happens twice on one page, there are two sets.
`querySelector` only finds the first, so the last **Re-type** stays disabled forever.
Two lightning bolts beside one gear are the giveaway. A refresh loads the page once,
which is why refreshing helped.

Reproduced with the real Turbo, Stimulus, and Open Framework code on a replica page:
browser Back to a cached quiz, leaving and returning within half a second, and a
repeated `turbo:load`. Which one happens on WaniKani itself was not observed.

| | 3.2.10 | This version |
|---|---|---|
| Install | On page-load callbacks, after 500 ms | Compares the page with what is installed, and fixes the difference |
| Answers in the first 500 ms | Submitted without undo | Can be undone |
| `Enter` twice quickly, Lightning Mode on | Can submit the answer to the next question too | Ignored while checking |
| `Enter` again during the end-of-session pause | Submits the last answer again | Ignored |
| WaniKani changes something it relies on | Quiz can get stuck | Shows a notice and returns to WaniKani's own behavior |

## Notes

The grading and statistics code is the original's, on purpose: it is known to work with
WaniKani's current controllers. When a WaniKani update breaks it, compare with the
original's latest version.

## Tests

```sh
npm ci
npm test
```

The tests use synthetic markup and controllers. Reviews were confirmed working on
WaniKani itself with 1.0.0, in December 2026.
