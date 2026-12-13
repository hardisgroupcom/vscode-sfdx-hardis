# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

VS Code extension for **SFDX Hardis** (by Cloudity) - provides an intuitive UI for Salesforce DX, simplifying development, deployment, and CI/CD. Target users range from beginner consultants to expert developers.

- Publisher: `NicolasVuillamy` | License: AGPL-3.0
- CLI dependency: `sfdx-hardis` plugin for Salesforce CLI (`sf`, never legacy `sfdx`)
- Documentation: <https://sfdx-hardis.cloudity.com/>

## Build & Development Commands

```bash
yarn install              # Install dependencies (always use yarn, not npm)
yarn build                # Production build (clean + webpack prod)
yarn dev                  # Development build (webpack dev, single run)
yarn watch                # Development build with file watching
yarn lint                 # ESLint check
yarn lint:fix             # ESLint auto-fix
yarn compile              # TypeScript compilation (tsc, used for tests)
yarn test                 # Run unit/extension tests (requires prior compile: yarn pretest)
yarn test:ui              # Run UI integration tests (real VS Code + mocked sf CLI)
SFDX_HARDIS_UI_TEST_FILES=orgGroups yarn test:ui  # Only the UI suites of the panel you changed (comma separated)
yarn test:ui:labs         # Walk the training course labs (real VS Code + REAL sf CLI + real orgs)
yarn screenshots          # Regenerate the documentation screenshots (no window on the desktop, on Windows)
yarn vsix                 # Package as .vsix for distribution
```

`yarn test:ui` requires the webview bundle AND the compiled sources, in this order: `yarn dev` (webpack: webviews + assets) **then** `yarn compile` (tsc: `out/extension.js` + `out/test`).

`yarn test:ui:labs` drives the same harness in "lab driver" mode: it opens a learner's own clone of the [training course](https://sfdx-hardis-training.cloudity.com/) repository (`SFDX_HARDIS_LAB_WORKSPACE`) instead of a fixture project,
keeps the **real** `sf` CLI on the PATH, and walks the labs through the real panels against real orgs,
answering each question from the rules the course declares in `labs/_assets/lab-drivers.json`.
A question no rule covers fails the lab: a learner would be stuck on it too.
It is never part of an ordinary `yarn test:ui` run, because it changes real orgs and a real repository.
`SFDX_HARDIS_LAB_ONLY=1.3` runs one lab, `=1` a whole level. See `src/test/ui/labDriver.ts`.

`yarn screenshots` drives the same harness in "documentation screenshot" mode: it opens every LWC panel over `test/fixtures/doc-screenshots-project` in light theme and English, captures full-window PNGs (and animated GIF recordings) into `doc-screenshots/`, then `python scripts/build-doc-images.py` crops, annotates and copies them into the sibling `sfdx-hardis/docs/assets/images` folder. See CONTRIBUTING.md.

**Screenshots and UI tests show no window on Windows, and do show one elsewhere.** Two things make that true, and both are needed.
The harness drives VS Code through the Chrome DevTools Protocol (`src/test/ui/cdpWindow.ts`, debugging port set by `src/test/runUiTest.ts`): clicks go to the page, captures are rendered by the page at a fixed size, so the real pointer and keyboard are never used.
And on Windows, outside CI, `runUiTest.ts` starts VS Code on a desktop of its own (`scripts/hidden-desktop`): its window is never drawn on the desktop in use and never takes the focus.
There, `yarn screenshots` and `yarn test:ui` can run in the background while the user works.
On macOS and Linux the window still opens in front of the user at every run: ask before starting one.
`SFDX_HARDIS_UI_VISIBLE=true` brings the window back on Windows, to watch a run.
Never say a run is invisible because the pointer does not move: check that no harness process has a window on the desktop.
Never add a step that moves the real pointer, sends keys to a window, brings a window to the foreground or looks one up by its title.
To see what an LWC panel really renders, add a deep link or a gate to `src/test/ui/docScreenshots.test.ts`, run `yarn screenshots <gate>` with `SFDX_HARDIS_DOC_SCREENSHOTS_DIR` set to an absolute folder, then read the PNG.

### Prebuild steps (run automatically before `yarn build`)
- `yarn sync:schema` - Syncs JSON schema from remote
- `yarn sync:metadata-list` - Syncs metadata list

### Testing locally in VS Code
Press F5 in VS Code to launch the Extension Development Host with the extension loaded.

## Architecture

### Webpack Build System (3 bundles)
Defined in `webpack.common.js`, with `webpack.dev.js` and `webpack.prod.js` overlays:

