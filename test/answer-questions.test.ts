import { describe, expect, it } from "vitest";
import { asksQuestion, multiQuestionPrompt, splitUserQuestions } from "../src/prompt/answer-questions";
import { AGENT_EFFICIENCY } from "../src/prompt/agent-safety";
import { GROUP_ANSWER_GUIDE } from "../src/prompt/group";

describe("一句话里的多个问题要拆开并全部回答", () => {
  it("问号、编号、是啥 都能拆成多条", () => {
    expect(splitUserQuestions("dryRun是啥？65天为什么是62？要不要洗数据？")).toEqual([
      "dryRun是啥",
      "65天为什么是62",
      "要不要洗数据",
    ]);
    expect(splitUserQuestions("1. dryRun是啥 2. 65天怎么定的 3. 要不要灰度？")).toEqual([
      "dryRun是啥",
      "65天怎么定的",
      "要不要灰度",
    ]);
    expect(splitUserQuestions("接口清单对吗？影响哪些服务？")).toEqual(["接口清单对吗", "影响哪些服务"]);
  });

  it("只有一个问题或没有提问时不生成逐条清单", () => {
    expect(splitUserQuestions("dryRun是啥？")).toEqual(["dryRun是啥"]);
    expect(multiQuestionPrompt("dryRun是啥？")).toBeUndefined();
    expect(splitUserQuestions("把接口清单补上")).toEqual([]);
    expect(multiQuestionPrompt("把接口清单补上")).toBeUndefined();
  });

  it("改稿口令和提问写在同一句时，只拆出问题", () => {
    expect(splitUserQuestions("那个方案里的65天修改成62天 2.dryRun是啥？")).toEqual(["dryRun是啥"]);
  });

  it("多个问题时附上逐条回答要求", () => {
    const p = multiQuestionPrompt("dryRun是啥？要不要洗数据？");
    expect(p).toContain("有 2 个问题");
    expect(p).toContain("每个问题都要回答");
    expect(p).toContain("1. dryRun是啥");
    expect(p).toContain("2. 要不要洗数据");
  });

  it("无问号、顿号分隔的多问也能拆；小数不被当成编号", () => {
    expect(splitUserQuestions("接口清单对不对、影响哪些服务、要不要灰度")).toEqual(["接口清单对不对", "影响哪些服务", "要不要灰度"]);
    expect(splitUserQuestions("5.1版本怎么处理？65天要不要灰度？")).toEqual(["5.1版本怎么处理", "65天要不要灰度"]);
    expect(splitUserQuestions("1.dryRun是啥 2.65天为什么是62？")).toEqual(["dryRun是啥", "65天为什么是62"]);
    expect(splitUserQuestions("把65天改成62天，要不要先灰度？")).toEqual(["要不要先灰度"]);
  });

  it("问句判断统一：无问号的怎么/要不要也算提问", () => {
    expect(asksQuestion("方案里65天怎么改成62天，要不要先灰度")).toBe(true);
    expect(asksQuestion("把接口清单补上")).toBe(false);
  });

  it("超长文本不生成逐条清单（模板问句不算用户的问题）", () => {
    expect(multiQuestionPrompt("模板".repeat(1100) + "dryRun是啥？要不要洗数据？")).toBeUndefined();
  });

  it("效率提示和群回答要求都写明多个问题都要答", () => {
    expect(AGENT_EFFICIENCY).toContain("每个问题都要回答");
    expect(GROUP_ANSWER_GUIDE).toContain("每个问题都要回答");
  });
});
