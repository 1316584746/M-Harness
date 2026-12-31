import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomic } from "./atomic";
import { SKILL_NAME, type Skill } from "../../src/prompt/skills";
import type { SkillDTO } from "../shared/api";

/**
 * 技能的列表 / 读取 / 新建 / 删除——从 backend.ts 渐进拆出的第二块（M6）。
 * 只依赖三样外部事实：技能目录（home/skills）、当前工作区、Runtime 的技能扫描结果；
 * 三样都用惰性 getter / 回调传入（配置重载后工作区会变、Runtime 会换），
 * 本类不碰 Backend 的其它状态。行为口径与拆出前完全一致（editable 只认建在技能目录里的 app 技能、
 * 新建走原子写 SKILL.md、删除只认 editable）。
 */
export interface SkillStoreDeps {
  /** 技能目录（如 <home>/skills） */
  skillsDir: () => string;
  /** 当前工作区根目录（扫描项目技能用） */
  workspaceDir: () => string;
  /** Runtime 扫描到的全部技能（带 enabled 标记） */
  allSkills: (root: string) => Array<Skill & { enabled: boolean }>;
}

export class SkillStore {
  constructor(private deps: SkillStoreDeps) {}

  /** 列出全部技能：建在技能目录里（source=app 且目录在 skillsDir 下）的才标 editable（可改可删） */
  list(): SkillDTO[] {
    const home = path.resolve(this.deps.skillsDir()).toLowerCase();
    return this.deps.allSkills(this.deps.workspaceDir()).map(s => ({
      name: s.name,
      description: s.description,
      source: s.source,
      dir: s.dir,
      enabled: s.enabled,
      editable: s.source === "app" && path.resolve(s.dir).toLowerCase().startsWith(home),
    }));
  }

  /** 按名读一份技能的 SKILL.md 原文；找不到返回明确错误（不抛） */
  read(name: string): { ok: boolean; content?: string; error?: string } {
    const s = this.deps.allSkills(this.deps.workspaceDir()).find(x => x.name === name);
    if (!s) return { ok: false, error: "找不到该技能" };
    return { ok: true, content: fs.readFileSync(s.file, "utf8") };
  }

  /** 在技能目录下新建一份技能：校验技能名与非空正文，原子写 SKILL.md（frontmatter 的 description 做 JSON 转义） */
  save(req: { name: string; description: string; content: string }): { ok: boolean; error?: string } {
    const name = String(req.name ?? "").trim();
    if (!SKILL_NAME.test(name)) return { ok: false, error: "技能名只能包含字母、数字、短横线和下划线，且不超过 64 个字符" };
    const desc = String(req.description ?? "").replace(/\r?\n/g, " ").trim();
    const body = String(req.content ?? "").trim();
    if (!body) return { ok: false, error: "技能内容不能为空" };
    const dir = path.join(this.deps.skillsDir(), name);
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n${body}\n`);
    return { ok: true };
  }

  /** 删除一份技能：只允许删 editable 的（自己在设置里新建的）；项目/用户目录来的技能删不了，返回明确错误 */
  remove(name: string): { ok: boolean; error?: string } {
    const s = this.list().find(x => x.name === name);
    if (!s?.editable) return { ok: false, error: "只能删除在这里新建的技能" };
    fs.rmSync(s.dir, { recursive: true, force: true });
    return { ok: true };
  }
}