1. **Extension bundle** (`src/extension.ts` -> `out/extension.js`) - Node target, TypeScript via ts-loader
2. **Worker bundle** (`src/worker.ts` -> `out/worker.js`) - Node target, for multithread CLI execution
3. **LWC Webview bundle** (`src/webviews/lwc-ui/index.js` -> `out/webviews/lwc-ui.js`) - Web target, Babel + LWC compiler

### Core Components

| Component         | File                              | Role                                                 |
|-------------------|-----------------------------------|------------------------------------------------------|
| Entry point       | `src/extension.ts`                | Activation, init telemetry/providers/WebSocket       |
| Command registry  | `src/commands.ts`                 | Registers all VS Code commands                       |
| Command runner    | `src/command-runner.ts`           | Terminal management, background/foreground execution |
| Commands tree     | `src/hardis-commands-provider.ts` | TreeDataProvider for command menu (200+ commands)    |
| Status tree       | `src/hardis-status-provider.ts`   | Org info, git status, expiration                     |
| Plugins tree      | `src/hardis-plugins-provider.ts`  | Dependency tracking and updates                      |
| Pipeline data     | `src/pipeline-data-provider.ts`   | DevOps Pipeline data aggregation (git + CI + orgs)   |
| Apex debugger     | `src/hardis-debugger.ts`          | Apex debug log tracing                               |
| WebSocket server  | `src/hardis-websocket-server.ts`  | Real-time CLI communication (ports 2702-2784)        |
| LWC Panel manager | `src/lwc-panel-manager.ts`        | Manages webview panel lifecycle                      |
| LWC Panel base    | `src/webviews/lwc-ui-panel.ts`    | Creates webview panels, message bridge               |
| Colors            | `src/hardis-colors.ts`            | Org-based VS Code theme coloring                     |
| Logger            | `src/logger.ts`                   | Output channel logging                               |
| Constants         | `src/constants.ts`                | Version requirements, URLs                           |

### Utility Modules (`src/utils/`)
- `cache-manager.ts` - Global state caching with expiration
- `themeUtils.ts` - Icon/emoji theming for tree views
- `orgUtils.ts`, `orgConfigUtils.ts` - Salesforce org helpers
- `projectUtils.ts` - SFDX project detection
- `httpUtils.ts` - `getJson()` / `getText()` / `ping()` over Node's built-in fetch (replaces axios-style deps)
- `executableUtils.ts` - `findExecutable()` cross-platform binary lookup
- `portUtils.ts`, `processUtils.ts` - Port availability and child-process helpers
- `pendingCommandPanels.ts` - Panel adoption for instant command tabs (see Performance below)
- `orgColorUtils.ts` - SLDS-token palette, contrast math and `workbench.colorCustomizations` payloads for the per-org VS Code coloring
- `metadataPresets.ts` - Metadata type presets for the Metadata Retriever
- `salesforceSettingsCheck.ts` - Warns about slow Salesforce settings (e.g. conflict detection)
- `ansiColors.ts`, `sortUtils.ts`, `gitUrlUtils.ts`, `pluginsVersionUtils.ts`, `prePostCommandsUtils.ts` - Small shared helpers (all unit-tested in `src/test/suite/`)
- `pipeline/sfdxHardisConfigHelper.ts` - Singleton config helper, schema loading, LWC config editors
- `pipeline/branchStrategyMermaidBuilder.ts` - Pipeline diagram generation
- `sfdx-hardis-config-utils.ts` - Custom commands/plugins from `.sfdx-hardis.yml`
- `gitProviders/` - GitHub, GitLab, Bitbucket, Azure DevOps, Gitea integrations
- `ticketProviders/` - Jira, Azure Boards, ServiceNow, Aha!, generic ticket integrations
- `providerCredentials.ts` - Secure credential handling for git/ticket providers

### Command Registration Pattern
Each command in `src/commands/` exports a `register*` function called from `src/commands.ts`. Commands that open webview panels create an `LwcUiPanel` with initialization data.

### LWC Webview UI
All custom UI uses Lightning Web Components rendered in VS Code webviews.

- **Bootstrap**: `src/webviews/lwc-ui/index.js` - Reads `data-lwc-id` and `data-init-data` from the DOM, instantiates the correct LWC component
- **Components**: `src/webviews/lwc-ui/modules/s/` - Each component has `.js`, `.html`, `.css`
- **SharedMixin**: `src/webviews/lwc-ui/modules/s/sharedMixin/sharedMixin.js` - Provides i18n (`this.i18n`, `this.t()`) and theme helpers to all LWC components
- **Shared components**: `s/hardisDatatable` (see below), `s/spinner`, `s/typeahead`, `s/multilineHelptext`, `s/avatarUtils` - reuse these instead of rebuilding
- **Message bridge**: `window.sendMessageToVSCode(message)` (LWC->Extension) and `panel.webview.postMessage(message)` (Extension->LWC)

