/** mermaid 给的 SVG 宽度是 100%，当图片用没有固有尺寸：按 viewBox 补上宽高，再转成 data URL（<img> 里不会执行脚本，比直接插进页面安全） */
export function svgToDataUrl(svg: string): string {
  const vb = /viewBox="\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)\s*"/.exec(svg);
  let s = svg;
  if (vb) s = s.replace(/<svg\b([^>]*?)\swidth="[^"]*"/, "<svg$1").replace(/<svg\b/, `<svg width="${Math.ceil(+vb[1])}" height="${Math.ceil(+vb[2])}"`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;
}
