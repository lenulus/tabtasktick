# Store Screenshot Generator

Makes the pictures for the Chrome Web Store: real screens of the extension with example tabs and a
headline above each, exactly **1280×800**, in all **7 languages** (de, en, es, fr, ja, ko, pt_BR).

Why it works the way it does: [`docs/screenshot-automation-plan.md`](../../../docs/screenshot-automation-plan.md).

---

## Quick start

```bash
cd tabtasktick
npm install                      # once
npx playwright install chromium  # once (downloads the browser Playwright drives)

npm run screenshots              # all languages → screenshots/<locale>/0N-*.png
npm run screenshots -- --locale=en   # just one (fast iteration)
```

- **Needs a screen**: a window appears for each language. On Linux without one, wrap it:
  `xvfb-run -a -s "-screen 0 1600x1100x24" npm run screenshots`.
- Needs `openssl`, which macOS and Linux have.
- **Japanese and Korean on Linux** need the fonts of `fonts-noto-cjk`. With another font that has these
  characters, such as WenQuanYi or Droid Sans Fallback, the headlines look wrong.
- Output goes to `screenshots/<locale>/`, which is **git-ignored**. Each run overwrites it.
- Takes about 20 seconds per language.

## The pictures

The store shows five at most, in the order of their numbers. 06 to 08 are there to choose from.

| File | Screen |
|---|---|
| `01-tab-health.png` | Overview with the suggestions of the health report |
| `02-rules.png` | Rules Engine with four rules and what they did this week |
| `03-tab-limit.png` | Rule editor with the tab limit, in dark mode |
| `04-closed-tabs.png` | Closed tabs with "Reopen" |
| `05-popup.png` | Popup, light and dark |
| `06-tasks.png` | Tasks on the board |
| `07-collection.png` | Details of a collection |
| `08-snooze.png` | Snooze dialog |

## How it works

`capture.mjs` loops over the languages. For each of them it:
1. **Builds a temp copy of the extension** and overwrites `_locales/en/messages.json` with the
   `messages.json` of the language. Chrome uses `_locales/en` for its own language `en-US`, so whatever is
   in there is shown. **`--lang` does not do this** on macOS and Windows.
2. **Starts a web server that stands in for all websites** (`websites.mjs`) and a fresh Chrome in which every
   address leads to it. Nothing is loaded from the internet. Each website has its first letter as its icon,
   so the pictures hold no logos.
3. **Opens 120 example tabs in three windows** (`seed.mjs`), says how long each was unused, and adds a
   collection with notes and tasks.
4. Takes the pictures. What they show is what the extension found and did: the suggestions come from the open
   tabs, and the rules really run. Only the days before are made up (`HISTORY` in `fixtures.mjs`).
5. Puts the headline above each, and checks the size. The exit code is not 0 if anything failed.

## Updating / extending

- **Headlines, collection and tasks:** `CONTENT[<locale>]` in `fixtures.mjs`. What a language does not have
  is shown in English. The translations were made by a model: have them checked before publishing.
- **Tabs:** `websites.mjs`. **What the rules did and closed:** `HISTORY` in `fixtures.mjs`.
- **A new language:** add it to `_locales/`, to `CONTENT` and to `LOCALES` in `fixtures.mjs`.
- **A new picture:** add it to `SHOTS` in `capture.mjs`. They are taken in that order, and each one finds what
  the one before has left.

## Known cosmetic caveats (screenshots only)

- Chrome writes dates and the fields for them in its own language. On Linux the tool starts it in the language
  of the pictures; on macOS and Windows it stays in the language of the computer. For users, it is always theirs.
- Rarely, Chrome gives a page of the extension none of its texts. The tool notices this, says what it found,
  and starts that language again.

## Troubleshooting

- **No window / launch error:** ensure `npx playwright install chromium` ran;
  on Linux use `xvfb-run`.
- **A shot times out:** the view selector or seed may have changed — run a single
  locale (`--locale=en`) and watch the headful window; selectors live in the
  `SHOTS` array in `capture.mjs`.
- **Non-English shot shows English content:** that locale is missing a
  `CONTENT[<locale>]` entry (falling back to `en`): add it in `fixtures.mjs`.
- **Non-English shot shows English UI chrome:** a string isn't internationalized
  in the product (route it through `t()`/`chrome.i18n` and add keys to all
  locales); confirm with `npm run i18n:check` / `npm run i18n:parity`.
