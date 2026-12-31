import { describe, expect, it } from "vitest";
import { __flowBuildsForTest, buildFlow, conclusionSegs, itemsSummary, liveStatus, toolArgLine, toolKind } from "../desktop/renderer/src/lib/flow";

const p = (line: string, kind?: string) => ({ type: "agent_progress", line, ...(kind ? { kind } : {}) }) as any;

describe("buildFlow", () => {
  it("把说明 + 思考 + 工具调用整理成段落，并算出工具耗时", () => {
    const ev = [
      p("先看日志", "text"),
      p("Let me ", "thinking"),
      p("try meegle", "thinking"),
      p('🔧 shell {"command":"meegle --help"}', "tool"),
      p("   ✓ shell → ok", "tool"),
      p("再拉详情", "text"),
      p('🔧 shell {"command":"meegle get"}', "tool"),
    ];
    const t = [1000, 2000, 2100, 3000, 4000, 5000, 6000];
    const segs = buildFlow(ev, t);
    expect(segs).toHaveLength(2);
    expect(segs[0].say).toBe("先看日志");
    expect(segs[0].items).toHaveLength(2);
    expect(segs[0].items[0]).toMatchObject({ kind: "think", text: "Let me try meegle" });
    expect(segs[0].items[1]).toMatchObject({ kind: "tool", name: "shell", status: "ok", ms: 1000, output: "ok" });
    expect(segs[1].items[0]).toMatchObject({ kind: "tool", status: "running" });
  });

  it("模型流式思考/正文后再 model_reply：用终稿对齐，不重复贴两遍", () => {
    const ev = [
      p("先想", "thinking"),
      p("一下", "thinking"),
      p("结", "text"),
      p("论", "text"),
      {
        type: "model_reply",
        step: 1,
        ms: 10,
        tokens: 1,
        reply: { message: { role: "assistant", content: "结论", reasoning: "先想一下" } },
      },
    ] as any[];
    const segs = buildFlow(ev, [1, 2, 3, 4, 5]);
    const thinks = segs.flatMap(s => s.items.filter(i => i.kind === "think"));
    expect(thinks).toHaveLength(1);
    expect(thinks[0]).toMatchObject({ text: "先想一下" });
    expect(segs.map(s => s.say).filter(Boolean).join("")).toBe("结论");
  });

  it("只有思考没有 content：从思考抽出结论写进主回复；done 再兜底", () => {
    const reasoning =
      "对照下游方案。\n\n需要改目标与边界两节，并把飞书文档同步到最新版本号。";
    const segs = buildFlow(
      [
        p("对照下游", "thinking"),
        {
          type: "model_reply",
          step: 1,
          ms: 1,
          tokens: 1,
          reply: { message: { role: "assistant", content: "", reasoning } },
        },
      ] as any[],
      [1, 2],
    );
    expect(segs.some(s => s.say?.includes("飞书"))).toBe(true);
    const empty = buildFlow([{ type: "done", reason: "final", text: "兜底正文" }] as any[], [1]);
    expect(empty[0]?.say).toBe("兜底正文");
  });

  it("Cursor 的回复是增量片段：首尾直接相接，不插换行；状态行不算步骤", () => {
    const ev = [p("正在创建 Cursor Agent…", "status"), p("我没有", "text"), p("找到 PRD", "text"), p("\n\n- 列表项", "text"), p("Cursor 运行结束", "status")];
    const segs = buildFlow(ev, [1, 2, 3, 4, 5]);
    expect(segs).toHaveLength(1);
    expect(segs[0].say).toBe("我没有找到 PRD\n\n- 列表项");
    expect(segs[0].items).toHaveLength(0);
  });

  it("命令行 Agent 一行一条，行间补换行", () => {
    const segs = buildFlow([p("已启动 codex，等待输出…", "status"), p("第一行", "text"), p("第二行", "text")], [1, 2, 3]);
    expect(segs[0].say).toBe("第一行\n第二行");
  });

  it("工具失败行归到对应工具上", () => {
    const segs = buildFlow([p('🔧 shell {"command":"x"}', "tool"), p("   ✗ shell 失败：boom", "error")], [1, 2]);
    expect(segs[0].items[0]).toMatchObject({ status: "fail", output: "boom" });
  });

  it("工具参数一行摘要", () => {
    expect(toolArgLine("shell", '{"command":"ls -la"}')).toBe("$ ls -la");
    expect(toolArgLine("read", '{"path":"a/b.ts"}')).toBe("a/b.ts");
  });

  it("搜索类参数：模式 + 位置；读文件：路径", () => {
    expect(toolArgLine("grep", '{"pattern":"fixSubscribe","path":"src/service"}')).toBe("fixSubscribe  ·  src/service");
    expect(toolArgLine("read", '{"path":"A.java","offset":280}')).toBe("A.java");
    expect(toolArgLine("glob", '{"glob_pattern":"**/*.ts"}')).toBe("**/*.ts");
  });

  it("工具分类与小结", () => {
    expect(["read", "grep", "edit", "shell", "foo"].map(toolKind)).toEqual(["read", "search", "edit", "run", "other"]);
    const segs = buildFlow([p('🔧 read {"path":"a"}', "tool"), p("   ✓ read → x", "tool"), p('🔧 read {"path":"b"}', "tool"), p('🔧 grep {"pattern":"x"}', "tool")], [1, 2, 3, 4]);
    expect(itemsSummary(segs[0].items)).toBe("读取 2 个文件 · 搜索 1 次");
  });

  it("并行同名工具调用按 id 配对结果，不看返回先后", () => {
    const ev = [
      { type: "tool_call", step: 1, name: "read_file", args: { path: "a" }, id: "ca" },
      { type: "tool_call", step: 1, name: "read_file", args: { path: "b" }, id: "cb" },
      { type: "tool_result", step: 1, name: "read_file", output: "B", ms: 7, id: "cb" },
      { type: "tool_result", step: 1, name: "read_file", output: "A", ms: 3, id: "ca" },
    ] as any[];
    const tools = buildFlow(ev, undefined, 0).flatMap(s => s.items).filter(i => i.kind === "tool");
    expect(tools.map(t => [(t as any).arg, (t as any).output, (t as any).ms])).toEqual([
      ["a", "A", 3],
      ["b", "B", 7],
    ]);
  });
});

