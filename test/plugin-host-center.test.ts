import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PluginHostCenter } from "../desktop/main/plugin-host-center";

// PluginHostCenter 从 backend.ts 拆出（M6 插件分区最后一块）：懒建/分流口径不变，
// 这里锁不碰真实插件进程的路径（未建宿主、DSH 分流、空插件列表），真运行时行为由冒烟覆盖
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-plughost-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function make() {
  const trusted: string[] = [];
  const center = new PluginHostCenter({
    home: () => dir,
    db: () => ({} as never),
    clipboard: () => undefined,
    sendEvent: () => {},
    sendBinary: () => {},
    listConnections: () => [],
    getConnection: () => undefined,
    allConnections: () => [],
    slsTools: () => [],
    dsh: () =>
      ({
        trust: (id: string) => {
          trusted.push(id);
          return true;
        },
        aiPlugins: () => [],
        aiTools: () => [],
        aiCall: async () => ({ ok: false, error: "unused" }),
      }) as never,
  });
  return { center, trusted };
}

describe("PluginHostCenter（拆自 backend 的插件运行时）", () => {
  it("未建宿主时 hostIfCreated 为空、forgetAi 无操作（不为停机/踢缓存先建宿主）", () => {
    const { center } = make();
    expect(center.hostIfCreated()).toBeUndefined();
    expect(() => center.forgetAi("x")).not.toThrow();
    expect(center.hostIfCreated()).toBeUndefined();
  });

  it("trust 按 id 分流：dsh: 前缀走 DSH 桥", () => {
    const { center, trusted } = make();
    expect(center.trust("dsh:foo")).toBe(true);
    expect(trusted).toEqual(["dsh:foo"]);
  });

  it("空插件目录：uiList 为空、homeTodos 为 none", async () => {
    const { center } = make();
    expect(center.uiList()).toEqual([]);
    await expect(center.homeTodos()).resolves.toEqual({ state: "none", items: [] });
  });
});
