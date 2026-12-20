// Right-rail terminal: an interactive PTY (xterm.js) by default, with the
// line-based command terminal from terminal.js as an explicit fallback.
import { scoped } from "./api.js";
import { ctx } from "./context.js";
import { icon } from "./icons.js";
import { runPty } from "./pty-client.js";
import { store } from "./store.js";
import * as commands from "./terminal.js";
import { el } from "./util.js";

const MODE_KEY = "pi-web-terminal-mode";
let mode = readMode();
let session = null;

function readMode() {
	try { return localStorage.getItem(MODE_KEY) === "command" ? "command" : "pty"; } catch { return "pty"; }
}

function setMode(next) {
	mode = next;
	try { localStorage.setItem(MODE_KEY, next); } catch { /* storage unavailable */ }
}

export const terminalLabel = () => mode === "command" ? commands.terminalLabel() : "交互终端";
export const isTerminalBusy = () => mode === "command" && commands.isTerminalBusy();
/** An interactive shell always follows a workspace switch (the server closes it anyway). */
export const terminalHasHistory = () => mode === "command" && commands.terminalHasHistory();

export function focusTerminal() {
	if (mode === "command") document.querySelector("#termInput")?.focus();
	else if (session?.root.isConnected) session.term?.focus();
}

export function disposeTerminal() {
	if (session) {
		session.controller?.abort();
		session.layout?.disconnect();
		session = null;
	}
	commands.disposeTerminal();
}

function swap(next) {
	disposeTerminal();
	setMode(next);
	ctx.render.rail?.();
	requestAnimationFrame(focusTerminal);
}

commands.setInteractiveSwitch?.(() => swap("pty"));

function toolButton(label, title, iconName, onclick) {
	return el("button", { class: "preview-btn", type: "button", title, "aria-label": title, onclick }, [
		iconName ? el("span", { class: "preview-btn-icon", html: icon(iconName, 13) }) : null,
		label,
	]);
}

function buildPty() {
	const status = el("span", { class: "term-status" });
	const host = el("div", { class: "pty-host" });
	const overlay = el("div", { class: "pty-overlay hidden" });
	const toolbar = el("div", { class: "tab-toolbar" }, [
		el("span", { class: "tab-toolbar-title" }, [el("span", { class: "tab-toolbar-icon", html: icon("terminal", 13) }), "交互终端"]),
		status,
		el("span", { class: "spacer" }),
		toolButton("命令模式", "切换到逐行命令模式", null, () => swap("command")),
		el("a", { class: "preview-btn", text: "新窗口", target: "_blank", rel: "noopener", href: scoped("/pty.html"), title: "在新窗口打开交互终端" }),
		el("button", { class: "copy-mini", type: "button", title: "清屏", "aria-label": "清屏", html: icon("trash", 13), onclick: () => { session?.term?.clear(); focusTerminal(); } }),
		el("button", { class: "copy-mini", type: "button", title: "重启终端", "aria-label": "重启终端", html: icon("rotate-cw", 13), onclick: () => start(current) }),
	]);
	const root = el("div", { class: "rail-body rail-body-term rail-body-pty" }, [toolbar, el("div", { class: "pty-frame" }, [host, overlay])]);
	const current = { root, host, overlay, status, term: null, controller: null, cwd: "" };
	host.addEventListener("mousedown", () => requestAnimationFrame(focusTerminal));
	return current;
}

function setStatus(current, text, active = false) {
	current.status.textContent = text;
	current.status.classList.toggle("active", active);
}

function showOverlay(current, message, actions) {
	current.overlay.replaceChildren(
		el("div", { class: "pty-overlay-text", text: message }),
		el("div", { class: "pty-overlay-actions" }, actions),
	);
	current.overlay.classList.remove("hidden");
}

function start(current) {
	if (session !== current) return;
	current.layout?.disconnect();
	current.layout = null;
	current.controller?.abort();
	current.term = null;
	current.overlay.classList.add("hidden");
	current.host.replaceChildren();
	const cwd = store.workspace.cwd;
	current.cwd = cwd;
	if (!cwd) {
		setStatus(current, "未选择工作区");
		showOverlay(current, "请先选择工作区，终端会在工作区目录中启动。", []);
		return;
	}
	// xterm measures its cell size on open, so wait until the host is laid out.
	if (!current.host.isConnected || !current.host.clientWidth) {
		setStatus(current, "");
		current.layout?.disconnect();
		current.layout = new ResizeObserver(() => {
			if (!current.host.clientWidth) return;
			current.layout.disconnect();
			current.layout = null;
			start(current);
		});
		current.layout.observe(current.host);
		return;
	}
	const controller = new AbortController();
	current.controller = controller;
	setStatus(current, "连接中…");
	const finish = (message, failed) => {
		if (session !== current || current.controller !== controller) return;
		current.term = null;
		current.controller = null;
		setStatus(current, failed ? "启动失败" : "已结束");
		const actions = [toolButton(failed ? "重试" : "重新启动", "重新启动交互终端", "rotate-cw", () => start(current))];
		if (failed) actions.push(toolButton("使用命令模式", "改用逐行命令模式", "list", () => swap("command")));
		showOverlay(current, message, actions);
	};
	runPty(current.host, {
		cwd, controller,
		onReady(term) {
			if (session !== current || current.controller !== controller) return;
			current.term = term;
			setStatus(current, "已连接", true);
			focusTerminal();
		},
	}).then(
		() => finish("终端已结束（shell 已退出或长时间空闲）。", false),
		error => finish(error.message || String(error), true),
	);
}

/** Persistent DOM node for the rail terminal tab. */
export function mountTerminal() {
	if (mode === "command") return commands.mountTerminal();
	if (!session) {
		session = buildPty();
		start(session);
	} else if (!session.controller && !session.term && !session.layout && session.cwd !== store.workspace.cwd) {
		start(session);
	}
	return session.root;
}
