import { scoped } from "./api.js";

function isDark(color) {
	const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
	if (!hex) return document.documentElement.dataset.theme === "dark";
	const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
	return r * 0.299 + g * 0.587 + b * 0.114 < 128;
}

/** Read the app's palette so the terminal matches light and dark themes. */
function themeOf(host) {
	const css = getComputedStyle(host);
	const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
	const dark = isDark(v("--bg-code", document.documentElement.dataset.theme === "dark" ? "#14191b" : "#f5f7f7"));
	return {
		background: v("--bg-code", dark ? "#14191b" : "#f5f7f7"),
		foreground: v("--text", dark ? "#e9eeee" : "#192527"),
		cursor: v("--accent", dark ? "#71d6be" : "#086c60"),
		cursorAccent: v("--bg-code", dark ? "#14191b" : "#f5f7f7"),
		selectionBackground: dark ? "rgba(113, 214, 190, 0.28)" : "rgba(8, 108, 96, 0.2)",
		red: v("--red", "#b23b34"), brightRed: v("--red", "#b23b34"),
		green: v("--green", "#2f7558"), brightGreen: v("--green", "#2f7558"),
		blue: v("--blue", "#3d5d82"), brightBlue: v("--blue", "#3d5d82"),
		...(dark ? {} : { white: "#5c6b6e", brightWhite: "#2b3a3d", yellow: "#8a6a10", brightYellow: "#8a6a10", black: "#192527", brightBlack: "#6b7a7d" }),
	};
}

let stylesheet;
function loadStyles() {
	stylesheet ??= document.querySelector('link[href="/vendor/xterm.css"]')
		? Promise.resolve()
		: new Promise((resolve, reject) => {
			const link = Object.assign(document.createElement("link"), {
				rel: "stylesheet",
				href: "/vendor/xterm.css",
				onload: resolve,
				onerror: () => {
					stylesheet = null;
					link.remove();
					reject(new Error("无法加载 xterm.css"));
				},
			});
			document.head.append(link);
		});
	return stylesheet;
}

/**
 * Run one interactive shell in `host` until it exits or `controller` aborts.
 * Resolves on a normal end, rejects with a user-facing message on failure.
 */
export async function runPty(host, { cwd, controller, onReady }) {
	const { signal } = controller;
	const [{ Terminal }, { FitAddon }] = await Promise.all([
		import("/vendor/xterm.mjs"), import("/vendor/fit.mjs"), loadStyles(),
	]).catch(() => { throw Error("交互终端需要可选依赖 @xterm/xterm，请在项目目录运行 npm install 后刷新。"); });
	if (signal.aborted) return;
	const css = getComputedStyle(host);
	const fontSize = () => Math.max(10, Math.round(parseFloat(css.fontSize) || 14));
	const term = new Terminal({
		cursorBlink: true,
		fontFamily: css.fontFamily,
		fontSize: fontSize(),
		lineHeight: 1.2,
		scrollback: 5000,
		allowProposedApi: false,
		theme: themeOf(host),
	});
	const fit = new FitAddon();
	const resize = () => {
		if (!host.isConnected || !host.clientWidth || !host.clientHeight) return;
		const size = fontSize();
		if (term.options.fontSize !== size) term.options.fontSize = size;
		try { fit.fit(); } catch { /* detached */ }
	};
	const sizeObserver = new ResizeObserver(resize);
	// Theme toggles and font scaling live on <html>.
	const rootObserver = new MutationObserver(() => {
		term.options.theme = themeOf(host);
		resize();
	});
	const post = async body => {
		const res = await fetch(scoped("/api/terminal/pty"), {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify(body), signal,
		});
		if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
		return res;
	};
	let failure;
	try {
		term.loadAddon(fit);
		term.open(host);
		resize();
		sizeObserver.observe(host);
		rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme", "class"] });
		const res = await post({ cwd, cols: term.cols, rows: term.rows });
		let buffer = "";
		let initialized = false;
		const processLine = line => {
			if (!line) return;
			let payload;
			try { payload = JSON.parse(line); } catch { return; }
			const { data, id } = payload;
			if (!id) { if (typeof data === "string") term.write(data); return; }
			if (initialized) return;
			initialized = true;
			let tail = Promise.resolve();
			const send = body => {
				tail = tail.then(() => {
					if (signal.aborted) return;
					return post({ id, ...body });
				}).catch(error => {
					if (!signal.aborted) failure ??= error;
					controller.abort();
				});
			};
			term.onData(chunk => send({ data: chunk }));
			term.onBinary(chunk => send({ data: chunk }));
			term.onResize(({ cols, rows }) => send({ cols, rows }));
			resize();
			send({ cols: term.cols, rows: term.rows });
			onReady?.(term);
		};
		for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop();
			for (const line of lines) processLine(line);
		}
		processLine(buffer);
	} catch (error) {
		if (failure || !signal.aborted) throw failure ?? error;
	} finally {
		sizeObserver.disconnect();
		rootObserver.disconnect();
		term.dispose();
	}
	if (failure) throw failure;
}
