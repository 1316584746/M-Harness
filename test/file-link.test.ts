import { describe, expect, it } from "vitest";
import { fileUrlToPath, textFileLink } from "../desktop/renderer/src/lib/fileLink";

describe("textFileLink：正文里找本地文件链接", () => {
  it("从 CR 回复三行里找出报告链接", () => {
    const text = "CR 完成：可以推进。\n- 报告：[打开 CR 报告](file:///C:/data/cr-reports/cr-t1.html)\n- ca-studio：🔴严重 0";
    expect(textFileLink(text)).toBe("file:///C:/data/cr-reports/cr-t1.html");
  });

  it("句尾标点不算进链接", () => {
    expect(textFileLink("报告在 file:///C:/x/y.html，点开看。")).toBe("file:///C:/x/y.html");
    expect(textFileLink("见 file:///C:/x/y.html.")).toBe("file:///C:/x/y.html");
  });

  it("没有链接返回 null", () => {
    expect(textFileLink("普通回复 https://example.com/a.html")).toBeNull();
    expect(textFileLink("")).toBeNull();
    expect(textFileLink(null)).toBeNull();
    expect(textFileLink(undefined)).toBeNull();
  });
});

describe("fileUrlToPath：链接转本机路径", () => {
  it("Windows 盘符链接解码空格并换分隔符", () => {
    expect(fileUrlToPath("file:///C:/Users/a%20b/cr-reports/cr-x.html")).toBe("C:\\Users\\a b\\cr-reports\\cr-x.html");
  });

  it("localhost 主机按本机路径处理", () => {
    expect(fileUrlToPath("file://localhost/C:/a/r.html")).toBe("C:\\a\\r.html");
  });

  it("UNC 共享路径保留主机名", () => {
    expect(fileUrlToPath("file://server/share/r.html")).toBe("\\\\server\\share\\r.html");
  });

  it("类 Unix 路径原样", () => {
    expect(fileUrlToPath("file:///Users/a/r.html")).toBe("/Users/a/r.html");
  });

  it("非 file 链接和坏链接返回 null", () => {
    expect(fileUrlToPath("https://example.com/a.html")).toBeNull();
    expect(fileUrlToPath("不是链接")).toBeNull();
    expect(fileUrlToPath("")).toBeNull();
  });
});