Key message types: `initialize`, `openExternal`, `runCommand`, `refreshPipeline`, `addLogLine`, `completeCommand`, `openFile`, `downloadFile`

**LWC constraint**: No ternaries or expression evaluations in HTML templates.

#### Styling (theme-aware: webviews render in BOTH dark and light VS Code themes)

Hardcoded colors break one of the two themes, and there is no theme-switch event - the bad render ships. Three stylesheets are already loaded on every webview by `getHtmlForWebview()` in `src/webviews/lwc-ui-panel.ts`:

1. `resources/global-theme.css` - project-wide reusable classes, pre-themed via `.slds-scope[data-theme="light"|"dark"]`
2. `resources/global-theme-variables.css` - SLDS palette tokens (`--slds-g-color-palette-*`), auto light/dark via the CSS `light-dark()` function
3. `out/assets/styles/salesforce-lightning-design-system.min.css` - the official SLDS library

**Lookup order before writing any CSS rule**: global-theme.css class -> SLDS class -> (only then) a small custom rule using `var(--slds-g-color-palette-*)` tokens. Never a `var(--vscode-*)` color: the panel theme is its own setting (light by default) and does not follow the VS Code theme.

- **Never** write literal `#hex`, `rgb()`, `color: white`, `font-family`, or numeric `font-weight` in component CSS. Layout-only properties (`display`, `flex`, `gap`, `padding`, `margin`, `border-radius`, `overflow`) are always safe.
- **Never redefine a class that already exists in `global-theme.css`** - the component rule wins on specificity tie-breaking and silently disables the theme-aware version.
- **One layout for every panel**: page header (`.hardis-page-head` > `.hardis-tile featured <hue>` + `.hardis-page-head-text` > `.hardis-page-title`/`.hardis-page-subtitle` + `.hardis-page-head-actions`), then content in a `.hardis-panel-body`. `<lightning-card>` is not used for panel chrome. Panel titles are the feature name only, always with a subtitle.
- **Status rows**: `.hardis-status-grid` > `.hardis-status-card` (+ `ok`/`warning`/`error`/`info`) > `.hardis-tile <hue>` + `.hardis-status-content` (`.hardis-status-title`, `.hardis-status-meta`, `.hardis-status-desc`) + `.hardis-status-actions`. Inline callouts use `.hardis-note` (+ `warning`/`error`/`success`), never the SLDS alert textures.
- **Sections, cards & icon tiles**: any panel presenting a catalog of features/commands/actions uses the generic `hardis-*` kit from `global-theme.css`.
  - The kit provides `.hardis-group-label`/`.hardis-group-desc` section labels, `.hardis-card-grid`, `.hardis-card` + `.clickable`/`.featured`/`.disabled`, `.hardis-card-head/-title/-desc/-actions/-arrow`, and `.hardis-tile` icon tiles with color hues and catalog `colorClass` aliases.
  - Prefer a whole clickable card (`role="button"`, `tabindex="0"`, Enter/Space keydown handler, `.hardis-card-arrow`) over a per-card Run/Open button; keep an actions row only when a card has several distinct actions.
  - Never put `variant="inverse"` on a `lightning-icon` inside a `.hardis-tile`. The legacy `header-*`, `status-card`, `command-card`, `command-icon-container` and `feature-icon-container` classes were deleted - do not reintroduce them.
  - Full markup patterns in `.claude/skills/implement/SKILL.md`.
- **Never duplicate a rule per theme** (`[data-theme="light"]` + `[data-theme="dark"]`): the palette tokens switch on their own through `light-dark()`. No component stylesheet has a `[data-theme]` selector or a hardcoded color left.
- **Buttons**: only the neutral SLDS variant is theme-aware. Color comes from a tint class on a neutral button: `.hardis-btn-tinted-blue` (primary), `-green` (positive), `-red` (destructive), `-amber` (attention), plus `.rf-type-*` in the command runner - never `variant="brand"`/`"success"`/`"destructive"` filled buttons.
- **Stale CSS**: the webview service worker can serve an outdated copy of these stylesheets across rebuilds. `lwc-ui-panel.ts` appends a `?v=<timestamp>` cache-buster at panel creation. If a CSS change does not show up, reopen the panel before debugging the rule.

The full class inventory, the shared datatable cell types, and the SVG/mermaid styling rules are documented in `.claude/skills/implement/SKILL.md`.

## Code Style

