import { describe, expect, it } from "vitest";
import { runGit } from "../src/tools/git";

describe("runGit 超时结算", () => {
  it("git 卡住不退时，超时后强制兑现结果（不依赖 close 事件）", async () => {
    const t0 = Date.now();
    // hash-object --stdin 会一直等标准输入（不写就一直挂着），模拟 git 或其子进程不退出的场景：
    // 以前只靠 child.kill 等 close 事件兑现，子进程攥着管道时承诺永远悬着、界面无限转圈；
    // 现在超时后杀进程树并强制结算
    const r = await runGit(["hash-object", "--stdin"], process.cwd(), undefined, 1);
    // 1 秒超时到点必须兑现（杀进程/宽限强制结算），不能等它自然结束；被杀结算 code 为 null
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(r.code).toBeNull();
    expect(r.err === "" || r.err.includes("超时")).toBe(true);
  }, 15000);
});
