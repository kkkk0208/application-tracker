# 面试复盘板块：阶段 0 和阶段 1 任务

给 Codex 执行。日期：2026-12-03。

依据：
- 《面试复盘板块 Framework（v0.1）》，放在 docs/interview-review-framework.md，随本文件一起提供。转写和复盘记录的字段以它为准；两份文件的字段名和枚举值一致，有出入时先停下来问
- 项目现状见[项目记忆](PROJECT_MEMORY.md)。
- 投递进度取值见[状态定义](../application-tracker-extension/src/constants.js)。
- 布局草图 docs/design/interviews-layout.html（阶段 2 才用，本次不要实现界面）

## 总原则

- 先做阶段 0，通过验收、向用户汇报后，再开始阶段 1。
- 网申助手不动：src/assistant/ 下的扫描、匹配、绑定、刷新代码，以及 src/sidepanel/assistant.js，都不改。
- 所有持久写入都走 src/storageMutations.js 的后台串行队列。
- 测试只用虚构资料。fixture 里不放真实姓名、电话、证件号、API Key 和真实网申页面。
- 遇到和本文不一致的源码事实，先停下来说明，不要自己猜着改。
- 每个阶段结束都跑全部现有测试，并汇报数量和结果。

## 阶段 0：整理仓库和文档

### 要做的

1. 合成一个仓库
   - 现状：权威源码在 application-tracker-extension/，它不是 Git 工作树；Git 副本 github-upload-application-tracker/ 停在 3f69b4d（10 月 31 日），和权威源码差 23 个文件。
   - 建议做法：在 Git 副本里新建分支 sync-2026-12，把权威源码的源码、测试、manifest 和 package 文件同步过去，跑全部测试，提交，推送，再合并到主分支。之后只在这一个目录开发，另一个目录改名归档。
   - work/、dist/、真实网页样本和会话记录不进仓库，写进 .gitignore。
   - 推送前检查 diff：没有真实个人资料、API Key 和真实网申页面。先告诉用户仓库是公开还是私有。
   - 如果你认为另一种合并方式更安全，先说明理由再做。

2. 更新文档
   - docs/PROJECT_MEMORY.md、README、CHANGELOG 更新到 12 月的现状：投递类型 applicationType、BDO 工作经历匹配和防串填、三个已知问题（第二段月薪留空、parsePeriod 对 DD/MM/YYYY 丢日、经历缺月薪和离职原因等字段）。
   - PROJECT_MEMORY 加一节「面试复盘板块（规划中）」，链接 framework 和本文件。
   - 版本号：manifest 的 version 只能是数字，改成 0.4.1，并加 version_name "0.5.0-dev"；package.json 写 0.5.0-dev。

### 阶段 0 验收

- 只剩一个开发目录，git status 干净，已推送。
- 全部现有测试通过：单元、浏览器、界面集成、真实 MV3 扩展测试，分别汇报数量。
- 三份文档已更新到 12 月现状。
- 没有任何功能改动。

## 阶段 1：面试数据层和进度同步

### 范围

做：数据模型、存储、串行写入操作、投递进度自动建面试、历史导入、备份和恢复、权限、单元测试。

不做：任何页面和按钮、转写解析、AI 复盘、听悟 API。

### 1. 存储键

| 键 | 内容 |
| --- | --- |
| interviews | 面试 |
| interviewQuestions | 问题 |
| interviewTranscripts | 转写。本阶段只建空结构，阶段 3 使用 |
| interviewReviewRuns | 复盘记录。本阶段只建空结构，阶段 4 使用 |
| interviewSyncLog | 自动同步和历史导入用过的 syncKey |
| interviewsSchemaVersion | 1 |

- 存储格式（数组还是按 id 的对象）跟现有投递记录保持一致。
- manifest 加 unlimitedStorage 权限。

### 2. 字段和校验（src/interviews/model.js）

面试 interview：

| 字段 | 类型和规则 |
| --- | --- |
| id | 字符串，生成方式和投递记录一致 |
| recordId | 字符串或 null。null 表示未关联，比如投递记录已删除 |
| round | ai_interview、phone_screen、first、second、third、final、hr、superday、assessment_centre、group、other。final 表示「终面或 HR 面」还没细分 |
| roundLabel | 字符串，可空 |
| roundSeq | 整数，至少 1，默认 1。同一投递同一轮次的第几次 |
| date | "YYYY-MM-DD" 或 null |
| time | "HH:mm" 或 null。date 为空时 time 必须为空 |
| timezone | IANA 时区字符串，默认取浏览器时区 |
| durationMin | 整数或 null |
| format | video、phone、onsite、one_way_video、ai、other，或 null |
| language | zh、en、mixed，或 null |
| status | unscheduled（待安排）、scheduled（待进行）、done（已完成）、cancelled（已取消） |
| outcome | pending、passed、rejected、withdrawn、unknown，默认 pending |
| selfRating | 1 到 5 的整数，或 null |
| summary | 字符串 |
| strengths、improvements、nextSteps | 字符串数组 |
| source | manual、auto、import |
| syncKey | 字符串或 null。只有 auto 和 import 有 |
| createdAt、updatedAt | ISO 时间字符串 |
| version | 整数，每次写入加 1 |

