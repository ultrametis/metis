#!/usr/bin/env node
// Command entry for the npm package. Loads the compiled server and falls back to the
// TypeScript source in a repository checkout that has not been built.
import { access } from "node:fs/promises";

let entry = new URL("../dist/src/server.js", import.meta.url);
try {
	await access(entry);
} catch {
	entry = new URL("../src/server.ts", import.meta.url);
}
await import(entry);
