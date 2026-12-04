import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { testConnection } from "../desktop/main/conn-test";
import { getLogs, listLogstores, listProjects, signSls } from "../desktop/main/sls";
import { SlsService, type SlsConnSource } from "../desktop/main/sls-service";
import { DEFAULTS, connSummary, validateConnection, type Connection, type ConnectionInput } from "../desktop/shared/connections";
import { normalizeSlsEndpoint, parseSlsConsoleUrl, validateSlsFields } from "../desktop/shared/sls";

const fields = { endpoint: "cn-hangzhou", project: "my-proj", logstore: "app", accessKeyId: "LTAIxxx" };
const conn = (o: Partial<Connection> = {}): Connection => ({ id: "c1", kind: "sls", name: "线上日志", env: "生产", machine: "", enabled: true, fields, secretSet: { accessKeySecret: true }, createdAt: 0, updatedAt: 0, ...o });
const source = (cs: Connection[]): SlsConnSource => ({ list: () => cs, get: id => cs.find(c => c.id === id), secretsOf: () => ({ accessKeySecret: "sekret" }) });

/** 假的 SLS：记下请求，按路径回数据 */
function fakeSls(handler: (url: URL, headers: Headers) => { status?: number; body: unknown; headers?: Record<string, string> }) {
  const calls: Array<{ url: URL; headers: Headers }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({ url, headers });
    const r = handler(url, headers);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("SLS 签名", () => {
  it("和手工拼出来的待签名串一致", () => {
    const headers = { Date: "Thu, 03 Dec 2026 10:00:00 GMT", "Content-Type": "application/json", "x-log-apiversion": "0.6.0", "x-log-bodyrawsize": "0", "x-log-signaturemethod": "hmac-sha1" };
    const sig = signSls("GET", "/logstores/app", { type: "log", query: "a b | select 1", from: "1", to: "2" }, headers, "sekret");
    const toSign = "GET\n\napplication/json\nThu, 03 Dec 2026 10:00:00 GMT\nx-log-apiversion:0.6.0\nx-log-bodyrawsize:0\nx-log-signaturemethod:hmac-sha1\n/logstores/app?from=1&query=a b | select 1&to=2&type=log";
    expect(sig).toBe(crypto.createHmac("sha1", "sekret").update(toSign).digest("base64"));
  });
});

describe("SLS 客户端", () => {
  it("列日志库：域名用 项目.地域.log.aliyuncs.com，带 LOG 签名头", async () => {
    const f = fakeSls(() => ({ body: { logstores: ["b", "a"], total: 2 } }));
    const r = await listLogstores({ endpoint: "cn-hangzhou", project: "my-proj", accessKeyId: "AK", accessKeySecret: "S" }, { fetchImpl: f.fetchImpl });
    expect(r).toEqual({ ok: true, logstores: ["a", "b"] });
    expect(f.calls[0].url.host).toBe("my-proj.cn-hangzhou.log.aliyuncs.com");
    expect(f.calls[0].headers.get("authorization")).toMatch(/^LOG AK:.+=$/);
    expect(f.calls[0].headers.get("x-log-apiversion")).toBe("0.6.0");
  });

  it("查日志：参数、时间换成秒、响应头里的进度", async () => {
    const f = fakeSls(() => ({ body: [{ __time__: "1796346892", level: "ERROR", message: "boom" }], headers: { "x-log-progress": "Incomplete", "x-log-processed-rows": "42" } }));
    const r = await getLogs({ endpoint: "https://cn-hangzhou.log.aliyuncs.com/", project: "p-1", accessKeyId: "AK", accessKeySecret: "S" }, { logstore: "app", query: "ERROR", from: 1_000_500, to: 2_000_000, line: 500, offset: 20 }, { fetchImpl: f.fetchImpl });
    expect(r.ok).toBe(true);
    expect(r.logs[0].message).toBe("boom");
    expect(r.progress).toBe("Incomplete");
    expect(r.processedRows).toBe(42);
    const q = f.calls[0].url.searchParams;
    expect(f.calls[0].url.pathname).toBe("/logstores/app");
    expect(q.get("from")).toBe("1000");
    expect(q.get("to")).toBe("2000");
    expect(q.get("line")).toBe("100"); // 上限 100
    expect(q.get("offset")).toBe("20");
    expect(q.get("reverse")).toBe("true");
    expect(q.get("query")).toBe("ERROR");
  });

  it("错误码翻译成人话；分析语句标记 analytic", async () => {
    const f = fakeSls(() => ({ status: 401, body: { errorCode: "Unauthorized", errorMessage: "The AccessKeyId is unauthorized." } }));
    const t = { endpoint: "cn-hangzhou", project: "p-1", accessKeyId: "AK", accessKeySecret: "S" };
    const r = await getLogs(t, { logstore: "app", query: "* | select count(*)", from: 0, to: 1000 }, { fetchImpl: f.fetchImpl });
    expect(r.ok).toBe(false);
    expect(r.analytic).toBe(true);
    expect(r.error).toContain("AccessKey");
    const f2 = fakeSls(() => ({ status: 404, body: { errorCode: "ProjectNotExist", errorMessage: "The Project does not exist : p-1" } }));
    expect((await listLogstores(t, { fetchImpl: f2.fetchImpl })).error).toContain("项目不存在");
  });
});

describe("SLS 连接", () => {
  const input = (o: Partial<ConnectionInput["fields"]> = {}, secrets: Record<string, string> = { accessKeySecret: "s" }): ConnectionInput => ({ kind: "sls", name: "n", env: "生产", machine: "", fields: { ...DEFAULTS.sls, ...fields, ...o }, secrets });

  it("校验：必填、控制台网址给提示", () => {
    expect(validateConnection(input())).toBe("");
    expect(validateConnection(input({ accessKeyId: "" }))).toContain("AccessKey ID");
    expect(validateConnection(input({}, {}))).toContain("AccessKey Secret");
    const e = validateConnection(input({ endpoint: "https://sls.console.aliyun.com/lognext/project/wk-svc/logsearch/gw?slsRegion=us-west-1" }));
    expect(e).toContain("控制台网址");
    expect(e).toContain("us-west-1.log.aliyuncs.com");
    expect(validateConnection(input({ project: "Bad_Name" }))).toContain("项目名");
  });

  it("访问域名宽松输入；摘要不含密钥", () => {
    expect(normalizeSlsEndpoint("cn-hangzhou")).toBe("cn-hangzhou.log.aliyuncs.com");
    expect(normalizeSlsEndpoint("https://CN-Hangzhou.log.aliyuncs.com/")).toBe("cn-hangzhou.log.aliyuncs.com");
    expect(normalizeSlsEndpoint("cn-hangzhou-intranet.log.aliyuncs.com")).toBe("cn-hangzhou-intranet.log.aliyuncs.com");
    expect(parseSlsConsoleUrl("https://sls.console.aliyun.com/lognext/project/wk-svc/logsearch/gw?slsRegion=us-west-1")).toEqual({ region: "us-west-1", project: "wk-svc", logstore: "gw" });
    expect(validateSlsFields({ ...fields })).toBe("");
    expect(connSummary({ kind: "sls", fields })).toBe("my-proj · cn-hangzhou.log.aliyuncs.com · app");
  });

  it("测试连接：能列出日志库就成功；默认日志库不存在会指出", async () => {
    const f = fakeSls(() => ({ body: { logstores: ["app", "gw"] } }));
    const ok = await testConnection(input(), {}, { fetchImpl: f.fetchImpl });
    expect(ok.ok).toBe(true);
    expect(ok.message).toContain("2 个日志库");
    const miss = await testConnection(input({ logstore: "nope" }), {}, { fetchImpl: f.fetchImpl });
    expect(miss.ok).toBe(false);
    expect(miss.message).toContain("nope");
  });
});

describe("SLS 不填项目：列出地域下全部项目", () => {
  const noProj = conn({ fields: { ...fields, project: "", logstore: "app" } });

  it("列项目走账号级接口（域名不带项目前缀），自动翻页", async () => {
    const f = fakeSls(url => ({ body: url.searchParams.get("offset") === "0" ? { total: 3, projects: [{ projectName: "b" }, { projectName: "a" }] } : { total: 3, projects: [{ projectName: "c" }] } }));
    const r = await listProjects({ endpoint: "us-west-1", accessKeyId: "AK", accessKeySecret: "S" }, { fetchImpl: f.fetchImpl });
    expect(r).toEqual({ ok: true, projects: ["a", "b", "c"] });
    expect(f.calls[0].url.host).toBe("us-west-1.log.aliyuncs.com");
    expect(f.calls[0].url.pathname).toBe("/");
    expect(f.calls).toHaveLength(2);
  });

  it("没有 ListProject 权限时提示改填项目", async () => {
    const f = fakeSls(() => ({ status: 403, body: { errorCode: "Unauthorized", errorMessage: "denied" } }));
    const r = await listProjects({ endpoint: "us-west-1", accessKeyId: "AK", accessKeySecret: "S" }, { fetchImpl: f.fetchImpl });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("ListProject");
  });

  it("连接校验和测试：项目可以不填", async () => {
    const inp: ConnectionInput = { kind: "sls", name: "n", env: "生产", machine: "", fields: { ...DEFAULTS.sls, endpoint: "us-west-1", accessKeyId: "AK" }, secrets: { accessKeySecret: "s" } };
    expect(validateConnection(inp)).toBe("");
    expect(connSummary({ kind: "sls", fields: inp.fields })).toContain("全部项目");
    const f = fakeSls(() => ({ body: { total: 2, projects: [{ projectName: "p1" }, { projectName: "p2" }] } }));
    const t = await testConnection(inp, {}, { fetchImpl: f.fetchImpl });
    expect(t.ok).toBe(true);
    expect(t.message).toContain("2 个项目");
  });

  it("AI 工具：多出 sls_projects；没指定项目时提示可选项目；指定后用该项目的域名查", async () => {
    const f = fakeSls(url => (url.host.startsWith("cn-hangzhou") ? { body: { total: 1, projects: [{ projectName: "wk-svc" }] } } : { body: [{ __time__: "1796346892", message: "hi" }] }));
    const svc = new SlsService(() => source([noProj]), { fetchImpl: f.fetchImpl });
    const tools = svc.tools();
    expect(tools.map(t => t.name)).toEqual(["sls_projects", "sls_logstores", "sls_query"]);
    const q = tools[2];
    expect(await q.run(q.schema.parse({ query: "*" }), {} as never)).toContain("wk-svc");
    const out = await q.run(q.schema.parse({ project: "wk-svc", logstore: "app", query: "*" }), {} as never);
    expect(out).toContain("hi");
    expect(out).toContain("wk-svc / app");
    expect(f.calls.at(-1)!.url.host).toBe("wk-svc.cn-hangzhou.log.aliyuncs.com");
  });

  it("项目名会拼进域名：不合法的值（比如带点、斜杠）直接拒绝，不发请求", async () => {
    const f = fakeSls(() => ({ body: { logstores: [] } }));
    const svc = new SlsService(() => source([noProj]), { fetchImpl: f.fetchImpl });
    for (const bad of ["evil.com/#", "a.b", "x y", "../x"]) {
      const r = await svc.logstores("c1", bad);
      expect(r.ok).toBe(false);
      expect(r.error).toContain("项目名不合法");
    }
    expect(f.calls).toHaveLength(0);
  });

  it("连接里固定了项目时，传别的项目也无效（不越界）", async () => {
    const f = fakeSls(() => ({ body: { logstores: ["x"] } }));
    const svc = new SlsService(() => source([conn()]), { fetchImpl: f.fetchImpl });
    await svc.logstores("c1", "other-proj");
    expect(f.calls[0].url.host).toBe("my-proj.cn-hangzhou.log.aliyuncs.com");
    expect(new SlsService(() => source([conn()])).tools().map(t => t.name)).toEqual(["sls_logstores", "sls_query"]);
  });
});

describe("SLS 给 AI 的工具", () => {
  it("没有启用的 SLS 连接时不提供工具", () => {
    expect(new SlsService(() => source([conn({ enabled: false })])).tools()).toEqual([]);
  });

  it("sls_query：默认连接和日志库、最近 N 分钟、输出带时间并隐藏内部字段", async () => {
    const f = fakeSls(() => ({ body: [{ __time__: "1796346892", __source__: "1.2.3.4", "__tag__:__path__": "/x", level: "ERROR", message: "订单创建失败" }] }));
    const svc = new SlsService(() => source([conn()]), { fetchImpl: f.fetchImpl });
    const tools = svc.tools();
    expect(tools.map(t => t.name)).toEqual(["sls_logstores", "sls_query"]);
    expect(tools.every(t => t.risk === "read")).toBe(true);
    const q = tools[1];
    const out = await q.run(q.schema.parse({ query: "ERROR", minutes: 30 }), {} as never);
    expect(out).toContain("订单创建失败");
    expect(out).toContain("level=ERROR");
    expect(out).not.toContain("1.2.3.4");
    expect(out).not.toContain("__tag__");
    const u = f.calls[0].url;
    expect(u.pathname).toBe("/logstores/app");
    expect(Number(u.searchParams.get("to")) - Number(u.searchParams.get("from"))).toBeGreaterThanOrEqual(1800);
    expect(f.calls[0].headers.get("authorization")).toContain("LOG LTAIxxx:");
    // 密钥不会出现在任何输出里
    expect(out).not.toContain("sekret");
  });

  it("没指定时间：默认最近 8 小时；没结果逐级放大到 24 小时、3 天；有结果就停", async () => {
    const spans: number[] = [];
    const f = fakeSls(url => {
      const span = Number(url.searchParams.get("to")) - Number(url.searchParams.get("from"));
      spans.push(Math.round(span / 3600));
      return { body: span >= 72 * 3600 - 5 ? [{ __time__: "1796346892", message: "found" }] : [] };
    });
    const q = new SlsService(() => source([conn()]), { fetchImpl: f.fetchImpl }).tools()[1];
    const out = await q.run(q.schema.parse({ query: "ERROR" }), {} as never);
    expect(spans).toEqual([8, 24, 72]);
    expect(out).toContain("found");
    expect(out).toContain("最近 8 小时、24 小时内没有结果，已自动扩大到 3 天");
  });

  it("没查到到上限会说明都查过；用户指定了时间不放大；错误不重试", async () => {
    let n = 0;
    const empty = fakeSls(() => (n++, { body: [] }));
    const q = new SlsService(() => source([conn()]), { fetchImpl: empty.fetchImpl }).tools()[1];
    const out = await q.run(q.schema.parse({ query: "x" }), {} as never);
    expect(n).toBe(4);
    expect(out).toContain("都没有结果");
    expect(out).toContain("7 天");
    n = 0;
    await q.run(q.schema.parse({ query: "x", minutes: 30 }), {} as never);
    expect(n).toBe(1);
    const bad = fakeSls(() => (n++, { status: 400, body: { errorCode: "ParameterInvalid", errorMessage: "bad" } }));
    n = 0;
    const q2 = new SlsService(() => source([conn()]), { fetchImpl: bad.fetchImpl }).tools()[1];
    expect(await q2.run(q2.schema.parse({ query: "((" }), {} as never)).toContain("查询失败");
    expect(n).toBe(1);
  });

  it("多个连接要指定；按环境名能找到；查询失败如实返回", async () => {
    const svc = new SlsService(() => source([conn(), conn({ id: "c2", name: "测试日志", env: "测试" })]));
    expect(svc.resolve()).toContain("有多个日志连接");
    expect((svc.resolve("测试") as Connection).id).toBe("c2");
    expect(svc.resolve("线上日志")).toMatchObject({ id: "c1" });
    expect(svc.resolve("不存在")).toContain("没有对应的连接");
    const f = fakeSls(() => ({ status: 400, body: { errorCode: "ParameterInvalid", errorMessage: "bad query" } }));
    const one = new SlsService(() => source([conn()]), { fetchImpl: f.fetchImpl });
    const q = one.tools()[1];
    expect(await q.run(q.schema.parse({ query: "((" }), {} as never)).toContain("查询失败：查询语句有问题");
  });

  it("时间范围不合法 / 太大时拒绝", async () => {
    const svc = new SlsService(() => source([conn()]));
    expect((await svc.query({ connId: "c1", logstore: "app", from: 2000, to: 1000 })).error).toContain("时间范围");
    expect((await svc.query({ connId: "c1", logstore: "app", from: 0, to: 40 * 24 * 3600 * 1000 })).error).toContain("31 天");
  });
});
