# M-Harness 开发体系（不变式守则）

任何会话改本仓库代码前先读本文件。规则来自 Flowship 已实证机制（`D:/Program Files/Flowship/resources/app-server/` 可读源码 + chunk 精读结论）与本仓真实事故教训（2026-12-30 首事件挂死事件，见文末）。每条不变式后附验收方法，验收不过不许报完成。

## 工作流程（比规则更优先）

1. **先复现，再定位，最后最小修。** 禁止在根因未定死时加机制（提示文案、看门狗、兜底层）。定位靠证据：日志、落盘文件、计时数据，不靠静态猜测。
2. **一次只改一个点。** 改动超出单一故障缝，拆开分批发。
3. **真实环境验证。** 单测绿灯 ≠ 完成。涉及运行路径的改动必须在打包版真机验证（发版前冒烟：装打包版发一句话，数秒内回复才算过）。开发环境正常、打包版行为不同的坑（定时器、路径、控制台可见性）只有真机能暴露。
4. **先查约定再动手。** 本文件、已有实现、`AGENT_GUARDS`（产品内 Agent 行为规则，`src/` 内，规则版本以代码为准）三处查完再写新代码；已定的决策不推翻、不重造。
5. **踩坑当场留痕。** 真实事故的根因与可复用做法写进本文件对应不变式，不靠会话记忆。

## 不变式清单

### 运行入口

1. **任何一轮必达终态（首事件有界）。** 从开跑起算，第一事件必须在准备预算（90 秒）+ 余量内到达；否则看门狗中止该轮并明确报错，绝不允许无声无限等待。已落在共用层 `Runtime.runTask`（`PREPARE_HARD_MS`，120 秒）：桌面/自动化/群通道三入口共用，新增入口自动覆盖；禁止在单个入口再各写一份看门狗。验收：`extra.prepare` 永不返回时 `runTask` 在硬界内以明确错误收尾（行为测试锁定，`test/runtime-extensions.test.ts`）；打包冒烟兜底。渲染层「先上屏后开跑」同样适用：开跑校验必须用同步登记的事实来源（禁止读滞后一帧的 ref 镜像），登记与状态都查不到时落失败终态并回调收尾，绝不静默丢弃（2026-12-30 晚 chatStore 事故，见文末）。
2. **每个异步操作有硬 deadline。** 连接、建会话、发消息、取列表、等结束，逐个限时，超时抛明确错误（含阶段名与秒数）。禁止裸 `await` 一个可能不返回的 promise。长任务用停滞看门狗（无事件 + 无工具在跑才判停滞），不设死总时长误杀。
3. **取消必可达且幂等。** abort 后各等待点必须能被唤醒（预算竞速监听 signal、流消费检查 signal）；硬界触发后本轮直接收尾、不再产生迟到事件；cancel 后等待要有宽限兜底，到期自判已取消收尾。
4. **清理绝不能盖掉原始错误。** close/dispose/stopAll 双层吞错，原始错误优先上报（Flowship `closeMcpQuietly` 口径）。

### 定时器

5. **决定成败的竞速/兜底定时器不用 `unref`。** 靠 `finally` 清理。`unref` 只允许用于后台闲置回收（轮询、空闲清扫、逃生宽限）。依据：0.2.96 实测打包版 Electron 里带 `unref` 的准备预算定时器不触发、整轮挂死。验收：`test/run-watchdog.test.ts` 守卫运行路径源码无 `.unref`，新增定时器同步扩守卫范围。

### 路径与落盘

6. **路径锚定数据目录。** 桌面端一律以数据 home（`D:/M-Harness-data` 等配置根）拼绝对路径，禁止相对主进程 cwd 拼（cwd 随启动方式变，记录会写丢）。CLI 的相对 cwd 是有意语义，改动需在代码注释注明、不要「顺手统一」。
7. **错误必落盘。** 打包版主进程 `console.error` 无人看得见，等于静默。关键失败（记录写入、运行入口、插件加载）必须写文件留痕（如 `trace-write-errors.log` 模式：同目录可达、带时间戳与目标路径、限次防刷屏）。留痕本身失败吞掉，不能反过来打断主流程。
8. **配置原子写 + 损坏备份。** 写配置走 tmp+rename 原子写；读到损坏配置先改名备份（`.corrupt-<时间>`）再以空/默认启动；只读路径读到损坏只告警不改文件。

