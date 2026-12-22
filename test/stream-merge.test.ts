import { describe, expect, it } from "vitest";
import { StreamMerge, collapseRepeatedReply, looksLikeFinishedReply } from "../src/models/stream-merge";

describe("流式片段：快照不要拼成重复正文", () => {
  it("越来越长的快照只追加新增部分", () => {
    const m = new StreamMerge();
    expect(m.take("全流程主线是对的")).toBe("全流程主线是对的");
    expect(m.take("全流程主线是对的，建单与方案一致。")).toBe("，建单与方案一致。");
    expect(m.text).toBe("全流程主线是对的，建单与方案一致。");
  });

  it("同一段又贴一次不再追加；真正的增量还是接上", () => {
    const m = new StreamMerge();
    m.take("已经改完文件，结论如下。");
    expect(m.take("已经改完文件，结论如下。")).toBe("");
    expect(m.take("\n\n- 列表")).toBe("\n\n- 列表");
  });

  it("工具之后重新开始一段，不跟上一句粘在一起", () => {
    const m = new StreamMerge();
    m.take("先改文件");
    m.reset();
    expect(m.take("改完了")).toBe("改完了");
  });
});

describe("终稿整段重复", () => {
  it("原样重复三遍只留一遍", () => {
    const one = "全流程主线是对的，建单到拓科与方案一致，但接口图还挂着已删除节点。";
    expect(collapseRepeatedReply(one + one + one)).toBe(one);
  });

  it("同一段话换了几个字又说了几遍：只留最后一遍", () => {
    const a = "全流程主线是对的，建单到拓科与方案一致，但 1.2 图里还挂着已删除的准入接口，与方案不一致。";
    const b = "全流程主线是对的，建单到拓科与方案一致，但 1.2 图里还挂着已删除的 GET 准入接口节点，与方案不一致。";
    const c = "全流程主线是对的，建单到拓科与方案一致，但 1.2 图里还挂着已删除的准入接口节点，与方案不一致，已按方案改图。";
    expect(collapseRepeatedReply(a + b + c)).toBe(c);
  });

  it("先整段复制、里面又夹着近似重说：收到只剩最后一遍", () => {
    const a = "全流程主线是对的，建单到拓科与方案一致，但 1.2 图里还挂着已删除的准入接口节点，与方案不一致（校验并入创建）。方案设计 1.2 图按现方案重画。";
    const b = "全流程主线是对的，建单到拓科与方案一致，但 1.2 图里还挂着已删除的准入接口节点，与方案（校验并入创建）不一致。方案设计 1.2 图按现方案重画。";
    expect(collapseRepeatedReply(a + b + a + b)).toBe(b);
  });
});

describe("已经写出的结论", () => {
  it("够长且句子收住了，才当成写完的结论", () => {
    expect(looksLikeFinishedReply("还在改")).toBe(false);
    expect(looksLikeFinishedReply("竖版样式补画 5 张，回读目录与全文，无占位与残留文字，章节层级与模板一致，已按模板重新对齐方案设计，删重复的「八」标题、2.2 标题与正文拆开。")).toBe(true);
  });
});
