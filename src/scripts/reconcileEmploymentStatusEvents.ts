import "dotenv/config";
import { reconcileEmploymentStatusEvents } from "../lib/employmentLifecycle";

async function main() {
  let applied = 0;
  for (;;) {
    const result = await reconcileEmploymentStatusEvents({ limit: 200 });
    applied += result.applied;
    if (!result.remainingMayExist || result.found === 0) break;
  }
  console.log(`Applied ${applied} employment status event(s).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
