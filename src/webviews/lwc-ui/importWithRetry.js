/**
 * Loads the script of a panel, again when it did not arrive whole: webpack forgets a failed script,
 * so the next call asks for it again. The last failure is thrown.
 * @param {() => Promise<any>} importFn dynamic import of the component
 * @param {() => void} beforeRetry called before each new attempt
 * @param {number[]} delaysMs pause before each new attempt
 */
export async function importWithRetry(
  importFn,
  beforeRetry,
  delaysMs = [200, 1000],
) {
  for (const delayMs of delaysMs) {
    try {
      return await importFn();
    } catch (error) {
      console.warn("A script of the panel did not load, trying again:", error);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      beforeRetry();
    }
  }
  return importFn();
}