问题 question：

| 字段 | 类型和规则 |
| --- | --- |
| id、interviewId | 字符串 |
| recordId | 冗余一份，方便题库按公司筛选 |
| order | 整数 |
| text | 非空字符串 |
| category | self_intro、motivation、resume、behavioral、technical、case、english、reverse、other |
| categoryLabel | 字符串，可空。category 为 other 时可写自定义题型名 |
| answerSummary | 字符串 |
| betterPoints | 字符串数组 |
| rating | strong、solid、improve、missed，或 null。null 表示不评 |
| reason | 字符串 |
| source | manual、ai、import |
| lineRange | [开始行号, 结束行号] 或 null。阶段 3 之后才会有 |
| uncertain | 布尔值，默认 false |
| tags、editedFields | 字符串数组 |
| createdAt、updatedAt、version | 同面试 |

同步日志 interviewSyncLog：按 syncKey 存 { reason, interviewId, at }。reason 是 auto、manual_exists 或 import。

转写和复盘记录：本阶段只按 framework 写校验函数，增删改放到阶段 3 和阶段 4。

校验方式跟现有 model.js 一致：写入时严格校验，不合法就拒绝写入并返回原因。

### 3. 新增的串行写入操作（src/storageMutations.js）

| 操作 | 说明 |
| --- | --- |
| interview.create | 校验、补默认值、version 为 1 |
| interview.patch | 带 baseVersion；版本对不上返回冲突，不写 |
| interview.delete | 默认连同它的问题一起删 |
| question.create、question.patch、question.delete | patch 同样带 baseVersion |
| interviews.importFromRecords | 历史导入，见第 5 节 |
| interviews.detachRecord、interviews.deleteByRecord | 给阶段 2 的「删除投递记录时一起删还是保留」用，本阶段只提供，不接到删除流程 |

删除投递记录的现有流程本阶段不改。

另外提供读取函数：按投递列出面试、按条件列出面试和问题、nextRoundSeq(recordId, round)。

### 4. 投递进度自动建面试（src/interviews/sync.js）

对应关系，只认投递记录的 status，不认看板列（看板的 interview、assessment 是列 key，不是 status）：

| 投递 status | 做什么 |
| --- | --- |
| first_interview | 自动建 round = first |
| second_interview | 自动建 round = second |
| final_interview | 自动建 round = final，roundLabel 留空；不推断是第三轮，也不推断是 HR 面 |
| oa、applied、offer、rejected、withdrawn、on_hold | 不建，也不改任何已有面试 |

什么时候触发：

- record.create 时 status 在上表的三个面试状态里。
- record.patch 时 status 有变化，并且新 status 在三个面试状态里。
- 在同一个队列任务里，投递记录写成功之后再做同步。

什么时候不触发：

- records.replace（导入、替换、恢复备份）和恢复点回滚。
- 任何导入流程。如果 Excel 或 JSON 导入内部也调用 record.create，加一个来源标记让它跳过同步。请先查清楚导入走的是哪些操作。

同步步骤：

1. round 按上表取；syncKey 是「投递 id:round」，比如 rec_123:first。
2. interviewSyncLog 里已经有这个 syncKey：结束。
3. 这条投递已经有同一 round 的面试，不管 source、status、roundSeq：写日志 reason = manual_exists，结束。
4. 否则新建面试：status = unscheduled，outcome = pending，date 和 time 为空，roundSeq = 1，source = auto，带 syncKey；同时写日志 reason = auto。
5. 面试和日志尽量在同一次存储写入里完成。
6. 同步出错时，投递记录照常保存成功，只记录错误；日志没写，以后进度再变时可以重试。

始终不做：

- 不用 statusHistory 的 date 当面试时间，那是改状态的时间。
- 不用 nextActionDate 当面试时间，那是跟进日期。
- 不根据投递进度修改面试的 status 或 outcome。
- 进度退回时不删面试。

同类轮次：自动同步只会建 roundSeq = 1 的那一场。同一投递真有第二次同类轮次时，由阶段 2 的「再加一场」手动建，roundSeq 用 nextRoundSeq 取。改期不算新一场，直接改原来那条的时间。

