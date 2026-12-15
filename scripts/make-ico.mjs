// 把 build/icon.png 缩成多档尺寸，打成 Windows 的 build/icon.ico（内嵌 PNG）。
// 只有 256 一档时，任务栏 / 快捷方式常显示模糊或继续用系统缓存里的旧图。
import fs from "node:fs";
import sharp from "sharp";

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const src = "build/icon.png";
if (!fs.existsSync(src)) {
  console.error("缺少 build/icon.png");
  process.exit(1);
}

const images = [];
for (const s of SIZES) {
  const png = await sharp(src).resize(s, s, { kernel: "lanczos3" }).png().toBuffer();
  images.push({ s, png });
  if (s === 256) fs.writeFileSync("build/icon-256.png", png);
}

const count = images.length;
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2); // icon
header.writeUInt16LE(count, 4);

const entries = Buffer.alloc(16 * count);
let offset = 6 + 16 * count;
const bodies = [];
images.forEach((im, i) => {
  const o = i * 16;
  entries.writeUInt8(im.s >= 256 ? 0 : im.s, o);
  entries.writeUInt8(im.s >= 256 ? 0 : im.s, o + 1);
  entries.writeUInt8(0, o + 2);
  entries.writeUInt8(0, o + 3);
  entries.writeUInt16LE(1, o + 4);
  entries.writeUInt16LE(32, o + 6);
  entries.writeUInt32LE(im.png.length, o + 8);
  entries.writeUInt32LE(offset, o + 12);
  bodies.push(im.png);
  offset += im.png.length;
});

fs.writeFileSync("build/icon.ico", Buffer.concat([header, entries, ...bodies]));
console.log(
  "build/icon.ico",
  fs.statSync("build/icon.ico").size,
  "bytes · sizes",
  SIZES.join("/"),
);
