/**
 * pi-mnemosyne — Local persistent memory for the pi AI agent.
 *
 * Two connection modes:
 *   1. CLI mode (default): calls mnemosyne binary directly via pi.exec
 *   2. API mode: calls a remote mnemosyne HTTP server via fetch
 *
 * Switch via setting in pi.json:
 *   {
 *     "mnemosyne": {
 *       "apiUrl": "http://server:8080",
 *       "apiKey": "your-secret-key"
 *     }
 *   }
 *
 * If apiUrl is set, API mode is used. Otherwise CLI mode.
 * Environment variables also work:
 *   MNEMOSYNE_API_URL=http://server:8080
 *   MNEMOSYNE_API_KEY=your-secret-key
 */

import * as path from "node:path";
import * as fs from "node:fs";
import type {ExtensionAPI, ExtensionSettings} from "@mariozechner/pi-coding-agent";
import {Type} from "@sinclair/typebox";

// ── Settings interface ──────────────────────────────────────────────

interface MnemosyneSettings {
	apiUrl?: string;
	apiKey?: string;
}

// ── Exported settings schema (for pi.json intellisense) ──────────────

export const config = Type.Object({
	apiUrl: Type.Optional(Type.String({
		description: "mnemosyne HTTP API URL (e.g. http://server:8080). When set, the extension uses the REST API instead of the local CLI binary.",
	})),
	apiKey: Type.Optional(Type.String({
		description: "API key for the mnemosyne HTTP server. Required when apiUrl is set.",
	})),
});

