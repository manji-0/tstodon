// Playwright's web server for the browser e2e suite: a fresh copy of the
// migrated database (database.mjs), then the built Worker on
// http://localhost:8795, behind the stand-in Access edge (access-edge.mjs) on
// http://localhost:8793, the origin the browser opens.
// The Worker is the one `pnpm e2e:web` builds with e2e/web.wrangler.jsonc
// (`packages/worker/dist/ssr`, with the web UI in `dist/client`), run in
// workerd by `wrangler dev` as it is deployed: the production bundle and the
// production UI. React's development build would log warnings the scenarios
// count as console errors.
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { startAccessEdge } from "./access-edge.mjs";
import { migratedDatabase, root } from "./database.mjs";

const host = "localhost";
/** The public origin's port (INSTANCE_DOMAIN in e2e/web.wrangler.jsonc). */
const edgePort = 8793;
/** The Worker, reached only through the edge. */
const workerPort = 8795;

const state = ".wrangler/e2e-web";
const worker = path.join(root, "packages/worker");
/** The Wrangler config the build writes beside the Worker bundle. */
const builtConfig = path.join(worker, "dist/ssr/wrangler.json");

/** The `name` of the built Worker's config, or undefined without a build. */
const builtName = () => {
  if (!existsSync(builtConfig)) {
    return undefined;
  }
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(builtConfig, "utf8"));
  return typeof parsed === "object" && parsed !== null && "name" in parsed
    ? parsed.name
    : undefined;
};

// `pnpm build` builds the production config (example.com): its vars would
// send the browser and federation elsewhere.
if (builtName() !== "tstodon-e2e-web") {
  console.error(
    "packages/worker/dist is not the e2e build. Run `pnpm e2e:web`, or build with " +
      "`TSTODON_WRANGLER_CONFIG=e2e/web.wrangler.jsonc pnpm build`.",
  );
  process.exit(1);
}

rmSync(path.join(root, state, "v3"), { recursive: true, force: true });
cpSync(path.join(migratedDatabase(), "v3"), path.join(root, state, "v3"), { recursive: true });

const server = spawn(
  "pnpm",
  [
    "exec",
    "wrangler",
    "dev",
    "-c",
    builtConfig,
    "--port",
    String(workerPort),
    "--ip",
    host,
    "--persist-to",
    path.join(root, state),
    // Void's dev server supplies a development secret; wrangler does not.
    "--var",
    "BETTER_AUTH_SECRET:e2e-web-better-auth-secret-not-for-production",
    "--show-interactive-dev-session=false",
  ],
  { cwd: worker, stdio: "inherit", env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } },
);
/** @type {NodeJS.Signals[]} */
const signals = ["SIGINT", "SIGTERM"];
for (const signal of signals) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));

try {
  await startAccessEdge({ host, listenPort: edgePort, originPort: workerPort });
} catch (error) {
  // The port is taken (another checkout's e2e run?): stop the Worker too,
  // and fail, so Playwright never waits on someone else's server.
  console.error(`The access edge cannot listen on ${host}:${edgePort}:`, error);
  server.kill("SIGTERM");
  process.exit(1);
}
