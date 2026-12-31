import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MentionBook, convertMentions, extractAtIds } from "../src/channels/group-mentions";

const cand = [
  { name: "娄丽丝梦游仙境", id: "cli_lily" },
  { name: "梅国标（Kevin）", id: "ou_kevin" },
  { name: "王建", id: "ou_wang" },
  { name: "张三", id: "ou_zhang" },
  { name: "李四", id: "ou_li" },
];

describe("convertMentions：正文里手打的 @名字 转真 @", () => {
  it("纯文字 @机器人：text 样式降级成纯文字「@名字」（cli_ 的 user_id 标签飞书原样显示，实测踩过），但 id 照样登记为目标", () => {
    const r = convertMentions("同时将结果告知@娄丽丝梦游仙境，按王建清单处理", cand, "text");
    expect(r.text).toBe("同时将结果告知@娄丽丝梦游仙境，按王建清单处理");
    expect(r.text).not.toContain("<at");
    expect(r.targets).toEqual(["cli_lily"]);
  });

  it("card 样式用 <at id=...>（和卡片 meta.at 的写法一致）", () => {
    const r = convertMentions("@娄丽丝梦游仙境 处理完了", cand, "card");
    expect(r.text).toBe("<at id=cli_lily></at> 处理完了");
    expect(r.targets).toEqual(["cli_lily"]);
  });

  it("已有的 @ 标签规范化保留并登记为目标，手打的那个照转", () => {
    const r = convertMentions('<at user_id="ou_zhang">张三</at> 和 @李四 都看下', cand, "text");
    expect(r.text).toBe('<at user_id="ou_zhang">张三</at> 和 <at user_id="ou_li">李四</at> 都看下');
    expect(r.targets).toEqual(["ou_zhang", "ou_li"]);
  });

  it("手写机器人标签名字多打空格：按名册规范名降级成纯文字，不留原文标签", () => {
    const c = [...cand, { name: "江耳的Flowship", id: "cli_bot" }];
    const r = convertMentions('<at user_id="cli_bot">江耳的 Flowship</at> 看下', c, "text");
    expect(r.text).toBe("@江耳的Flowship 看下");
    expect(r.targets).toEqual(["cli_bot"]);
  });

  it("手写标签和前面手打 @ 是同一人：丢弃手写那份；机器人纯文字、真人徽标，各一份不双份", () => {
    const c = [...cand, { name: "江耳的Flowship", id: "cli_bot" }];
    const r = convertMentions('@江耳的Flowship @梅国标（Kevin） <at user_id="cli_bot">江耳的 Flowship</at> 逐条回复', c, "text");
    expect(r.text).toBe('@江耳的Flowship <at user_id="ou_kevin">梅国标（Kevin）</at> 逐条回复');
    expect(r.targets).toEqual(["cli_bot", "ou_kevin"]);
  });

  it("card 样式：手写 user_id 标签规范化成 <at id=...>", () => {
    const r = convertMentions('<at user_id="cli_lily">娄丽丝梦游仙境</at> 处理', cand, "card");
    expect(r.text).toBe("<at id=cli_lily></at> 处理");
    expect(r.targets).toEqual(["cli_lily"]);
  });

  it("认不出的 cli_ 手写标签降级成纯文字 @名字；认不出的 ou_ 标签保留；代码里的标签不动", () => {
    expect(convertMentions('<at user_id="cli_x">不存在</at> 在吗', cand, "text").text).toBe("@不存在 在吗");
    expect(convertMentions('<at user_id="ou_x">不存在</at> 在吗', cand, "text").text).toBe('<at user_id="ou_x">不存在</at> 在吗');
    const s = '`<at user_id="cli_x">不存在</at>`';
    expect(convertMentions(s, cand, "text").text).toBe(s);
  });

  it("代码块/行内代码里的 @名字 不转", () => {
    const r = convertMentions("命令是 `@张三`，真正要 @ 的是@李四", cand, "text");
    expect(r.text).toContain("`@张三`");
    expect(r.text).toContain('<at user_id="ou_li">李四</at>');
  });

  it("名字只对上一半不转：@王建国 不误匹配成 @王建，但真写的 @王建 照转", () => {
    const r = convertMentions("@王建国 负责，@王建 评审", cand, "text");
    expect(r.text).toBe('@王建国 负责，<at user_id="ou_wang">王建</at> 评审');
    expect(r.targets).toEqual(["ou_wang"]);
  });

  it("邮箱一样的不转、查不到名字的不转、重复 @ 只登记一次", () => {
    expect(convertMentions("发到 abc@张三.com", cand, "text").text).toBe("发到 abc@张三.com");
    expect(convertMentions("@不存在的人 在吗", cand, "text").targets).toEqual([]);
    const r = convertMentions("@张三 @张三 都来", cand, "text");
    expect(r.targets).toEqual(["ou_zhang"]);
    expect(r.text).toBe('<at user_id="ou_zhang">张三</at> <at user_id="ou_zhang">张三</at> 都来');
  });
});

describe("extractAtIds：从带标签文本里摘 id", () => {
  it("两种样式都认、去重", () => {
    expect(extractAtIds('<at user_id="ou_a"></at> x <at id=cli_b></at> <at user_id="ou_a">甲</at>')).toEqual(["ou_a", "cli_b"]);
  });
});

