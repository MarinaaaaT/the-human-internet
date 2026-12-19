# Screen map

A map of every page on the website and which page links to which, read from
the source and rebuilt after every production deploy
(`.github/workflows/screen-map.yml`). It's the base for wireframes: what's
there today, how you reach it, its states, and where it sends people off the
site. The iOS app has its own map, built the same way, and each links to the
other: <https://marinaaaat.github.io/the-human-internet-app/>.

```
tools/screen-map/
  extract_web.mjs           reads src/ with the TypeScript compiler → pages + links
  screen-map.notes.yml      what the code can't say: names, groups, states, flags, values it can't resolve
  build.py                  extract + merge notes + render
  render.py, page.html      the outputs: JSON, Markdown, Mermaid, the HTML map
  snapshot-web.mjs          screenshots every page with Playwright
  test/                     extractor tests (node --test)
  package.json              Playwright and yaml, kept apart from the site's own dependencies
```

## Run it

From the repo root, after `npm ci` (the extractor uses the site's own
TypeScript):

```bash
npm --prefix tools/screen-map ci && npx --prefix tools/screen-map playwright install chromium
python3 -m venv /tmp/screen-map-venv && /tmp/screen-map-venv/bin/pip install -r tools/screen-map/requirements.txt
/tmp/screen-map-venv/bin/python tools/screen-map/build.py
node tools/screen-map/snapshot-web.mjs tools/screen-map/out/screen-map.json tools/screen-map/out/web-screens
/tmp/screen-map-venv/bin/python tools/screen-map/build.py --screens tools/screen-map/out/web-screens
open tools/screen-map/out/index.html
```

Screenshots are of the live site, <https://the-human-internet.com>, so they
show what's deployed, not your working copy. Pass `--base
http://localhost:3000` to `snapshot-web.mjs` to shoot `npm run dev` instead.
`/[photoId]` is shot at `/TVyPwW7Q`, the real example photo the home page
links to, and no secrets or accounts are involved.

`build.py` writes into `tools/screen-map/out/` (git-ignored):

| File | For |
|---|---|
| `index.html` + `screens/` | The map: a tree of phone-width screenshots, a panel per page with its desktop screenshot, every page by group below. `#id` in the URL opens one (`#photoId`, `#about-verification`). |
| `screen-map.json` | Everything, for tools and for Claude. |
| `screen-map.md` | The same as text, one section per page. The best thing to hand Claude as context for a redesign. |
| `screen-map.mmd` | A Mermaid flowchart. |

## What counts

- **A page** is a `page.tsx` under `src/app`; its id is its route with
  slashes as hyphens (`/about/verification` → `about-verification`, `/` →
  `home`). Route groups and private folders are handled as Next does.
- **An endpoint** is a `route.ts` that something links or posts to
  (`/[photoId]/download`, `/[photoId]/report`). One nothing links to (the font
  route, read by CSS) is left off.
- **Outside destinations** (the App Store, Discord, the iOS app's
  `thehumaninternet://` scheme) are one node per place.
- **A link** is any `href` or `…Href` prop, a `fetch()`, `router.push()` /
  `replace()` or `redirect()`. Its value is worked out with the type checker,
  so `ROUTES.about`, `SECTION_LINKS.humanity` and template strings resolve. A
  value passed down through a prop is followed back to where the component is
  used. A link is attributed to every page that renders it, through any
  number of components and layouts.
- **The header's links** (`global` in the notes) are on every page, so the
  map lists them once, under Home, and doesn't draw them.
- **Dialogs** (`DialogTitle`) are listed on the page that opens them.

**It fails rather than guessing.** An `href` it can't resolve, or a path that
matches no route, stops the build with the file and line. Either the value
really is dynamic (put what it is under `hrefs` in the notes) or the extractor
needs to learn a pattern (teach `extract_web.mjs`, with a test).

## When you add a page

Nothing is required: merge, deploy, and the map picks it up with a
screenshot. A dynamic route also needs a `shot_path` note to be
screenshotted, and an entry in `screen-map.notes.yml` gives any page a name,
group, states and flags.

## Tests

```bash
node --test tools/screen-map/test/*.test.mjs
```

`the site, pinned` checks every link on today's site against a hand-checked
list. CI runs it only when a pull request changes the extractor, so a
site-only change never needs a test edit.
