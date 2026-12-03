# 面试复盘板块 Framework（v0.1）

更新：2026-12-03。本文件根据共享文档《面试复盘板块 Framework（v0.1）》整理，两张图改用文字描述，样本日期以格式说明代替。字段名和枚举值和 interview-review-phase-0-1.md 一致。

## 目标和范围

第一版在现有扩展里加一个「面试」板块：每条投递下记录多轮面试和被问的问题，导入转写后用 AI 生成复盘，并在概览里看到近期面试和待复盘的面试。

第一版做（笔试不纳入）：

- 面试记录：一条投递可以有多轮，比如 AI 面、一面、二面、终面、Superday、AC。
- 自动同步：投递进度改成面试轮次时，自动建一条面试；公司和岗位直接读投递记录，不复制。
- 问题和回答：每轮记问题、回答要点、评级和改进思路。
- 转写导入：导入听悟导出的原文 docx，导读 docx（摘要、章节、问答回顾）可选；也支持粘贴和 CapsWriter 的 txt、srt、json。导入后标出哪个说话人是「我」。
- AI 复盘：默认关闭，每次确认后才发送转写；结果先进预览，勾选后才写入。
- 概览和题库：近期面试、待复盘、每轮的场数和结果；题库跨面试可搜索，按题型和评级筛选。

第一版不做：

- 不上传、不保存音频，不收听悟的 PDF 和 SRT，也不接听悟 API，这些放到后续阶段。
- 不自动改投递进度：新建面试时只提示「同步为一面？」，用户确认才改；进度变成 Offer 或终止时，也不自动改面试结果。
- 不做练习状态（待练、已练）。
- 不做云同步和提醒通知，也不把面试回答自动存进网申的问答记忆。
- Excel 导入导出不变，仍只含投递记录。

## 和现有项目怎么接

面试板块只读写自己的存储键，通过三处接入现有扩展：用 recordId 关联投递记录，写入走后台串行队列，数据进 JSON 备份。公司和岗位不复制，显示时直接读投递记录；投递进度变成面试轮次时，后台自动建一条面试。

AI 用单独的接口配置和开关，服务以后再选；交互沿用「识别、核对预览、一次确认」的做法。

文档里的架构图，用文字说就是：

- 新增部分：面试记录（轮次、时间、问题；单独页面里有概览、列表、题库），导入转写，AI 复盘，预览勾选。
- 外部：听悟或 CapsWriter 导出的文件进入「导入转写」；AI 服务用单独的 API 配置，只在用户确认后发送。
- 现有扩展：投递记录（面试按 recordId 关联，进度变了自动建面试），后台串行写入队列 src/storageMutations.js，本地存储 chrome.storage.local（新增五个键），JSON 备份（加入面试数据，Excel 仍只含投递）。
- 网申助手（扫描、匹配、填写）这次不改动。

## 投递进度怎么同步

只认投递记录的 status，不认看板列；只有三个面试状态会自动建面试，时间一律先空着。看板的 interview、assessment 是列 key，不是 status，同步时不用。

| 投递 status | 面试板块怎么做 |
| --- | --- |
| first_interview | 自动建 round = first（一面） |
| second_interview | 自动建 round = second（二面） |
| final_interview | 自动建 round = final（终面或 HR 面），填时间时让用户选；不推断是第三轮 |
| oa | 不建：笔试不纳入；如果其实是 AI 面，用户在记录卡上手动建 |
| applied、offer、rejected、withdrawn、on_hold | 不建，也不改已有面试的结果 |

触发范围：

- 触发：record.create 或 record.patch 把 status 改成上面三个面试状态之一，并且和原来的不同。在同一个队列任务里，记录写成功后再建面试。
- 不触发：records.replace（导入、替换、恢复备份）和恢复点回滚；任何导入流程即使内部调用 record.create，也要带来源标记跳过同步。
- 时间：不用 statusHistory 的 date，那是改状态的时间；也不用 nextActionDate，那是跟进日期。

