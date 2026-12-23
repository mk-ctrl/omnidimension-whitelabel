import { afterEach, describe, expect, it, vi } from "vitest";
import { api, json, setTokens } from "./api";

describe("browser API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setTokens(null);
  });

  it("refreshes once for simultaneous expired requests and replays them with the new token", async () => {
    const old = { accessToken: "old", refreshToken: "refresh" };
    const next = { accessToken: "new", refreshToken: "rotated" };
    setTokens(old);
    const fetcher = vi.fn(async (path: string, options: RequestInit) => {
      if (path === "/api/auth/refresh") {
        expect(JSON.parse(String(options.body))).toEqual({ refreshToken: "refresh" });
        return Response.json(next);
      }
      const headers = new Headers(options.headers);
      if (headers.get("Authorization") === "Bearer old") {
        return Response.json({ error: "Expired" }, { status: 401 });
      }
      expect(headers.get("Authorization")).toBe("Bearer new");
      expect(headers.get("Idempotency-Key")).toBe("same-key");
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetcher);
    const options = json("POST", { name: "Agent" }, "same-key");
    await expect(Promise.all([api("/agents", options), api("/agents", options)])).resolves.toEqual([{ok:true},{ok:true}]);
    expect(fetcher.mock.calls.filter(([path]) => path === "/api/auth/refresh")).toHaveLength(1);
  });

  it("does not refresh public login failures", async () => {
    const fetcher = vi.fn(async () => Response.json({error:"Invalid email or password"},{status:401}));
    vi.stubGlobal("fetch",fetcher);
    await expect(api("/auth/login",json("POST",{email:"example@example.test",password:"wrong"}),false)).rejects.toThrow("Invalid email or password");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
