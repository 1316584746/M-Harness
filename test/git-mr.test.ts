import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitTools, mergeBranchInfo, olderMergeBranch } from "../src/tools/git";
import { createMergeRequest, manualMrUrl, mrTargetFor, parseRemote } from "../src/tools/git-hosts";

type Call = { method: string; url: string; headers: Record<string, string>; body?: any };

/** 假的托管平台：按顺序回放响应，记录收到的请求 */
function fakeFetch(responses: Array<{ status?: number; json?: unknown; text?: string }>) {
  const calls: Call[] = [];
  const f = async (url: string, init: any = {}) => {
    calls.push({ method: init.method ?? "GET", url, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses.shift() ?? { status: 500, text: "no more" };
    const status = r.status ?? 200;
    return { ok: status < 400, status, json: async () => r.json ?? {}, text: async () => r.text ?? JSON.stringify(r.json ?? {}) };
  };
  return { f, calls };
}

const env = { GITLAB_TOKEN: "glpat-x", GITHUB_TOKEN: "ghp-x", GITEE_TOKEN: "gt-x" } as NodeJS.ProcessEnv;
const hosts = { gitlab: { baseURL: "https://gitlab.corp.net" } };

describe("远端地址解析", () => {
  it("scp / https / ssh:// 都能拆出主机和项目路径", () => {
    expect(parseRemote("git@gitlab.corp.net:group/sub/proj.git")).toEqual({ host: "gitlab.corp.net", project: "group/sub/proj", proto: "https:" });
    expect(parseRemote("https://gitlab.corp.net/group/proj.git")).toEqual({ host: "gitlab.corp.net", project: "group/proj", proto: "https:" });
    expect(parseRemote("ssh://git@gitlab.corp.net:2222/group/proj.git")).toEqual({ host: "gitlab.corp.net", project: "group/proj", proto: "https:" });
    expect(parseRemote("")).toBeUndefined();
  });
  it("按设置里的实例地址认平台；没配令牌 / 平台不支持时给原因和手动链接", () => {
    const t = mrTargetFor("git@gitlab.corp.net:g/p.git", hosts, env);
    expect(t).toMatchObject({ ok: true, platform: "gitlab", api: "https://gitlab.corp.net/api/v4", project: "g/p" });
    const none = mrTargetFor("git@gitlab.corp.net:g/p.git", hosts, {});
    expect(none.ok).toBe(false);
    expect((none as any).error).toContain("令牌");
    const off = mrTargetFor("git@gitlab.corp.net:g/p.git", { gitlab: { baseURL: "https://gitlab.corp.net", enabled: false } }, env);
    expect((off as any).error).toContain("停用");
    expect(mrTargetFor("git@codeup.aliyun.com:g/p.git", {}, { CODEUP_TOKEN: "x" } as any)).toMatchObject({ ok: false });
  });
  it("没在设置里配实例地址时，按主机名里的 gitlab 猜", () => {
    expect(mrTargetFor("git@gitlab.other.io:g/p.git", {}, env)).toMatchObject({ ok: true, platform: "gitlab", web: "https://gitlab.other.io" });
  });
  it("手动新建链接", () => {
    expect(manualMrUrl("gitlab", "https://g.x", "a/b", "feat/x", "test")).toBe("https://g.x/a/b/-/merge_requests/new?merge_request[source_branch]=feat%2Fx&merge_request[target_branch]=test");
    expect(manualMrUrl("github", "https://github.com", "a/b", "f", "main")).toBe("https://github.com/a/b/compare/main...f?expand=1");
  });
});

describe("创建合并请求", () => {
  it("GitLab：先查有没有打开的，没有就新建，返回 web_url", async () => {
    const { f, calls } = fakeFetch([{ json: [] }, { status: 201, json: { web_url: "https://gitlab.corp.net/g/p/-/merge_requests/7" } }]);
    const r = await createMergeRequest("git@gitlab.corp.net:g/p.git", { source: "feat/x", target: "test", title: "T", description: "D" }, hosts, env, f as any);
    expect(r).toMatchObject({ ok: true, url: "https://gitlab.corp.net/g/p/-/merge_requests/7", existing: false, platform: "gitlab" });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe("https://gitlab.corp.net/api/v4/projects/g%2Fp/merge_requests?state=opened&source_branch=feat%2Fx&target_branch=test");
    expect(calls[0].headers["private-token"]).toBe("glpat-x");
    expect(calls[1]).toMatchObject({ method: "POST", body: { source_branch: "feat/x", target_branch: "test", title: "T", description: "D" } });
  });
  it("GitLab：已有打开的 MR 就返回它，不重复建", async () => {
    const { f, calls } = fakeFetch([{ json: [{ web_url: "https://gitlab.corp.net/g/p/-/merge_requests/3" }] }]);
    const r = await createMergeRequest("git@gitlab.corp.net:g/p.git", { source: "a", target: "b", title: "T" }, hosts, env, f as any);
    expect(r).toMatchObject({ ok: true, existing: true, url: "https://gitlab.corp.net/g/p/-/merge_requests/3" });
    expect(calls).toHaveLength(1);
  });
  it("GitLab：没有差异 / 无权限时返回原因和手动链接，不抛错", async () => {
    const a = fakeFetch([{ json: [] }, { status: 409, json: { message: ["Another open merge request already exists"] } }]);
    const r1 = await createMergeRequest("git@gitlab.corp.net:g/p.git", { source: "a", target: "b", title: "T" }, hosts, env, a.f as any);
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain("409");
    expect(r1.manualUrl).toContain("/g/p/-/merge_requests/new");
    const b = fakeFetch([{ json: [] }, { status: 401, json: {} }]);
    expect((await createMergeRequest("git@gitlab.corp.net:g/p.git", { source: "a", target: "b", title: "T" }, hosts, env, b.f as any)).error).toContain("令牌");
  });
  it("GitHub：head 带 owner，返回 html_url", async () => {
    const { f, calls } = fakeFetch([{ json: [] }, { status: 201, json: { html_url: "https://github.com/o/r/pull/9" } }]);
    const r = await createMergeRequest("https://github.com/o/r.git", { source: "feat", target: "main", title: "T" }, {}, env, f as any);
    expect(r).toMatchObject({ ok: true, url: "https://github.com/o/r/pull/9", existing: false });
    expect(calls[0].url).toContain("https://api.github.com/repos/o/r/pulls?state=open&head=o%3Afeat&base=main");
    expect(calls[0].headers.authorization).toBe("Bearer ghp-x");
    expect(calls[1].body).toMatchObject({ head: "feat", base: "main", title: "T" });
  });
  it("网络异常也只返回 error", async () => {
    const f = async () => {
      throw new Error("ECONNRESET");
    };
    const r = await createMergeRequest("git@gitlab.corp.net:g/p.git", { source: "a", target: "b", title: "T" }, hosts, env, f as any);
    expect(r).toMatchObject({ ok: false, error: "ECONNRESET" });
  });
});

describe("git_mr 工具", () => {
  it("只读仓库拒绝、同分支拒绝、没有远端时说清楚", async () => {
    const repo = process.cwd();
    const mr = async () => ({ ok: true, url: "u" });
    const t = gitTools({ ro: { path: repo, readOnly: true }, rw: { path: path.join(repo, "src") } }, undefined, mr).find(x => x.name === "git_mr")!;
    expect(t.risk).toBe("write");
    const ctx = { signal: new AbortController().signal, root: repo };
    await expect(t.run({ source: "a", target: "b", title: "T", repo: "ro" }, ctx)).rejects.toThrow("只读");
    await expect(t.run({ source: "a", target: "a", title: "T", repo: "rw" }, ctx)).rejects.toThrow("相同");
    await expect(t.run({ source: "a b", target: "x", title: "T", repo: "rw" }, ctx)).rejects.toThrow("不合法");
  });
  it("有 origin 时把远端地址和分支交给创建函数，结果原样返回 JSON", async () => {
    const repo = process.cwd();
    let seen: any;
    const mr = async (url: string, req: any) => {
      seen = { url, req };
      return { ok: true, url: "https://x/mr/1", existing: false };
    };
    const t = gitTools({ rw: { path: repo } }, undefined, mr).find(x => x.name === "git_mr")!;
    const out = JSON.parse(await t.run({ source: "feat/a", target: "master", title: "[联调] T", description: "D", repo: "rw" }, { signal: new AbortController().signal, root: repo }));
    if (out.error === "这个仓库没有 origin 远端") return; // 测试环境没配远端时到此为止
    expect(out).toEqual({ ok: true, url: "https://x/mr/1", existing: false });
    expect(seen.req).toEqual({ source: "feat/a", target: "master", title: "[联调] T", description: "D" });
  });
  it("规范强制：标题是合并提交原文直接拒绝（实测建出来的 MR 标题就是 merge … into …（提测））", async () => {
    const repo = process.cwd();
    const t = gitTools({ rw: { path: repo } }, undefined, async () => ({ ok: true, url: "u" })).find(x => x.name === "git_mr")!;
    const ctx = { signal: new AbortController().signal, root: repo };
    await expect(t.run({ source: "feature/x__merge-test-1.30.1", target: "test/1.30.1", title: "merge feature/x into test/1.30.1（提测）", repo: "rw" }, ctx)).rejects.toThrow(/不规范/);
    await expect(t.run({ source: "feature/x__merge-test-1.30.1", target: "test/1.30.1", title: "Merge branch 'feature/x' into test/1.30.1", repo: "rw" }, ctx)).rejects.toThrow(/不规范/);
  });
  it("规范强制：目标是登记的测试分支时，feature 直连（非合流分支）直接拒绝", async () => {
    const repo = process.cwd();
    const t = gitTools({ rw: { path: repo, branches: { test: "test/1.30.1" } } }, undefined, async () => ({ ok: true, url: "u" })).find(x => x.name === "git_mr")!;
    const ctx = { signal: new AbortController().signal, root: repo };
    await expect(t.run({ source: "feature/x", target: "test/1.30.1", title: "【需求】x v1：说明", repo: "rw" }, ctx)).rejects.toThrow(/合流分支/);
  });
  it("规范强制：提测 MR 描述缺「合并方式」时自动补上，规范标题原样放行", async () => {
    const repo = process.cwd();
    let seen: any;
    const t = gitTools({ rw: { path: repo, branches: { test: "test/1.30.1" } } }, undefined, async (_u: string, req: any) => {
      seen = req;
      return { ok: true, url: "https://x/mr/9", existing: false };
    }).find(x => x.name === "git_mr")!;
    const out = JSON.parse(await t.run({ source: "feature/x__merge-test-1.30.1", target: "test/1.30.1", title: "【需求】x v1：补标逻辑", description: "本次改动说明", repo: "rw" }, { signal: new AbortController().signal, root: repo }));
    if (out.error === "这个仓库没有 origin 远端") return; // 测试环境没配远端时到此为止
    expect(out).toMatchObject({ ok: true });
    expect(seen.title).toBe("【需求】x v1：补标逻辑");
    expect(seen.description).toContain("本次改动说明");
    expect(seen.description).toContain("## 合并方式");
    expect(seen.description).toContain("不要快进");
  });
  it("合流分支解析与更早同族判定：无后缀最优先、编号小的更早", () => {
    expect(mergeBranchInfo("feature/x__merge-test-1.30.1")).toEqual({ base: "feature/x__merge-test-1.30.1", num: 1 });
    expect(mergeBranchInfo("feature/x__merge-test-1.30.1-6")).toEqual({ base: "feature/x__merge-test-1.30.1", num: 6 });
    expect(mergeBranchInfo("feature/plain")).toBeUndefined();
    const fam = ["feature/x__merge-test-1.30.1-3", "feature/x__merge-test-1.30.1-5", "feature/x__merge-test-1.30.1-6"];
    expect(olderMergeBranch("feature/x__merge-test-1.30.1-6", fam)).toBe("feature/x__merge-test-1.30.1-3");
    expect(olderMergeBranch("feature/x__merge-test-1.30.1-3", fam)).toBeUndefined();
    expect(olderMergeBranch("feature/x__merge-test-1.30.1", fam)).toBeUndefined();
    expect(olderMergeBranch("feature/x", fam)).toBeUndefined();
  });
  it("没配创建函数：返回手动链接", async () => {
    const repo = process.cwd();
    const t = gitTools({ rw: { path: repo, url: "git@gitlab.corp.net:g/p.git" } }).find(x => x.name === "git_mr")!;
    const out = JSON.parse(await t.run({ source: "feat", target: "test", title: "T", repo: "rw" }, { signal: new AbortController().signal, root: repo }));
    expect(out.ok).toBe(false);
  });
});
