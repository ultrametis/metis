// Prepares dist/ before `tsc -p tsconfig.build.json` fills it. The folder is a runnable copy of
// the project layout (dist/src/*.js next to dist/public/), so the server keeps resolving its
// static files the same way as it does from a source checkout, and it is all npm publishes.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });
// tsc only emits public/js/stream.js, which src/run-state.ts imports; the rest is copied here.
cpSync(join(root, "public"), join(dist, "public"), { recursive: true });
// pty.js locates the Python fallback helper next to itself.
mkdirSync(join(dist, "src"), { recursive: true });
cpSync(join(root, "src", "pty-helper.py"), join(dist, "src", "pty-helper.py"));