### 状态与缓存

9. **缓存纪律。** 失败必设冷却（如模型列表失败冷却 60 秒）、同资源加载 inflight 单飞去重、鉴权类失败删缓存不拿坏值顶着用、成功清冷却。无冷却的失败缓存 = 每轮重复等全超时，是放大器。
10. **判据先行、降级不静默。** 能预检的先预检（会话不存在/为空在拉起进程之前判）；空回复（无正文且无工具调用，`thinking` 不算产出）判错而非静默成功；能力降级（模型档位、协议回退）必须给用户可见提示，禁止静默吞掉换默认。
11. **队列与取消语义成文。** 排队消息在停止/失败后保留并提示「立即发送」，只有正常完成才自动连发；清队必通知条数；群消息去重有 TTL 与上限。改队列语义必须有回归测试（`queueEdit` 纯函数口径为准）。
12. **回调全量隔离。** 事件订阅者、插件回调、host 回调一律 try/catch 隔离在中心分发处（如 `fanout`、合并宿主），单个订阅者抛错不影响主流程与其它订阅者。

### 错误分类

13. **先结构化字段，后文案正则。** 可重试判定顺序：友好分类 → 不可重试标记（`fatal` / `isRetryable===false` / gRPC 16·7）→ `isRetryable===true` 直通 → 网络词表。顺序由测试锁定，不许调换。错误文案必须含可操作信息（等多久、卡在哪阶段、下一步做什么），不含「可重试」关键词的终局错误不许被外层重试绕轮。

## 验证门禁（每次发版前全跑，缺一不发）

- `npm run typecheck`
- `npm test`（全量）
- `npm run desktop:build`
- 打包冒烟：装当日打包版，真机发一句话，数秒内有回复（证明运行入口在打包环境可用；单测无法覆盖此项）

## 当前差距审计（2026-12-30 对照本守则）

已关闭：
- 首事件硬界（共用层 `Runtime.runTask`，120 秒，桌面/自动化/群通道三入口覆盖，行为测试锁定）——待发版生效
- 运行记录目录桌面端锚定数据目录、写失败落盘（`trace-write-errors.log`）——待发版生效
- 运行路径定时器 `unref` 清零 + 源码守卫测试锁定
- 配置迁移原子写、自动化配置损坏备份
- 渲染层发送静默丢弃已修（`chatStore` 同步登记 `appendedKeys`，未上屏按失败结算；打包冒烟首条对话消息复现并验证转绿，真实配置副本上界面发送 3 秒达终态）——待发版生效
- 打包版主进程 console 错误全量落盘接管（`console.error/warn` → `<home>/main-errors.log`，含启动期回退目录分支）
- 门控定时器去 `unref`（群任务 pending、通道 flush；后台型 unref 已分类保留：轮询 tick、空闲回收、退出宽限）
- 插件加载失败冷却 60 秒（`FAIL_COOLDOWN_MS`，与模型列表冷却同口径，行为测试锁定）
- 状态文件原子写补齐（workbench 缓存、记录文件、模型缓存、SKILL.md、dsh 元数据/同意文件）
- 定时提醒落盘持久化（`schedule-items.json` 原子写 + 重启恢复重挂，工具说明同步新语义，行为测试锁定）
- git fetch 超时收敛 30 秒（对齐 Flowship 口径；本地 git 操作超时不变）
- 打包冒烟已固化 CI 门禁（`release.yml` Windows 腿：`desktop:build` + `desktop:smoke`；本地实测 227 PASS / 0 FAIL）——随下版 CI 生效
- 步骤节点状态单一事实来源（`computeSlotStates`：任务页流程条与默认落点共用同一计算、含输入框续跑归属，不再两份逻辑各算各的；`on` 高亮同名多槽只亮首个，单测锁定）——待发版生效
- 状态文件原子写统一（`src/core/atomic-file`：provider 账号/群名册/lark 去重/schedule/cursor 会话存档五处共用，损坏改名 `.corrupt-*` 备份留现场，看门狗 + 行为测试锁定）——待发版生效
- 步骤名单单一来源（`BUILTIN_STEPS` 标记 `readOnly`/`requiresRepo`：免插件名单、只读懒建名单、无仓拦截都认标记，删除 budget.ts/Task.tsx 手抄的 id 清单，新增内置步只改标记一处）——待发版生效
- 提示注入类名单标记化（`ACTION_ATTACH` 单一来源：`upstream`/`attachServices`/`attachAlibaba` 与 `readOnly`/`requiresRepo` 同法收进 `BUILTIN_STEPS` 标记，`upstream.ts` 与 `withShared` 都认标记，删除 upstream/actionPrompts 各自维护的 id 名单，单测锁定标记一致）——待发版生效
- 通道日志落盘（`Backend.log` 内存环之外同步写数据 home 的 `channel-logs.log`，超 1MB 改名留旧版一份；落盘失败吞掉不打断通道）——待发版生效
- `turnRail` LEGACY_AUTO_PREFIXES 历史兼容层删除（2026-12-31 核查 `D:/M-Harness-data` 与 `%APPDATA%/M-Harness` 两处存量均为 0 后删；自动轮只认 `auto` 标记，单测锁定）——待发版生效
- 静默吞错收口（`.catch(() => {})` 与空块 catch 共 57 处按清理/通知/队列保活/后台预取/回调隔离分类补理由注释，`prepare` 三处改 `console.error` 留痕后继续跑；源码守卫测试 `test/silent-catch-guard.test.ts` 锁定无注释吞错为零）——待发版生效
- 输入框续跑归属根治（无标记轮只认明确续跑文本才认领失败步：`continuationOkOf` 单一口径=非系统补答/非群记录/非只给建议轮且 `parseContinue` 命中，普通自由对话不再把失败节点洗绿；带步轮在发送时已绑定不变，单测锁定）——待发版生效

