import { describe, expect, it } from "vitest";
import { bugFingerprint, bugListText, extractMrLinks, feishuBugHint, repoStatusText, WUKONG_SPACE_KEY } from "../desktop/renderer/src/lib/taskDirs";
import { groupSystem } from "../src/channels/group-task";
import { AGENT_GUARDS } from "../src/prompt/agent-safety";

const bind = { groupId: "oc_g", taskId: "t1", title: "课时扣减专项", briefing: "【任务】课时扣减专项", repos: ["ca-studio"] };

describe("任务里让 AI 看 bug：先查本需求关联清单，不要让用户贴截图", () => {
  it("通用守则：有锚点先查关联清单再分析（任务页 / 对话 / 续接会话都带）", () => {
    expect(AGENT_GUARDS).toContain("先用项目工具查关联清单");
    expect(AGENT_GUARDS).toContain("不要第一反应就让用户贴截图或复制标题");
    expect(AGENT_GUARDS).toContain("清单有多条就先列标题 + 状态请用户确认");
  });

  it("群机器人同一条规则：访客和主人都要", () => {
    for (const guest of [false, true]) {
      const s = groupSystem(bind, guest, undefined, true);
      expect(s).toContain("先用项目工具查关联清单");
      expect(s).toContain("不要直接让对方贴截图或复制标题");
    }
  });

  it("悟空产研空间：任务说明带实测过的现成 MQL（按需求名等值查）", () => {
    const h = feishuBugHint({ projectKey: WUKONG_SPACE_KEY, title: "【自建单二娃】支持辅导老师全流程跟进" });
    expect(h).toContain("bug 管理");
    expect(h).toContain("field_cf759f");
    expect(h).toContain("'【自建单二娃】支持辅导老师全流程跟进'");
    expect(h).toContain("--project-key " + WUKONG_SPACE_KEY);
  });

  it("其它空间：只给通用四步，不写死别家空间的字段名", () => {
    const h = feishuBugHint({ projectKey: "someOtherSpace1", title: "任意需求" });
    expect(h).toContain("meta-types");
    expect(h).toContain("关联产品需求");
    expect(h).not.toContain("field_cf759f");
    expect(h).not.toContain("bug 管理");
  });

  it("标题带单引号时剔除，避免 MQL 字符串被断句", () => {
    const h = feishuBugHint({ projectKey: WUKONG_SPACE_KEY, title: "it's a bug" });
    expect(h).toContain("'its a bug'");
    expect(h).not.toContain("'it's");
  });

  it("projectKey 非法或标题为空时不加这行", () => {
    expect(feishuBugHint({ projectKey: "bad key!", title: "x" })).toBe("");
    expect(feishuBugHint({ projectKey: WUKONG_SPACE_KEY, title: "  " })).toBe("");
    expect(feishuBugHint({ title: "x" })).toBe("");
  });
});

describe("宿主预查的关联 bug 清单注入任务说明", () => {
  const items = [
    { id: "7264614398", title: "【TC-053】批量给老线索补标时记录不全", status: "测试阶段", priority: "P3", url: "https://project.feishu.cn/wk/story/detail/7264614398" },
    { id: "7264978032", title: "【TC-064】另一个问题", status: "OPEN" },
  ];

  it("bugListText：标题、状态、优先级、链接都带上，并提醒对着清单定位不要编", () => {
    const t = bugListText(items);
    expect(t).toContain("【TC-053】批量给老线索补标时记录不全（状态：测试阶段 · P3） [查看](https://project.feishu.cn/wk/story/detail/7264614398)");
    expect(t).toContain("【TC-064】另一个问题（状态：OPEN）");
    expect(t).toContain("定位到具体哪一条");
    expect(t).toContain("清单里没有的不要编");
  });

  it("bugListText：空清单不加这段；超过 20 条只列 20 并注明总数", () => {
    expect(bugListText([])).toBe("");
    const many = Array.from({ length: 25 }, (_, i) => ({ id: String(i), title: `bug${i}`, status: "OPEN" }));
    const t = bugListText(many);
    expect(t).toContain("还有 5 条未列出");
    expect(t).not.toContain("- bug24");
  });

  it("bugFingerprint：wid 列表拼起来当指纹，顺序/内容变了就不等", () => {
    expect(bugFingerprint(items)).toBe("7264614398,7264978032");
    expect(bugFingerprint([items[1], items[0]])).not.toBe(bugFingerprint(items));
    expect(bugFingerprint([])).toBe("");
  });
});

describe("宿主预查：多仓状态文本与 MR 链接提取", () => {
  it("repoStatusText：各仓分支+未提交数，点名逐仓清点；查不到的仓单独标注", () => {
    const t = repoStatusText([
      { name: "ca-studio", branch: "feature/7213204562-x", changed: 0, ahead: 0, behind: 0 },
      { name: "wk-crm", branch: "feature/7213204562-x", changed: 6, ahead: 2, behind: 0 },
      { name: "rs-gateway", changed: 0, ahead: 0, behind: 0, error: "目录不存在" },
    ]);
    expect(t).toContain("- ca-studio：在 feature/7213204562-x，工作区干净");
    expect(t).toContain("- wk-crm：在 feature/7213204562-x，未提交 6 个文件，领先远端 2 个提交");
    expect(t).toContain("- rs-gateway：查不到状态（目录不存在）");
    expect(t).toContain("先逐仓清点");
    expect(repoStatusText([])).toBe("");
  });

  it("extractMrLinks：从提测回复里提取 MR 链接去重，label 取仓名；无链接返回空", () => {
    const text = "提测 MR 已建：\n- 花果：https://gitlab.wukongedu.net/wukong/ca-studio/-/merge_requests/2799\n- CRM：https://gitlab.wukongedu.net/wukong/wk-crm/-/merge_requests/4414\n重复一次 https://gitlab.wukongedu.net/wukong/ca-studio/-/merge_requests/2799 和普通链接 https://example.com/foo";
    expect(extractMrLinks(text)).toEqual([
      { label: "ca-studio", url: "https://gitlab.wukongedu.net/wukong/ca-studio/-/merge_requests/2799" },
      { label: "wk-crm", url: "https://gitlab.wukongedu.net/wukong/wk-crm/-/merge_requests/4414" },
    ]);
    expect(extractMrLinks("没有链接")).toEqual([]);
  });
});
