import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { decode as jpegDecode, encode as jpegEncode } from "jpeg-js";

/** 附带图片的限制：最多几张、单张多大（超出的在界面里就拦住了，这里是最后一道保险） */
export const MAX_IMAGES = 6;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** 长边上限：超过就下采样再发（多数多模态模型的实际有效分辨率就在 1568 附近，再大只多烧 token） */
export const MAX_IMAGE_DIM = 1568;
/** 下采样后的 JPEG 质量 */
const JPEG_QUALITY = 85;

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

export const isImagePath = (p: string): boolean => path.extname(p).toLowerCase() in MIME;
export const mimeOfImage = (p: string): string | undefined => MIME[path.extname(p).toLowerCase()];

export interface LoadedImage {
  path: string;
  mime: string;
  /** base64（不带 data: 前缀） */
  data: string;
}

/** 双线性下采样 RGBA 像素；顺手把透明合成到白底上（转 JPEG 没有 alpha 通道） */
function downscaleRgba(src: Uint8Array, w: number, h: number, maxDim: number): { data: Uint8ClampedArray; width: number; height: number } {
  const scale = maxDim / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * scale));
  const nh = Math.max(1, Math.round(h * scale));
  const out = new Uint8ClampedArray(nw * nh * 4);
  const sample = (fx: number, fy: number, ch: number): number => {
    const x0 = Math.min(w - 1, Math.max(0, Math.floor(fx)));
    const y0 = Math.min(h - 1, Math.max(0, Math.floor(fy)));
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const tx = Math.min(1, Math.max(0, fx - x0));
    const ty = Math.min(1, Math.max(0, fy - y0));
    const at = (x: number, y: number): number => src[(y * w + x) * 4 + ch] ?? 0;
    return (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty;
  };
  for (let y = 0; y < nh; y++) {
    const fy = (y + 0.5) / scale - 0.5;
    for (let x = 0; x < nw; x++) {
      const fx = (x + 0.5) / scale - 0.5;
      const o = (y * nw + x) * 4;
      const a = sample(fx, fy, 3) / 255;
      for (let ch = 0; ch < 3; ch++) out[o + ch] = sample(fx, fy, ch) * a + 255 * (1 - a);
      out[o + 3] = 255;
    }
  }
  return { data: out, width: nw, height: nh };
}

/**
 * 超大图（长边 > MAX_IMAGE_DIM 的 png/jpeg）下采样成 JPEG 再发，省 token 和请求体；
 * 小图、解码不了的、gif/webp/bmp 返回 undefined（调用方原样发原图）。失败不抛。
 */
export function downscaleImage(buf: Buffer, mime: string): { data: string; mime: string } | undefined {
  try {
    let px: { data: Uint8Array; width: number; height: number } | undefined;
    if (mime === "image/png") px = PNG.sync.read(buf);
    else if (mime === "image/jpeg") px = jpegDecode(buf, { useTArray: true });
    else return undefined;
    if (Math.max(px.width, px.height) <= MAX_IMAGE_DIM) return undefined;
    const small = downscaleRgba(px.data, px.width, px.height, MAX_IMAGE_DIM);
    const jpg = jpegEncode(small, JPEG_QUALITY);
    return { data: jpg.data.toString("base64"), mime: "image/jpeg" };
  } catch {
    return undefined;
  }
}

/** 同一路径同尺寸同修改时间只处理一次（多轮对话里同一张图反复出现时省掉重复解码/缩放） */
const cache = new Map<string, { size: number; mtimeMs: number; img: LoadedImage }>();

/** 读一张图片；不是图片 / 不存在 / 太大都返回 undefined（调用方跳过它，不让一张坏图拖垮整次对话） */
export function loadImage(p: string): LoadedImage | undefined {
  const mime = mimeOfImage(p);
  if (!mime) return undefined;
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > MAX_IMAGE_BYTES) return undefined;
    const hit = cache.get(p);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.img;
    const buf = fs.readFileSync(p);
    const scaled = downscaleImage(buf, mime);
    const img: LoadedImage = scaled ? { path: p, mime: scaled.mime, data: scaled.data } : { path: p, mime, data: buf.toString("base64") };
    cache.set(p, { size: st.size, mtimeMs: st.mtimeMs, img });
    return img;
  } catch {
    return undefined;
  }
}

export function loadImages(paths: string[] | undefined): LoadedImage[] {
  return (paths ?? []).slice(0, MAX_IMAGES).map(loadImage).filter((x): x is LoadedImage => !!x);
}
