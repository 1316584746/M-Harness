import { describe, expect, it } from "vitest";
import { applyDefaultProvider, type DefaultableSession } from "../desktop/renderer/src/lib/sessionDefault";

const s = (o: Partial<DefaultableSession> & { id: string; provider: string }): DefaultableSession => ({ title: "t", history: [], turns: [], updated: 0, ...o } as DefaultableSession);

describe("全局默认变化时已有会话跟随（未手动锁定的才跟）", () => {
  it("未锁定的换成新默认并清空模型/effort；锁定的与已是新默认的原样不动", () => {
    const inherited = s({ id: "a", provider: "智谱", model: "glm-5.3-flash", effort: "high" });
    const locked = s({ id: "b", provider: "智谱", model: "glm-5.3-flash", locked: true });
    const already = s({ id: "c", provider: "cursor" });
    const out = applyDefaultProvider([inherited, locked, already], "cursor");
    expect(out[0]).toMatchObject({ id: "a", provider: "cursor", model: undefined, effort: undefined });
    expect(out[0]).not.toBe(inherited);
    expect(out[1]).toBe(locked);
    expect(out[2]).toBe(already);
    // 没手动选过、旧存档没有 locked 字段也按未锁定处理
    expect(inherited.locked).toBeUndefined();
  });

  it("没有会话需要变时返回原数组引用；新默认为空时不改任何会话", () => {
    const locked = s({ id: "b", provider: "智谱", locked: true });
    const arr = [locked];
    expect(applyDefaultProvider(arr, "cursor")).toBe(arr);
    expect(applyDefaultProvider(arr, "")).toBe(arr);
    expect(applyDefaultProvider([], "cursor")).toEqual([]);
  });
});