去重和同类轮次：

- 自动建的面试带 syncKey，由投递 id 加轮次组成，比如 rec_123:first。建过的 syncKey 记进 interviewSyncLog；进度再改回来，或者用户删了这条，都不会再建。
- 这条投递已经有同一轮次的面试，不管手动还是自动建的，就不再自动建，只把 syncKey 记进日志，reason = manual_exists。
- 同一投递真有两次同类轮次，比如换组重面一面：自动同步只建第一次；第二次由用户点「再加一场」手动建，roundSeq 记 2，显示「一面（第 2 次）」，原因可以写在 roundLabel。改期不算新一场，直接改原来那条的时间。
- 进度退回：不删面试，也不改面试状态。

历史投递导入：

- 用户在面试页点「从投递记录导入」才扫描：按每条投递的 statusHistory 和当前 status 列出经历过的面试轮次；已经有面试或已在同步日志里的不列。
- 每条候选都要用户选这场面试的情况。不设默认值，可以批量设置。投递进入过某一轮只说明到过这个阶段，比如从一面改成自己撤回，那场一面可能取消了，所以不替用户推断。

  | 用户的选择 held | 新建的面试 |
  | --- | --- |
  | happened（举行了） | status = done，outcome = unknown |
  | not_yet（还没举行） | status = unscheduled，outcome = pending |
  | cancelled（取消了） | status = cancelled，outcome = unknown |
  | skip（跳过） | 不建，也不写日志 |

- source 记为 import，时间为空；走单独的 interviews.importFromRecords 操作，不经过 records.replace。

## 数据结构

新增四类数据，都存在 chrome.storage.local，用 recordId 关联现有投递记录；转写单独存一个键，列表页不用读它。

面试 interview：

| 字段 | 说明 |
| --- | --- |
| id、recordId | 面试 ID；关联的投递记录，null 表示未关联 |
| round、roundLabel | 轮次：AI 面 ai_interview、电话初筛 phone_screen、一面 first、二面 second、三面 third、终面或 HR 面 final、HR 面 hr、Superday superday、AC assessment_centre、群面 group、其他 other；自定义名称 |
| roundSeq、syncKey | 同类轮次的第几次，默认 1；自动建和历史导入时的去重键，手动建为空 |
| date、time、timezone | 日期 "YYYY-MM-DD"，可空，自动建的面试先空着；时间 "HH:mm"，日期为空时时间必须为空，只有日期就不补；时区默认取浏览器 |
| durationMin、format、language | 时长（分钟）；形式：video、phone、onsite、one_way_video、ai、other；语言：zh、en、mixed |
| status | 待安排 unscheduled、待进行 scheduled、已完成 done、已取消 cancelled。待安排是还没填时间的 |
| outcome | 待定 pending、通过 passed、未通过 rejected、主动放弃 withdrawn、不清楚 unknown |
| selfRating、summary、strengths、improvements、nextSteps | 自评 1 到 5；总结；亮点；待改进；下一步，后三个是字符串数组 |
| source | manual 手动、auto 进度触发、import 历史导入 |
| createdAt、updatedAt、version | ISO 时间；version 每次写入加 1，用于冲突检查 |

问题 question：

| 字段 | 说明 |
| --- | --- |
| id、interviewId、recordId、order | recordId 冗余一份，方便题库按公司筛选 |
| text、category、categoryLabel | 问题原文；题型，见「AI 复盘」一节；category 为 other 时的自定义题型名 |
| answerSummary、betterPoints | 我的回答要点；改进要点（字符串数组） |
| rating、reason | 评级：亮 strong、稳 solid、改 improve、漏 missed，不评为 null；理由 |
| source、lineRange | 来源：manual、ai、import；在转写里的行号范围 [开始, 结束]，可空 |
| uncertain | AI 拿不准的题，默认 false |
| tags、editedFields | 标签；用户改过的字段，重新生成复盘时不覆盖 |
| createdAt、updatedAt、version | 同面试 |

