import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";

afterEach(() => vi.restoreAllMocks());

const respond = (status: number, body?: unknown) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body === undefined ? null : JSON.stringify(body), { status }));

describe("api client", () => {
  it("builds query strings and parses JSON", async () => {
    const spy = respond(200, { items: [], total: 0, limit: 20, offset: 0 });
    await api.listWorkflows({ search: "a b", status: "", limit: 20, offset: 0 });
    expect(spy.mock.calls[0][0]).toBe("/api/v1/workflows?search=a+b&limit=20&offset=0");
  });

  it("raises ApiError with the backend error envelope", async () => {
    respond(409, { error: { code: "conflict", message: "Workflow has an active execution", details: null } });
    await expect(api.deleteWorkflow("x")).rejects.toMatchObject({ status: 409, code: "conflict" });
  });

  it("handles 204 and network failures", async () => {
    respond(204);
    await expect(api.deleteWorkflow("x")).resolves.toBeUndefined();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("failed"));
    const err = await api.health().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("network_error");
  });

  it("sends execution mode in the request body", async () => {
    const spy = respond(202, { id: "e" });
    await api.executeWorkflow("w", "SEQUENTIAL");
    const init = spy.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ mode: "SEQUENTIAL" });
  });
});
