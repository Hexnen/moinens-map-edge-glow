// node dev/run-tests.mjs — every dev/test-*.mjs (plain node, no Foundry)
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
let bad = 0;
for (const f of readdirSync(dir).filter((x) => /^test-.*\.mjs$/.test(x)).sort()) {
  const r = spawnSync(process.execPath, [dir + f], { stdio: "inherit" });
  if (r.status !== 0) { bad++; console.error(`FAILED ${f}`); }
}
console.log(bad ? `\n${bad} test file(s) failed` : "\nall test files passed");
process.exit(bad ? 1 : 0);
