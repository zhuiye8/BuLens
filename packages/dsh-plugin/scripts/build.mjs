import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(packageDir, "lib");

fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [
    path.join(packageDir, "src", "index.ts"),
    path.join(packageDir, "src", "skill.ts"),
  ],
  outdir: outDir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  mainFields: ["module", "main"],
  conditions: ["import", "node", "default"],
  banner: {
    js: 'import { createRequire as __curatoCreateRequire } from "node:module"; const require = __curatoCreateRequire(import.meta.url);',
  },
  sourcemap: true,
  logLevel: "info",
  external: ["node:*", "@deepseek-ai/*"],
});
