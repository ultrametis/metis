import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import type { ServerResponse } from "node:http";
import type { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";

type Owner = { policy: string; workspaceCwd: string };
type Size = { cols: number; rows: number };
type Pty = {
	onData(fn: (data: string) => void): void;
	onExit(fn: () => void): void;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
	pause(): void;
	resume(): void;
};

const require = createRequire(import.meta.url);
const HELPER = fileURLToPath(new URL("./pty-helper.py", import.meta.url));

type Spawner = (shell: string, size: Size, cwd: string, env: NodeJS.ProcessEnv) => Pty;
type Backend = { name: string; spawn: Spawner; error?: undefined } | { name: null; spawn?: undefined; error: string };
let backend: Backend | undefined;

/** node-pty when it loads, otherwise a stdlib Python bridge on POSIX (node-pty ships no Linux prebuilds). */
function pickBackend(): Backend {
	if (backend) return backend;
	let reason: string;
	try {
		if (process.env.PI_WEB_PTY === "python") throw new Error("PI_WEB_PTY=python");
		const nodePty = require("node-pty");
		return backend = { name: "node-pty", spawn: (shell, size, cwd, env) => nodePty.spawn(shell, [], { ...size, name: "xterm-256color", cwd, env }) };
	} catch (error) {
		reason = "node-pty 不可用：" + ((error as Error).message.split("\n")[0] || String(error));
	}
	if (process.platform !== "win32") {
		for (const python of [process.env.PI_WEB_PYTHON, "python3", "python"].filter(Boolean) as string[]) {
			const probe = spawnSync(python, ["-c", "import pty, termios, fcntl"], { stdio: "ignore", timeout: 5000 });
			if (probe.status === 0) return backend = { name: "python", spawn: (shell, size, cwd, env) => pythonPty(python, shell, size, cwd, env) };
		}
		reason += "；也未找到可用的 python3";
	}
	return backend = { name: null, error: reason };
}

export const ptyBackend = () => pickBackend().name;

function pythonPty(python: string, shell: string, size: Size, cwd: string, env: NodeJS.ProcessEnv): Pty {
	const child = spawn(python, [HELPER, shell, String(size.cols), String(size.rows)], { cwd, env, stdio: ["pipe", "pipe", "inherit", "pipe"] });
	const decoder = new StringDecoder("utf8");
	const control = child.stdio[3] as Writable;
	for (const stream of [child.stdin, control]) stream?.on("error", () => { /* helper exited */ });
	return {
		onData: fn => child.stdout!.on("data", chunk => { const text = decoder.write(chunk); if (text) fn(text); }),
		onExit: fn => { child.once("close", fn); child.once("error", fn); },
		write: data => { child.stdin!.write(data); },
		resize: (cols, rows) => { control.write(`${cols} ${rows}\n`); },
		kill: () => { child.kill("SIGTERM"); },
		pause: () => { child.stdout!.pause(); },
		resume: () => { child.stdout!.resume(); },
	};
}
const sessions = new Map<string, { owner: Owner; close: () => void; send: (data: unknown, size: Size) => void }>();
export const countPtys = (owner?: Owner) => owner ? [...sessions.values()].filter(s => s.owner === owner).length : sessions.size;

export function closePtys(owner?: Owner) {
	for (const session of sessions.values()) if (!owner || session.owner === owner) session.close();
}

export function sizeOf(body: Record<string, unknown>) {
	const cell = (n: unknown, fallback: number) => Math.max(2, Math.min(500, Math.floor(Number(n) || fallback)));
	return { cols: cell(body.cols, 80), rows: cell(body.rows, 24) };
}

export function writePty(owner: Owner, body: Record<string, unknown>) {
	const session = sessions.get(String(body.id));
	if (!session || session.owner !== owner) return false;
	session.send(body.data, sizeOf(body));
	return true;
}

const SENSITIVE_ENV_KEYS = ["PI_WEB_TOKEN", "PI_WEB_TOKEN_FILE"];

/** Clone process.env without server authentication secrets. */
export function sanitizedEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
	for (const key of SENSITIVE_ENV_KEYS) delete env[key];
	return env;
}

export function streamPty(owner: Owner, res: ServerResponse, shell: string, size: Size, idle: number) {
	const picked = pickBackend();
	if (!picked.spawn) throw new Error(picked.error);
	const id = randomUUID();
	const child = picked.spawn(shell, size, owner.workspaceCwd,
		sanitizedEnv({ TERM: "xterm-256color", COLORTERM: "truecolor" }));
	let last = Date.now();
	const safeWrite = (chunk: string) => {
		if (res.writableEnded || res.destroyed) return false;
		try {
			return res.write(chunk);
		} catch {
			close();
			return false;
		}
	};
	const timer = setInterval(() => {
		if (Date.now() - last >= idle || owner.policy === "readonly") close();
		else safeWrite("\n");
	}, Math.min(idle, 15000));
	timer.unref?.();
	function close(exited = false) {
		if (!sessions.delete(id)) return;
		clearInterval(timer);
		if (!exited) {
			try { child.kill(); } catch { /* already exited */ }
		}
		if (!res.writableEnded && !res.destroyed) {
			try { res.end(); } catch { /* already closed */ }
		}
	}
	sessions.set(id, { owner, close, send(data, next) {
		last = Date.now();
		if (typeof data === "string") child.write(data);
		else child.resize(next.cols, next.rows);
	} });
	res.on("close", () => close());
	res.on("error", () => close());
	child.onExit(() => close(true));
	res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
	safeWrite(JSON.stringify({ id }) + "\n");
	let paused = false;
	child.onData(data => {
		if (res.writableEnded || res.destroyed) return;
		if (!safeWrite(JSON.stringify({ data }) + "\n") && !paused && sessions.has(id)) {
			paused = true;
			child.pause();
			res.once("drain", () => {
				paused = false;
				if (sessions.has(id)) child.resume();
			});
		}
	});
}
