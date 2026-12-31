import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("运行路径兜底定时器不再用 unref", () => {
  it("runtime 准备预算、cursor 连接超时/选模型、loop 停滞看门狗、整轮时限都不用 unref", () => {
    expect(read("src/runtime.ts")).not.toContain(".unref");
    expect(read("src/models/cursor-sdk.ts")).not.toContain(".unref");
    expect(read("src/core/loop.ts")).not.toContain("timer.unref");
    expect(read("src/core/deadline.ts")).not.toContain(".unref");
    expect(read("src/channels/ask-gate.ts")).not.toContain("timer.unref");
  });

  it("分支选择器切换/拉取有界面侧超时兜底", () => {
    const s = read("desktop/renderer/src/components/BranchPicker.tsx");
    expect(s).toContain("timeoutNull(api.switchBranch");
    expect(s).toContain("timeoutNull(api.fetchRepo");
  });

  it("运行记录写入失败留痕（不再静默吞掉）", () => {
    expect(read("src/core/trace.ts")).toContain("写入运行记录失败");
  });

  it("git 调用超时后强制结算（不依赖 close 事件）", () => {
    const s = read("src/tools/git.ts");
    expect(s).toContain("forceAfterKill");
    expect(s).toContain("taskkill");
  });

  it("Cursor 代理的导入也设了限时", () => {
    expect(read("src/models/cursor-sdk.ts")).toContain('withTimeout(import(/* @vite-ignore */ pkg), CONNECT_TIMEOUT_MS, "加载 @cursor/sdk")');
  });

  it("续接失败分类处理：网络类保留锚点（对齐 Flowship runner），确定性失败才删锚点新开", () => {
    const s = read("src/models/cursor-sdk.ts");
    expect(s).toContain("续接失败分类处理");
    expect(s).toContain("if (signal.aborted || isRetryableRunError(e)) throw friendlyConnError(e);");
  });

  it("配置迁移写盘也走原子写（写一半断电不把配置写坏）", () => {
    const s = read("desktop/main/backend.ts");
    expect(s.match(/writeFileAtomic\(this\.configFile/g)?.length ?? 0).toBeGreaterThanOrEqual(7);
    expect(s).not.toContain("writeFileSync(this.configFile, JSON.stringify(j");
  });

  it("Cursor 流结束后的 wait() 也封顶（流完但 wait 不返回时不干等）", () => {
    expect(read("src/models/cursor-sdk.ts")).toContain('withTimeout(cur.wait(), CONNECT_TIMEOUT_MS * 4, "等待 Cursor 本轮结束")');
  });

  it("事件翻译坏消息跳过、模型目录失败冷却、MCP 工具同名改名（对齐 Flowship）", () => {
    const c = read("src/models/cursor-sdk.ts");
    expect(c).toContain("事件翻译失败、已跳过一条流事件");
    expect(c).toContain("PICK_FAIL_COOLDOWN_MS");
    expect(read("src/mcp/manager.ts")).toContain("工具名冲突");
  });

  it("首事件硬界落在 Runtime 共用层（桌面/自动化/群通道共用），不在单个入口各写一份", () => {
    const s = read("src/runtime.ts");
    expect(s).toContain("PREPARE_HARD_MS = 120_000");
    expect(s).toContain('prepRace === "hard-timeout"');
    expect(s).toContain("准备阶段长时间无响应");
    expect(read("desktop/main/backend.ts")).not.toContain("FIRST_EVENT_TIMEOUT_MS");
  });

  it("桌面端记录目录锚定数据目录（相对路径不按主进程工作目录拼）", () => {
    const s = read("desktop/main/backend.ts");
    expect(s).toContain("config.traceDir = this.resolve(config.traceDir)");
    expect(s).toContain("fallback.traceDir = this.resolve(fallback.traceDir)");
  });

  it("运行记录写失败落盘留痕到 trace-write-errors.log（打包版控制台错误没人看得见）", () => {
    expect(read("src/core/trace.ts")).toContain("trace-write-errors.log");
  });

  it("体系审计关闭项：主进程 console 错误落盘接管、门控定时器去 unref、插件失败冷却、状态写原子化", () => {
    const idx = read("desktop/main/index.ts");
    expect(idx).toContain('sinkConsole("console.error", args)');
    expect(idx).toContain("数据目录不可用，改用系统默认位置");
    expect(read("src/channels/group-task.ts")).not.toContain(".unref");
    expect(read("src/channels/stream.ts")).not.toContain(".unref");
    expect(read("desktop/main/plugin-ai.ts")).toContain("FAIL_COOLDOWN_MS");
    const b = read("desktop/main/backend.ts");
    expect(b).not.toContain('writeFileSync(path.join(this.home, "workbench-cache.json")');
    expect(b).toContain('writeFileAtomic(path.join(this.home, "workbench-cache.json")');
    expect(read("desktop/main/dsh-host.ts")).not.toContain("writeFileSync(this.o.consentFile");
  });

  it("渲染层发送不静默丢弃：appendTurn 同步登记轮次，runTurn 查不到就按失败结算（不变式：运行必达终态）", () => {
    const s = read("desktop/renderer/src/lib/chatStore.ts");
    // appendTurn 同步登记（不能等 React 提交后看 ref 镜像——同 tick 发送必然读到旧值）
    expect(s).toContain("appendedKeys.current.add(key)");
    expect(s).toContain("appendedKeys.current.delete(key)");
    // 旧的静默返回守卫不许回来：查不到未上屏的轮次时静默 return 会让它永远停在「准备中」
    expect(s).not.toContain("if (!ref.current.find(s => s.id === sid)?.turns.some(t => t.id === key)) return;");
    expect(s).toContain('lastSettle.current.set(sid, "error")');
  });

  it("打包冒烟是发版硬门禁（三平台腿都先 desktop:build 再 desktop:smoke，Linux 走 xvfb）", () => {
    const y = read(".github/workflows/release.yml");
    expect(y).toContain("desktop:build");
    expect(y).toContain("desktop:smoke");
    // 不许退回只在 Windows 腿跑：三平台各一格冒烟步骤，Linux 必须 xvfb-run（无头 runner 没显示）
    expect(y).toContain("matrix.name == 'linux'");
    expect(y).toContain("matrix.name == 'mac'");
    expect(y).toContain("xvfb-run");
    // mac 是首轮观察步（步骤级 continue-on-error），Windows/Linux 不许带步骤级放行：红了必须拦发布
    expect(y).toContain("打包冒烟（macOS · 首轮观察）");
    expect(y).not.toContain("打包冒烟（Windows）\n        continue-on-error");
    expect(y).not.toContain("打包冒烟（Linux）\n        continue-on-error");
  });

  it("状态文件走统一原子写（core/atomic-file），步骤 id 名单不许再手抄第二份", () => {
    for (const f of ["src/tools/provider-accounts.ts", "src/channels/group-mentions.ts", "src/channels/lark-cli.ts", "src/tools/schedule.ts", "src/models/cursor-sdk.ts"]) {
      expect(read(f), f).toContain("core/atomic-file");
    }
    expect(read("desktop/renderer/src/lib/budget.ts")).not.toContain('new Set(["analysis"');
    expect(read("desktop/renderer/src/pages/Task.tsx")).not.toContain('new Set(["analysis"');
  });
});
