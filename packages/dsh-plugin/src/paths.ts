import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface BuyLensPaths {
  readonly packageDir: string;
  readonly repoDir: string;
  readonly dataDir: string;
  readonly ledgerDbPath: string;
  readonly mcpServerEntry: string;
  readonly cdpUrl: string;
}

export interface ResolveBuyLensPathsOptions {
  readonly packageDir?: string;
  readonly repoDir?: string;
  readonly dataDir?: string;
  readonly env?: Record<string, string | undefined>;
}

/**
 * Default package root anchored to this module (`packages/dsh-plugin`).
 * Works both from `src/paths.ts` (tests/dev) and `lib/index.js` (bundled output).
 */
export function getDefaultPackageDir(moduleUrl: string = import.meta.url): string {
  const filePath = fileURLToPath(moduleUrl);
  let resolvedFile = filePath;
  try {
    resolvedFile = fs.realpathSync(filePath);
  } catch {
    // Keep original path if realpath cannot resolve (e.g. virtual test URLs)
  }
  return path.resolve(path.dirname(resolvedFile), "..");
}

/**
 * Resolves BuyLens repository, data directory, SQLite ledger, and MCP server entry paths.
 * Precedence: explicit config options > environment overrides (`BUYLENS_DATA_DIR`, `BUYLENS_REPO_DIR`) > package-anchored defaults.
 */
export function resolveBuyLensPaths(options: ResolveBuyLensPathsOptions = {}): BuyLensPaths {
  const env = options.env ?? process.env;
  const packageDir = path.resolve(options.packageDir ?? getDefaultPackageDir());

  const repoOverride = options.repoDir?.trim() || env.BUYLENS_REPO_DIR?.trim();
  const repoDir = repoOverride ? path.resolve(repoOverride) : path.resolve(packageDir, "../..");

  const dataOverride = options.dataDir?.trim() || env.BUYLENS_DATA_DIR?.trim();
  const dataDir = dataOverride ? path.resolve(dataOverride) : path.join(repoDir, "data");

  const ledgerDbPath = path.join(dataDir, "ledger.db");
  const mcpServerEntry = path.join(repoDir, "packages", "mcp-server", "dist", "index.js");
  const cdpUrl = env.BUYLENS_CDP_URL?.trim() || "http://127.0.0.1:9333";

  return {
    packageDir,
    repoDir,
    dataDir,
    ledgerDbPath,
    mcpServerEntry,
    cdpUrl,
  };
}

/**
 * Verifies that `packages/mcp-server/dist/index.js` exists, throwing an actionable error otherwise.
 */
export function assertMcpServerBuilt(mcpServerEntry: string): string {
  if (!fs.existsSync(mcpServerEntry)) {
    throw new Error(
      `CURATO_MCP_SERVER_NOT_FOUND: Expected built Curato MCP server at "${mcpServerEntry}". ` +
        `Run "pnpm build" in the BuyLens repository, install the plugin via "link:<BuyLens>/packages/dsh-plugin", ` +
        `or set BUYLENS_REPO_DIR / override id: curato-mcp in your profile cordis.patch.yml.`,
    );
  }
  return mcpServerEntry;
}
