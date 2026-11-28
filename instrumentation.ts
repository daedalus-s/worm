export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getDb } = await import("./server/db");
    const { getRunner } = await import("./server/runner");
    getDb();
    getRunner().recoverInterrupted();
  }
}