describe("同一个事件数组重复整理：直接复用结果（长任务重渲染不重算）", () => {
  it("buildFlow 缓存命中", () => {
    const ev = [p("先看日志", "text")] as any[];
    const t = [1000];
    expect(buildFlow(ev, t, 0)).toBe(buildFlow(ev, t, 0));
  });
});

describe("buildFlow 缓存：两种调用（带 times / 不带）轮流走时不互相覆盖", () => {
  it("FlowTranscript 传 times 后 flowHasSay 不传 times，再回来还能命中（否则每敲一个字所有轮都要重算两遍）", () => {
    const ev = [p("先看日志", "text"), p("🔧 shell {}", "tool"), p("   ✓ shell → ok", "tool")];
    const times = [1000, 2000, 3000];
    const before = __flowBuildsForTest();
    buildFlow(ev, times, 999); // FlowTranscript：带 times + startedAt
    buildFlow(ev, undefined, 0); // flowHasSay：不带 times
    buildFlow(ev, times, 999); // 下一帧再来一次
    buildFlow(ev, undefined, 0);
    expect(__flowBuildsForTest() - before).toBe(2); // 只算两次（各一份），不是每次调用都重算
  });
});

describe("事件流不重复显示思考（运行中撕开后）", () => {
  it("模型只有 reasoning（content 空）：不把思考再当正文贴一遍→运行中不出两行相同的「思考」", () => {
    const reasoning = "Now I need to query the database for crm_track_trial_course to see whether course_id is null. I need DB connection details.";
    const ev = [
      p("Now I need to query the database for crm_track_trial_course ", "thinking"),
      p("to see whether course_id is null. I need DB connection details.", "thinking"),
      { type: "model_reply", step: 1, ms: 1, tokens: 1, reply: { message: { role: "assistant", content: "", reasoning } } },
      p('🔧 plugin__io_dbx_ssh__ssh_list_connections {"connection":"悟空测试"}', "tool"),
    ] as any[];
    const segs = buildFlow(ev, [1, 2, 3, 4]);
    // 以前：content 空 → displayText 从 reasoning 兑底当「正文」→ 另起一段 say；运行中 conclusionSegs 又把 say 转成 think → 两行重复
    expect(segs.map(s => s.say).filter(Boolean)).toEqual([]);
    const live = conclusionSegs(segs, true);
    const thinks = live.flatMap(s => s.items.filter(i => i.kind === "think"));
    expect(thinks).toHaveLength(1);
    expect(thinks[0]).toMatchObject({ text: expect.stringContaining("Now I need to query") });
  });
});

describe("运行中的状态行（参照 Flowship：正在执行 shell · 时长 + 命令预览）", () => {
  it("正在跑 shell：文字用短名 shell、带 $ 命令预览；思考行也有时间", async () => {
    
    const ev = [
      p("先看下 pom", "text"),
      p('🔧 run_command {"command":"mvn -o compile"}', "tool"),
    ] as any;
    const st = liveStatus(ev, [1000, 2000], 1000);
    expect(st.text).toBe("正在执行 shell");
    expect(st.detail).toContain("$ mvn -o compile");
    expect(st.since).toBe(2000);
    // 工具在跑标记供界面在久等（>2 分钟无输出）时给提示；跑完后不再是「在执行」
    expect(st.toolRunning).toBe(true);
    // 工具跑完了：显示在分析结果
    const done = [...ev, p("   ✓ run_command → ok", "tool")] as any;
    expect(liveStatus(done, [1000, 2000, 3000], 1000)).toMatchObject({ text: "正在分析 shell 的结果" });
    expect(liveStatus(done, [1000, 2000, 3000], 1000).toolRunning).toBeUndefined();
  });

  it("文件已经改完：状态说在分析结果，而不是还停在思考中", () => {
    const ev = [
      p("先改样式", "text"),
      p('🔧 edit {"path":"src/A.tsx"}', "tool"),
      p("   ✓ edit → ok", "tool"),
    ] as any;
    expect(liveStatus(ev, [1, 2, 3], 1).text).toBe("正在分析 edit 的结果");
  });
});
