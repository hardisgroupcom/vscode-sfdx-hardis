---
name: test
description: Run tests, write test cases, and verify builds for the vscode-sfdx-hardis VS Code extension. Use when the user asks to test, validate, check, or verify code changes.
compatibility: Designed for Claude Code (or similar products)
metadata:
  author: cloudity
  version: "1.0"
---

# Test

Run and write tests for the vscode-sfdx-hardis extension.

## Delegation

A matching **`test`** sub-agent is defined in `.claude/agents/test.md`. Prefer delegating this task to the `test` sub-agent via your tool's sub-agent mechanism so it runs with the dedicated tooling and configuration defined there. Handle it inline only when delegation would lose important context.

## Steps

### Running tests
```bash
yarn pretest          # Compile TypeScript + lint (required before running tests)
yarn test             # Run the VS Code extension test suite
yarn lint             # Run ESLint only
yarn compile          # Compile TypeScript only (tsc)

yarn dev && yarn compile && yarn test:ui   # UI integration tests (build order matters)
SFDX_HARDIS_UI_TEST_FILES=orgGroups yarn test:ui   # only the UI suites of the panel you changed
```

**Run only the UI suites the change touches.** The whole UI suite takes a long time and CI runs it
on three systems for every push anyway. While working, set `SFDX_HARDIS_UI_TEST_FILES` to the
`src/test/ui/*.test.ts` files of the panel you changed, comma separated, without extension
(`orgGroups`, `replacementRules,welcome`). Run the full suite only when the change is shared by
several panels (`lwc-panel-manager.ts`, the `SharedMixin`, `uiTestUtils.ts`, the sf mock, the
runner itself) or when the user asks for it.

Tests require a VS Code instance (uses `@vscode/test-electron`). On Linux CI, tests run under Xvfb for display support.

**`yarn test:ui` build order is not optional**: `yarn dev` produces the webview bundle and assets, `yarn compile` produces `out/extension.js` and `out/test`. Running `test:ui` after only one of them tests a stale build.

### Seeing what a panel really renders (LWC included)

The webview DOM is not reachable from the extension host, so `yarn test:ui` only proves the
extension side of a panel. To check the rendering itself, use the screenshot harness and read the
image:

```bash
yarn dev && yarn compile
SFDX_HARDIS_DOC_SCREENSHOTS_DIR=C:/tmp/my-shots yarn screenshots pipeline-pr-view
```

- **On Windows it shows no window; elsewhere it does.** VS Code is driven through the Chrome
  DevTools Protocol (`src/test/ui/cdpWindow.ts`): no real mouse, no keys. On Windows, outside CI,
  `runUiTest.ts` also starts it on a desktop of its own (`scripts/hidden-desktop`), so no window
  is drawn on the user's desktop and nothing takes the focus: `yarn screenshots` and
  `yarn test:ui` can run in the background there. On macOS and Linux a window opens in front of
  the user at every run: ask first. Never add a step that moves the real pointer, sends keys to a
  window or looks a window up by its title.
- Pass an **absolute** output folder and the **gate** names you need
  (`grep -n "shouldTake(" src/test/ui/docScreenshots.test.ts`).
- Prefer a **deep link** to a click: `{ focus: "pullRequest", prNumber: 128, tab: "validation" }`
  or `{ focus: "explorer" }` open a state of the DevOps Pipeline with no coordinate. Add one when
  a state has none, rather than a new `click(x, y)`.
- `click(x, y)` takes the pixels of a capture (1920x982). A layout change moves them: open the
  capture, read the new position, and check the next capture shows what the click was for.
- A regular UI test can serve the same fixtures as the screenshots: set
  `SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE` and `SFDX_HARDIS_MOCK_TICKET_PROVIDER_FILE` in
  `process.env`, then reset the providers (`src/test/ui/pullRequestView.test.ts`).

### Quick build verification
Even without running the full test suite, verify changes compile and lint cleanly:
```bash
yarn lint && yarn dev
```

## Test structure

- **Unit / extension tests**
  - **Runner**: `src/test/runTest.ts` - Downloads and launches VS Code test instance
  - **Suite config**: `src/test/suite/index.ts` (+ `src/test/mochaRunner.ts`) - Mocha configuration
  - **Test files**: `src/test/suite/*.test.ts` - covers the pure helpers (`ansiColors`, `executableUtils`, `gitUrlUtils`, `httpUtils`, `pluginsVersionUtils`, `portUtils`, `prePostCommandsUtils`, `projectUtils`, `sortUtils`)
- **UI integration tests** (real VS Code + mocked CLI)
  - **Runner**: `src/test/runUiTest.ts` - copies the `test/fixtures/dummy-sfdx-project` fixture to a temp workspace, puts a mock `sf` CLI on the PATH, launches the Extension Development Host
  - **Tests**: `src/test/ui/*.test.ts` (e.g. `perf.test.ts`), entry point `src/test/ui/index.ts`
  - **Mock CLI**: `test/fixtures/sf-shim/` — answers instantly and speaks the sfdx-hardis WebSocket protocol. The shim must keep **LF line endings and its exec bit** (enforced by `.gitattributes`); a CRLF shebang breaks it on Linux and Git Bash.
  - Writing settings from a UI test requires the **Workspace** configuration target, not Global.

## Writing tests

- Use Mocha (`describe`, `it`, `before`, `after`, `beforeEach`, `afterEach`)
- Tests run inside a VS Code Extension Development Host, so the full `vscode` API is available
- Place new test files in `src/test/suite/` with `.test.ts` extension
- Follow the existing test patterns in `src/test/suite/extension.test.ts`
- Prefer extracting logic into a pure helper under `src/utils/` and unit-testing it there, rather than testing through the VS Code API
- For new LWC features and anything touching command launching, panels or tree views, add a UI test under `src/test/ui/` that drives the real Extension Development Host against the mocked `sf` CLI

## Manual testing checklist

- Test webviews in both light and dark VS Code themes
- Test with different org color settings if applicable
- Verify with various Salesforce org types (scratch org, sandbox, production) when relevant
- Check behavior when no SFDX project is present in the workspace

## CI pipeline

GitHub Actions (`test.yml`) runs on every push and PR:

- **Test Extension** job: `yarn install --frozen-lockfile` -> `yarn lint` -> `yarn compile` -> `yarn test` (with Xvfb on Ubuntu). Matrix: Node 22 and 24, plus dedicated Windows and macOS jobs.
- **UI Tests** job: `yarn install --frozen-lockfile` -> `yarn dev` -> `yarn compile` -> `yarn test:ui` (`xvfb-run -a` on Linux), across Linux / Windows / macOS.