未关闭（按优先级，逐项单独确认后修；2026-12-31 已确认：先低风险收口，再渐进拆巨型文件，意图启发式可接受行为变化）：
- [ ] 打包冒烟三平台腿已扩（2026-12-31）：`release.yml` 三腿都先补 Electron 二进制 + `desktop:build` 再冒烟——Windows/Linux 硬门禁（Linux 用 `xvfb-run` 1920x1080 虚拟显示，脚本侧 Linux 补 `--no-sandbox --disable-gpu`、posix 结束改进程组整树杀），mac 为首轮观察步（步骤级 `continue-on-error` 只标红不拦截，该格本身 job 级已放行）。待下次发版 CI 三腿首绿后关闭本项：mac 首绿后去掉其步骤级 `continue-on-error` 转硬门禁；首轮红按断言采样值定位平台差异修脚本，不许把 `win` 专属守卫加回来（`test/run-watchdog.test.ts` 锁定）
- [ ] 意图启发式集中区（`taskArtifacts` 按输入框文本判追问/改稿/续跑、插件挂载按关键词打分）：纯文本规则误判风险最高，扩冒烟覆盖前不轻改，改一处补一处用例（行为变化已确认可接受，顺序排在低风险收口之后）。已收口一类：否定作用域改稿词（「不要把…改成/别把…删了」）不再判成改稿（`NEGATED_EDIT` 守卫于 `hasProductEditIntent`/`isPlainQuestion` 入口，探针复现后修复并补用例）；已收口第二类：`isPlainQuestion` 的「把…」动词表与 `hasProductEditIntent` 对齐（补改短/改长/重写/补充/完善/润色/扩写/精简，探针复现「把第三节改短一点，可以吗？」误判纯提问后修复并补用例，否定问句与无「把」的可行性问句对照组不变）；仍保留的边界：无明确动手词的隐含改稿（如「这个字段加个默认值」）不绑产物，按普通对话走，不猜
- [ ] 巨型文件 `backend.ts`（129KB）/`Task.tsx`（106KB）是补丁聚集区：按服务边界渐进拆分（lib 拆分已有先例），不做一次性大重构（已确认渐进拆，每块单独验证）。已拆第一块：Trace 列表/读取进 `desktop/main/traces.ts`（`TraceStore`，`Backend.listTraces/readTrace` 改为委托，路径守卫与摘要口径由 `test/traces-store.test.ts` 锁定）——待发版生效；已拆第二块：技能列表/读取/新建/删除进 `desktop/main/skills-store.ts`（`SkillStore` 只依赖技能目录/工作区/扫描回调惰性注入，`Backend.listSkills/readSkill/saveSkill/deleteSkill` 改为委托，editable 口径与删除守卫由 `test/skills-store.test.ts` 锁定，冒烟 448 全过）——待发版生效；已拆第三块：模型列表缓存进 `desktop/main/model-cache.ts`（`ModelCache` 只依赖缓存文件/provider 定义/探测回调，`Backend.providerModels` 改为委托，缓存键失效/并发去重/失败回旧值由 `test/model-cache.test.ts` 与既有 `Backend.providerModels` 用例锁定，冒烟 448 全过）——待发版生效；已拆第四块：推荐仓库缓存进 `desktop/main/recommend-cache.ts`（`RecommendCache` 只依赖缓存文件/拉榜回调，`Backend.resourceRecommended` 改为委托，12 小时缓存/并发去重/失败回旧值标 stale 由 `test/recommend-cache.test.ts` 与既有资源推荐用例锁定，冒烟 448 全过）——待发版生效；已拆第五块：连接增删改查/测试/GitLab 一键建连/SLS 进 `desktop/main/connection-center.ts`（`ConnectionCenter` 只依赖存储/GitLab 配置/踢缓存/通知/探测回调，`Backend.connection*`、`gitlabHostsInfo`、`sls*` 改为委托，踢缓存与通知口径、拒删点名、测试补已保存秘密由 `test/connection-center.test.ts` 锁定，冒烟 448 全过）——待发版生效；已拆第六块（通道分区第一块）：通道日志进 `desktop/main/channel-log.ts`（`ChannelLog` 只依赖数据 home/推送回调，内存环/落盘/1MB 轮转由 `test/channel-log.test.ts` 锁定，`Backend.log` 与 `getState` 频道日志改为委托，冒烟 448 全过）——待发版生效；已拆第七块（通道分区第二块）：群消息派发记账进 `desktop/main/group-dispatch.ts`（`GroupDispatchBook` 只依赖就绪判断/发界面消息/群回复模式，派发登记与 8 秒接单超时、ack/drop 回执、run() 取走销号由 `test/group-dispatch.test.ts` 锁定，`Backend.groupDispatch/groupAck/groupDrop` 与 run() 取登记改为委托/take，冒烟 448 全过）——待发版生效；已拆第八块（通道分区第三块）：群绑定登记进 `desktop/main/group-registry.ts`（`GroupRegistry` 纯数据登记三份状态，同步过滤/排序/首绑口径由 `test/group-registry.test.ts` 锁定，`Backend.syncTaskGroups` 与通道构造的 binding/siblings/tasks 闭包改为委托，冒烟 448 全过）——待发版生效；已拆第九块（插件分区第一块）：插件仓库进 `desktop/main/plugin-repo-center.ts`（`PluginRepoCenter` 只依赖存储文件/种子回调/测试读目录回调，种子预置与增删启停/测试口径由 `test/plugin-repo-center.test.ts` 锁定，`Backend.pluginRepo*` 与 `pluginRepos` getter 改为委托）——待发版生效；已拆第十块（通道分区收尾）：飞书通道本体进 `desktop/main/channel-center.ts`（`ChannelCenter` 注入配置/Runtime/群登记/派发/审批门，启停/登录绑定/自动对接/上线提醒口径由 `test/channel-center.test.ts` 短路路径 + 冒烟锁定，`Backend.channelStart/channelStop/feishu*/autoStartChannel/autoConnectFeishu/onlineNotice` 改为委托）——待发版生效；已拆第十一块（插件分区第二块）：插件市场/安装与资源导入进 `desktop/main/plugin-center.ts`（`PluginCenter` 注入配置读写/技能落盘/宿主停机回调，商店列表/bundle 拆装/资源扫描添加口径由 `test/plugin-center.test.ts` 与既有插件用例锁定）——待发版生效；已拆第十二块（插件分区收尾）：插件运行时与 AI 注入进 `desktop/main/plugin-host-center.ts`（`PluginHostCenter` 注入数据库/连接/剪贴板/事件推送/DSH 桥，懒建与 DSH 分流口径由 `test/plugin-host-center.test.ts` 锁定，`Backend.pluginHost/pluginAi` 及信任/请求/首页待办改为委托）——待发版生效。backend.ts 分区拆分至此全部完成（第十二块后剩余在 Backend 的是运行入口 run()/自动推进/缺陷/自动化等编排层与本节已拆各块的组合，不是待拆分区）；巨型文件那项还剩 `Task.tsx` 未拆
- [ ] 保存 MCP 服务后已连接服务的 ok 标记会在 CI 上消失一会儿（待 CI 复验关闭）：冒烟窗口采样（`okSeen` 计数）历史上在 CI 复验通过（`seen=3`）。2026-12-31 M3 取证已排除管理器层——真实 `McpManager`+`parseConfig` 探针复刻「导入→关工具保存→加连不上服务」序列并 50ms 采样：其余服务指纹（`connKey`）三段不变、`status()` 全程 `ready` 不翻转，DTO（`mcpDto`）直通、管理器全程单实例共享（`backend.ts:174` 注入每次重载的新 `Runtime`），`channelStop` 不碰 MCP；渲染层另找到可证伪的竞态并已修：`Mcp.tsx` 多个入口（配置变化/轮询/重连按钮）并发 `mcpStatus` 无序回写 `setStatus`，慢机器上旧快照覆盖新快照造成标记闪烁——已加请求序号守卫只认最新响应、重连按钮改走同一刷新入口。下次发版 CI 冒烟若一次通过即关闭本项；若仍闪烁，再上带时间戳的 DTO 采样继续定位