### Brace style
Always use `{}` after `if`, `else`, `for`, `while`, even for single statements. Always newline after `{` and before `}`:
```typescript
if (condition) {
  // ...
}
else {
  // ...
}
```

### Naming conventions (enforced by ESLint)
- Variables/parameters: `camelCase` (leading underscore allowed)
- Constants: `UPPER_CASE`
- Types/classes: `PascalCase`
- Object properties: any format allowed (for command IDs, config keys)

### CLI commands
Always use modern `sf` CLI format: `sf hardis:category:action [options]`. Never use legacy `sfdx`.

### Formatting
**Never run Prettier on LWC `.html` templates or on `CHANGELOG.md`.** MegaLinter has HTML linting disabled, so Prettier is not the formatter of record for these files - running it reformats the entire file and turns a 20-line change into a 600-line diff. Edit them by hand.

### Method order

- Order the methods of a class, and the functions of a module, by visibility first: public (exported), then protected, then private (not exported).
- Inside each visibility group, follow the order they are called: a caller comes before what it calls, and steps of a flow appear in the order they run.
- This applies to new code and to methods you add to an existing file. Do not reorder a whole existing file in an unrelated change.

## Dependencies & Integration Points

### Dependency policy
Runtime dependencies were deliberately cut from 28 to 14. **Do not add a new npm dependency without checking for a built-in first**: HTTP goes through `src/utils/httpUtils.ts` (Node's `fetch`), binary lookup through `executableUtils.ts`, ports through `portUtils.ts`. The `engines.vscode` floor stays at `^1.95` because it guarantees a Node runtime with proxy-aware `fetch`.

### Required VS Code Extensions
- Salesforce Extension Pack (`salesforce.salesforcedx-vscode`)

### External Tools
- **SFDMU** (Salesforce Data Move Utility) - Data import/export operations
- **sfdx-git-delta** - Package.xml generation from git diff
- **Browserforce** (sfdx-browserforce-plugin) - Setup settings applied in a headless browser by browser deployment actions
- **Zensical** - Documentation site generation, successor of mkdocs-material (requires Python)

### Key Integration Functions
- `execSfdxJson(command)` / `execCommandWithProgress(command, message, label)` - Execute CLI commands
- `createSimpleGit()` from `src/utils/simpleGitInstance.ts` - Git operations (never a bare `simpleGit()`: simple-git v4 would drop the inherited `GIT_*` environment, ESLint refuses it)
- `CacheManager` - VS Code globalState-backed cache with expiration

### Security
- WebSocket commands are validated: must start with `sf hardis` and must not contain `&&`
- Only whitelisted commands and URLs are allowed from LWC to extension
- All messages between LWC and extension are validated and sanitized
- Never log usernames, org URLs with tokens, or passwords

## Internationalization (i18n)

All user-facing strings must be translated. Uses `i18next`.

### Supported locales
`en`, `fr`, `es`, `de`, `it`, `nl`, `ja`, `pl`, `pt-BR` - Translation files in `src/i18n/*.json`

### Backend (TypeScript)
```typescript
import { t } from "./i18n/i18n";
t("keyName")                          // Simple
t("keyName", { varName: value })      // With interpolation
```

### Frontend (LWC)
Components extend `SharedMixin`. In templates use `{i18n.keyName}` for static labels. In JS use `this.t("key", { var: value })` for interpolated strings via a getter.

### Adding new translatable strings
1. Add key to **all** locale files in `src/i18n/` (flat JSON, camelCase keys)
2. Use `{{varName}}` for interpolation variables

Key order is **case-sensitive ASCII sort** (JavaScript default `sort()`), not case-insensitive alphabetical - uppercase-first keys sort before lowercase ones. Find the real neighboring keys in `en.json` before inserting, and verify with:

```bash
node -e "const k=Object.keys(require('./src/i18n/en.json'));console.log(JSON.stringify(k)===JSON.stringify([...k].sort()))"
```

### What to translate
- Labels, tooltips, error messages, warning messages, section titles, descriptions shown to users
- User-targeted properties: `message`, `description`
- 3rd argument of calls to `execCommandWithProgress()`
- Arguments of `showErrorMessage`, `showInformationMessage`, `showWarning`, `updateTitle`

### What NOT to translate
Technical identifiers, command IDs, file paths, CSS classes, brand names (Salesforce, GitHub, SFDMU, etc.), technical terms (merge, commit, branch, scratch org, package.xml, Apex, SOQL, DevHub)

### Translation consistency
When writing translations, look at other translations in the same language file to use the same terminology and style for consistency. Preserve `{{varName}}` placeholders and `<br/>` tags exactly as-is in all languages.

### Translation style by language
- **French**: Formal ("vous"), official Salesforce French terminology
- **Spanish**: Formal ("usted"), Latin American neutral
- **German**: Formal ("Sie"), standard IT terminology
- **Dutch**: Informal ("je/jij")
- **Italian**: Informal ("tu")
- **Japanese**: Natural UI wording, reuse upstream sfdx-hardis terminology

## Training impact (sfdx-hardis-training)

The [Salesforce DevOps with sfdx-hardis](https://sfdx-hardis-training.cloudity.com/) course teaches this extension click by click, with screenshots captured from the real panels. **A panel redesign, a renamed button or a changed WebSocket message can break a lab silently**: the lab text still reads fine and the screenshot no longer matches what the learner sees.

The skills that decide and perform the update live in the sibling sfdx-hardis clone, not here:

- `../sfdx-hardis/.claude/skills/training-impact` names the affected labs
- `../sfdx-hardis/.claude/skills/training-update` performs the edits and recaptures the screenshots

Load them from there when a change touches an LWC panel, a command flow or a prompt. This is a pointer, not a copy: there is exactly one definition of these skills.

### The Helios screenshot fixtures

`test/fixtures/screenshot/helios/` and `test/fixtures/training-project/` are the training universe, selected with `SF_MOCK_UNIVERSE=helios`. They are **generated** by `scripts/build/mocks.mjs` in the training repository: never edit them here.

**`SF_MOCK_UNIVERSE` unset must keep the product documentation screenshots byte for byte unchanged.** That is the invariant of the whole design. After touching anything in the harness, prove it:

```bash
yarn screenshots                      # writes doc-screenshots/, the MyCompany-CRM universe
git status --porcelain doc-screenshots # must be empty
```

## CI/CD

- **GitHub Actions** in `.github/workflows/`:
  - `test.yml` - Lint + compile + test on Node 22/24 (Ubuntu + Windows)
  - `mega-linter.yml` - MegaLinter comprehensive code analysis
  - `deploy-preview.yml` / `deploy-RELEASE.yml` - Extension publishing
- **MegaLinter** config in `.mega-linter.yml` - CSS/HTML disabled, Prettier for JS/TS style
- MegaLinter skills and agents (`megalinter:megalinter-check`, `megalinter:megalinter-fix`...) come from the MegaLinter Claude Code plugin enabled in `.claude/settings.json`. Never copy them into `.claude/`; update them with `claude plugin update megalinter@megalinter`.

## Key Patterns

### Caching
Use `CacheManager` (backed by VS Code globalState) for expensive operations. `preLoadCache()` runs at startup.

### Performance (instant command tabs)
- A command panel opens **immediately** when the user clicks, before the CLI answers. `command-runner.ts` creates the panel, generates a provisional context id, passes it to the CLI as `SFDX_HARDIS_COMMAND_CONTEXT_ID`, and registers it via `registerPendingCommandPanel()`.
- When the CLI connects, `hardis-websocket-server.ts` adopts that pending panel with `takePendingCommandPanel()` instead of creating a second one.
- **Track panel state with the `panel.commandStatus` flag** (`pending` / `running` / `completed` / `error`). Never infer state by parsing panel titles.
- Long-running UI work must not block the panel opening: create the panel with `lwcManager.getOrCreatePanel(..., { loading: true })`, then push data in with a `loadAndPush()` call, and handle the LWC's `retryInit` message. Reference implementations: `src/commands/showDataWorkbench.ts`, `src/commands/showDocumentationWorkbench.ts`.
- File watchers must use `.some()`, not `.filter()`, when they only need to know whether a match exists.

### Error handling
```typescript
try {
  const result = await execSfdxJson("sf hardis:command");
} catch (error) {
  Logger.log(`Error: ${error.message}`);
  vscode.window.showErrorMessage("User-friendly message");
}
```

### Adding new commands to the tree
1. Add command definition in `hardis-commands-provider.ts` with `id`, `label` (using `t()`), `command`, `tooltip`, `requiresProject`, `helpUrl`
2. Add icon mapping in `themeUtils.ts`
3. Register VS Code command in `src/commands/` and import in `src/commands.ts`

### Adding new LWC panels
1. Create component folder in `src/webviews/lwc-ui/modules/s/` with `.js`, `.html`, `.css`
2. Register the panel command in `src/commands/`
3. Use the message protocol for Extension<->LWC communication

### Adding new config fields
1. Add to `CONFIGURABLE_FIELDS` in `src/utils/pipeline/sfdxHardisConfigHelper.ts`
2. Add to the appropriate `SECTIONS` group
3. Update schema if needed - LWC config editors auto-reflect changes