export default function mnemosyneExtension(pi: ExtensionAPI): void {
	let projectName = "";
	let projectCwd = "";

	// ── Connection mode ──────────────────────────────────────────────
	let apiUrl = "";
	let apiKey = "";

	function isApiMode(): boolean {
		return apiUrl !== "";
	}

	// ── Debug support ────────────────────────────────────────────────
	let debugEnabled = false;
	const debugLog: string[] = [];

	function debug(message: string): void {
		const timestamp = new Date().toISOString();
		const line = `[${timestamp}] ${message}`;
		debugLog.push(line);
		if (debugEnabled) {
			try {
				const debugPath = path.join(projectCwd || ".", ".mnemosyne-debug.log");
				fs.appendFileSync(debugPath, line + "\n", "utf-8");
			} catch { /* best effort */ }
		}
	}

	function writeDebugPrompt(fullPrompt: string): void {
		if (!debugEnabled) return;
		try {
			const debugInfo = [
				"=== Mnemosyne Debug Info ===",
				`Timestamp: ${new Date().toISOString()}`,
				`Project Name: ${projectName}`,
				`Project CWD: ${projectCwd}`,
				`Mode: ${isApiMode() ? "API" : "CLI"}`,
				`API URL: ${apiUrl}`,
				`Cache Valid: ${cacheValid}`,
				`Cached Core Block Length: ${cachedCoreBlock.length}`,
				`Debug Log (last 50 entries):`,
				...debugLog.slice(-50),
				"",
				"=== System Prompt ===",
				fullPrompt,
			].join("\n");
			fs.writeFileSync(
				path.join(projectCwd, ".mnemosyne-debug-prompt.txt"),
				debugInfo,
				"utf-8",
			);
		} catch { /* best effort */ }
	}

	// ── Core memory cache ─────────────────────────────────────────────
	let cachedCoreBlock = "";
	let cacheValid = false;

	// ── Helper: execute mnemosyne (CLI or API) ────────────────────────

	async function mnemosyne(...args: string[]): Promise<string> {
		if (isApiMode()) {
			return mnemosyneApi(...args);
		}
		return mnemosyneCli(...args);
	}

	// ── CLI mode ──────────────────────────────────────────────────────

	async function mnemosyneCli(...args: string[]): Promise<string> {
		debug(`cli: mnemosyne ${args.join(" ")}`);
		try {
			const result = await pi.exec("mnemosyne", args, { cwd: projectCwd });
			debug(`cli result: code=${result.code} stdout=${result.stdout.length}bytes stderr=${result.stderr.length}bytes`);

			if (result.code !== 0) {
				const errMsg = result.stderr.trim() || `mnemosyne ${args[0]} failed (exit ${result.code})`;
				if (result.code === 127 || errMsg.includes("not found") || errMsg.includes("ENOENT") || errMsg.includes("No such file")) {
					debug(`ERROR: mnemosyne binary not found`);
					return "Error: mnemosyne binary not found. Install it: https://github.com/gandazgul/mnemosyne#quick-start";
				}
				debug(`ERROR: ${errMsg}`);
				throw new Error(errMsg);
			}

			return result.stdout || result.stderr;
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			debug(`CATCH: ${msg}`);
			if (
				msg.includes("not found") ||
				msg.includes("ENOENT") ||
				msg.includes("No such file")
			) {
				return "Error: mnemosyne binary not found. Install it: https://github.com/gandazgul/mnemosyne#quick-start";
			}
			throw e;
		}
	}

	// ── API mode ──────────────────────────────────────────────────────

	async function apiRequest(method: string, endpoint: string, body?: unknown): Promise<any> {
		const url = `${apiUrl.replace(/\/+$/, "")}${endpoint}`;
		const headers: Record<string, string> = {
			"X-API-Key": apiKey,
		};

		const options: RequestInit = { method, headers };

		if (body !== undefined) {
			headers["Content-Type"] = "application/json";
			options.body = JSON.stringify(body);
		}

		debug(`api: ${method} ${url}`);

		const response = await fetch(url, options);

		if (!response.ok) {
			const errText = await response.text();
			throw new Error(`mnemosyne API ${endpoint}: ${response.status} ${errText}`);
		}

		// 204 No Content
		if (response.status === 204) {
			return null;
		}

		return response.json();
	}

	async function mnemosyneApi(...args: string[]): Promise<string> {
		debug(`api: mnemosyne ${args.join(" ")}`);

		// Parse CLI-style args and translate to API calls.
		// Supported commands: init, add, search, list, delete
		const cmd = args[0];
		const rest = args.slice(1);

		try {
			switch (cmd) {
				case "init": {
					const globalFlag = rest.includes("--global") || rest.includes("-g");
					let name = "";
					for (let i = 0; i < rest.length; i++) {
						if (rest[i] === "--name" && i + 1 < rest.length) {
							name = rest[i + 1];
							break;
						}
					}
					if (globalFlag) name = "global";

					const result = await apiRequest("POST", "/api/v1/init", { name });
					return `Created collection "${name}" (id: ${result.id})`;
				}

				case "add": {
					const globalFlag = rest.includes("--global") || rest.includes("-g");
					let collection = projectName;
					if (globalFlag) collection = "global";

					// Extract --tag / -t flags
					const tags: string[] = [];
					const filtered: string[] = [];
					for (let i = 0; i < rest.length; i++) {
						if ((rest[i] === "--tag" || rest[i] === "-t") && i + 1 < rest.length) {
							tags.push(rest[i + 1]);
							i++; // skip value
						} else if (rest[i] === "--global" || rest[i] === "-g") {
							continue;
						} else if (rest[i] === "--name" && i + 1 < rest.length) {
							collection = rest[i + 1];
							i++;
						} else if (rest[i].startsWith("--") || rest[i].startsWith("-")) {
							// skip unknown flags
							if (rest[i] !== "--name" && rest[i] !== "--tag" && rest[i] !== "-t" && rest[i] !== "--global" && rest[i] !== "-g") {
								// might be a flag with value
								if (i + 1 < rest.length && rest[i+1].startsWith("-")) {
									// it's a standalone flag
								} else if (i + 1 < rest.length) {
									i++; // skip flag value
								}
							}
						} else {
							filtered.push(rest[i]);
						}
					}

					// The content is everything that's left (not a flag)
					const content = filtered.join(" ").trim();
					if (!content) {
						return "Error: content is required";
					}

					const result = await apiRequest("POST", "/api/v1/add", {
						content,
						collection,
						tags: tags.length > 0 ? tags : undefined,
					});

					return `Stored memory (id: ${result.id})`;
				}

				case "search": {
					const globalFlag = rest.includes("--global") || rest.includes("-g");
					let collection = projectName;
					if (globalFlag) collection = "global";

					let limit = 10;
					let queryParts: string[] = [];
					let format: string | undefined;

					for (let i = 0; i < rest.length; i++) {
						if (rest[i] === "--name" && i + 1 < rest.length) {
							collection = rest[i + 1];
							i++;
						} else if (rest[i] === "--limit" && i + 1 < rest.length) {
							limit = parseInt(rest[i + 1], 10) || 10;
							i++;
						} else if (rest[i] === "--format" && i + 1 < rest.length) {
							format = rest[i + 1];
							i++;
						} else if (rest[i] === "--global" || rest[i] === "-g" || rest[i].startsWith("-")) {
							// skip flags
						} else {
							queryParts.push(rest[i]);
						}
					}

					const query = queryParts.join(" ").replace(/^"(.*)"$/, "$1");
					const params = new URLSearchParams({ q: query, collection, limit: String(limit) });

					const data = await apiRequest("GET", `/api/v1/search?${params}`);

					if (!data.results || data.results.length === 0) {
						return "No documents found.";
					}

					if (format === "plain") {
						return data.results.map((r: any, i: number) => {
							const tags = r.document.tags?.length ? ` [${r.document.tags.join(", ")}]` : "";
							return `[${r.document.id}] ${r.document.content}${tags}`;
						}).join("\n");
					}

					return JSON.stringify(data, null, 2);
				}

				case "list": {
					const globalFlag = rest.includes("--global") || rest.includes("-g");
					let collection = projectName;
					if (globalFlag) collection = "global";

					let limit = 0;
					let format: string | undefined;
					const tags: string[] = [];

					for (let i = 0; i < rest.length; i++) {
						if (rest[i] === "--name" && i + 1 < rest.length) {
							collection = rest[i + 1];
							i++;
						} else if (rest[i] === "--limit" && i + 1 < rest.length) {
							limit = parseInt(rest[i + 1], 10) || 0;
							i++;
						} else if (rest[i] === "--format" && i + 1 < rest.length) {
							format = rest[i + 1];
							i++;
						} else if (rest[i] === "--tag" && i + 1 < rest.length) {
							tags.push(rest[i + 1]);
							i++;
						} else if (rest[i] === "--global" || rest[i] === "-g" || rest[i].startsWith("-")) {
							// skip
						}
					}

					const params = new URLSearchParams({ collection });
					if (limit > 0) params.set("limit", String(limit));
					if (tags.length > 0) params.set("tags", tags.join(","));

					const data = await apiRequest("GET", `/api/v1/documents?${params}`);

					if (!data || data.length === 0) {
						return "No documents found.";
					}

					if (format === "plain") {
						return data.map((d: any) => {
							const tags = d.tags?.length ? ` [${d.tags.join(", ")}]` : "";
							return `[${d.id}] ${d.content}${tags}`;
						}).join("\n");
					}

					return JSON.stringify(data, null, 2);
				}

				case "delete": {
					const id = rest[0];
					if (!id) return "Error: document ID is required";

					await apiRequest("DELETE", `/api/v1/documents/${id}`);
					return `Deleted document ${id}`;
				}

				default:
					throw new Error(`Unsupported API command: ${cmd}`);
			}
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			debug(`API ERROR: ${msg}`);
			return `Error: ${msg}`;
		}
	}

	// ── Helper: fetch and format core memories ────────────────────────

	async function fetchCoreMemories(): Promise<string> {
		debug(`fetchCoreMemories: projectName=${projectName}, cwd=${projectCwd}, mode=${isApiMode() ? "API" : "CLI"}`);
		const sections: string[] = [];

		if (isApiMode()) {
			// API mode
			try {
				const params = new URLSearchParams({ collection: projectName, tags: "core" });
				const data = await apiRequest("GET", `/api/v1/documents?${params}`);
				if (Array.isArray(data) && data.length > 0) {
					const lines = data.map((d: any) => `[${d.id}] ${d.content}`);
					sections.push(`Project Core Memories (${projectName}):\n\n${lines.join("\n")}`);
				}
			} catch (e) {
				debug(`project core api error: ${e instanceof Error ? e.message : String(e)}`);
			}

			try {
				const params = new URLSearchParams({ collection: "global", tags: "core" });
				const data = await apiRequest("GET", `/api/v1/documents?${params}`);
				if (Array.isArray(data) && data.length > 0) {
					const lines = data.map((d: any) => `[${d.id}] ${d.content}`);
					sections.push(`Global Core Memories:\n\n${lines.join("\n")}`);
				}
			} catch (e) {
				debug(`global core api error: ${e instanceof Error ? e.message : String(e)}`);
			}
		} else {
			// CLI mode (original)
			try {
				const localCore = await mnemosyneCli(
					"list", "--name", projectName, "--tag", "core", "--format", "plain",
				);
				const trimmed = localCore.trim();
				debug(`project core: ${trimmed.length} chars`);
				if (trimmed && !trimmed.startsWith("No documents")) {
					sections.push(`Project Core Memories (${projectName}):\n\n${trimmed}`);
				}
			} catch (e) {
				debug(`project core error: ${e instanceof Error ? e.message : String(e)}`);
			}

			try {
				const globalCore = await mnemosyneCli(
					"list", "--global", "--tag", "core", "--format", "plain",
				);
				const trimmed = globalCore.trim();
				debug(`global core: ${trimmed.length} chars`);
				if (trimmed && !trimmed.startsWith("No documents")) {
					sections.push(`Global Core Memories:\n\n${trimmed}`);
				}
			} catch (e) {
				debug(`global core error: ${e instanceof Error ? e.message : String(e)}`);
			}
		}

		const memoriesBlock = sections.length > 0
			? `\n\n${sections.join("\n\n")}`
			: "";

		return `\n\n${memoriesBlock}

When to use memory:
- Search memory when past context would help answer the user's request.
- Store concise summaries of important decisions, preferences, and patterns.
- Delete outdated memories when new decisions contradict them.
- Use **core** for facts that should always be in context (project architecture, key conventions, user preferences).
- Use **global** variants for cross-project preferences (coding style, tool choices).
- At the end of a session, store any relevant memories for future sessions.`;
	}

	// ── Helper: refresh cache if needed ───────────────────────────────

	async function ensureCacheValid(): Promise<void> {
		if (cacheValid) return;
		cachedCoreBlock = await fetchCoreMemories();
		cacheValid = true;
	}

	function invalidateCache(): void {
		cacheValid = false;
	}

	// ── Read settings ─────────────────────────────────────────────────

	function loadSettings(): MnemosyneSettings {
		// 1. Environment variables override everything
		const envUrl = process.env["MNEMOSYNE_API_URL"] || "";
		const envKey = process.env["MNEMOSYNE_API_KEY"] || "";

		if (envUrl) {
			return { apiUrl: envUrl, apiKey: envKey };
		}

		// 2. Try pi.json settings
		try {
			const settingsPath = path.join(projectCwd || ".", "pi.json");
			const raw = fs.readFileSync(settingsPath, "utf-8");
			const config = JSON.parse(raw);
			const mnemosyneConfig = config?.mnemosyne as MnemosyneSettings | undefined;
			if (mnemosyneConfig?.apiUrl) {
				return mnemosyneConfig;
			}
		} catch {
			// not found or invalid JSON — fall through
		}

		// 3. Default: CLI mode
		return {};
	}

	// ── Session start: init collection + load core memories ──────────

	pi.on("session_start", async (_event, ctx) => {
		projectCwd = ctx.cwd;

		// Load connection mode
		const settings = loadSettings();
		apiUrl = settings.apiUrl || "";
		apiKey = settings.apiKey || "";

		// Check for debug flag file
		try {
			fs.accessSync(path.join(projectCwd, ".mnemosyne-debug"));
			debugEnabled = true;
			try { fs.writeFileSync(path.join(projectCwd, ".mnemosyne-debug.log"), "", "utf-8"); } catch { /* ok */ }
		} catch {
			debugEnabled = false;
		}

		debug(`session_start: cwd=${projectCwd}, mode=${isApiMode() ? "API" : "CLI"}, apiUrl=${apiUrl}, debugEnabled=${debugEnabled}`);

		const rawName = path.basename(projectCwd);
		projectName = rawName === "global" ? "default" : (rawName || "default");

		debug(`project: name=${projectName}`);

		// Auto-init the project collection
		try {
			await mnemosyne("init", "--name", projectName);
		} catch (e) {
			debug(`init error: ${e instanceof Error ? e.message : String(e)}`);
		}

		invalidateCache();
		await ensureCacheValid();
		debug(`session_start complete: cacheValid=${cacheValid}, coreBlockLength=${cachedCoreBlock.length}`);
	});

	// ── Before agent start: inject core memories into system prompt ──

	pi.on("before_agent_start", async (event) => {
		await ensureCacheValid();

		const fullPrompt = event.systemPrompt + cachedCoreBlock;

		debug(`before_agent_start: systemPrompt=${event.systemPrompt.length}chars, coreBlock=${cachedCoreBlock.length}chars, total=${fullPrompt.length}chars`);
		writeDebugPrompt(fullPrompt);

		return {
			systemPrompt: fullPrompt,
		};
	});

	// ── Tools ─────────────────────────────────────────────────────────

	pi.registerTool({
		name: "memory_recall",
		label: "Memory Recall",
		description:
			"Search project memory for relevant context, past decisions, and preferences. Use this at the start of conversations and whenever past context would help.",
		promptSnippet: "Search project memory for past context and decisions",
		parameters: Type.Object({
			query: Type.String({ description: "Semantic search query" }),
		}),

		async execute(_toolCallId, params) {
			const safeQuery = `"${params.query.replaceAll('"', '""')}"`;
			const result = await mnemosyne(
				"search", "--name", projectName, "--format", "plain", safeQuery,
			);
			return {
				content: [{ type: "text", text: result.trim() || "No memories found." }],
			};
		},
	});

	pi.registerTool({
		name: "memory_recall_global",
		label: "Memory Recall Global",
		description:
			"Search global memory for cross-project preferences, decisions and patterns.",
		promptSnippet: "Search global memory for cross-project preferences",
		parameters: Type.Object({
			query: Type.String({ description: "Semantic search query" }),
		}),

		async execute(_toolCallId, params) {
			const safeQuery = `"${params.query.replaceAll('"', '""')}"`;
			const result = await mnemosyne(
				"search", "--global", "--format", "plain", safeQuery,
			);
			return {
				content: [{ type: "text", text: result.trim() || "No global memories found." }],
			};
		},
	});

	pi.registerTool({
		name: "memory_store",
		label: "Memory Store",
		description:
			"Store a project memory: a decision, preference, or important context. One concise concept per memory. Set core=true for critical context that should always be available in every session (use sparingly).",
		promptSnippet: "Store a project-scoped memory (decision, preference, context)",
		promptGuidelines: [
			"Use memory_store to save important decisions, preferences, and context for future sessions.",
			"Set core=true only for critical, always-relevant context (like project architecture or key conventions). Core memories are injected into every prompt, so keep them lean.",
		],
		parameters: Type.Object({
			content: Type.String({ description: "Concise memory to store" }),
			core: Type.Optional(Type.Boolean({
				description: "If true, this memory is always injected into context (like AGENTS.md). Use sparingly.",
			})),
		}),

		async execute(_toolCallId, params) {
			const args = ["add", "--name", projectName];
			if (params.core) {
				args.push("--tag", "core");
			}
			args.push(params.content);

			const result = await mnemosyne(...args);

			if (params.core) {
				invalidateCache();
			}

			return {
				content: [{ type: "text", text: result.trim() }],
			};
		},
	});

	pi.registerTool({
		name: "memory_store_global",
		label: "Memory Store Global",
		description:
			"Store a cross-project memory: personal preferences, coding style, tool choices. Set core=true for critical cross-project context that should always be available.",
		promptSnippet: "Store a cross-project memory (coding style, tool choices)",
		parameters: Type.Object({
			content: Type.String({ description: "Global memory to store" }),
			core: Type.Optional(Type.Boolean({
				description: "If true, this memory is always injected into context. Use sparingly.",
			})),
		}),

		async execute(_toolCallId, params) {
			try {
				await mnemosyne("init", "--global");
			} catch {
				// Already exists — fine
			}

			const args = ["add", "--global"];
			if (params.core) {
				args.push("--tag", "core");
			}
			args.push(params.content);

			const result = await mnemosyne(...args);

			if (params.core) {
				invalidateCache();
			}

			return {
				content: [{ type: "text", text: result.trim() }],
			};
		},
	});

	pi.registerTool({
		name: "memory_delete",
		label: "Memory Delete",
		description:
			"Delete an outdated or incorrect memory by its document ID (shown in [brackets] in recall/list results).",
		promptSnippet: "Delete an outdated memory by document ID",
		parameters: Type.Object({
			id: Type.Number({ description: "Document ID to delete" }),
		}),

		async execute(_toolCallId, params) {
			const result = await mnemosyne("delete", String(params.id));
			invalidateCache();
			return {
				content: [{ type: "text", text: result.trim() }],
			};
		},
	});
}
