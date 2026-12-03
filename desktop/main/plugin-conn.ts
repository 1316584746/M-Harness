import type { ConnKind, Connection } from "../shared/connections";

/**
 * 连接类插件（DBX 里叫 connection-provider）：插件自己不存连接，由宿主保存，用的时候把连接配置交给插件的后台程序。
 * 这里把本软件「设置 → 连接」里的连接，翻译成各插件认的配置。按插件清单里的 database_type 找适配器。
 */
export interface ConnAdapter {
  kind: ConnKind;
  /** 给插件后台 connection/connect 用的 connection 对象（含密码，只在主进程里流转） */
  toConnection(c: Connection, secrets: Record<string, string>): Record<string, unknown>;
}

function xxljob(c: Connection, secrets: Record<string, string>): Record<string, unknown> {
  const u = new URL(c.fields.url.trim());
  const https = u.protocol === "https:";
  const path = u.pathname.replace(/\/+$/, "") || "/";
  return {
    id: c.id,
    connectionId: c.id,
    name: c.name,
    display_name: c.name,
    host: u.hostname,
    port: Number(u.port || (https ? 443 : 80)),
    username: c.fields.username ?? "",
    password: secrets.password ?? "",
    config: {
      scheme: https ? "https" : "http",
      admin_version: c.fields.adminVersion || "3.4",
      context_path: path,
      environment: c.env,
      read_only: false,
      is_production: c.env === "生产",
    },
  };
}

function gitlab(c: Connection, secrets: Record<string, string>): Record<string, unknown> {
  const u = new URL(c.fields.url.trim());
  const https = u.protocol === "https:";
  const basePath = u.pathname.replace(/\/+$/, "");
  const password = c.fields.authMethod === "password";
  const readOnly = c.fields.readOnly !== "false";
  const ext = {
    scheme: https ? "https" : "http",
    base_path: basePath,
    auth_method: password ? "password" : "token",
    read_only: readOnly,
    insecure_skip_verify: c.fields.insecureSkipVerify === "true",
    connect_timeout_secs: 15,
    environment: c.env,
  };
  return {
    id: c.id,
    connectionId: c.id,
    name: c.name,
    display_name: c.name,
    host: u.hostname,
    port: Number(u.port || (https ? 443 : 80)),
    username: password ? (c.fields.username ?? "") : "",
    password: password ? (secrets.password ?? "") : "",
    api_token: password ? "" : (secrets.token ?? ""),
    read_only: readOnly,
    // DBX 里这份配置叫 external_config；插件两种拼写都认
    external_config: ext,
    externalConfig: ext,
    config: ext,
    secrets: password ? { password: secrets.password ?? "" } : { token: secrets.token ?? "" },
  };
}

/** 「设置 → 连接 → 服务器」里的 SSH 服务器 → DBX 终端插件（io.dbx.ssh）的连接 */
function ssh(c: Connection, secrets: Record<string, string>): Record<string, unknown> {
  const key = c.fields.authType === "key";
  const host = c.fields.host.trim();
  if (!host) throw new Error("缺少主机");
  const ext = {
    protocol: "ssh",
    authentication: key ? "private-key" : "password",
    password_source: "direct",
    private_key_path: key ? (c.fields.keyPath ?? "").trim() : "",
    sudo_source: "custom",
    auth_flow_mode: "off",
    read_only: false,
    connect_timeout_secs: 30,
    keepalive_interval_secs: 30,
    environment: c.env,
  };
  const sec = key ? (secrets.passphrase ? { private_key_passphrase: secrets.passphrase } : {}) : {};
  return {
    id: c.id,
    connectionId: c.id,
    name: c.name,
    display_name: c.name,
    host,
    port: Number(c.fields.port || 22),
    username: c.fields.username ?? "",
    password: key ? "" : (secrets.password ?? ""),
    external_config: ext,
    externalConfig: ext,
    config: ext,
    secrets: sec,
    connection_secrets: sec,
  };
}

/** 「设置 → 连接 → Redis」里的单机 Redis → Redis 插件的连接 */
function redis(c: Connection, secrets: Record<string, string>): Record<string, unknown> {
  const host = (c.fields.host ?? "").trim();
  if (!host) throw new Error("缺少主机");
  const port = Number(c.fields.port || 6379);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口不合法");
  const db = Number(c.fields.db || 0);
  if (!Number.isInteger(db) || db < 0 || db > 255) throw new Error("库号不合法");
  const tls = c.fields.tls === "true";
  const ext = { db, tls, environment: c.env, is_production: c.env === "生产" };
  return {
    id: c.id,
    connectionId: c.id,
    name: c.name,
    display_name: c.name,
    host,
    port,
    username: (c.fields.username ?? "").trim(),
    password: secrets.password ?? "",
    db,
    tls,
    external_config: ext,
    externalConfig: ext,
    config: ext,
  };
}

export const CONN_ADAPTERS: Record<string, ConnAdapter> = {
  redis: { kind: "redis", toConnection: redis },
  ssh: { kind: "server", toConnection: ssh },
  "xxl-job-dbx-plugin": { kind: "xxljob", toConnection: xxljob },
  gitlab: { kind: "gitlab", toConnection: gitlab },
};