转写 transcript：

| 字段 | 说明 |
| --- | --- |
| id、interviewId | 一场面试先只存一份，重新导入要确认替换 |
| source、fileName、fileFormat | 来源：tingwu、capswriter、paste、other；原始文件名；原始格式：docx、txt、srt、json、paste，听悟只收 docx |
| lines | 统一成 {n, speaker, startMs, endMs, text} 的行。n 从 1 开始；speaker 是原始标签，比如「发言人1」；说话人和时间都可空，CapsWriter 的文件没有说话人 |
| speakerMap | 原始说话人标签对应到 me、interviewer、other，比如 {发言人1: me, 发言人2: interviewer} |
| guide | 听悟导读，可选，结构见下 |
| importedAt、charCount | 导入时间；清洗后的字数 |

guide 的结构：

- keywords：字符串数组。
- fullSummary：一段文字。
- chapters：{startMs, title, summary} 的数组。
- speakerSummaries：{speaker, summary} 的数组。
- qaReview：{askSpeakers, question, answerSpeakers, answer} 的数组。发言人用数组，因为会出现「发言人1、发言人2」。

复盘记录 reviewRun：

| 字段 | 说明 |
| --- | --- |
| id、interviewId、transcriptId | 关联的面试和转写 |
| provider、model、promptVersion | 用了哪个 AI、哪个模型、哪版提示词 |
| baseVersion | 发送时面试的 version，用来识别迟到结果 |
| status、sentAt、finishedAt | running、succeeded、failed、cancelled；发送和结束时间 |
| output、acceptedIds | 校验后的 JSON，格式见「AI 复盘」；用户勾选写入的条目 |
| error | 失败原因，可空 |

同步日志 interviewSyncLog：按 syncKey 存 {reason, interviewId, at}，reason 是 auto、manual_exists 或 import。

存储键：interviews、interviewQuestions、interviewTranscripts、interviewReviewRuns、interviewSyncLog，外加 interviewsSchemaVersion = 1。

容量：chrome.storage.local 默认上限约 10 MB，转写是最大的一块。所以第一版就申请 unlimitedStorage 权限，设置页仍显示已用空间。

## 页面和交互

新建一个单独的扩展页面 interviews.html，分概览、面试列表、题库三个视图；面试详情从列表进入，投递记录卡上的「+ 面试」也跳到这里。布局见 docs/design/interviews-layout.html。

| 视图 | 显示什么 | 主要操作 |
| --- | --- | --- |
| 概览 | 近 14 天的面试和倒计时，时间待定的排最上面；已完成但没复盘的面试；每轮的场数和结果 | 点进详情，填时间，导入转写 |
| 面试列表 | 公司、岗位、轮次、日期、形式、结果、复盘状态；可按公司、投递类型、轮次、结果、日期筛选 | 新建、编辑、删除 |
| 面试详情 | 顶部是公司、岗位、轮次、时间、结果和「查看投递记录」；下面是总结、问题、转写 | 加问题、导入转写、生成复盘 |
| 题库 | 所有面试的问题，按题型分组，可搜索；同一题被哪些公司问过 | 按题型和评级筛选、改回答要点 |

投递记录卡和记录详情各加一个「+ 面试」入口，并显示最近一轮的小标签，比如「二面 12/05」；记录管理页的导航里也加一个「面试」链接。

流程一：新建面试

1. 在投递记录卡点「+ 面试」，打开面试页面并带入公司和岗位；也可以在面试列表里搜索并选一条投递。
2. 填轮次、日期、形式、语言，时间可以先空着。
3. 保存后提示「是否把投递进度改为一面？」，用户确认才改。

流程一 B：投递进度触发自动建

1. 在投递记录里把进度改成面试类的状态，比如一面。
2. 后台串行队列处理这次修改时，按对应表找到轮次；这条投递还没有这一轮，就建一条面试，状态是待安排。
3. 概览「接下来」最上面显示这条，标「时间待定」，点「填时间」补全。

