// Fails the build if any source map would be served publicly.
//
// Production builds upload browser source maps to PostHog and the plugin
// deletes them afterwards (posthog-sourcemaps.mjs). This is the backstop for
// the rare case where that cleanup fails: maps must never ship. Runs after
// every `next build`, so local and CI builds prove the default stays map-free.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../.next/static", import.meta.url).pathname;

function findMaps(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...findMaps(path));
    else if (name.endsWith(".map")) found.push(path);
  }
  return found;
}

const maps = findMaps(root);
if (maps.length > 0) {
  console.error(
    `assert-no-sourcemaps: ${maps.length} source map(s) left in .next/static, refusing to publish them:`
  );
  for (const path of maps.slice(0, 10)) console.error(`  ${path}`);
  process.exit(1);
}
console.log("assert-no-sourcemaps: no public source maps");
