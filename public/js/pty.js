import { api } from "./api.js";
import { runPty } from "./pty-client.js";

const host = document.querySelector("main");
const label = document.querySelector("header span");
const button = document.querySelector("button");

async function start(cwd) {
	const controller = new AbortController();
	host.replaceChildren();
	button.textContent = "结束终端";
	button.disabled = false;
	button.onclick = () => controller.abort();
	let message = "终端已结束";
	try {
		await runPty(host, { cwd, controller, onReady: term => term.focus() });
	} catch (error) {
		message = error.message;
	}
	label.textContent = message;
	button.textContent = "重新启动";
	button.onclick = () => { label.textContent = cwd + " · 本机 shell，关闭页面将结束进程"; void start(cwd); };
}

async function setup() {
	const { workspace, policy } = await api.bootstrap();
	if (!workspace.cwd || policy === "readonly") throw Error("请先选择工作区，并确认当前策略允许执行命令。");
	label.textContent = workspace.cwd + " · 本机 shell，关闭页面将结束进程";
	await start(workspace.cwd);
}

setup().catch(error => {
	label.textContent = error.message;
	button.textContent = "重试";
	button.disabled = false;
	button.onclick = () => {
		button.disabled = true;
		label.textContent = "正在连接…";
		setup().catch(retryError => {
			label.textContent = retryError.message;
			button.disabled = false;
		});
	};
});
