import { describe, expect, it } from "vitest";
import { svgToDataUrl } from "../desktop/renderer/src/lib/svgImage";

const decode = (u: string) => decodeURIComponent(u.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));

describe("svgToDataUrl", () => {
  it("把 width=100% 换成 viewBox 的真实宽高，当图片显示才有固有尺寸", () => {
    const svg = '<svg id="m1" width="100%" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 312.5 180.25" style="max-width: 312.5px;"><g/></svg>';
    const out = decode(svgToDataUrl(svg));
    expect(out).toContain('width="313"');
    expect(out).toContain('height="181"');
    expect(out).not.toContain('width="100%"');
    expect(out).toContain('viewBox="0 0 312.5 180.25"');
  });

  it("没有 viewBox 就原样输出", () => {
    const svg = '<svg width="100%"><g/></svg>';
    expect(decode(svgToDataUrl(svg))).toBe(svg);
  });

  it("中文和特殊字符能编码成 data URL", () => {
    const svg = '<svg viewBox="0 0 10 10"><text>增长后台 & 学员</text></svg>';
    expect(decode(svgToDataUrl(svg))).toContain("增长后台 & 学员");
  });
});
