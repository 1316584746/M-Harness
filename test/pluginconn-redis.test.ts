import { describe, expect, it } from "vitest";
import { CONN_ADAPTERS } from "../desktop/main/plugin-conn";

describe("Redis 插件的连接适配：用「设置 → 连接 → Redis」", () => {
  const base = { id: "r1", kind: "redis" as const, name: "悟空", env: "测试", machine: "", enabled: true, secretSet: {}, createdAt: 0, updatedAt: 0 };

  it("数据库类型是 redis，对应「设置 → 连接」里的 redis 类", () => {
    expect(CONN_ADAPTERS.redis.kind).toBe("redis");
  });
  it("地址、端口、库号、账号、密码、TLS 都翻译给插件", () => {
    const c = CONN_ADAPTERS.redis.toConnection({ ...base, fields: { host: " 10.0.0.3 ", port: "6380", db: "2", username: "app", tls: "true" } }, { password: "pw" }) as Record<string, any>;
    expect(c).toMatchObject({ id: "r1", connectionId: "r1", name: "悟空", host: "10.0.0.3", port: 6380, db: 2, username: "app", password: "pw", tls: true });
    expect(c.config).toMatchObject({ db: 2, tls: true, environment: "测试", is_production: false });
    expect(c.externalConfig).toEqual(c.config);
  });
  it("没填的用默认值：端口 6379、库 0、无账号、不加密；生产环境带标记", () => {
    const c = CONN_ADAPTERS.redis.toConnection({ ...base, env: "生产", fields: { host: "h" } }, {}) as Record<string, any>;
    expect(c).toMatchObject({ port: 6379, db: 0, username: "", password: "", tls: false });
    expect(c.config.is_production).toBe(true);
  });
  it("主机 / 端口 / 库号不合法：报错而不是发出去", () => {
    const mk = (fields: Record<string, string>) => () => CONN_ADAPTERS.redis.toConnection({ ...base, fields }, {});
    expect(mk({ host: " " })).toThrow();
    expect(mk({ host: "h", port: "70000" })).toThrow();
    expect(mk({ host: "h", port: "x" })).toThrow();
    expect(mk({ host: "h", db: "-1" })).toThrow();
  });
});
