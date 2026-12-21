// 从 build/icon.svg 渲出 build/icon.png（512）与 build/icon-256.png，再打 Windows ico。
// 用法：npm i sharp --no-save --include=dev && node scripts/render-icon.mjs
// 注意：本机 shell 若带 NODE_ENV=production，npm 会省略 devDependencies 并把整棵开发依赖树裁掉，必须带 --include=dev。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const svgPath = path.join(root, "build", "icon.svg");
if (!fs.existsSync(svgPath)) {
  console.error("缺少 build/icon.svg");
  process.exit(1);
}

let sharp;
try {
  sharp = (await import("sharp")).default;
} catch {
  console.error("需要 sharp：先执行 npm i sharp --no-save --include=dev");
  process.exit(1);
}

const svg = fs.readFileSync(svgPath);
const out512 = path.join(root, "build", "icon.png");
const out256 = path.join(root, "build", "icon-256.png");

await sharp(svg).resize(512, 512, { fit: "fill" }).png().toFile(out512);
await sharp(svg).resize(256, 256, { fit: "fill" }).png().toFile(out256);
console.log("saved", out512, "and", out256);

// 接着打多尺寸 ico（与 make-ico.mjs 同逻辑）
const { spawnSync } = await import("node:child_process");
const r = spawnSync(process.execPath, [path.join(root, "scripts", "make-ico.mjs")], {
  cwd: root,
  stdio: "inherit",
});
process.exit(r.status ?? 1);
