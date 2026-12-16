import { defineConfig } from "vitest/config";

export default defineConfig({
  // 几十个测试文件并行时，起 git 子进程的用例在 Windows 上会被拖慢：钩子默认 10 秒、用例 15 秒不够，放宽到 60 / 30 秒（正常几百毫秒，只是不再被机器忙误伤）
  // 并发也限一下：150+ 个文件全开会把 Windows 的磁盘 / 进程创建拖死，偶发一批用例超时（每次挂的还不一样，单独跑都过）
  test: { include: ["test/**/*.test.ts"], testTimeout: 30000, hookTimeout: 60000, maxWorkers: 4 },
});