### 5. 历史导入

- buildImportCandidates(records, interviews, syncLog)：纯函数。对每条投递，按 statusHistory 和当前 status 里出现过的三个面试状态，每个轮次列一条候选；已有同一 round 的面试、或 syncLog 里已有这个 key 的，不列。候选只带 recordId、round 和来源状态，不带日期。
- 投递进入过某一轮，只说明它到过这个阶段，不说明面试真的举行了。比如从一面改成自己撤回，那场一面可能取消了。所以不按进度推断，每条候选都由用户在导入预览里选：

  | 用户的选择 held | 新建的面试 |
  | --- | --- |
  | happened（举行了） | status = done，outcome = unknown |
  | not_yet（还没举行） | status = unscheduled，outcome = pending |
  | cancelled（取消了） | status = cancelled，outcome = unknown |
  | skip（跳过） | 不建，也不写日志 |

- 没有默认值：每条候选都必须带 held，缺了就整批拒绝写入并返回哪几条没选。界面可以提供批量设置，但不能预先替用户选好。
- interviews.importFromRecords(带 held 的候选)：写入前逐条再查一次去重；按上表新建 source = import 的面试，date 和 time 为空；只改面试自己的数据，不改投递记录。除了 skip，每条写日志 reason = import。
- 只有用户在阶段 2 的界面里点「从投递记录导入」并勾选后才调用；不经过 records.replace；上线时不自动批量导入。

### 6. 备份、导入和恢复点

- 完整 JSON 备份加入第 1 节的 6 个键；API Key 和 AI 设置照旧不进备份。
- JSON 导入：预览里显示面试和问题的数量；导入面试数据不触发同步。旧备份里没有面试键时，不清空现有面试数据，并在预览里说明。
- 恢复点包含面试相关的键。
- Excel 导入导出不变，只含投递记录。

### 7. 迁移

- 第一次读取时，键不存在就初始化为空，并写入 interviewsSchemaVersion = 1。
- 读到比 1 更高的 schemaVersion：只读不写，并提示需要升级扩展，避免旧版本覆盖新数据。

### 8. 单元测试（Node 内置测试）

模型：
- 合法和不合法的面试、问题；所有枚举；date 为空时 time 必须为空；roundSeq 至少 1。

进度同步：
1. 已投递改成一面：新建一条 auto 面试，round = first，时间为空，status = unscheduled。
2. 一面再保存一次一面：不新建。
3. 一面、二面、再改回一面：不会再建第二条一面。
4. 已经手动建过 first：改成一面时不新建，日志 reason = manual_exists。
5. 用户删掉自动建的一面，之后进度离开再回到一面：不重建。
6. 改成 final_interview：round = final，roundLabel 为空。
7. 已投递直接改成 final_interview：只建 final，不补一面和二面。
8. oa、offer、rejected、withdrawn、on_hold：不建；已有面试的 status 和 outcome 不变。
9. record.create 时 status 就是一面：新建。
10. records.replace 带入一批面试阶段的投递：一条面试都不建。
11. statusHistory 的 date 和 nextActionDate 都不会写进面试时间。
12. 同步出错：投递记录仍然保存成功。
13. nextRoundSeq：同一投递已有一面时返回 2。

历史导入：
- 候选去重正确，候选里不带日期，也不带推断出的 status。
- 四种 held 分别得到第 5 节表里的 status 和 outcome；skip 不建、不写日志。
- 投递从一面改成 withdrawn：候选照常列出，不会自动变成已完成。
- 有候选缺 held：整批拒绝，一条都不写，并返回缺的是哪几条。
- 导入后 source = import、时间为空、日志 reason = import；重复调用不重复建。

存储和备份：
- patch 版本冲突时不写；删除面试连同问题一起删。
- 备份导出包含 6 个键、不含 API Key；导入新旧两种备份；恢复点包含面试键；Excel 导出结果不变。

迁移：
- 空数据初始化；更高 schemaVersion 时只读不写。

### 阶段 1 验收

- 新增单元测试全部通过，并列出用例名。
- 全部现有测试通过，数量不少于阶段 0。
- 用虚构资料在真实扩展里手动验证三件事：在记录表把一条投递从已投递改到一面，存储里出现一条 auto 面试；改回已投递再改到一面，不重复；恢复一份备份，不新增面试。
- PROJECT_MEMORY 和 CHANGELOG 记下阶段 1 完成的内容、新增的存储键和操作。
- 没有任何界面改动。

## 汇报格式

每个阶段结束后，给用户一份简短汇报：

- 改了哪些文件；
- 新增了哪些操作和函数；
- 各类测试的数量和结果；
- 没做完的、和本文不一致的、或需要用户决定的地方。
