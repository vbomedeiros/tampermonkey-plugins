# tampermonkey-plugins

A collection of personal Tampermonkey userscripts. Each plugin is a standalone `.user.js` file installable directly from GitHub.

## Plugins

| Plugin | Description | Install |
|--------|-------------|---------|
| [WaniKani Allowed Answers](plugins/wanikani-allowed-answers/) | Shows the hidden meanings WaniKani accepts, on item pages, lessons, and reviews | [Install](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-allowed-answers/wanikani-allowed-answers.user.js) |
| [WaniKani Double-Check](plugins/wanikani-double-check/) | Retype or re-mark answers before they are recorded. Double-Check 3.2.10 without the need to refresh | [Install](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-double-check/wanikani-double-check.user.js) |
| [WaniKani Hide Context Sentence](plugins/wanikani-hide-context-sentence/) | Hides English context sentences until hovered, on lessons, reviews, and vocabulary pages | [Install](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-hide-context-sentence/wanikani-hide-context-sentence.user.js) |
| [WaniKani Kanji Vocabulary in Lessons](plugins/wanikani-kanji-vocab-lessons/) | Shows all vocabulary words for a kanji during WaniKani lessons, sorted by level | [Install](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-kanji-vocab-lessons/wanikani-kanji-vocab-lessons.user.js) |
| [WaniKani to Anki](plugins/wanikani-to-anki/) | **Deprecated, disable it:** replaced by `tools/one_off/wanikani_vocab_notes.py` in anki-plugins. Built copy-ready HTML for Anki's HTML editor from WaniKani vocabulary pages | [Install](https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-to-anki/wanikani-to-anki.user.js) |

## How to install a plugin

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser
2. Click the **Install** link in the plugin's row above (or open its README)
3. Tampermonkey will show an install dialog — click **Install**

Installed scripts auto-update when a new version is pushed to this repo.

## Adding a new plugin

```bash
cp -r plugins/_template plugins/my-plugin
mv plugins/my-plugin/plugin-name.user.js plugins/my-plugin/my-plugin.user.js
# Update metadata headers and README, then add a row to the table above
```

See [CLAUDE.md](CLAUDE.md) for full conventions.

## Development and live testing

Use the [Tampermonkey MCP workflow](TAMPERMONKEY-MCP.md) to update an installed
script from this repository and verify it in Chrome before publishing.