describe("MentionBook：名册", () => {
  it("学过的名字能查到，同名多人查不到（防 @ 错）、候选里排除同名和自己", () => {
    const b = new MentionBook();
    b.learn("oc_1", "ou_a", "张三");
    b.learn("oc_1", "ou_b", "李四");
    expect(b.lookup("oc_1", "张三")).toBe("ou_a");
    expect(b.candidates("oc_1", "ou_a")).toEqual([{ name: "李四", id: "ou_b" }]);
    b.learn("oc_1", "ou_c", "张三");
    expect(b.lookup("oc_1", "张三")).toBeUndefined();
    expect(b.candidates("oc_1")).toEqual([{ name: "李四", id: "ou_b" }]);
    expect(b.lookup("oc_2", "李四")).toBeUndefined();
  });

  it("落盘后重启还认得", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-"));
    const file = path.join(dir, "group-mentions.json");
    const a = new MentionBook(file);
    a.learn("oc_1", "cli_lily", "娄丽丝梦游仙境");
    a.registerExpect({ chatId: "oc_1", targetId: "cli_lily", targetName: "娄丽丝梦游仙境", fromId: "ou_kevin", task: "按清单处理" });
    const b = new MentionBook(file);
    expect(b.lookup("oc_1", "娄丽丝梦游仙境")).toBe("cli_lily");
    expect(b.takeExpect("oc_1", "cli_lily")?.fromId).toBe("ou_kevin");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("同一个机器人两种 id 形式（cli_ / ou_）不算同名多人，该转照转", () => {
    const b = new MentionBook();
    b.learn("oc_1", "cli_bot", "江耳的Flowship");
    b.learn("oc_1", "ou_bot", "江耳的Flowship");
    expect(b.lookup("oc_1", "江耳的Flowship")).toBe("cli_bot");
    expect(b.candidates("oc_1")).toEqual([{ name: "江耳的Flowship", id: "cli_bot" }]);
    const b2 = new MentionBook();
    b2.learn("oc_1", "ou_bot", "江耳的Flowship");
    b2.learn("oc_1", "cli_bot", "江耳的Flowship");
    expect(b2.lookup("oc_1", "江耳的Flowship")).toBe("ou_bot");
    expect(b2.candidates("oc_1")).toEqual([{ name: "江耳的Flowship", id: "ou_bot" }]);
  });

  it("同名被判过冲突（同种 id 两个不同值）的，落盘重启后还跳过转换", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-"));
    const file = path.join(dir, "group-mentions.json");
    const a = new MentionBook(file);
    a.learn("oc_1", "ou_a", "张三");
    a.learn("oc_1", "ou_c", "张三");
    const b = new MentionBook(file);
    expect(b.lookup("oc_1", "张三")).toBeUndefined();
    expect(b.candidates("oc_1")).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("MentionBook：等结果登记", () => {
  it("命中即消费（第二次拿不到），别的群/别人不命中", () => {
    const b = new MentionBook();
    b.registerExpect({ chatId: "oc_1", targetId: "cli_lily", targetName: "娄丽丝梦游仙境", task: "办掉它" });
    expect(b.takeExpect("oc_1", "cli_other")).toBeUndefined();
    expect(b.takeExpect("oc_2", "cli_lily")).toBeUndefined();
    expect(b.takeExpect("oc_1", "cli_lily")?.task).toBe("办掉它");
    expect(b.takeExpect("oc_1", "cli_lily")).toBeUndefined();
  });

  it("过期不命中", () => {
    let now = 1000;
    const b = new MentionBook(undefined, () => now);
    b.registerExpect({ chatId: "oc_1", targetId: "cli_lily", targetName: "娄丽丝梦游仙境", task: "过期的" }, 100);
    now = 2000;
    expect(b.takeExpect("oc_1", "cli_lily")).toBeUndefined();
  });

  it("同群同目标重复登记只留最新", () => {
    const b = new MentionBook();
    b.registerExpect({ chatId: "oc_1", targetId: "cli_lily", targetName: "娄丽丝梦游仙境", task: "旧的" });
    b.registerExpect({ chatId: "oc_1", targetId: "cli_lily", targetName: "娄丽丝梦游仙境", task: "新的" });
    expect(b.takeExpect("oc_1", "cli_lily")?.task).toBe("新的");
  });

  it("登记时存的 id 和对方回话的 id 形式不同（cli_ / ou_）也能按名字命中", () => {
    const b = new MentionBook();
    b.learn("oc_1", "cli_bot", "江耳的Flowship");
    b.registerExpect({ chatId: "oc_1", targetId: "cli_bot", targetName: "江耳的Flowship", task: "复测" });
    b.learn("oc_1", "ou_bot", "江耳的Flowship");
    expect(b.takeExpect("oc_1", "ou_bot")?.task).toBe("复测");
    expect(b.takeExpect("oc_1", "ou_bot")).toBeUndefined();
  });
});

describe("MentionBook：状态文件损坏备份后以空名册启动", () => {
  it("坏文件改名 .corrupt-* 留现场，名册按空、登记照常可用", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mention-"));
    const f = path.join(dir, "mentions.json");
    fs.writeFileSync(f, "{broken");
    const b = new MentionBook(f);
    expect(fs.readdirSync(dir).some(x => x.includes(".corrupt-"))).toBe(true);
    b.registerExpect({ chatId: "oc_1", targetId: "cli_x", targetName: "X", task: "事" });
    expect(b.takeExpect("oc_1", "cli_x")?.task).toBe("事");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
