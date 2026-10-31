# Application Tracker

Chrome 求职投递记录与网申填写助手。当前为 2026-10-31 布局、字段/经历/记忆匹配和薪资口径修正源码；manifest/package 仍为 0.4.0。

## 本次更新

- 侧栏整理为状态行、经历对应、看一眼、没资料和直接填；异常提示在选择框下方，320/420 像素宽度已验证。
- 明确字段别名、稳定经历槽位、未知/冲突身份保护、手改答案保留，以及刷新后重新确认经历。
- 姓名记忆按题目实际语言保存和复用；仅稳定且非敏感的个人短事实默认通用，旧记忆不批量清除。
- 薪资标签与相邻公开单位共用校验，覆盖事实、记忆、跨岗位建议及 AI 入口。口径不明留空并说明，不换算币种/周期/金额单位，不以子串猜区间。
- GitHub 独立审查后继续修正：刷新身份变化暂停同类位置猜测；补邻接文本/表格/帮助中的薪资单位；拒绝丢失来源单位的裸数字；允许唯一原字面议选项，起薪不作最低金额。
- 保留统一预览后确认、只填空项、可信人工修改与撤销、条款和最终提交由用户操作。

## 本机验证

Windows Chrome 156.0.8078.74、隔离配置、虚构资料或清理页面：446 单元、151 浏览器、54 侧栏 UI、15 真实 MV3、11 HTTP MV3、7 截图检查通过；数据/备份 UI 通过（11 个命名 PASS，脚本汇总 12）；3 份清理页面的题目/分区/重复块/控件指标均 100%。
首轮候选曾有一次姓名撤销核验失败，复跑和最终整套均通过，原因未确认；未放宽断言或生产等待。真实招聘账号、真实 AI 服务尚未现场验收。

详见 [实施记录](application-tracker-extension/docs/2026-10-31-matching-and-panel.md)、[更新记录](application-tracker-extension/CHANGELOG.md)、[使用说明](application-tracker-extension/README.md)。历史设计和历史测试只代表当时状态，最新源码及 SOURCE_MANIFEST.json 对应本次公开快照。

## Claude 审查

从 [review/00_START_HERE.txt](review/00_START_HERE.txt) 和 [审查提示词](review/PROMPT_FOR_CLAUDE.txt) 开始。所有分块 TXT 从本次公开源码重新生成，保留路径、原始行号及原字节 SHA256；vendor 运行库保留原文件，不重复放入 TXT。

## 安装与开发

Chrome 加载已解压扩展时选择 application-tracker-extension。更新后刷新扩展、重开侧栏，再点识别本页。npm test 可运行单元；浏览器测试需要 Playwright 和可用 Chrome/Chromium，必要时设置 BROWSER_EXECUTABLE。
公开仓库不包含 3 份真实招聘 HTML 样本，所以 test:real-pages 以及 test:browser 中 job-info 的相关样本检查需要另行提供清理页面；缺少样本不代表源码回归。其余独立浏览器脚本保留。

## 上传范围

公开源码、运行库、虚构测试和审查材料；排除个人资料、凭据、浏览器数据、work、交付目录、备份、日志、截图、依赖、旧 dist 和真实招聘 HTML。SOURCE_MANIFEST.json 记录公开文件原字节 SHA256（不自包含该清单），.gitattributes 保留 Windows 混合换行原字节。
