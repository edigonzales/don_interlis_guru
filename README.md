# Don Interlis

English, static Quarto site for [don.interlis.guru](https://don.interlis.guru). Start at [index.qmd](index.qmd). The home page and [Playground](playground/index.qmd) share one local INTERLIS compiler. The rendered site needs only a static HTTP server.

## Develop and build

Use Git, [Quarto CLI](https://quarto.org/docs/get-started/) **1.11.10** and Python 3 (tested with 3.13). Run commands at the repository root. The checked-in assets include the browser runtime. Ordinary renders require neither a Java build nor a font download.

```sh
quarto --version
shasum -a 256 -c assets.sha256
quarto render
quarto preview --host 127.0.0.1 --port 4357 --no-browser
```

Open <http://127.0.0.1:4357/>. Stop preview with Ctrl+C. HTTP is required for module and worker loading. On Linux you can use `sha256sum -c assets.sha256`.

For a clean build, clone the branch locally into a fresh directory and run the same commands. Quarto writes to `_site/`. Its pre-render hook derives the deliberately broken example from Buildings, checking for exactly one match. The other three models in `assets/examples/` are source files. The Field Guide Lua filter inserts their contents into normal code blocks. Run a full render after changing includes, models or the theme.

The CI workflow checks out the sources, renders, runs the tests and archives the site and screenshots separately. It has read-only repository permissions and no deployment step. Serve only `_site/` at the site root, with JavaScript modules, `image/svg+xml` and `application/wasm` MIME types. Keep worker and compiler files together on the same origin. When replacing the runtime, expire caches for the entire bundle.

## Navigation and content

- `_quarto.yml` defines the page inventory, search dialog, sidebars, resources and footer. Quarto generates the search index, sitemap, canonical URLs and code copy controls. Press **/** or **s** outside form controls to search.
- `theme.scss` owns fonts, layout and responsive styles. The dark theme is scoped to the Playground.
- To add a tool, create `tools/<slug>/index.qmd` following an existing detail page. Include requirements, source and usage links, a tested example, expected output and a next step. Add the item to the Tools sidebar and the shared `_tools.qmd` list. The render glob includes the new page. Update the page and search counts in `scripts/test.py`.
- Use relative QMD links for ordinary pages. Shared includes use Quarto project-root links. Use `../playground/index.html?example=buildings` from a lesson because Quarto leaves query-bearing QMD paths unchanged. Add new IDs only to the fixed map in `assets/js/editor.js`.
- To add a lesson, include one fenced block with attributes such as `{.text model="Parcels.ili"}`, link the exercise, update the chapter list, previous/next links and sidebar, and test the expected change.

## Compiler and privacy

`_editor.qmd` supplies the shared markup. `assets/js/editor.js` draws syntax colours behind a native textarea, normalises newlines through the textarea, and uses UTF-16 offsets returned by the compiler. **Ctrl/⌘ + Enter** compiles. **Tab** leaves the editor. Arrow keys switch output tabs. Use **Save** before leaving or reloading the page.

The home page defers the compiler import until the editor approaches the viewport or the user acts. The Playground starts immediately. `assets/js/compiler.js` reuses one public CompilerClient. Each run opens a memory session, checks the current revision, projects a successful schema and closes the session. The UI serialises requests and ignores superseded responses. The JSON tab shows the compile response. Structure uses a separate diagram response.

Only one self-contained model is supported per run. No remote imports, telemetry, file uploads or browser XTF validation. **Full playground** uses one sessionStorage entry in the current tab. The target removes it immediately and gives explicit example links priority. With blocked storage use **Save**, navigate to Playground and choose **Open .ili**. Browser support requires WebAssembly GC and workers. The CLI remains available if the runtime cannot start.

## Refresh assets

Use trusted upstream material. Inspect changes before updating the checksum list. Run this after an intentional update and commit the affected assets together with the new list.

```sh
find assets -type f ! -path 'assets/js/*' ! -name FindError.ili ! -name .DS_Store |
  LC_ALL=C sort | xargs shasum -a 256 > assets.sha256
shasum -a 256 -c assets.sha256
```

### Illustrations and logo

The initial `Don-Interlis-Swiss-Poster-SVG.zip` contains 13 SVGs and has SHA-256 `b789f594ee7da732c173dd2e6e37a9b678a244b3d965883a0a53b25dd388a49f`. Verify the archive and inspect names, viewBox and XML elements before replacing files. Extract only the approved originals.

```sh
archive=Don-Interlis-Swiss-Poster-SVG.zip
shasum -a 256 "$archive"
unzip -l "$archive"
unzip -o "$archive" don-interlis-hat-tip.svg don-interlis-field-guide.svg \
  don-interlis-laptop-transparent.svg -d assets/illustrations
```

Keep all reserve motifs in the archive outside the published tree. Use external images at 1536 × 1024, preserving paths, colours and transparency. Never convert them. The separate [INTERLIS logo](https://docs.interlis.guru/site-assets/site-logo.png) is the original 300 × 300 PNG. Replace it only with a checked original at `assets/site-logo.png`.

### Fonts

The exact upstream revisions and paths are pinned in [scripts/fonts.py](scripts/fonts.py). It downloads [Recursive 1.085](https://github.com/arrowtype/recursive) and [OpenMono](https://github.com/anomalyco/opencode), with their OFL texts. Use curl and a temporary virtual environment. Review new upstream revisions before changing pins.

```sh
python3 -m venv .work/fonts-env
.work/fonts-env/bin/python -m pip install fonttools==4.69.1 brotli==1.2.1
.work/fonts-env/bin/python scripts/fonts.py
```

The script checks umlauts and axes before and after conversion. Recursive fixes MONO at 0, upright, and preserves CASL and wght. Recursive uses CASL 0 and variable weights for body text (400), navigation (600) and headings (700). On the wordmark, weight 800 and CASL 0.34 give slightly more casual outlines than the weight-only prototype. The browser test compares both extremes before restoring 0.34. Quarto copies WOFF2 files next to the compiled theme. The licences stay under `assets/fonts/`.

### TeaVM WasmGC

The pinned runtime in `assets/browser/` includes local changes to syntax diagnostics and the Web bridge. The [manifest](assets/browser/build-manifest.json) records the base revisions of Web (`aed08a589a56d9940197fdc037cae1b83bbb97c8`) and Compiler (`8cc5062e346fe735a20240828d39421b678066a4`), API 0.25, protocol `interlis.compiler/3.1` and diagnostic catalog v5. The build predates the commits that capture the source changes ([Web f9513b7](https://github.com/edigonzales/interlis-web/commit/f9513b7) and [Compiler 2febed35](https://github.com/edigonzales/interlis-compiler/commit/2febed35)). Use the checked-in assets and verify their checksums for an identical runtime.

The editor displays the bridge's English `message` and optional `hint` as plain text. It uses the returned source range for navigation, including zero-length insertion points. When updating the runtime, verify these fields with the browser suite. Gradle resolves moving SOGEO snapshots, so check both Web and Compiler revisions.

In a **disposable clone** with JDK 25, Node.js 24.22.0 and npm, build the [upstream package](https://github.com/edigonzales/interlis-web/blob/main/docs/usage/browser.md) or obtain the complete matching successful CI artifact.

```sh
git clone https://github.com/edigonzales/interlis-web.git .work/web
(
  cd .work/web
  git checkout --detach "${WEB_REVISION:?Set WEB_REVISION to the reviewed Web commit}"
  npm ci --prefix interlis-wasm-teavm
  ./gradlew "-PnodeExecutable=$(command -v node)" :interlis-wasm-teavm:prepareBrowserHarness
)
python3 scripts/browser.py .work/web/interlis-wasm-teavm/build/web
```

For an update, substitute the reviewed Web revision. The importer verifies the full resource manifest before replacing the cache. It excludes the upstream demo page, demo controller and test harness. Preserve the original manifest, runtime, public client, worker, schemas, types and notices. Update the checksums and rerun the full suite.

## Quality checks

```sh
python3 -m venv .work/test-env
.work/test-env/bin/python -m pip install -r requirements.txt
.work/test-env/bin/python -m playwright install chromium
quarto render
.work/test-env/bin/python scripts/test.py
```

On Linux, Playwright may require `install --with-deps chromium`. Install both the default headless shell and full Chromium for the disposable 200% zoom profile. The tests start their own loopback HTTP server. They check internal targets and fragments, metadata, model text, asset hashes and MIME types, fonts, keyboard navigation, compilation, file round trips, handoff, stale responses, compiler failure paths and network requests. Review the 25 full-page screenshots in `.review/` at 390, 768, 1024, 1440 (DPR 2) and 200% zoom. Layout checks also cover 320, 790 and 791 px. Inspect focus, whitespace, hat and hand, the white book background and the transparent laptop against the dark panel.

### Technical references checked for this revision

All commands on tool pages run in their respective checkouts. Use separate copies when retesting. Compare each README, usage guide, Gradle dependencies and fixture assertions before updating the pages.

| Repository | Reviewed commit | Local check |
| --- | --- | --- |
| interlis-compiler | 990dad26 | Offline Base check, exit 0 |
| interlis-validator | 4f96ec42 | Matching elevations passed, two objects, zero violations |
| interlis-transfer | 0a2cbdc2 | Xtf24LibraryConsumerTest and page reader loop |
| interlis-db | b6a9f1d4 | BaseMapping24 schema, import and export with sibling Transfer and Validator builds |
| interlis-explorer | 8195d67e | Swing classes, ExplorerQueryTest, IqlAssociationTest and exact title query on the relations fixture |
| interlis-web | aed08a58 | Browser harness, standalone module via jwebserver and real worker in Chromium |

The Explorer query was verified through the application query API. The interactive Swing and DBeaver interfaces and a live PostGIS server were outside the automated run.
