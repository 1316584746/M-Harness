import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SkillStore } from "../desktop/main/skills-store";
import type { Skill } from "../src/prompt/skills";

// SkillStore 从 backend.ts 拆出（M6 渐进拆分第二块）：editable 口径、新建校验与原子写、删除守卫不变，
// 用真实临时目录 + 假的扫描结果锁定（扫描本身由 Runtime 的既有测试覆盖，这里只锁桌面侧口径）
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mh-skills-"));
const skillsDir = path.join(root, "skills");
const appSkillDir = path.join(skillsDir, "app-skill");
const projSkillDir = path.join(root, "proj", "skill");
fs.mkdirSync(appSkillDir, { recursive: true });
fs.mkdirSync(projSkillDir, { recursive: true });
fs.writeFileSync(path.join(appSkillDir, "SKILL.md"), "---\nname: app-skill\n---\napp 正文\n");
fs.writeFileSync(path.join(projSkillDir, "SKILL.md"), "---\nname: proj-skill\n---\nproj 正文\n");
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const scanned: Array<Skill & { enabled: boolean }> = [
  { name: "app-skill", description: "应用内建的", dir: appSkillDir, file: path.join(appSkillDir, "SKILL.md"), source: "app", enabled: true },
  { name: "proj-skill", description: "项目里的", dir: projSkillDir, file: path.join(projSkillDir, "SKILL.md"), source: "project", enabled: false },
];
const store = new SkillStore({ skillsDir: () => skillsDir, workspaceDir: () => root, allSkills: () => scanned });

describe("SkillStore（拆自 backend 的技能列表/读取/新建/删除）", () => {
  it("列表透传扫描结果，只有建在技能目录里的 app 技能标 editable", () => {
    const list = store.list();
    expect(list).toHaveLength(2);
    expect(list.find(s => s.name === "app-skill")).toMatchObject({ source: "app", enabled: true, editable: true });
    expect(list.find(s => s.name === "proj-skill")).toMatchObject({ source: "project", enabled: false, editable: false });
  });

  it("读取按名命中 SKILL.md 原文；找不到返回明确错误不抛", () => {
    expect(store.read("proj-skill").content).toContain("proj 正文");
    expect(store.read("没有这个")).toEqual({ ok: false, error: "找不到该技能" });
  });

  it("新建校验技能名与非空正文；合法则原子写出带转义 description 的 SKILL.md", () => {
    expect(store.save({ name: "坏 名!", description: "", content: "x" }).ok).toBe(false);
    expect(store.save({ name: "ok-name", description: "", content: "  " })).toEqual({ ok: false, error: "技能内容不能为空" });
    expect(store.save({ name: "中文名不合规", description: "", content: "x" }).ok).toBe(false);
    expect(store.save({ name: "new-skill1", description: '带"引号"', content: "正文内容" })).toEqual({ ok: true });
    const text = fs.readFileSync(path.join(skillsDir, "new-skill1", "SKILL.md"), "utf8");
    expect(text).toContain("name: new-skill1");
    expect(text).toContain('description: "带\\"引号\\""');
    expect(text).toContain("正文内容");
  });

  it("删除只认 editable：项目技能与不存在的都拒绝，app 技能真删目录", () => {
    expect(store.remove("proj-skill")).toEqual({ ok: false, error: "只能删除在这里新建的技能" });
    expect(fs.existsSync(projSkillDir)).toBe(true);
    expect(store.remove("没有这个").ok).toBe(false);
    expect(store.remove("app-skill")).toEqual({ ok: true });
    expect(fs.existsSync(appSkillDir)).toBe(false);
  });
});
