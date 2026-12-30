import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePick } from "../src/models/cursor-sdk";

const opts = { id: "cursor", apiKey: "sk-testkey-123456" };

describe("resolvePick：目录拿不到时冷却，不每轮干等", () => {
  afterEach(() => vi.restoreAllMocks());

  it("列表失败后 60 秒内直接用默认档不再拉目录；冷却过期才再试", async () => {
    let calls = 0;
    const mod = {
      Cursor: {
        models: {
          list: async () => {
            calls++;
            throw new Error("network down");
          },
        },
      },
    };
    let t = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    expect(await resolvePick(mod, opts, "m-cooldown")).toEqual({ id: "m-cooldown" });
    expect(calls).toBe(1);
    expect(await resolvePick(mod, opts, "m-cooldown")).toEqual({ id: "m-cooldown" });
    expect(calls).toBe(1);
    t += 61_000;
    await resolvePick(mod, opts, "m-cooldown");
    expect(calls).toBe(2);
  });
});
