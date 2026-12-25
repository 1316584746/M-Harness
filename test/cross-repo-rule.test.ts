import { describe, expect, it } from "vitest";
import { builtinPrompt } from "../desktop/renderer/src/lib/actionPrompts";
import { isolationNote } from "../desktop/renderer/src/lib/taskDirs";
import { groupSystem } from "../src/channels/group-task";
import { AGENT_GUARDS } from "../src/prompt/agent-safety";
import { GROUP_ANSWER_GUIDE } from "../src/prompt/group";

const bind = { groupId: "oc_g", taskId: "t1", title: "课时扣减专项", briefing: "【任务】课时扣减专项\n关联仓库：\n- ca-studio：D:/w/ca-studio\n- wk-crm：D:/w/wk-crm", repos: ["ca-studio", "wk-crm"] };

describe("改代码前先看其它关联仓库（工作台 + 群机器人两条路都带上）", () => {
  it("通用规则（模型 / 外部 Agent / 工作台对话与步骤都下发）", () => {
    expect(AGENT_GUARDS).toContain("其它关联仓库");
    expect(AGENT_GUARDS).toContain("别只改");
    expect(AGENT_GUARDS).toContain("其它关联仓库已确认不用改");
  });

  it("「进行开发」步骤提示词里写清楚：涉及的仓库一起改，只改一个就交不行", () => {
    const p = builtinPrompt("build");
    expect(p).toContain("先看涉不涉及其它关联仓库");
    expect(p).toContain("涉及的仓库都要一起改");
    expect(p).toContain("其它关联仓库已确认不用改");
  });

  it("排查类问题同样逐仓核对：主仓没查到不能下「没有」的结论（通用守则 + 群规范 + 群系统提示 + 隔离说明）", () => {
    expect(AGENT_GUARDS).toContain("别只看主仓，逐仓核对再下结论");
    expect(GROUP_ANSWER_GUIDE).toContain("关联了多个仓库时逐仓查");
    for (const guest of [false, true]) {
      const s = groupSystem(bind, guest, undefined, true);
      expect(s).toContain("多个仓库逐仓核对再下结论");
      expect(s).toContain("当前仓没查到不等于没有");
    }
    expect(isolationNote([{ name: "wk-crm", path: "/w/t1/wk-crm" }])).toContain("别只看当前目录这一个仓");
  });

  it("群里指挥改代码也带同一条规则（不管客人还是主人都生效）", () => {
    for (const guest of [false, true]) {
      const s = groupSystem(bind, guest, undefined, true);
      expect(s).toContain("改代码时同样先看涉不涉及其它关联仓库");
      expect(s).toContain("其它关联仓库已确认不用改");
    }
  });
});
