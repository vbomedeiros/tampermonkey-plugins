# WaniKani Allowed Answers

Shows the hidden meanings WaniKani accepts for an item (its "allow list"), next to
the Primary and Alternative meanings.

## Install

1. Install [WaniKani Open Framework](https://community.wanikani.com/t/instructions-installing-wanikani-open-framework/28549) if you do not have it. Item data comes from its cache.
2. [Install wanikani-allowed-answers.user.js](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-allowed-answers/wanikani-allowed-answers.user.js)

## What it does

- Adds an **Allowed** row after Alternative on radical, kanji, and vocabulary pages,
  and in the item info for reviews, lesson quizzes, and extra study.
- Adds an **Allowed** section after User Synonyms on a lesson's Meaning tab, before
  Generated Notes if that script is installed.
- Adds nothing when an item has no hidden allowed meanings. Meanings already shown
  as Primary or Alternative are not repeated.
- Shows "Unavailable" with the reason if item data cannot be loaded.

In reviews the row sits inside WaniKani's own Meaning section, so it is only visible
when that section is. Block-list and warning-list entries are not shown.

These meanings are usually hidden for a reason: WaniKani accepts them, but they may
not be good translations.

## Notes

Same idea as Inserio's
[Show Hidden Allowed Answers](https://community.wanikani.com/t/userscript-show-hidden-allowed-answers/66252),
written from scratch. That script stopped working because its pinned Item Info
Injector predates WaniKani's `wk-collapsible-section` layout. This one does not use
the injector: it watches the page and finds the rows by `data-name`
(`primaryMeaning`, `alternativeMeanings`), copying a native row to match its styling.

The rendered `data-note-item-id-value` identifies the item. Item pages without one
fall back to the type and slug in the URL.

## Tests

```sh
npm ci
npm test
```

The DOM tests use synthetic data and markup. The public vocabulary and radical page
layouts were inspected while signed out in December 2026. Version 1.0.0 was confirmed
working in a live vocabulary lesson; reviews have not yet been verified live.
