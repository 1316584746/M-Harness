import { describe, expect, it } from "vitest";
import { scopePluginTools } from "../src/prompt/plugin-scope";

const t = (name: string) => ({ name }) as any;
const tools = [
  t("git_repos"),
  t("plugin__io_dbx_ssh__ssh_exec"),
  t("plugin__io_dbx_ssh__sftp_read_file"),
  t("plugin__io_github_nixing178_gitlab__gitlab_list_pipelines"),
  t("plugin__io_dbx_xxljob-console__list_jobs"),
  t("plugin__grafana__query"),
  t("plugin__service-health__check"),
  t("plugin__acme_weather__get"),
  t("plugin__acme_weather__get_forecast"),
];
const names = (r: ReturnType<typeof scopePluginTools>) => r.keep.map(x => x.name);

describe("插件工具按需挂载", () => {
  it("话里提到服务器 / 日志：只挂 SSH 和服务健康，GitLab 等不挂", () => {
    const r = scopePluginTools(tools, ["benefits-center 测试环境好像挂了，你看看测试的日志"]);
    expect(r.kept).toEqual(["io_dbx_ssh", "service-health"]);
    expect(names(r)).toContain("plugin__io_dbx_ssh__ssh_exec");
    expect(names(r)).not.toContain("plugin__io_github_nixing178_gitlab__gitlab_list_pipelines");
    expect(r.dropped).toContain("io_github_nixing178_gitlab");
  });

  it("提到流水线：只挂 GitLab", () => {
    const r = scopePluginTools(tools, ["看下最新一次流水线为什么失败"]);
    expect(r.kept).toEqual(["io_github_nixing178_gitlab"]);
  });

  it("什么插件都没提：一个插件工具都不挂，非插件工具原样保留", () => {
    const r = scopePluginTools(tools, ["把这段话翻译成英文"]);
    expect(r.kept).toEqual([]);
    expect(names(r)).toEqual(["git_repos"]);
  });

  it("「继续」这类接话：靠前面几条用户消息沿用", () => {
    expect(scopePluginTools(tools, ["继续", "看下服务器上的日志"]).kept).toContain("io_dbx_ssh");
    expect(scopePluginTools(tools, ["继续"]).kept).toEqual([]);
  });

  it("没登记过的插件：用它名字里的词当触发词", () => {
    expect(scopePluginTools(tools, ["查一下 weather 接口"]).kept).toEqual(["acme_weather"]);
    expect(scopePluginTools(tools, ["今天心情不错"]).kept).toEqual([]);
  });

  it("触发词也能从插件自己的工具名派生（通用来源，不只靠登记表）", () => {
    expect(scopePluginTools(tools, ["看下 forecast 怎么调"]).kept).toEqual(["acme_weather"]);
  });

  it("不同插件的触发词互不串：SSH / xxl-job 不会因为数据库的词被挂上", () => {
    const r = scopePluginTools(tools, ["查一下数据库表结构"]);
    expect(r.kept).toEqual([]);
  });

  it("定时任务 / 监控各挂各的", () => {
    expect(scopePluginTools(tools, ["xxl-job 的定时任务没执行"]).kept).toEqual(["io_dbx_xxljob-console"]);
    expect(scopePluginTools(tools, ["看下 grafana 监控大盘"]).kept).toEqual(["grafana"]);
  });

  it("长文本（群聊 / 任务提示）同时命中一堆插件时，只挂最相关的几个", () => {
    const long = "先看下服务器上的日志和监控大盘，再去 gitlab 看流水线和分支，还有这个仓库的模块依赖与上下文，以及这次的定时任务和数据库表结构";
    const r = scopePluginTools(tools, [long]);
    expect(r.kept.length).toBeLessThanOrEqual(2);
    expect(r.dropped.length).toBeGreaterThan(0);
  });

  it("点名插件：ranked 排最前且记为已点名（工具封顶时先保它）", () => {
    const r = scopePluginTools(tools, ["先看服务器日志，再用 io_dbx_xxljob-console 插件在开发环境创建定时任务"]);
    expect(r.named).toContain("io_dbx_xxljob-console");
    expect(r.ranked[0]).toBe("io_dbx_xxljob-console");
    expect(r.kept).toContain("io_dbx_xxljob-console");
  });
});
