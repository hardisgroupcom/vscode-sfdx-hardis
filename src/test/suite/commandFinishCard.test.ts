import * as assert from "assert";
import {
  assertFeatureKeysUsedAndClean,
  assertKeysTranslated,
  extractMember,
  readModuleFile,
  readSourceFile,
} from "./lwcSourceUtils";

/**
 * Finish card of the command runner: how the command ended, at the end of the timeline. The
 * component cannot be instantiated in the extension test host, so the members that decide are
 * lifted out of its source and run for real.
 */
suite("Command Runner finish card", () => {
  const js = readModuleFile("commandExecution", "commandExecution.js");
  const html = readModuleFile("commandExecution", "commandExecution.html");

  const cardClass = new Function(`return class {
    startTime = null; currentSubCommands = []; logSections = []; logged = [];
    successConfettiEnabled = true; hasReportFiles = false; commandName = "sf hardis:work:new";
    i18n = new Proxy({}, { get: (_, key) => key });
    t(key, params) { return [key, ...Object.values(params || {})].join(" "); }
    calculateDuration() { return "56s"; }
    stopDurationTimer() {}
    scrollToBottom() {}
    addLogLine(line) { this.logged.push(line); }
    hasError = false;
    ${[
      "applyConfettiSetting(vsCodeSfdxHardisConfiguration) {",
      "completeCommand(data) {",
      "completionErrorText(error) {",
      "cleanMessage(message) {",
      "get isCompletionSuccess() {",
      "get isCompletionFailed() {",
      "get isCompletionAborted() {",
      "get showConfetti() {",
      "get finishTitle() {",
      "get finishDetail() {",
      "get showGoToError() {",
      "get lastErrorSection() {",
      "get statusPillClass() {",
      "get statusPillLabel() {",
    ]
      .map((signature) => extractMember(js, signature))
      .join("\n")}
  }`)();

  function complete(data: any, setup: (card: any) => void = () => undefined) {
    const card = new cardClass();
    card.currentSection = { logs: [] };
    card.logSections = [card.currentSection];
    setup(card);
    card.completeCommand(data);
    return card;
  }

  test("a success says so, with confetti, and points to its files", () => {
    const card = complete({ success: true, status: "success" });
    assert.strictEqual(card.finishTitle, "commandFinishedSuccess 56s");
    assert.match(card.finishDetail, /^commandFinishedSuccessDetail sf hardis/);
    assert.strictEqual(card.showConfetti, true);
    assert.strictEqual(card.statusPillLabel, "statusCompletedLabel");
    // The card replaces the "Command success" line
    assert.deepStrictEqual(card.logged, []);
    card.hasReportFiles = true;
    assert.strictEqual(card.finishDetail, "commandFinishedFilesDetail");
  });

  test("a success that logged errors says it, without confetti, and its pill stays Completed", () => {
    const card = complete({ success: true }, (toSet) => {
      toSet.hasError = true;
      toSet.currentSection.logs = [{ logType: "error" }];
    });
    assert.strictEqual(card.finishTitle, "commandFinishedSuccess 56s");
    assert.strictEqual(card.finishDetail, "commandFinishedLoggedErrorsDetail");
    assert.strictEqual(card.showConfetti, false);
    assert.strictEqual(card.showGoToError, true);
    assert.strictEqual(card.statusPillLabel, "statusCompletedLabel");
    assert.match(card.statusPillClass, /hardis-status-success/);
  });

  test("the error of the card has no terminal color code", () => {
    const card = complete({
      success: false,
      error: "\x1b[31mNo access\x1b[39m\nsecond line",
    });
    assert.strictEqual(card.finishDetail, "No access");
  });

  test("an error logged during a progress bar is found, even once its line is gone", () => {
    assert.match(
      extractMember(js, "addLogToProgressSection(logLine) {"),
      /logLine\.logType === "error"[\s\S]*currentProgressSection\.hasErrorLine = true/,
    );
    const card = complete({ success: false }, (toSet) => {
      toSet.logSections = [
        { id: "old", logs: [{ logType: "error" }] },
        { id: "progress", hasErrorLine: true, progressLogs: [] },
      ];
    });
    assert.strictEqual(card.lastErrorSection.id, "progress");
  });

  test("the confetti can be turned off, and is on by default", () => {
    const card = complete({ success: true }, (c) =>
      c.applyConfettiSetting({ showCommandSuccessConfetti: false }),
    );
    assert.strictEqual(card.showConfetti, false);
    card.applyConfettiSetting({});
    assert.strictEqual(card.successConfettiEnabled, true);
    const property = JSON.parse(readSourceFile("../package.json")).contributes
      .configuration.properties["vsCodeSfdxHardis.showCommandSuccessConfetti"];
    assert.strictEqual(property.type, "boolean");
    assert.strictEqual(property.default, true);
    assert.ok(
      readSourceFile("utils/extensionConfigUtils.ts").includes(
        '"vsCodeSfdxHardis.showCommandSuccessConfetti"',
      ),
      "the setting is in the settings panel",
    );
  });

  test("a failure shows the first line of its error, the timeline keeps it whole", () => {
    for (const error of ["Broken\nline 2", { message: "Broken\nline 2" }]) {
      const card = complete({ success: false, status: "error", error });
      assert.strictEqual(card.finishTitle, "commandFinishedFailed 56s");
      assert.strictEqual(card.finishDetail, "Broken");
      assert.strictEqual(card.logged[0].message, "Broken\nline 2");
      assert.strictEqual(card.statusPillLabel, "statusFailedLabel");
      assert.strictEqual(card.showConfetti, false);
      assert.strictEqual(card.showGoToError, true);
    }
    assert.strictEqual(
      complete({ success: false }).finishDetail,
      "commandFinishedFailedDetail",
    );
  });

  test("Go to the error finds the section of the last red line", () => {
    const red = { logs: [{ logType: "error" }] };
    const card = complete({ success: false }, (c) => {
      c.logSections = [{ logs: [] }, red, c.currentSection];
    });
    assert.strictEqual(card.lastErrorSection, red);
  });

  test("a stopped command is not a failed one", () => {
    const card = complete({ success: false, status: "aborted" });
    assert.strictEqual(card.finishTitle, "commandFinishedAborted 56s");
    assert.strictEqual(card.finishDetail, "commandFinishedAbortedDetail");
    assert.strictEqual(card.statusPillLabel, "statusAbortedLabel");
    assert.doesNotMatch(card.statusPillClass, /failed/);
    assert.strictEqual(card.showGoToError, false);
    assert.ok(!card.currentSection.hasError);
  });

  test("a background command that dies is a failure", () => {
    assert.strictEqual(
      complete({
        success: false,
        status: "Aborted (background command failed)",
      }).finishTitle,
      "commandFinishedFailed 56s",
    );
  });

  test("the card leaves when the panel starts another run", () => {
    assert.match(
      js,
      /this\.isCompleted = false;\s*this\.completion = null;\s*this\.hasError = false;/,
    );
    assert.match(
      html,
      /<template if:true=\{completion\}>\s*<div class=\{finishCardClass\}>/,
    );
  });

  test("the labels are translated and used", () => {
    const used = new Set(
      [
        ...`${js}\n${html}`.matchAll(
          /(?:i18n\.|\bt\(\s*")((?:commandFinished|goToTheError|statusAborted)\w*)/g,
        ),
      ].map((match) => match[1]),
    );
    assertKeysTranslated(used);
    assertFeatureKeysUsedAndClean(
      (key) => /^(commandFinished|goToTheError|statusAborted)/.test(key),
      used,
    );
  });
});
