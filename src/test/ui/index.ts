import { runMochaSuite } from "../mochaRunner";

/**
 * Mocha entry point for the UI integration suite (runs inside the Extension
 * Development Host, with the dummy SFDX project workspace opened).
 */
export async function run(): Promise<void> {
  // Documentation screenshot runs only execute the screenshot suite: the other
  // suites open and close panels, which would pollute the captures.
  // Real-CLI perf runs only execute the perf gate: the other suites expect
  // the mocked sf CLI, which is not on the PATH in that mode.
  // The lab driver is the same case, and walks the training course instead.
  // The real org run of the Metadata Retriever is a lab driver run with one suite of its own,
  // and so are the real git provider runs of the job artifacts, of the running jobs, of the
  // release versions and of the external tests.
  // The command screenshots of sfdx-hardis are a lab driver run with one suite of its own too.
  const pattern =
    process.env.SFDX_HARDIS_COMMAND_SHOTS === "true"
      ? "**/commandShots.test.js"
      : process.env.SFDX_HARDIS_REAL_RETRIEVER === "true"
        ? "**/retrieverRealOrg.test.js"
        : process.env.SFDX_HARDIS_REAL_JOB_ARTIFACTS === "true"
          ? "**/jobArtifactsReal.test.js"
          : process.env.SFDX_HARDIS_REAL_RUNNING_JOBS === "true"
            ? "**/runningJobsReal.test.js"
            : process.env.SFDX_HARDIS_REAL_RELEASE_VERSIONS === "true"
              ? "**/releaseVersionsReal.test.js"
              : process.env.SFDX_HARDIS_REAL_EXTERNAL_TESTS === "true"
                ? "**/externalTestsReal.test.js"
                : process.env.SFDX_HARDIS_DOC_SCREENSHOTS === "true"
                  ? "**/docScreenshots.test.js"
                  : process.env.SFDX_HARDIS_REAL_CLI_PERF === "true"
                    ? "**/realCliPerf.test.js"
                    : process.env.SFDX_HARDIS_LAB_DRIVER === "true"
                      ? "**/labs.test.js"
                      : "**/*.test.js";
  return runMochaSuite({
    testsRoot: __dirname,
    pattern,
    // Real VS Code + real (mocked) CLI processes: needs way more than the
    // 2s mocha default
    timeout: 120000,
  });
}
