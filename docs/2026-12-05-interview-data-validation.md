# 面试数据层阶段 1 验收记录

2026-12-05，在 Windows、Node.js 24.16 和隔离的 Chrome 158 配置中验收。测试使用虚构投递。三份既有招聘表单样本已清理，仅在仓库外用于离线识别回归。

## 验收结果

| 测试 | 结果 |
| --- | --- |
| 单元 | 507 项通过，其中阶段 1 新增 55 项。失败、取消和跳过均为 0 |
| 浏览器 | 151 项通过，覆盖基础 37、岗位识别 15、组件 46、选项 14、日期 5、分区与上下文 34 |
| 侧栏界面 | 55 项通过 |
| 数据、Excel 与备份界面 | 12 条具名检查通过。该脚本末行的固定汇总为 13 |
| 真实 Chrome 扩展 | 19 项通过，其中 4 项覆盖面试进度和备份。另有 HTTP 上下文 11 项、截图 7 项通过 |
| 历史表单 | 3 份样本逐页验证，题目、所属分区、重复分组和控件类型四项均为 100% |
| 性能 | 2 种布局从 60 个字段增至 300 个字段，扫描与变化检查耗时最高增长 6.6 倍，通过原有 12 倍阈值。4 倍 CPU 降速下的日期操作 9 项通过 |

浏览器回归中断前已完成基础与岗位识别两组，其余四组分别完整重跑。

## 从记录页到恢复点

1. 在真实扩展的投递记录表，将一条虚构投递从「已投递」改成「一面」。后台建立一场待安排面试，日期、时间均为空。
2. 把同一条投递改回「已投递」，再进入「一面」。读回的面试 ID 和内容与第一次一致。
3. 用现有备份页面恢复一份没有面试数据的旧格式文件。投递进入文件指定的二面，原来的一面及其同步日志完整保留，面试数量保持不变。
4. 将 21 MiB 的虚构面试摘要导出为新版 JSON，通过原生文件选择和导入前恢复点分别还原，核对长度和末尾标记。

[真实扩展验收脚本](../application-tracker-extension/scripts/extension-tests.mjs) · [存储键、队列操作与现阶段边界](PROJECT_MEMORY.md#面试数据层阶段-1)

## 新增单元用例

### 面试、问题与转写模型（12 项）

- 面试草稿生成独立 ID、版本和本地时区，保留仅日期与跨时区信息
- 面试所有轮次、形式、语言、状态、结果、自评枚举可保存
- 面试拒绝错误枚举、非法日期时间、时区、轮次序号、可空整数和列表
- 创建时拒绝伪造的系统字段，读取完整实体时严格校验版本与时间戳
- 手动面试没有同步键，自动和导入面试脱离投递或细化轮次后可保留原始键
- 同步日志校验来源、原始轮次、面试 ID 和写入时间
- 面试和问题的数组与输入隔离，可空评级与问题自定义题型保留
- 问题接受全部题型、评级、来源，拒绝无题干、主体和非法行号
- 转写保留说话人、行号、可空时间及结构化听悟导读，兼容四种来源
- 转写拒绝错误来源格式、错误行号、说话人、负时间和导读未知字段
- 复盘校验运行中、成功、失败、取消四种状态与来源行号上限
- 复盘拒绝矛盾的执行结果、未知嵌套字段、非法题型或评级

[测试源码](../application-tracker-extension/test/interviewModel.test.js)

### 串行读写、迁移和版本冲突（11 项）

- first interview read initializes exactly six keys and repeated lists never fetch transcript bodies
- partial interview schema initialization preserves surviving stored entities
- malformed interview containers and invalid schema versions cannot be replaced by empty state
- newer interview schemas allow read-only lists and block all writes or migration
- manual interview creation validates the linked record and rejects forged auto provenance
- queued manual interviews allocate different round sequences within the same application
- strict optimistic interview and question patches leave later edits untouched
- question creation derives the application from its interview and rejects inconsistent links
- interview reassignment propagates question links and their versions in one write
- detach and cascade delete preserve unrelated interviews and historical sync tombstones
- interview filters and question bank filters respect each interview and explicit null values

[测试源码](../application-tracker-extension/test/interviewStorage.test.js)

### 进度同步与历史导入（15 项）

- 进度从已投递改成一面，生成待安排面试并忽略跟进日期和状态更新时间
- 并发保存同一状态以及一面、二面、一面往返只各建一场
- 手动创建过同轮次时仅写入已存在的标记
- 缺失的同步日志补记已有自动面试后仍能完整备份
- 删除自动创建的面试后再回到一面不会重建
- 新建一面投递立即同步；直接跳到终面仅建 final 且不细分 HR
- 六种非面试进度不创建面试或改写已有面试结果
- 面试写入失败后投递仍已保存，重新进入该轮时可以重试
- 历史候选只含轮次和来源状态，撤回、重复历史和已有日志均正确处理
- 面试数据来自新版时仍可保存投递，自动同步和历史导入均保留新版数据
- 旧时间线文本仍可读取，损坏的单条时间线保留当前轮次
- 批量替换不触发同步，历史导入按四种明确选择写入并去重
- 漏选面试是否举行时返回缺失轮次，整批均不写入
- 导入前重新核对投递与已有面试，过期或伪造候选不建面试
- 恢复点和备份预览使用面试版本，回滚不会根据投递状态补建面试

[测试源码](../application-tracker-extension/test/interviewSync.test.js)

### 备份校验与合并（11 项）

- v4 backups round-trip all six interview stores without exporting AI settings
- old v2 and v3 backups keep every local interview store in merge and replace
- v4 rejects incomplete files, invalid stores and unsupported future interview schema versions
- backup validation rejects broken parent links, duplicate round slots and contradictory logs
- recovery preserves detached meetings, historical sync keys, missing record IDs and gaps in round numbers
- a merge keeps the local synchronized meeting and cannot resurrect a locally deleted one
- new questions added by backup merge follow a locally detached parent and colliding transcripts remain local
- valid synchronized legacy record IDs with line breaks survive backup and restore
- different manual meetings with colliding round sequences both survive and repeated merges stay stable
- an automatic interview overlapping a local manual round cannot attach its questions to that local meeting
- same-ID transcripts with changed evidence do not acquire reviews or questions based on the other text

[测试源码](../application-tracker-extension/test/interviewBackup.test.js)

### 大备份与恢复点传输（6 项）

- small downloads use the original backup; large downloads use one credential-free storage snapshot
- large v4 file preview and restore use only the local extension blob URL
- blob transport rejects external origins, malformed IDs and mixed sources before fetching
- v3 files above the old 20 MB limit still fail before writing
- a changed file or restore mode invalidates confirmation and keeps the old recovery point
- recovery metadata stays small and a changed recovery point with the same timestamp must be previewed again

[测试源码](../application-tracker-extension/test/backupTransport.test.js)