对应表、触发范围和去重规则见「投递进度怎么同步」。

流程二：导入转写

1. 在面试详情的「转写」区导入听悟的原文 docx，导读 docx 可选，一起导入；也可以粘贴，或导入 CapsWriter 的 txt、srt、json。
2. 自动识别格式：原文按「发言人N 时间」切段；导读拆成摘要、章节、发言总结、问答回顾。
3. 预览前 20 段、说话人数和字数；把说得最多的人预选为「我」，用户确认。
4. 原文开头的日期时间和最后一段的时间，分别作为面试日期和时长的建议值，确认才填。
5. 没开 AI 时，从面试官的问句和问答回顾里列出候选问题，勾选后才存进问题列表。

流程三：生成 AI 复盘

1. 点「生成复盘」，弹窗列出要发送的内容：转写全文、公司、岗位，以及可选的 JD 摘要；面试官姓名可以先换成「面试官」。
2. 确认后发送，进行中可以停止。
3. 结果进入预览：每道题可勾选、可修改，总结单独勾选。
4. 点「写入」才保存；这次写入的内容可以一键撤销。

从听悟导出样本看到四点：

- 问答回顾是改写过的，多用第三人称，提问人也会标错：只当候选，原文才是依据。
- 说话人分离会把短句切给另一个人，比如 02:40 到 02:49 的一句话被拆成三段：解析时照原样保留，复盘时要能容忍。
- 专有名词会转错，比如 VAT 写成了 VIT：复盘可以给出更正，原文不改；以后接听悟 API 可以用热词表。
- 听悟能导出 PDF、docx 和 SRT，第一版只收 docx，原因见下一节。

## 听悟文件怎么解析

第一版只收 docx：原文 docx 必选，导读 docx 可选。下表按听悟样本比较三种导出格式。

| 文件 | 里面有什么 | 怎么解析 |
| --- | --- | --- |
| 原文 docx | 说话人、mm:ss 时间、带标点的段落 | 每段是一行「发言人N   mm:ss」加一段正文，按说话人行切段；样本 56 段都是这样 |
| 导读 docx | 标题、日期行和五个小节 | 按小节标题的文字切开：关键词、全文摘要、章节速览、发言总结、问答回顾 |
| 原文 SRT | 277 条字幕，每条一行，时间精确到毫秒 | 不收：没有说话人，也没有任何标点 |
| 原文 PDF | 和原文 docx 内容一样 | 不收：要内置 pdf.js，跨页断开的段落还要自己接 |

原文的细节：

- 说话人行：「发言人N」和时间之间是三个空格，正则用 `\s+` 兼容；超过一小时的时间格式还没见过，先兼容 h:mm:ss。
- 每段只有一段正文；空段落是分隔，直接跳过；17 段正文末尾有空格，要去掉。
- 同一个人连续两段，比如 06:04 和 06:27：保留两行，拆问答时当成同一次回答。
- 时长建议值取最后一段的开始时间，样本是 17:52，所以显示「约 18 分钟」。
- 只读 word/document.xml，不读 docProps：原文 docx 的自定义属性里有一串 135 位的编码，像追踪 ID，不存也不发。
- 规模参考：18 分钟的面试，正文约 6,600 字。

导读的细节：

- 导读开头形如 `YYYY年MM月DD日 HH:mm` 的日期行，作为面试日期和时间的建议值。
- 关键词按「, 」拆开；全文摘要是一整段。
- 章节速览：一行「mm:ss 标题」，下一段是章节内容。发言总结：一行「发言人N」，下一段是总结。
- 问答回顾：「发言人X 问：」配下一行「发言人Y 答：」。X、Y 可能是「发言人1、发言人2」这种多人标签，样本 15 组里有 2 组。
- 只认文字规律，不认样式 ID：样本里的样式 ID 是 a7、ab 这种自动生成的，以后可能会变。

清洗：

