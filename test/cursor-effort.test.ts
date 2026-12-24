import { describe, expect, it } from "vitest";
import { pickModelSelection, resolvePick } from "../src/models/cursor-sdk";
import { isSimpleQuestion } from "../src/runtime";

const p = (id: string, value: string) => ({ id, value });
// 和 Cursor 模型目录里 Grok 4.7 的结构一致：默认档是 500k 上下文（max）+ high + fast
const grok = {
  id: "grok-4.7",
  parameters: [
    { id: "context", values: [{ value: "256k" }, { value: "500k" }] },
    { id: "reasoning_effort", values: ["low", "medium", "high", "xhigh"].map(value => ({ value })) },
    { id: "fast", values: [{ value: "false" }, { value: "true" }] },
  ],
  variants: [
    ...["256k", "500k"].flatMap(ctx =>
      ["low", "medium", "high", "xhigh"].flatMap(e =>
        ["false", "true"].map(f => ({
          params: [p("context", ctx), p("reasoning_effort", e), p("fast", f)],
          isMaxMode: ctx === "500k",
          isDefault: ctx === "500k" && e === "high" && f === "true",
        })),
      ),
    ),
  ],
};

describe("pickModelSelection", () => {
  it("不给偏好：只传模型 id（用模型默认档）", () => {
    expect(pickModelSelection(grok, {})).toEqual({ id: "grok-4.7" });
  });

  it("只改思考强度：其余参数沿用默认档（上下文 500k、快速开）", () => {
    const r = pickModelSelection(grok, { effort: "low" });
    expect(r.params).toEqual([p("context", "500k"), p("reasoning_effort", "low"), p("fast", "true")]);
    expect(r.maxMode).toBe(true);
  });

  it("思考强度 + 快速模式一起改", () => {
    const r = pickModelSelection(grok, { effort: "medium", fast: false });
    expect(r.params).toEqual([p("context", "500k"), p("reasoning_effort", "medium"), p("fast", "false")]);
  });

  it("模型没有这些参数（Composer 只有 fast）：思考强度被忽略，只改 fast", () => {
    const composer = {
      id: "composer-2.5",
      parameters: [{ id: "fast", values: [{ value: "false" }, { value: "true" }] }],
      variants: [
        { params: [p("fast", "true")], isDefault: true },
        { params: [p("fast", "false")] },
      ],
    };
    expect(pickModelSelection(composer, { effort: "low" })).toEqual({ id: "composer-2.5" });
    expect(pickModelSelection(composer, { effort: "low", fast: false }).params).toEqual([p("fast", "false")]);
  });

  it("档位名不一样（extra-high / max）：取最接近的", () => {
    const gpt = {
      id: "gpt-5.5",
      parameters: [{ id: "reasoning", values: ["none", "low", "medium", "high", "extra-high"].map(value => ({ value })) }],
      variants: ["none", "low", "medium", "high", "extra-high"].map(v => ({ params: [p("reasoning", v)], isDefault: v === "medium" })),
    };
    expect(pickModelSelection(gpt, { effort: "xhigh" }).params).toEqual([p("reasoning", "extra-high")]);
    expect(pickModelSelection(gpt, { effort: "low" }).params).toEqual([p("reasoning", "low")]);
  });

  it("默认档的其余参数凑不出这个组合时，放宽到只看改动的参数，优先不开 max", () => {
    const m = {
      id: "x",
      parameters: [
        { id: "context", values: [{ value: "272k" }, { value: "1m" }] },
        { id: "fast", values: [{ value: "false" }, { value: "true" }] },
      ],
      variants: [
        { params: [p("context", "1m"), p("fast", "false")], isMaxMode: true, isDefault: true },
        { params: [p("context", "272k"), p("fast", "true")] },
        { params: [p("context", "272k"), p("fast", "false")] },
      ],
    };
    const r = pickModelSelection(m, { fast: true });
    expect(r.params).toEqual([p("context", "272k"), p("fast", "true")]);
    expect(r.maxMode).toBeUndefined();
  });

  it("目录里没有任何变体：只传模型 id", () => {
    expect(pickModelSelection({ id: "y" }, { effort: "low" })).toEqual({ id: "y" });
  });
});

describe("resolvePick 默认思考强度", () => {
  const mod = { Cursor: { models: { list: async () => [grok] } } };

  it("没设思考强度：默认挑 medium，不再用模型默认的 high（简单问题不用等太久）", async () => {
    const r = await resolvePick(mod, { id: "x", apiKey: "key-default-1" }, "grok-4.7");
    expect(r.params).toContainEqual(p("reasoning_effort", "medium"));
  });

  it("显式设了 high：尊重设置", async () => {
    const r = await resolvePick(mod, { id: "x", apiKey: "key-default-2", effort: "high" }, "grok-4.7");
    expect(r.params).toContainEqual(p("reasoning_effort", "high"));
  });
});

describe("isSimpleQuestion（简单问题自动低思考强度）", () => {
  it("一句话短问题算简单（带不带 @ 提及都算）", () => {
    expect(isSimpleQuestion("还在？")).toBe(true);
    expect(isSimpleQuestion("@M-码上到 还在？")).toBe(true);
    expect(isSimpleQuestion("好的，就这么改")).toBe(true);
    expect(isSimpleQuestion("帮我看一下开发环境 xxl 任务列表")).toBe(true);
  });

  it("长问题、带代码块、多行、空的不算简单（按原档位跑）；不再按内容关键词写死判定", () => {
    expect(isSimpleQuestion("请帮我完整分析这个任务从业务分析、方案设计、开发联调到上线检查的全流程，并给出每一步的风险点和建议处理方式")).toBe(false);
    expect(isSimpleQuestion("看下这段查询 `select * from orders` 对不对")).toBe(false);
    expect(isSimpleQuestion("第一行\n第二行补充说明")).toBe(false);
    expect(isSimpleQuestion("")).toBe(false);
    // 短的一句话问法按通用规则算简单（低强度照样能答），不看它提没提到 SQL/链接这类词
    expect(isSimpleQuestion("看下这段查询 select * from orders")).toBe(true);
    expect(isSimpleQuestion("打开 https://example.com/docs 看一下")).toBe(true);
  });
});
