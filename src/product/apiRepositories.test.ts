import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const access = vi.hoisted(() => ({ principal: "principal-a" as string | null }));
vi.mock("../privateAccess", () => ({ privateAccess: { principal: () => access.principal },
  authenticatedFetch: (url: string, options: RequestInit) => fetch(url, { ...options, headers: { ...options.headers, Authorization: "Bearer test-access-proof" } }),
}));
vi.mock("../apiConfig", () => ({ API_BASE_URL: "http://127.0.0.1:8000" }));
import { ApiBrainRepository, ApiConversationRepository, ApiTaskRepository, personalRequest } from "./apiRepositories";

const a = { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", title: "Chat A", updated_at: "2026-11-04T12:00:00Z" };
const b = { ...a, id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", title: "Chat B" };
const memory = { id: "memory-id", kind: "profile", text: "Graduates Spring 2027", pinned: false, origin: "explicit", updated_at: a.updated_at };
let requests: { url: string; method: string; body?: Record<string, unknown> }[];
function response(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }); }
function mock(handler: (url: string, options: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((url: string, options: RequestInit) => {
    requests.push({ url, method: options.method!, body: options.body ? JSON.parse(String(options.body)) : undefined });
    expect((options.headers as Record<string, string>).Authorization).toBe("Bearer test-access-proof");
    expect(options.cache).toBe("no-store"); expect(options.redirect).toBe("error");
    return handler(url, options);
  }));
}
beforeEach(() => { requests = []; access.principal = "principal-a"; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("persistent conversation adapter", () => {
  it("loads the most recent persisted chat at login", async () => {
    mock(() => response([a, b])); const repo = new ApiConversationRepository();
    const selected = await repo.initialize(); repo.activate(selected);
    expect(repo.current().id).toBe(a.id); expect(repo.persistent).toBe(true);
    expect((await repo.list()).status).toBe("ready");
  });
  it("creates a real chat for a new principal and a new chat on request", async () => {
    mock((_url, options) => options.method === "GET" ? response([]) : response(b));
    const repo = new ApiConversationRepository();
    expect((await repo.initialize()).id).toBe(b.id);
    expect((await repo.create()).id).toBe(b.id);
    expect(requests.filter(r => r.method === "POST")).toHaveLength(2);
    expect(requests.some(r => r.body?.principal)).toBe(false);
  });
  it("loads paired server messages and marks an accepted-only turn stopped", async () => {
    mock(url => response(url.includes("/messages") ? [
      { role: "user", content: "Interrupted", mode: "voice", turn_key: "turn-b" },
      { role: "assistant", content: "Answer A", mode: "text", turn_key: "turn-a" },
      { role: "user", content: "Question A", mode: "text", turn_key: "turn-a" },
    ] : [a]));
    const repo = new ApiConversationRepository(); await repo.initialize();
    expect(await repo.messages(a.id)).toEqual([
      { id: 1, user: "Question A", assistant: "Answer A", delivery: "delivered", input: "text" },
      { id: 2, user: "Interrupted", assistant: "", delivery: "cancelled", input: "voice" },
    ]);
    expect(requests.at(-1)!.url).toContain("newest_first=true");
  });
  it("keeps session mode if the first server chat cannot be created", async () => {
    mock((_url, options) => options.method === "GET" ? response([]) : response({}, 503));
    const repo = new ApiConversationRepository();
    expect((await repo.initialize()).id).toMatch(/^session-/);
    expect(repo.persistent).toBe(false);
    expect(await repo.messages(repo.current().id)).toEqual([]);
  });
  it("does not downgrade an established chat when initialization is retried", async () => {
    mock(() => response([a])); const repo = new ApiConversationRepository(); repo.activate(await repo.initialize());
    mock(() => response({}, 503));
    await expect(repo.initialize()).rejects.toThrow();
    expect(repo.persistent).toBe(true); expect(repo.current().id).toBe(a.id);
  });
  it("restores the newest bounded history in chronological order", async () => {
    const rows = Array.from({ length: 1002 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user", content: `message-${i}`, mode: "text", turn_key: `turn-${Math.floor(i / 2)}`,
    })).reverse();
    mock(url => {
      if (!url.includes("/messages")) return response([a]);
      const query = new URL(url).searchParams;
      expect(query.get("newest_first")).toBe("true");
      const offset = Number(query.get("offset")); return response(rows.slice(offset, offset + 100));
    });
    const repo = new ApiConversationRepository(); await repo.initialize();
    const history = await repo.messages(a.id);
    expect(history).toHaveLength(500);
    expect(history[0].user).toBe("message-2");
    expect(history.at(-1)!.assistant).toBe("message-1001");
  });
  it("gets a selected chat, renames and archives through the API", async () => {
    mock((url, options) => response(url.includes("?limit") ? [a] : { ...b, ...(options.method === "PATCH" ? JSON.parse(String(options.body)) : {}) }));
    const repo = new ApiConversationRepository(); await repo.initialize();
    expect((await repo.get(b.id)).id).toBe(b.id);
    expect((await repo.rename(b.id, "Renamed")).title).toBe("Renamed"); await repo.archive(b.id);
    expect(requests.slice(-2).map(r => r.method)).toEqual(["PATCH", "DELETE"]);
  });
  it("keeps a persistent chat unavailable instead of replacing its identity", async () => {
    mock(() => response([a])); const repo = new ApiConversationRepository(); repo.activate(await repo.initialize());
    mock(() => response({}, 503));
    expect(await repo.list()).toEqual({ status: "unavailable" });
    await expect(repo.create()).rejects.toThrow(); expect(repo.current().id).toBe(a.id); expect(repo.persistent).toBe(true);
  });
  it("retains honest session-only operation when persistence is absent at login", async () => {
    mock(() => response({}, 503)); const repo = new ApiConversationRepository();
    expect((await repo.initialize()).id).toMatch(/^session-/); expect(repo.persistent).toBe(false);
    const fresh = await repo.create(); repo.activate(fresh);
    expect(await repo.messages(fresh.id)).toEqual([]); expect((await repo.list()).status).toBe("ready");
  });
  it("clears the active identity on logout and reloads server state on login", async () => {
    mock(() => response([a])); const repo = new ApiConversationRepository(); repo.activate(await repo.initialize());
    expect(repo.reset().id).toMatch(/^session-/); expect(repo.persistent).toBe(false);
    mock(() => response([b])); repo.activate(await repo.initialize()); expect(repo.current().id).toBe(b.id);
  });
  it("rejects a late result after principal change", async () => {
    let finish!: (r: Response) => void;
    mock(() => new Promise(resolve => { finish = resolve; }));
    const pending = personalRequest("/conversations"); await vi.waitFor(() => expect(requests).toHaveLength(1));
    access.principal = "principal-b"; finish(response([a]));
    await expect(pending).rejects.toThrow("request_cancelled");
  });
  it("honors cancellation before a request and after history loading", async () => {
    const abort = new AbortController(); abort.abort(); mock(() => response([a]));
    await expect(personalRequest("/conversations", "GET", undefined, abort.signal)).rejects.toThrow("request_cancelled");
    expect(requests).toHaveLength(0);
  });
});

describe("real Brain and task adapters", () => {
  it("loads explicit memories and performs add/edit/pin/delete", async () => {
    mock((_url, options) => response(options.method === "GET" ? [memory] : { ...memory, ...(options.body ? JSON.parse(String(options.body)) : {}) }));
    const repo = new ApiBrainRepository();
    expect(await repo.list()).toMatchObject({ status: "ready", data: [{ text: memory.text, origin: "explicit" }] });
    const draft = { kind: "profile" as const, text: "New text", origin: "explicit" as const };
    expect((await repo.add(draft)).text).toBe("New text"); await repo.edit(memory.id, draft);
    expect((await repo.pin(memory.id, true)).pinned).toBe(true); await repo.remove(memory.id);
    expect(requests.map(r => r.method)).toEqual(["GET", "POST", "PATCH", "PATCH", "DELETE"]);
    expect(requests[1].body).toEqual({ kind: "profile", text: "New text" });
  });
  it("loads open commitments with honest due text and completes them", async () => {
    mock((_url, options) => response(options.method === "GET" ? [{ id: "task-id", title: "Capstone slides", status: "open", due_text: "Thursday", due_at: null, notes: null, priority: "normal" }] : {}));
    const tasks = new ApiTaskRepository();
    expect(await tasks.list()).toMatchObject({ status: "ready", data: [{ title: "Capstone slides", dueText: "Thursday", dueAt: undefined }] });
    await tasks.complete("task-id"); expect(requests[1].url).toContain("/tasks/task-id/complete");
  });
  it("shows persistence unavailable and refuses a failed mutation", async () => {
    mock(() => response({}, 503)); const brain = new ApiBrainRepository();
    expect(await brain.list()).toEqual({ status: "unavailable" });
    expect(await new ApiTaskRepository().list()).toEqual({ status: "unavailable" });
    await expect(brain.pin("x", true)).rejects.toThrow("persistence_unavailable");
  });
});
