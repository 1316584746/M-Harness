import { describe, expect, it } from "vitest";
import { AGENT_EFFICIENCY, AGENT_GUARDS, agentSafetyPrompt } from "../src/prompt/agent-safety";
import { askGuidePrompt } from "../src/prompt/ask-guide";
import { ASK_USER_DESCRIPTION } from "../src/tools/ask-user";
import { parseConfig } from "../src/config";

describe("对话回复要简短：不要「待确认 / 还没确定 / 假设」这类废话", () => {
  it("AGENT_EFFICIENCY：先回应用户再说结果；不写待确认/未确定/假设等模板清单", () => {
    expect(AGENT_EFFICIENCY).toContain("先回应用户这句话");
    expect(AGENT_EFFICIENCY).toContain("问在不在就回一句「在」、不要顺带汇报进度或复盘");
    expect(AGENT_EFFICIENCY).toContain("结论/状态单独放第一行");
    expect(AGENT_EFFICIENCY).toContain("不要把背景、过程、结果、待办揉成一大段长句");
    expect(AGENT_EFFICIENCY).toContain("再说结果本身");
    expect(AGENT_EFFICIENCY).toContain("不要写「待确认」「未确定」「待定」「假设」「风险点」「下一步建议」");
    expect(AGENT_EFFICIENCY).toContain("简单事几句话说清即可");
    expect(AGENT_EFFICIENCY).toContain("直接做完再报结果");
    expect(AGENT_EFFICIENCY).toContain("不要摆出来让用户确认");
    expect(AGENT_EFFICIENCY).toContain("必须先问");
    expect(AGENT_EFFICIENCY).toContain("用户没确认前不要改产物");
    expect(AGENT_EFFICIENCY).toContain("每个问题都要回答");
  });

  it("AGENT_GUARDS：小细节按合理默认直接定，不在回复里摆「还没确定 / 待确认 / 我的假设」", () => {
    expect(AGENT_GUARDS).toContain("还没确定");
    expect(AGENT_GUARDS).toContain("待确认");
    expect(AGENT_GUARDS).toContain("合理默认");
    expect(AGENT_GUARDS).toContain("废话清单");
    // 外部 Agent 的边界提示也带上这套规则
    expect(agentSafetyPrompt("/tmp/root", true)).toContain("先回应用户这句话");
  });

  it("ask 引导 / ask_user 工具说明：不问小细节，不让模型把假设列进最终回复", () => {
    const g = askGuidePrompt();
    expect(g).toContain("不用在回复里列「还没确定 / 我的假设」");
    expect(g).toContain("不要把假设清单写在最终回复里");
    expect(g).toContain("业务口径、数据怎么处理");
    expect(g).toContain("确认前不要写");
    expect(g).toContain("没问过，不能当成用户已经跳过");
    expect(g).not.toContain("并在最终回复里写明");
    expect(g).toContain("已经拍板了，直接做完再报告");
    expect(g).toContain("不要只在回复正文末尾写一句");
    expect(ASK_USER_DESCRIPTION).toContain("不要用本工具再问一遍确认");
    expect(ASK_USER_DESCRIPTION).toContain("不用在回复里列假设");
    expect(ASK_USER_DESCRIPTION).toContain("不要在回复里列假设清单");
    expect(ASK_USER_DESCRIPTION).not.toContain("请自己做合理假设并在最终回复里说明");
  });

  it("默认系统提示不再说「不确定时先说明」", () => {
    const cfg = parseConfig({});
    expect(cfg.system).toContain("简洁准确");
    expect(cfg.system).toContain("能查就查、能定就定");
    expect(cfg.system).toContain("业务上拿不准的先问");
    expect(cfg.system).not.toContain("不确定时先说明");
  });
});