- 先去掉零宽字符（U+200B、U+200C、U+200D、U+2060、U+FEFF）。SRT 第 34 条里藏了 2,048 个，看起来像隐形水印；样本里只有 SRT 有，但所有输入都先清洗，不然字数统计和发给 AI 的内容都会被撑大。
- 粘贴的文字和 CapsWriter 文件没有说话人，导入后由用户或 AI 判断谁在说话。
- 以后如果要算语速和停顿，再考虑把 SRT 的精确时间和原文段落对齐。
- docx 和 xlsx 都是压缩包里的 XML：如果现有 Excel 功能已经带了解压库，就直接复用；没有的话加一个很小的库，比如 fflate。

## AI 复盘

复盘用单独的 AI 接口配置和开关，服务和模型以后再选，默认关闭；返回固定格式的 JSON，校验通过才进预览。

接口按 OpenAI 兼容的 Chat Completions 格式做，Base URL、模型名和 Key 都能配置，以后选哪家服务都能接。

发送什么：

- 转写：每行编号，写成「【12】面试官: 内容」，方便结果指回原文。
- 面试信息：公司、岗位、轮次、语言。
- 可选：JD 摘要，用户勾选才发。
- 不发：个人资料、问答记忆、其他面试的内容，以及听悟导读。

返回格式：

```json
{
  "questions": [
    {
      "order": 1,
      "question": "Why do you want to join our audit team?",
      "category": "motivation",
      "answerSummary": "提到了培训体系和行业接触面",
      "rating": "improve",
      "reason": "没有讲为什么是这家公司",
      "betterPoints": ["结合自己的实习经历", "说出这家公司的一个具体服务或客户行业"],
      "lineRange": [12, 18],
      "uncertain": false
    }
  ],
  "overall": {
    "strengths": ["专业题回答结构清楚"],
    "improvements": ["行为题缺少结果和数字"],
    "nextSteps": ["准备两个 STAR 案例"]
  }
}
```

题型 category：自我介绍 self_intro、求职动机 motivation、简历深挖 resume、行为题 behavioral、专业题 technical（会计、审计、税务、估值）、案例和商业意识 case、英文表达 english、反问 reverse、其他 other。用户可以加自己的题型，写在 categoryLabel。

评级和提取规则：

- 亮：可以直接复用。稳：合格，没有明显问题。改：方向对，但缺结构、例子或数字。漏：没答上、跑题或答错。不评的题 rating 为 null。
- 行为题按 STAR 检查情境、任务、行动、结果，并看有没有具体数字。
- 英文回答只评内容和结构，不评发音，因为转写看不出发音。
- 只从转写里提取问题，不编造；拿不准的标 uncertain，在预览里提醒。
- 说话人可能标错，短句尤其多：判断谁在提问要看内容，不能只看标签。
- 专有名词转错时，question 写更正后的版本，原文靠 lineRange 指回。

校验：返回不是合法 JSON、题型或评级不在列表里、行号越界，都算失败，提示重试，不写入任何内容。第一版给转写设一个字数上限，超出就提示；自动分段放到后续。

## 保护规则

沿用现有扩展的原则：AI 只给建议，写入要用户确认，用户自己的改动永远优先。

- 所有写入都走后台串行队列；每条面试带 version，保存时版本对不上就提示冲突，不覆盖。
- 迟到结果：发送后用户改过面试或问题，结果只进预览，不自动合并；面试被删就丢弃结果。
- AI 写入的问题标 source = ai；用户改过的字段记进 editedFields，重新生成复盘时不覆盖。
- 听悟问答回顾里的题只做候选，必须勾选确认；原文是唯一依据。
- 删除投递记录时，问用户「一起删除这 N 场面试」还是「保留为未关联」。
- 只有日期就不补时间；时间按用户填的本地时间和时区存，不做推算。
- 隐私：不存音频；转写只在本机；发送前展示内容并确认。
- 复盘用的 API Key 单独保存，和网申的分开，同样不进备份。
- 导入备份时预览面试和问题的数量，冲突沿用现有的恢复点机制。
- 自动建面试只在后台串行队列里做：同一条投递、同一轮只建一条；从面试页手动建的、进度来回改，都不会重复。
- 只建不删：进度改回去或改成终止，已有的面试不动；也不根据进度去猜面试结果。
- 历史投递要用户点「从投递记录导入」才扫描，每条由用户确认是否实际举行过再建，不自动批量建。

