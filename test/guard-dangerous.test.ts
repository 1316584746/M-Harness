import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Guardrails } from "../src/core/guardrails";
import type { Tool } from "../src/core/types";

const tool = (name: string, risk: Tool["risk"]): Tool => ({ name, description: name, risk, schema: z.object({ command: z.string().optional(), script: z.string().optional() }), run: async () => "ok" });
const allowAll = new Guardrails({ policy: { read: "allow", write: "allow", exec: "allow", network: "allow" } });

describe("默认放行以后，危险命令规则仍然拦截", () => {
  it("执行类工具：危险命令被拦、普通命令放行", () => {
    expect(allowAll.check(tool("run_command", "exec"), { command: "git push origin x --force" }).action).toBe("deny");
    expect(allowAll.check(tool("run_command", "exec"), { command: "git status" }).action).toBe("allow");
  });

  it("插件里的执行类工具（风险等级是 write）带 command / script 参数时也查危险命令", () => {
    const ssh = tool("plugin__io_dbx_ssh__ssh_exec", "write");
    expect(allowAll.check(ssh, { command: "rm -rf /data" }).action).toBe("deny");
    expect(allowAll.check(ssh, { script: "shutdown -h now" }).action).toBe("deny");
    expect(allowAll.check(ssh, { command: "PGPASSWORD='x' psql -h h -c \"select 1\"" }).action).toBe("allow");
  });

  it("没有命令参数的写工具不受影响；询问策略仍然询问", () => {
    expect(allowAll.check(tool("plugin__x__save", "write"), {}).action).toBe("allow");
    expect(new Guardrails({ policy: { write: "ask" } }).check(tool("plugin__x__save", "write"), {}).action).toBe("ask");
  });
});
