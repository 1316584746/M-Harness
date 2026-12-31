import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { accountLabel, forgetAccount, listAccounts, loadAccounts, rememberAccount, vendorKey } from "../src/tools/provider-accounts";

const roots: string[] = [];
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
const file = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "acc-")); roots.push(d); return path.join(d, "provider-accounts.json"); };

describe("按厂商记住 API Key", () => {
  it("vendorKey：cursor / anthropic 按类型；openai-compat 再按主机名", () => {
    expect(vendorKey("cursor-sdk")).toBe("cursor-sdk");
    expect(vendorKey("anthropic")).toBe("anthropic");
    expect(vendorKey("openai-compat", "https://api.deepseek.com/v1")).toBe("openai-compat|api.deepseek.com");
    expect(vendorKey("openai-compat", "api.openai.com")).toBe("openai-compat|api.openai.com");
    expect(vendorKey("openai-compat", "")).toBe("openai-compat");
  });

  it("accountLabel：姓名优先", () => {
    expect(accountLabel({ apiKey: "sk-abcdefgh", name: "WuKong Education", email: "a@b.com", savedAt: 1 })).toBe("WuKong Education · a@b.com");
    expect(accountLabel({ apiKey: "sk-abcdefgh", name: "WuKong Education", email: "a@b.com", keyName: "kevin", savedAt: 1 })).toBe("WuKong Education · a@b.com（密钥「kevin」）");
    expect(accountLabel({ apiKey: "sk-abcdefghij", savedAt: 1 })).toBe("…efghij");
  });

  it("remember：同厂商多条、同 Key 更新并置顶；不同厂商互不串", () => {
    const f = file();
    rememberAccount(f, "cursor-sdk", { apiKey: "key-aaaaaaa1", name: "A", email: "a@x.com" }, 10);
    rememberAccount(f, "cursor-sdk", { apiKey: "key-bbbbbbb2", name: "B" }, 20);
    rememberAccount(f, "cursor-sdk", { apiKey: "key-aaaaaaa1", name: "A2", email: "a2@x.com", keyName: "k" }, 30);
    rememberAccount(f, "anthropic", { apiKey: "key-aaaaaaa1", name: "Other" }, 40);
    const cur = listAccounts(f, "cursor-sdk");
    expect(cur.map(a => a.apiKey)).toEqual(["key-aaaaaaa1", "key-bbbbbbb2"]);
    expect(cur[0]).toMatchObject({ name: "A2", email: "a2@x.com", keyName: "k", savedAt: 30 });
    expect(listAccounts(f, "anthropic")[0].name).toBe("Other");
    expect(Object.keys(loadAccounts(f)).sort()).toEqual(["anthropic", "cursor-sdk"]);
  });

  it("forget：删掉一条；文件坏了当空", () => {
    const f = file();
    rememberAccount(f, "cursor-sdk", { apiKey: "key-aaaaaaa1", name: "A" });
    rememberAccount(f, "cursor-sdk", { apiKey: "key-bbbbbbb2", name: "B" });
    expect(forgetAccount(f, "cursor-sdk", "key-aaaaaaa1").map(a => a.apiKey)).toEqual(["key-bbbbbbb2"]);
    fs.writeFileSync(f, "{not json");
    expect(listAccounts(f, "cursor-sdk")).toEqual([]);
    // 损坏文件改名备份留现场（.corrupt-*），不静默吞掉
    expect(fs.readdirSync(path.dirname(f)).some(x => x.includes(".corrupt-"))).toBe(true);
  });
});