## 代码结构建议

新代码放在独立目录，只通过存储层和消息跟旧模块打交道；网申助手的扫描、匹配、填写代码不动。

| 模块 | 作用 |
| --- | --- |
| src/interviews/model.js | 字段定义、枚举、校验、默认值、schemaVersion |
| src/interviews/storage.js | 增删改查，全部经 src/storageMutations.js 串行写入；备份的读写 |
| src/interviews/sync.js | 投递进度变化时自动建面试、去重；历史导入的候选和写入 |
| src/interviews/transcriptParser.js | 解析听悟的 docx、CapsWriter 的 txt、srt、json，识别说话人和时间戳；docx 要先解压 |
| src/interviews/review.js | 拼提示词、调用单独配置的 AI 接口、校验 JSON、生成预览 |
| src/interviews/stats.js | 概览统计：近期面试、待复盘、每轮的场数和结果 |
| 面试页面 UI | 单独的扩展页面 interviews.html，目录按现有结构定；MV3 不允许内联脚本，脚本放单独的 .js 文件 |
| 单元测试 | 模型、解析、统计、复盘校验，用 Node 内置测试 |
| Playwright 用例 | 新建面试、导入转写、复盘预览和写入、撤销 |

路径只是建议，以现有源码目录为准。解析器的测试用真实导出样本做 fixture，先清理掉个人信息。

## 分阶段计划和验收

每个阶段单独交给 Codex，过了关口再开下一个；每个阶段结束都要跑全部现有测试，并更新 PROJECT_MEMORY 和 CHANGELOG。

| 阶段 | 内容 | 验收关口 |
| --- | --- | --- |
| 0 准备 | 合并 Git 仓库并推送，更新 PROJECT_MEMORY 和 CHANGELOG | 现有测试全部通过，仓库已推送 |
| 1 数据层 | model、storage、备份、迁移和进度同步，配单元测试 | 增删改、同步、备份导入导出的单元测试通过 |
| 2 基础页面 | 单独页面：新建、列表、详情、手动加题、历史导入预览；记录卡加「+ 面试」入口 | Playwright 跑通新建、编辑、删除 |
| 3 转写导入 | 解析听悟 docx 和 CapsWriter 文件，标出说话人 | 真实听悟和 CapsWriter 样本都解析正确 |
| 4 AI 复盘 | 发送确认、JSON 校验、预览写入、一键撤销 | 迟到结果、冲突和撤销的测试通过 |
| 5 概览和题库 | 近期面试、待复盘、按轮次统计、题库筛选 | 用 3 场真实面试完整走一遍 |
| 后续 | 听悟 API 和录音直传、问答记忆联动、按时间戳的语速和停顿指标 | 另定 |

## 决定

- 笔试不纳入面试记录。
- 现在就申请 unlimitedStorage 权限。
- 题型先保持现在这套。
- 复盘以后单独选 AI 服务，另接一个 API，不和网申共用。
- 入口：单独的扩展页面 interviews.html，记录卡上的「+ 面试」跳过去。
- 格式：听悟只收 docx（原文必选，导读可选）；SRT 和 PDF 都不收。
- 样本：原文 docx 和导读 docx 都已确认，规则见「听悟文件怎么解析」。
- 不做练习状态（待练、已练），题库只按题型和评级筛选。
- 自动同步：投递进度改成面试轮次时自动建面试；公司和岗位直接读投递记录。
- 进度对应：first_interview 一面，second_interview 二面，final_interview 终面或 HR 面；oa 和其他状态不建。
- 历史导入：每条由用户确认面试是否实际举行，不按投递进度推断已完成。