## 历史教训索引

- 2026-12-30：0.2.96 准备预算定时器带 `.unref`，打包版整轮卡在「准备中」数分钟无声挂死（`D:/M-Harness-data/.traces` 停在 19:01:49）；定位耗时是因为静态读代码每段都有超时、且记录写失败完全静默看不见。修复：去 `unref` + 首事件硬界（`runTask` 共用层，120 秒）+ 记录目录锚定 + 写失败落盘。对照现象：先加黄字提示 / 整套看门狗的方案被否决，最终只在故障缝上修。
- 2026-12-30（晚）：渲染层 `chatStore.runTurn` 开跑前查 `ref.current` 镜像，镜像滞后一帧——同 tick 的 `appendTurn`→`runTurn`（普通对话发送、队列连发、定时发送）必然查不到刚上屏的轮次，静默 `return` 把整轮运行丢掉，界面永远停在「运行中/准备中」，后端零 trace、模型零请求；任务页因准备 await 给状态提交留了时间而侥幸时好时坏，掩盖了问题。定位靠打包冒烟稳定复现 + 桥直调对照排除后端（直调数秒达终态、走界面则零请求）。修复：`appendTurn` 同步登记轮次 key（`appendedKeys`），`runTurn` 以登记为准、查不到必须按失败结算并回调，禁止静默返回；源码守卫测试锁定旧守卫不得回来。
- 2026-12-31：打包冒烟失败或被中断时可能残留 node/electron 子进程（世代延迟后才监听 18999/9333），按命令行特征查杀会漏掉 electron worker，表现为端口复查干净却仍 `EADDRINUSE` 连环误判。重跑冒烟前按端口 LISTENING 的 PID 链循环清场、复查稳定空闲再跑。
- 2026-12-31（v0.2.98 发版）：CI 冒烟与本地是两台机器，时序/窗口类断言会假失败三连——① 拖动宽度在 state updater 里赋值，落盘时机不保证（改同步计算再 setState）；② 窗口尺寸随环境变（CI 默认 960 窄窗，`body-360` 夹紧使事件流上限 364 < 默认 420，拖左变负增长——宽度段用 Emulation 固定 1600 视口）；③ 缺陷「新」标记取决于首次拉取是否撞已有数据建基线（冒烟先空列表刷新落基线再放数据）。定位法：断言名带采样值（`seen=/f0=/keys=`）+ 用 PASS/FAIL 序号对位，别凭乱码行猜用例身份（曾误判两轮）。
- 2026-12-31（问答记录只显示第一条）：用户答了两问，记录卡只显示第一条。根因是结构化问答记录被多层通用截断误伤——MCP 结果再包一层 JSON 转义后，`clip()` 按原文匹配 `"answered":` 漏判放宽条件、按 600 字截掉第二条；自带 loop 的 `store.cap`、存档瘦身同样会截问答结果；解析兜底又要求整对正则命中，截断那条整条被丢。修复按缝收口：放宽判定改在去转义文本上做且上限按构造上界；`ask_user` 结果在 loop 截断与存档截断两层豁免（它是操作人输入、构造上有界）；`parseAsked` 兜底改按序配对并回收尾部被截断的最后一条（旧存档一并受益）。教训：凡是要靠界面回显的结构化记录，都不能指望从截断文本里正则抠回来——先保数据完整，再谈解析兜底。
