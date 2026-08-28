/**
 * CLI: verify any Hermes Bridge implementation.
 *   HERMES_BRIDGE_URL=https://vps.example.com HERMES_BRIDGE_TOKEN=... npm run conformance
 */
import { runConformance } from "./suite";

const url = process.env.HERMES_BRIDGE_URL || "http://127.0.0.1:8787";
const token = process.env.HERMES_BRIDGE_TOKEN || "dev-local-token";

const checks = await runConformance(url, token);
let failed = 0;
console.log(`\nHermes Bridge conformance -> ${url}\n`);
for (const c of checks) {
  if (!c.ok) failed++;
  console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? `  (${c.detail})` : ""}`);
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed\n`);
process.exit(failed ? 1 : 0);
