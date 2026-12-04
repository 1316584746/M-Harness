# 服务识别方法（业务分析、方案设计共用）

目标：只根据需求和 PRD，自己判断这次要动哪些服务，不等用户指定，也不只盯着工作目录这一个仓库。工作目录只是起点。

**不要凭印象挑服务，也不要只在工作目录里搜。** 按 A～G 七步走完，每一步都留下证据。

## A. 先列出候选仓库

1. 工作目录的上一级目录：其他服务的仓库通常和它并排放。列出里面所有带 `.git` 的目录，这就是候选清单。
   - Windows（PowerShell）：`Get-ChildItem (Split-Path "<工作目录>" -Parent) -Directory | Where-Object { Test-Path "$($_.FullName)\.git" } | ForEach-Object Name`
   - macOS / Linux：`ls -d "$(dirname "<工作目录>")"/*/.git`
2. 任务关联的仓库（路径首段是仓库目录名）也要在清单里。
3. 知识库的全局服务地图（`index/global-business-service-map.yaml`、`index/engineering-domain-map.yaml`，或用 `knowledge-base-qa` 技能、知识库检索工具）：看每个服务的职责和上下游，用来判断哪些服务跟需求的业务域有关，也能补上本机没有的服务。读不到就如实写，不是跳过后面几步的理由。

## B. 从需求里抽关键词

从需求、PRD、已有的业务分析里抽 6～15 个关键词，名词（对象）和动词（动作）都要有：

- 英文标识：接口路径、字段名、枚举值、状态名、类名、topic / 队列名、表名、配置 key、开关名。
- 中文业务词：页面和按钮文案、状态的中文名、业务名词。中文在代码里常是枚举、常量、注释和文案，要连同可能的英文 / 拼音写法一起搜。

## C. 全仓库关键词扫描（只读，一次扫完）

对候选清单里的每个仓库，在它的主干分支（`origin/master`、`origin/main`、`origin/develop`，都没有才用 `HEAD`）上用 `git grep` 统计命中文件数。`git grep` 读的是分支内容，不依赖当前检出的是哪个分支，也不改工作区。

```powershell
$root = Split-Path "<工作目录>" -Parent
$ga = @("-e", "关键词1", "-e", "关键词2", "-e", "关键词3")   # 每个关键词前加 -e
Get-ChildItem $root -Directory | Where-Object { Test-Path "$($_.FullName)\.git" } | ForEach-Object {
  $d = $_.FullName
  $ref = @("origin/master", "origin/main", "origin/develop", "HEAD") | Where-Object { git -C $d rev-parse --verify -q $_ 2>$null } | Select-Object -First 1
  $n = @(git -C $d grep -l -i @ga $ref -- "*.java" "*.xml" "*.yml" "*.sql" "*.ts" "*.vue" 2>$null).Count
  [pscustomobject]@{ hits = $n; repo = $_.Name; ref = $ref }
} | Sort-Object hits -Descending | Format-Table -AutoSize | Out-String
```

macOS / Linux 用同样的思路写一个 shell 循环。二十来个仓库大约十几秒，这一步不占探索预算。

- 命中多的前几个仓库，用 `git grep -n` 看具体命中的类和位置，判断是「真有这块业务」还是「只在注释里提了一句」。
- 命中很少的仓库也要看一眼命中内容：下游服务经常只有一两处调用点，却是必须跟着改的。
- 顺手查有没有已有的开发分支：`git -C <仓库> branch -a`，按需求号、关键词过滤。已有分支说明别人已经动过这里。

## D. 沿调用链再走一层

对命中的仓库，找「谁调用它、它调用谁」：

- 下游：Feign / RestTemplate / HTTP 客户端调用的服务名和接口路径；
- 异步：MQ topic 的生产者和消费者、`@KafkaListener`、xxl-job 的任务处理器；
- 公共模块：公共 SDK、公共枚举、公共 DTO 所在的仓库。

规则：接口的入参、出参、枚举取值、MQ 消息体、表字段一变，**所有调用方、消费方、同表读写方**都要查。拥有这份数据或状态的服务改了，只改入口服务通常是不完整的。

## E. 定性，并写依据

每个相关的服务只能是下面四类之一，每一条都要有依据（`path:行号`、调用点、知识库条目）：

- **主改**：有代码改动。
- **协同**：要联调，或要跟着加字段、做兼容。
- **仅确认**：看过代码，不用改，写为什么不用改。
- **待确认**：证据不够，进「待确认 / 风险」。

没有依据的不准列成「主改」「协同」。扫过、没命中的仓库，在「已排除」里写名字和一句理由，不要默默漏掉。

## F. 控制范围

读代码展开最多 5 个仓库，按命中情况和调用链上的重要性取。超出的只列为「待确认」并写影响面，不要把所有仓库都读一遍。

## G. 输出前自问：PRD 的每一条要求都有落点吗

把 PRD / 需求里的每一条要求（编号 R1、R2…）逐条对应到服务，做成表（业务分析写在「涉及的服务」里，方案设计就是 1.5「需求覆盖矩阵」的前几列）：

| 编号 | PRD 要求 | 落点服务 | 依据 |
|---|---|---|---|

某一条要求找不到落点服务，说明很可能漏了服务，回到 C、D 补查；补查后仍然找不到，就写进「待确认」，不要凭空指定一个服务。
