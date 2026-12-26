# V书桌 VDesk

> 把资料、作业试卷、错题、笔记放进一张可以交给 AI 打理的虚拟书桌。

## 快速开始

    npm install
    npm run dev

打开终端提示的地址（默认 http://localhost:5173）。

## Windows 安装包（D21 / D26）

V书桌 VDesk 同时提供 Windows 桌面安装包（Electron + NSIS，内置 Chromium，离线可用）：

    npm run dist:win      # 构建前端 + 生成 release/VDesk-Setup-0.3.8.exe

- 安装：双击 `release/VDesk-Setup-0.3.8.exe`，可自选安装目录，自动创建桌面与开始菜单快捷方式（「V书桌 VDesk」）；卸载走「设置 → 应用」或安装目录里的 `Uninstall VDesk.exe`
- 免安装：构建目录（默认 `%TEMP%\vdesk-release\win-unpacked\`）里的 `VDesk.exe` 解压即用；构建脚本也会尝试把它复制到 `release/win-unpacked/`，若文件正被占用则跳过，可用安装包安装或用构建目录里的副本
- 数据：桌面版与网页版一致，全部写入本机 IndexedDB；AI 功能需要联网调用模型，其它模块离线可用
- 启动：窗口在进程拉起后立刻显示（暖色底 + 内联在 `index.html` 里的品牌启动页，不依赖 JS / CSS 加载），首屏渲染完成后再淡出；主题校正与回收站清理已移到首屏之后，不再阻塞界面（D23）
- 临时目录：安装 / 启动不要求系统 `%TEMP%` 一定存在或可写——安装器启动时会先创建缺失的 `%TEMP%`；应用启动早期按 `VDESK_TEMP` → `TEMP` → `TMP` → 系统 Temp → `LOCALAPPDATA/Temp` → 用户数据目录依次探测可用临时目录，自动建出或回退（D26）。因此安装在非 C 盘、系统 TEMP 指向已删除盘符时也能正常安装与启动
- 提示：安装包未做代码签名，首次运行时 Windows SmartScreen 可能提示「未知发布者」，点「更多信息 → 仍要运行」即可
- 验收：`npm run verify:desktop` 会启动打包后的应用，通过 CDP 检查 file:// 加载、界面、今日计划本地持久化、路由与控制台零错误（`artifacts/verify-report-desktop.json`）；设置 `VDESK_BROKEN_TEMP=<不存在的目录>` 可模拟系统临时目录失效，报告另存 `artifacts/verify-report-desktop-broken-temp.json`（D26）

## Android 安装包（D22）

手机端做了专门的响应式适配（< 768px 顶部栏 + 底部 6 个 tab、笔记本列表 / 详情二选一 + 编辑 / 预览标签页），同一套前端可用 Capacitor 打包为 Android APK：

    npm run icons:android # （可选）重新生成 Android 图标 / 启动图（需 Python + Pillow）
    npm run apk:build     # 构建前端 + cap sync + Gradle 打包 → release/VDesk-0.3.8.apk
    npm run verify:apk    # 校验 APK 元数据、包内资源、签名与对齐

- 安装：`release/VDesk-0.3.8.apk`（约 5.2 MB）传到手机点击安装（需允许「未知来源」），或 `adb install -r release/VDesk-0.3.8.apk`
- 注意：源码当前版本为 `0.5.0`（D42 出题/判题模型独立配置 + 新增 LFM2.5 2.6B / Phi-4-mini ONNX 本地模型，含 0.4.0 D41 计划页 Clockie 式改造与 0.3.9 的 D34 + D40），按需求尚未重新打包；`release/` 中的 0.3.8 安装包与 APK 不含 0.3.9 及之后的改动
- 图标与启动图：与桌面端一致（陶土橙圆角方块 + 白色 V）——D24 重新生成方形 / 圆形 / 自适应（Android 8+）启动器图标与各密度启动图；旧版是 Capacitor 默认青色机器人图标
- 版本与内容（D26）：APK 重新打包为 `0.2.0`（`versionCode` 3），包含 D25 指针钟面与 D24 统一图标 / 启动图
- 版本与内容（D28）：APK 重新打包为 `0.2.1`（`versionCode` 4），包含 D27 AI 读图 / 工具过程与 D28 化学式渲染；可直接覆盖安装旧版
- 版本与内容（D29）：APK 重新打包为 `0.3.2`（`versionCode` 5），包含 0.3.2 三项更新（AI 思考强度 / 答题卡与图片作答 / 手机侧栏抽屉），可直接覆盖安装旧版
- 版本与内容（D30）：APK 重新打包为 `0.3.3`（`versionCode` 6），包含 0.3.3 体验优化八项（答题卡不显示题干 / 思考强度改下拉框 / 现场命题可出非题目内容 / 导航工具只给回复链接 / 思考过程面板内部滚动 / 「+」添加上下文 / 多模型配置与对话内切换 / 工具调用不限次数），可直接覆盖安装旧版
- 版本与内容（D31）：APK 重新打包为 `0.3.7`（`versionCode` 7），包含 0.3.7 题目与 AI 体系（大题合卷题号连续 / 题库入口与一键入库 / 题目配图 / AI 工具包与权限四档 / 模型与思考强度合并输入条 / AI 出大题 / 手机端去底栏改抽屉），可直接覆盖安装旧版
- 版本与内容（D33）：APK 重新打包为 `0.3.8`（`versionCode` 8），包含时间管理首页（工作日 / 节假日可用时间、专注单项 / 多项并进、每周计划、还可以干、错题 / 试卷 / 笔记一键加入计划）、错题复习间隔当天→1/3/7/14/30 天、填空内联空与空宽、打印自动分页，以及 D32 读取降级补丁，可直接覆盖安装旧版
- 环境：Android 5.1+（minSdk 22），targetSdk 34；数据存在 WebView 的 IndexedDB，与网页版一致；AI 功能需要联网
- 构建依赖：JDK 17 + Android SDK（`platforms;android-34`、`build-tools;34.0.0`）；默认工具链路径为 `D:/android/jdk17`、`D:/android/sdk`，可用 `VDESK_JAVA_HOME` / `VDESK_ANDROID_HOME` / `VDESK_ANDROID_BUILD_DIR` 覆盖；构建在纯 ASCII 目录进行（中文路径会破坏 Gradle / aapt2）
- 签名：当前为 Android Debug 证书（可直接安装、不适合上架）；正式发布把 release keystore 放到 `build/vdesk.keystore`（配合 `VDESK_KEYSTORE_PASSWORD` 等环境变量）后重跑 `npm run apk:build` 即自动打 signed release 包
- 验收：`artifacts/verify-report-apk.json`（aapt2 元数据、包内 assets/public、apksigner 验签、zipalign）；界面本身由 `verify:d22` / `verify:d22b` 在 390×844 触摸视口覆盖

首次打开桌面时会出现「第一次使用？先载入一套示例数据」引导条，点「一键载入」即可获得数学资料 / 一份 5 题试卷及作答记录 / 2 道错题 / 2 条 BBCode 笔记 / 今日计划；也可以在 设置 →「数据与备份」随时载入或清除示例数据。仓库内另附一份可导入的示例备份 `artifacts/demo/vdesk-demo.vdesk.json`。

## 当前进度

| 模块 | 状态 |
|---|---|
| VDesk 主界面 | ✅ 可用（真实统计、今日计划、最近打开、AI 输入条已接通） |
| 资料夹 | ✅ D2–D3 可用 |
| 作业 / 试卷袋 | ✅ D4–D5 可用 |
| 错题本 | ✅ D6 可用 |
| 笔记本 | ✅ D7 可用（含 D7e 选区修复） |
| AI Assistant | ✅ D8–D9 可用（模型客户端 / 设置 / 57 个工具 / Agent 循环 / 独立助手页面 / 演示模式 / 可撤销） |
| 导出与检索 | ✅ D10 可用（全量备份 JSON / ZIP 导入导出 + Ctrl+K 全局搜索） |
| 主题与外观 | ✅ D11 可用（纸感暖色 / 极简白 / 深色三主题、页面级错误兜底、1024px 响应式） |
| 性能与大数据量 | ✅ D13 可用（资料夹超过 120 条自动虚拟滚动，1000 条网格 / 列表滚动流畅） |
| 示例数据与交付 | ✅ D14 可用（首次启动一键载入示例数据、示例备份文件、终验与构建产物） |
| 交互与内容打磨 | ✅ D15 可用（Ctrl+Alt+N 全局新建笔记、题目全链路 BBCode、AI 助手单头像 + 处理过程默认折叠） |
| AI 输入条与内容呈现 | ✅ D16 可用（输入条改版 + 变更手动确认开关、非题目内容统一卡片与打印标签清理） |
| AI 主动提问 | ✅ D17 可用（需求不明确时用 `ui_ask_user` 向用户提问：选项 / 自由输入 / 跳过，回答回填后继续；工具总数 57） |
| 桌面欢迎语与今日计划 | ✅ D18 可用（桌面欢迎语与实时时钟，今日计划可直接创建 / 编辑 / 勾选完成 / 删除并撤销） |
| 全界面去 AI 味 | ✅ D19 可用（任务式文案、中性空态与图标、助手单头像 / 过程折叠、清理 D8/D9 占位与失效入口） |
| 欢迎语与 AI 判题 | ✅ D20 可用（Welcome back, VLearner! + 时段问候 + 实时时钟、输入条复原、主观题 / 作文题分型、结果页 AI 判题、全界面无衬线） |
| Windows 安装包 | ✅ D21 可用（Electron 桌面壳 + NSIS 安装包 `release/VDesk-Setup-0.3.8.exe`，离线可用） |
| 手机端与 Android 安装包 | ✅ D22 可用（<768px 顶部栏 + 底部 tab 导航、笔记本移动端列表 / 详情 + 编辑 / 预览标签页、APK `release/VDesk-0.3.8.apk`） |
| 启动体验 | ✅ D23 可用（Electron 窗口立即显示 + 内联启动页，首屏后淡出；主题校正 / 回收站清理移到首屏之后；`verify:desktop` 记录启动耗时） |
| 应用图标统一 | ✅ D24 可用（Android 启动器图标 / 启动图与桌面端统一为陶土橙 V，APK 升级到 `release/VDesk-0.3.8.apk`） |
| 桌面钟面 | ✅ D25 可用（桌面右上角实时时钟改为带时 / 分 / 秒指针的 SVG 钟面，跟随三套主题） |
| 打包与临时目录 | ✅ D26 可用（Windows 安装包与 APK 重打为 0.2.0，含 D24 图标 / D25 钟面；系统临时目录无效或安装到非 C 盘时自动修复 / 回退；D28 再打包为 0.2.1；D29 再打包为 0.3.2；D30 再打包为 0.3.3；D31 再打包为 0.3.7；D33 再打包为 0.3.8） |
| 化学式渲染 | ✅ D28 可用（新增 `[chem]` BBCode 标签：KaTeX + mhchem 渲染 H₂O / H⁺ / SO₄²⁻ 与化学方程式；命题提示词要求化学式用 `[chem]`；笔记工具条新增「化学式」按钮；安装包 / APK 重打为 0.2.1） |
| AI 读图与工具过程 | ✅ D27 可用（`fs_read` 可把资料夹图片交给视觉模型，设置页新增「图片输入（视觉模型）」开关；工具卡实时显示阶段与流式输出，`question_generate` 命题过程可见） |
| 0.3.2 三项更新 | ✅ D29 可用（AI 思考强度四档 + 「本次操作」面板与输入框同宽 / 答题卡模式 + 非选择题图片作答 + 中途退出三选一 / 手机端全部侧栏抽屉化）；安装包与 APK 已重打为 0.3.2 |
| 0.3.3 体验优化 | ✅ D30 可用（答题卡模式不显示题干 / 思考强度四档改下拉框且默认 High / AI 现场命题可生成非题目内容 / 导航类工具只回复链接不跳转 / 思考过程面板内部滚动 / 「+」添加上下文 / 多模型配置与对话内切换 / 工具调用不限次数）；安装包与 APK 已重打为 0.3.3 |
| 0.3.7 题目与 AI 体系 | ✅ D31 可用（大题合卷题号连续 / 题库入口与一键入库 / 题目配图全链路 / AI 工具包与权限四档 / 模型与思考强度合并输入条 / AI 出大题 / 手机端去底栏改抽屉）；安装包与 APK 已重打为 0.3.7。D32 补丁：`fs_read` 对所有模型都先尝试附带图片内容，接口因内容报错时自动降级为文件信息并提示用户 |
| 0.3.8 时间管理与三补充功能 | ✅ D33 可用（首页替换为时间管理：现在学点啥 / 今日计划分组 / 当前推荐 / 可用时间拆分工作日节假日 / 每周计划 / 还可以干 / 撤销上一步；规划模式专注单项与多项并进；错题·试卷·笔记一键加入计划；错题复习间隔当天→1/3/7/14/30 天；填空内联空与空宽；打印超一页分页）；安装包与 APK 已重打为 0.3.8 |
| 0.3.9 首页改版、计划与目标 | ✅ D34 可用（源码 0.3.9，未打包：首页 Welcome Back, VLearners! + 左大时钟 + 开干 / 5 分钟休息 / 离开会话 + 右侧钉选目标上限 3；新增 `/plan` 计划页与 `/goals` 目标页（实现时间 / 分类 / 进度 / 钉选 / 完成）；设置页分 6 页签；填空空宽改短 / 默认 / 中 / 长 / N 行预设；打印改为 JS 精确分页并加页眉「VDesk试卷」与页脚页码；手机首页无横向溢出） |
| 0.3.9 内置小模型 | ✅ D40 可用（源码 0.3.9，未打包：「设置 → AI 模型」新增内置小模型区，4 个 ONNX 模型 Qwen3 0.6B / FunctionGemma 270M / LFM3 1.7B / MiniCPM5 1B；WebGPU（q4f16）与 WASM（q4）设备选择与自动回退、hf-mirror / huggingface 下载源、分文件进度与取消、本地缓存 / 卸载 / 删除 / 测试运行；AI 对话对内置模型走本地推理，不进入演示模式、不下发工具；verify:d40 桩测试 8 步 64 项通过，真实权重端到端未跑） |
| 0.5.0 出题/判题模型与本地模型扩展 | ✅ D42 可用（源码 0.5.0，未打包：设置 → AI 模型新增「出题与判题模型」两项 `data-task-models-section`，可分别为 AI 出题 / AI 判题指定配置中的任一模型（含内置小模型），未指定或模型被删除时回退当前模型；内置小模型目录新增 LFM2.5 2.6B（官方 ONNX）与 Phi-4-mini (ONNX)：社区微调 ToolSense 仅发布 GGUF / LoRA 权重，浏览器端暂无法加载，这里提供同基座的社区 ONNX 转换版并在界面注明） |
| 0.6.0 工作台合并与专注会话 | ✅ D43 可用（源码 0.6.0，未打包：计划 / 目标 / 题库 / AI 助手顶栏统一样式；`/` 重定向 `/plan`，主导航去掉「桌面」；计划页移除「回顾」与页内设置，设置链接跳 `/settings?tab=study` 对应锚点；固定可用时间按分区分别配置工作日 / 节假日；去掉「离开」，开干加时后显示 休息一下 / 完成当前任务 / 结束本轮专注 / 暂时跳过该任务；完成当前任务且仍有可用时间时自动接力下一项、不结束专注，可用时间耗尽自动结束；原首页今日计划 / 还可以干 / 钉选目标 / 快速开始并入工作台） |
| 0.4.0 计划页 Clockie 式改造 | ✅ D41 可用（源码 0.4.0，未打包：`/plan` 重做为 Clockie 式工作台——顶栏状态与品牌、左侧工作台导航 / 分区待办 / 本机安全保存卡、今日总览（Hero 开干·休息·离开·计时、分区概览加时加任务、今日排程、快速开始、今日已完成）、任务清单（树形 / 筛选 / 子任务 / 折叠 / 同级排序 / 编辑 / 删除）、分区与时间（分区任务卡 + 每周计划）、回顾（统计 / 7 日投入 / 分区 / 流水 / 已完成 / 撤销）、设置与备份；开干前加时弹层；Modal 弹层内容内边距修复；手机 390px 无横向溢出） |

### 资料夹（D2–D3 已完成）

- 无限层级文件夹 + 面包屑导航 + 前进/后退（Alt+←/→），双击进入；首次启动预置 10 个学科文件夹
- 新建文件夹 / 新建文本，内联重命名（F2、右键，自动选中主名不含扩展名）
- 上传：按钮多选、拖拽到内容区、`Ctrl+V` 粘贴剪贴板图片；文本自动内联，图片自动压缩
- 列表 / 网格双视图（按模块记住偏好），图片网格显示真实缩略图；按名称 / 修改时间 / 大小 / 类型排序（升/降序，偏好持久化）
- 搜索：文件名模糊搜索（跨目录，结果显示所在位置）+ 类型 / 时间筛选，`Ctrl+F` 聚焦
- 回收站：删除后进回收站，支持恢复、彻底删除、清空，30 天后自动清理；删除后仍可在提示条中「撤销」
- 拖拽移动：把文件/文件夹拖到目标文件夹或面包屑上完成移动（支持多选一起拖）
- 多选：`Ctrl` / `Shift` / `Ctrl+A` / 空白处框选；右键菜单、下载
- 预览：图片缩放 / 拖拽 / 旋转，文本直接编辑并 `Ctrl+S` 保存，PDF 内嵌预览，其它类型可下载
- 数据全部写入 IndexedDB，刷新不丢；50 个文件的目录操作流畅

### 试卷袋（D4 已完成）

- 复用资料夹的文件系统：独立数据根 + 预置 10 个学科文件夹，支持新建文件夹 / 搜索 / 排序 / 回收站 / 拖拽移动
- 新建试卷 / 作业：标题、学科、类型（试卷 / 作业）、建议时长；创建后进入编辑页
- 试卷编辑页：可内联编辑标题、编辑属性（学科 / 类型 / 时长 / 说明）、删除试卷（可撤销）
- 题目录入：单选 / 多选 / 不定项 / 判断 / 填空 / 解答 / 主观 / 作文 八种题型 + 「非题目内容」（共享材料，不占题号、不计分）；题干 / 选项 / 解析 / 参考答案均支持 BBCode（D15 起作答页、结果页、打印页与错题详情全链路渲染）；化学式与化学方程式用 `[chem]` 标签（D28，KaTeX + mhchem）
- 题目属性：选项与正确答案、填空题多空答案（`|||` 分隔）、参考答案、解析、难度 1–5、知识点标签、出处
- 试卷级分值：每题可在本试卷单独配置分值；多选 / 不定项可配置「正确分值 + 漏选分值」，选对部分且无错选得漏选分
- 主观题 AI 判题：解答 / 主观 / 作文可启用 AI 判题并填写评分标准；交卷后在结果页点「AI 判题」按评分标准逐题给分并写评语（需在设置页配置模型 Key）
- 题目排序：拖拽把手排序 + 上移 / 下移按钮；题号只在题目之间递增，材料不占题号；题数、总分、客观题 / 主观题数量实时统计
- 题目对象独立存储，可被多份试卷引用；删除试卷或彻底删除时自动清理孤儿题目与图片

### 在线作答与判分（D5 已完成）

- 开始作答：试卷编辑页点「开始作答」进入沉浸式答题页（隐藏导航），左侧答题卡、顶部计时 / 进度 / 自动保存状态
- 自动保存：停止输入 500ms 自动保存草稿，切题 / 退出 / 刷新 / 交卷前兜底落盘；刷新后可继续作答
- 题型作答：单选 / 判断 / 填空（多空）/ 多选 / 不定项 / 解答 / 主观 / 作文；非题目内容以材料卡展示，不占题号；作文按「字数要求 + 200 字」预留作答区
- 自动判分：交卷即判客观题（单选 / 判断 / 填空全等；填空逐空比对并支持「派/π」这种同一空多答案；多选 / 不定项支持漏选分），解答 / 主观 / 作文保留为待判分，可在结果页手动触发「AI 判题」
- 标记题目：作答时可在题卡上标记疑问题，左侧答题卡以角标高亮，刷新 / 续答后仍保留
- 结果页：分数环、客观题得分 / 满分、正确率、部分正确数、用时；逐题对照你的答案 / 正确答案 / 解析 / 评分标准，错题一键加入错题本
- 导出 / 导入：试卷可导出 `.vdesk-paper.json`（含题目与分值配置），在试卷袋首页「导入试卷」生成独立副本
- 打印：打印试卷卷面（材料 / 题干 / 选项 / 答题空白）与成绩页（浏览器打印样式）

### 错题本（D6 已完成）

- 错题入库：作答结果页「加入错题本」自动带入题目引用、我的答案、来源答卷与知识点标签
- 三栏工作台：左侧分类树（全部 / 今日待复习 / 学科 / 掌握度 / 知识点标签 / 错误原因 / 时间），中间错题卡片列表，右侧详情
- 分类与搜索：按学科、掌握度、标签、错误原因、时间筛选；题干 / 标签 / 我的答案 / 反思关键词搜索（200ms 防抖）
- 详情：完整题目与正确答案、解析；错误原因（6 类）、反思笔记（自动保存）、知识点标签、掌握度（未掌握 / 复习中 / 已掌握）
- 批量操作：多选批量修改掌握度、批量删除、勾选错题一键组卷
- 复习模式：全屏翻卡（正面题干与我的答案，翻面看答案与解析），可按掌握度快捷标记并自动下一张
- 组卷复习：勾选错题生成「错题复习卷」并进入试卷袋编辑页
- 复习节奏：掌握度更新时按艾宾浩斯简化间隔（1/3/7/15 天）计算下次复习时间，桌面「今日待复习」实时统计
- 手动添加错题：不经过做题流程，两步弹窗录入题目（支持全部题型）与「学科 / 我的答案 / 错误原因 / 标签 / 掌握度」，保存后直接进入错题列表

### 笔记本（D7 已完成）

- 两栏工作台：左侧笔记列表（搜索 / 全部 / 置顶 / 标签筛选）；右侧编辑区分左右两栏——**左侧只读预览、右侧 BBCode 代码编辑器**，两侧按比例双向同步滚动，所有编辑都在代码栏完成
- 预览所见即所得（只读）：代码修改实时渲染，支持标题、样式、列表、引用、代码、图片、表格、公式、折叠等全部 BBCode 标签
- 自研 BBCode 引擎（源码 → AST → React）：粗体、斜体、下划线、删除线、颜色、背景、字号、字体、对齐、三级标题、有序 / 无序列表、引用、代码（内部原样）、分割线、链接、图片、表格、折叠、内部引用、化学式（[chem]，KaTeX + mhchem 渲染）
- 公式：`[math]` 行内与 `[math=block]` 块级 KaTeX 渲染
- 图文混排：工具条上传、粘贴剪贴板图片，图片存入 IndexedDB 并在正文中内嵌显示
- 颜色智能替换：对已有颜色的文字再次设置颜色时直接修改原 `[color]` 标签，不再嵌套多层颜色标签
- 富文本编辑规则：粗体 / 斜体 / 下划线 / 删除线 / 颜色 / 背景 / 字号 / 字体均支持**部分选中拆分**（如一段彩色文字只改后半段颜色，自动拆成两段颜色标签）；对已应用样式的文字**再次应用同样式会取消**选中部分；自动去除同名标签嵌套（`[b][b]…[/b][/b]`、多层 `[color]`）
- 编辑器：工具条插入 + 撤销/重做 + `Ctrl+B/I/U` 快捷键；停止输入 800ms 自动保存，顶部显示保存状态与字数
- 笔记管理：标题、标签、置顶、删除（清理无引用图片）、`Ctrl+S` 立即保存；刷新后完整恢复
- 打开笔记写入「最近打开」，桌面可直接跳回对应笔记

### AI 助手（D8 已完成）

- 模型接入：设置 → AI 模型，填 BaseURL / API Key / 模型名 / 温度 / 最大工具步数；支持任意 OpenAI 兼容接口（DeepSeek、OpenAI、通义兼容模式等），「测试连接」显示延迟与错误原因；Key 只保存在本机 IndexedDB
- AI 独立页面：左侧导航「AI 助手」或 `Ctrl+J` / 桌面输入条回车进入 `#/assistant`；左侧会话栏管理会话（新建 / 切换 / 重命名 / 删除），右侧对话、工具卡片与「本次操作」撤销，刷新后历史仍可恢复
- Agent 循环：流式输出 → 模型请求工具 → 执行 → 结果回填 → 继续调用，最多 8 步（可配置）；工具卡片显示名称、参数、状态（运行中 / 等待确认 / 完成 / 失败 / 已取消）与结果摘要
- 工具注册表：48 个工具覆盖资料夹（13）、试卷与题目（15）、错题本（7）、笔记本（6）、计划（4）、界面跳转（3）；写操作记录 OpLog，删除等危险操作先弹确认卡，取消后不执行
- 规划中（D9）：演示模式（无 Key 也可演示）、OpLog 撤销、AI 阅卷、question_generate / plan_generate / attempt_* 工具、四个招牌任务调优

### AI 助手（D9 已完成）

- 演示模式：未配置 API Key 或开启「设置 → 演示模式」时，用本地规则引擎模拟模型回复，工具调用仍真实执行；无需 Key 即可体验整理资料 / 出卷 / 排计划 / 写笔记 / 错题统计；页面顶部显示「演示模式」徽标与说明横幅（真实模式显示当前模型名），避免误以为是真实模型
- 撤销：所有写操作记录 OpLog 与前值快照；AI 面板「本次操作」可逐条或全部撤销，任务完成的 Toast 带「撤销」，设置页「操作日志」支持单条 / 批量撤销；撤销本身也记日志（v1 不做重做）
- 安全：删除等危险操作弹确认卡；单次工具影响对象 ≥10 个时，即使普通写操作也自动升格为确认
- 变更手动确认（D16）：AI 输入条内开关，开启后创建 / 修改 / 删除类写操作都先弹确认卡（工具名 + 参数），确认后才执行；关闭时仅删除等危险操作与批量写操作确认；开关状态写入 IndexedDB
- 主动提问（D17）：需求不明确时 AI 可调用 `ui_ask_user` 向用户提问（一次一个问题，2–4 个选项 + 自由输入 + 跳过），回答回填后继续执行；跳过后按合理默认继续并说明假设，不重复追问
- 工具补齐至 57 个（docs/04 协议全量）：新增 attempt_start / attempt_answer / attempt_submit / attempt_grade（AI 阅卷按 rubric 给分并写评语）/ attempt_result / attempt_list、question_generate（模型现场命题入库）、plan_generate（按错题与进度生成计划）
- 说明：AI 阅卷与现场命题需要真实模型 Key；演示模式只模拟模型输出，不替代模型能力

### 导出与检索（D10 已完成）

- 设置 →「数据与备份」：展示资料文件 / 试卷 / 题目 / 错题 / 笔记 / 附件统计，一键导出 ZIP（附件原样打包，推荐）或 `.vdesk.json`（附件 base64 内联），并记录上次备份时间
- 导入：选择文件后二次确认，默认「覆盖本机」（弹窗对比本机与备份数量），可勾选「合并模式」只补充本机不存在的记录；成功后自动刷新数据
- 全局搜索：`Ctrl+K` 或侧栏搜索按钮唤起，跨资料夹文件、试卷、题目、笔记检索并按模块分组；`↑↓` 选择、`Enter` 打开、`Esc` 关闭，空查询显示最近打开
- 结果跳转：文件定位到资料夹中的节点（`?focus=`）、文件夹进入对应目录（`?folder=`）、试卷 / 笔记直达详情；题目先在弹窗预览，可再打开所属试卷

### 交互与视觉（D11 已完成）

- AI 过程面板：一轮回复只显示一个 AI 头像；「处理过程」默认折叠，标题汇总「思考 N 轮 · 调用 N 个工具」；展开后每条思考默认一行摘要（点击 / 回车展开全文），每个工具调用默认收起（点击展开参数与结果）；运行中只显示实时状态、流式思考与工具卡，不把中间叙述当回复气泡；最终答复在面板外单独显示
- 笔记本分栏：预览 / BBCode 代码中间的分隔条可拖动，比例持久化到 localStorage，双击复位 44%，聚焦后可 `←` / `→` 微调；两侧最小宽 280 / 320px
- 主题：设置 →「外观与偏好」可在纸感暖色 / 极简白 / 深色三套主题间即时切换（CSS 变量 + Tailwind 语义色，颜色过渡 200ms），选择写入 IndexedDB 并随整包备份迁移
- 错误兜底：页面渲染报错时显示兜底页（说明 + 错误详情 + 重新加载 / 返回桌面），路由级 `errorElement` 与 `ErrorBoundary` 双保险，数据不丢
- 响应式与动效：1024 宽度下各页面无横向溢出；页面切换淡入上移 180ms；尊重系统「减少动效」设置

### 性能与边界（D13 已完成）

- 虚拟滚动：资料夹的列表 / 网格视图在条目超过 120 条时自动切换虚拟滚动，只渲染视口附近的行；1000 个文件时网格只渲染约 72 个节点、列表只渲染约 30 行，DOM 不再随数据量线性膨胀
- 滚动性能：1000 条连续滚动 700ms（每帧滚动 40px），平均帧间隔约 16.3ms、长帧（> 32ms）0 帧，网格与列表视图一致
- 兼容：小目录（< 120 条）保持完整 DOM，拖拽移动 / 多选 / 双击打开 / 右键菜单等交互与大目录虚拟行均不回归；窗口尺寸变化时自动重算网格列数

### 示例数据与交付（D14 已完成）

- 首次使用引导：桌面统计为 0（试卷 0、错题 0、笔记不超过 1 条）且未载入过示例时，AI 输入条下方显示「第一次使用？先载入一套示例数据」引导条，点「一键载入」写入一套数学主题示例；载入后 Toast 提供「打开示例试卷」直达
- 示例内容：数学资料夹（第三章 函数，含「函数速记.txt」）、1 份 5 题函数单元测验（单选 / 判断 / 填空 / 多选 / 解答，含分值配置）及一条已判分作答记录（总分 20 / 35、2 道错题）、2 道错题（未掌握 / 复习中）、2 条 BBCode 笔记（函数与导数、英语作文模板，含公式 / 表格 / 列表 / 引用 / 行内代码）、2 条今日计划
- 幂等与安全：示例数据使用固定 ID，重复载入不会产生重复记录，也不会覆盖你已有的内容；设置 →「数据与备份」可随时「载入示例数据」，载入后可「清除示例数据」（仅删除示例记录，其他数据不受影响，需二次确认）
- 示例备份：仓库内 `artifacts/demo/vdesk-demo.vdesk.json` 为一份可直接导入的全量备份（12 张表结构、附件 base64 内联），用于跨设备演示或恢复
- 终验：npm run build 通过、各模块验收脚本回归通过；示例数据路径由 artifacts/verify-report-d14.json 覆盖（6 步 50 项检查、控制台零错误）


### 快捷键与内容渲染（D15 已完成）

- 全局新建笔记：任意页面按 `Ctrl+Alt+N`（macOS `Cmd+Alt+N`）直接新建一条笔记并进入编辑器；即使焦点在搜索框 / 编辑器内也不会误输入，StrictMode 下不会重复创建；原有 `Ctrl+K` 全局搜索与 `Ctrl+J` 打开 AI 助手保持不变
- 题目 BBCode：题干、选项、解析、参考答案在作答页 / 结果页 / 打印页 / 错题详情统一按 BBCode 渲染（粗体、斜体、颜色、列表、引用、代码、公式、表格、折叠、内部引用等）；选项采用内联渲染，不破坏单选项的点击与排版
- AI 的 BBCode 语法：系统提示内置完整语法参考（20 类标签，含 [chem] 化学式 + 换行 / 容错规则），AI 生成笔记与题目时直接输出 BBCode 原文，不再混用 HTML / Markdown
- AI 助手界面：同一轮对话只保留一个头像；处理过程与其中的思考、工具调用默认收起、可逐项手动展开；处理过程中只显示状态与实时过程，不产生半截回复

### 输入条与内容呈现（D16 已完成）

- AI 输入条改版：去掉工作区选择、预设选择与模型选择，只保留 `+` 快捷指令、输入框与圆形发送键；模型与参数统一在设置页配置
- 变更手动确认：输入条内开关（默认关闭），开启后 AI 的创建 / 修改 / 删除类写操作都会先弹确认卡，确认后执行；关闭时仅删除等危险操作确认
- 空态：AI 助手空会话显示引导标题与 4 条快捷指令（左对齐紧凑引导；D20 起标题恢复为「Welcome back, VLearner!」）
- 非题目内容（material）：试卷编辑页 / 作答页 / 结果页去掉左侧竖条，统一为四边等宽卡片；打印页不再显示「非题目内容」标签，材料正文与 BBCode 渲染保持不变

### AI 主动提问（D17 已完成）

- 工具：新增第 57 个工具 `ui_ask_user`（risk=read），参数 `question`（必填）/ `header` / `options`（2–4 项）/ `multiSelect` / `allowText`；执行时阻塞等待用户回复
- 交互：需求不明确时对话区弹出提问卡（问题 + 选项 + 自定义回复 + 跳过）；可单选 / 多选，也可直接输入文字，未选未填时提交按钮禁用（Enter 提交、Shift+Enter 换行）
- 结果回填：用户选择或输入会作为工具结果返回模型（`selected` / `text` / `answer`），模型据此继续执行；跳过返回 `CANCELLED`，模型按默认继续并说明假设，不重复追问
- 运行状态：等待回答时工具卡显示「等待你回复」，点「停止生成」会取消提问、不卡住会话；提问记录随会话持久化

### 桌面欢迎语与今日计划（D18 已完成）

- 欢迎语：桌面标题为「Welcome back, VLearner!」，下一行按时段显示「早上好，同学」/「下午好，同学」等问候，日期行保留；右上角实时时钟（D25 起改为指针钟面：时 / 分 / 秒三针 + 12 刻度，数字时间仅保留给读屏）
- 创建计划：今日计划区输入内容后回车（或点「添加」）即加入当天计划；可切换「普通 / 重要」优先级，空内容时添加按钮禁用
- 管理计划：每行可勾选完成、点铅笔改标题与优先级（Enter 保存 / Esc 取消）、点垃圾桶删除；删除后 Toast 提供「撤销」，恢复同一条记录
- 进度统计：标题右侧实时显示「已完成 / 总数」，桌面磁贴「今日计划 · 项待办」同步更新；刷新 / 重启后计划与完成状态保持
- 数据：计划写入 IndexedDB 的 plans 表（date 为当天），随整包备份一起迁移；AI 排计划与手动计划共用同一数据源

### 全界面去 AI 味（D19 已完成）

- 文案：AI 助手空态改为任务式引导；输入条 placeholder 改为中文任务示例；去掉「适合快速体验」等营销化措辞（欢迎语与星光图标已在 D20 恢复）
- 视觉：移除粉彩底大头像与超大空态图标块；助手头像改为中性 V 字标，空态图标统一线性色，快捷指令改为方框列表（输入条星光图标 D20 恢复）
- 助手：同一轮只有一个头像；处理过程默认折叠，思考与工具调用默认收起且可逐条展开；处理中只显示实时状态，不输出中间叙述
- 清理：删除试卷头部失效的 disabled「AI 判题」按钮与「D8/D9 接入」过期文案；示例笔记首段不再出现「用 AI 打理它们」
- 证据：`artifacts/verify-report-d19.json` ok:true，6 步 37 项检查；截图 `artifacts/d19-01…08-*.png`

### 欢迎语与 AI 判题（D20 已完成）

- 桌面：标题恢复「Welcome back, VLearner!」，下一行恢复时段问候（凌晨好 / 早上好 / 中午好 / 下午好 / 晚上好，同学）与日期；右上角新增实时时钟（时:分:秒，每秒走秒；D25 起改为指针钟面，数字时间仅保留给读屏）
- 输入条：恢复星光图标与「一句话指挥 AI：帮我整理这周的数学错题...」文案，回车发送、`Ctrl+J` 打开 AI 助手页面
- AI 助手空态：标题恢复「Welcome back, VLearner!」，配一句能力说明与 4 条快捷指令
- 题型：新增「主观题」；解答题 / 主观题 / 作文题均支持 AI 判题，作文题可设置字数要求（50–5000 字，默认 600），作答区按「字数 + 200 字」预留空间，打印卷面按字数生成答题横线
- AI 判题：结果页对未判分的主观题显示「AI 判题（N 道）」，点击后按每题评分标准逐题给分并写评语；作文额外参考字数要求（不足 60% 明显扣分）；未配置模型 Key 时提示到设置页填写
- 字体：全界面统一无衬线字体（system-ui / PingFang SC / Microsoft YaHei），标题不再使用衬线体；BBCode 的 `[font=serif]` 仍可用于笔记内衬线正文
- 证据：`artifacts/verify-report-d20.json` ok:true，9 步 48 项检查（含 mock 模型判分、作文间距与打印横线、清理）；截图 `artifacts/d20-01…08-*.png`

### 手机端与 Android（D22 已完成）

- 应用外壳：≥768px 保持左侧栏；<768px 改为「顶部栏（V 标识 + 当前页标题 + 搜索 + 设置）+ 底部 6 个 tab（桌面 / 资料夹 / 试卷袋 / 错题本 / 笔记本 / AI 助手）」，高度 48px、适配 `env(safe-area-inset-*)`、触摸目标不小于 40px，桌面端 DOM 与布局不变
- 笔记本：手机上不再左右分栏——先看列表，点开进入全宽详情（左上角返回列表），详情内用「编辑 / 预览」标签页切换；桌面端仍保留可拖动的双栏 + 滚动同步
- 各页面：桌面 / 资料夹 / 试卷袋 / 作答 / 结果 / 错题本 / AI 助手 / 设置均按 390×844 收紧间距、折行与单列布局，文档与内容区无横向溢出；安卓返回键 / 手势返回依赖 HashRouter 历史
- APK：Capacitor 6 + Android Gradle（minSdk 22 / targetSdk 34），`npm run apk:build` 产出 `release/VDesk-0.3.8.apk`（约 5.2 MB，debug 签名可直接安装）；构建脚本把 android 工程复制到纯 ASCII 目录再编译，规避中文路径下 Gradle / aapt2 失败
- 证据：`artifacts/verify-report-d22.json`（7 步 102 项：桌面 / 手机 / 横屏 / 平板四套视口）、`artifacts/verify-report-d22b.json`（11 步 74 项逐页手机验收，0 横向溢出）；`artifacts/verify-report-apk.json` 27 项（aapt2、包内资源、启动器图标、apksigner 验签、zipalign）

### 图标与启动图（D24 已完成）

- 启动器图标：与桌面安装包同一张图（陶土橙 #C2571F 圆角方块 + 白色 V + 内圈细描边），脚本 `scripts/make-android-icons.py` 一次生成 5 个密度的方形（`ic_launcher.png`）与圆形（`ic_launcher_round.png`）、Android 8+ 自适应前景（白色 V，108dp 画布，按 72dp 安全区定位）并把自适应背景色改为 `#C2571F`（原为 Capacitor 默认青色 #26A69A + 机器人前景）
- 启动图：替换 Capacitor 默认白底图，改为米色 #FAF8F3 + 居中 V 标识 + 「V书桌 VDesk」，覆盖 mdpi→xxxhdpi 竖屏 / 横屏与默认 `drawable/splash.png`；Android 12+ 由系统启动画面直接使用新的应用图标
- 版本：`versionCode` 1 → 2、`versionName` 0.1.0 → 0.1.1（`build.gradle` 支持 `VDESK_VERSION_CODE` / `VDESK_VERSION_NAME` 注入，`scripts/build-apk.mjs` 默认 0.1.1 / 2），可直接覆盖安装旧版
- 证据：`npm run verify:apk` ok（4 步 27 项，含图标多密度 / 圆形 / 自适应前景 / 自适应 XML 断言），APK `release/VDesk-0.1.1.apk` 5,153,147 B，sha256 `a053966f01a205314e5bc32c083e7ae3b39d160c359038f1687a544f29d0fdb3`；从 APK 内解出的 `mipmap-xxxhdpi-v4/ic_launcher.png` 与桌面图标一致（D26 起重新打包，当前 `0.3.2`，见下节）

### 桌面钟面（D25 已完成）

- 形态：桌面右上角的实时时钟从「数字 + 小图标」pill 改为 **SVG 指针钟面**（40px，与右侧按钮同高）：12 个刻度 + 时 / 分 / 秒三根指针，白色表盘、细边框，秒针用强调色
- 走针：时针连续走（分钟 / 秒带动微调），分针 6°/分，秒针 6°/秒；组件 `src/components/common/AnalogClock.tsx`，数据仍由桌面每秒刷新
- 主题：颜色全部取主题令牌（`--surface` / `--line` / `--muted` / `--ink` / `--accent`），暖色纸感 / 极简白 / 深色三套主题自动适配
- 无障碍：数字时间不再显示，但保留 `sr-only` 文本与 `aria-label` / `title`（「当前时间 HH:MM:SS」），读屏与验收脚本仍可读取
- 证据：`artifacts/verify-report-d25.json` ok:true，5 步 23 项（结构 / 指针角度与时间一致 / 秒针走动 / 三主题配色 / 手机视口）；截图 `artifacts/d25-01…06-*.png`

### 打包与临时目录（D26 已完成）

- 背景：反馈「电脑端安装包不在 C 盘就会报 temp 目录不存在」。排查发现旧版在 `%TEMP%` 指向不存在目录 / 不存在盘符时安装与启动都能自行兜底，本机无法复现原始报错，因此按「不依赖系统临时目录」做三层防御性修复
- 安装器：新增 `build/installer.nsh`（NSIS `customInit` 宏，在 `InitPluginsDir` 之前执行），`$TEMP` 不存在时先 `CreateDirectory`；`package.json` 的 `nsis.include` 指向它
- 应用启动：`electron/main.cjs` 在任何 Electron API 初始化前探测临时目录（`probeWritableDir` 建目录 + 写删探针），按 `VDESK_TEMP` → `TEMP` → `TMP` → 系统 Temp → `LOCALAPPDATA/Temp` → 用户数据目录 → exe 同级 `temp` 依次回退，成功者写入 `process.env.TEMP` / `TMP` 并 `app.setPath('temp')`；设置 `VDESK_TEMP_REPORT=<文件>` 可输出最终目录（验收用）
- 构建：`scripts/dist-win.mjs` 先校验构建目录可写（写删 `.write-probe`），并把 `TEMP` / `TMP` 指向构建目录下的 `build-tmp` 再跑 `npm run build` 与 electron-builder，避免机器级临时目录问题影响打包
- 打包结果（D26）：`release/VDesk-Setup-0.2.0.exe` 122,452,754 B（sha256 `adb592d4d0051b0bab89d8aa0276225b64396f9434c7c0022a97e922e6e816cd`）、`release/VDesk-0.2.0.apk` 5,153,884 B（sha256 `7c06229f9e09fd30fb605e1a5da7ed85c489af68afed8d5c880ec739f35479cd`，`versionName` 0.2.0 / `versionCode` 3）
- 打包结果（D28）：重新打包为 `0.2.1`——`release/VDesk-Setup-0.2.1.exe` 122,461,725 B（sha256 `e55759cb6d359bf7e7589415bd9f01f3368be6ee32e75c5c68b574b0d4625210`）、`release/VDesk-0.2.1.apk` 5,166,407 B（sha256 `4e9be3e7b50ebee1aa6c5e157bb5f256d4156373e4fb562a3e312cc91505988e`，`versionName` 0.2.1 / `versionCode` 4），包含 D27 AI 读图 / 工具过程与 D28 化学式渲染
- 打包结果（D29）：重新打包为 `0.3.2`——`release/VDesk-Setup-0.3.2.exe` 122,466,402 B（sha256 `8204dc570f9543ef67583e4ae4f30805ed3dc0f483477ab14c47d405aa541070`）、`release/VDesk-0.3.2.apk` 5,174,638 B（sha256 `c923a234566a3c8c66875ad4a291b073b3119a992d565c509057b1ff2ef456a6`，`versionName` 0.3.2 / `versionCode` 5），包含 0.3.2 三项更新（思考强度 / 答题卡与图片作答 / 手机抽屉）
- 打包结果（D30）：重新打包为 `0.3.3`——`release/VDesk-Setup-0.3.3.exe` 122,475,176 B（sha256 `82e4671f44afb842fcc47abd0f3329cde20f545a635eaa236de83894c76961a7`）、`release/VDesk-0.3.3.apk` 5,192,546 B（sha256 `7a26f43c46d7702055816593b2007477c4f843d20208eb1bb61ee34c97f13225`，`versionName` 0.3.3 / `versionCode` 6），包含 0.3.3 八项体验优化（答题卡不显示题干 / 思考强度改下拉 / 现场命题可出非题目内容 / 导航工具只回链接 / 思考过程面板内滚 / 「+」上下文 / 多模型与对话内切换 / 工具调用不限次数）
- 打包结果（D31）：重新打包为 `0.3.7`——`release/VDesk-Setup-0.3.7.exe` 122,487,093 B（sha256 `ff68f4a4c116309c99bfed6ed9fa72fd436a8e2a887659e1235e5475e1ed4c02`）、`release/VDesk-0.3.7.apk` 5,214,161 B（sha256 `9c9286894be8f341b1a78984e0fa4b0d55e67c8271f9b9862bed2c4ca1407997`，`versionName` 0.3.7 / `versionCode` 7），包含 0.3.7 题目与 AI 体系（大题连续题号 / 题库与一键入库 / 题目配图 / AI 工具包与权限四档 / 模型与思考强度合并输入条 / AI 出大题 / 手机去底栏改抽屉）；验收：`verify:desktop` 22 项、`verify:apk` 27 项全过
- 打包结果（D33）：重新打包为 `0.3.8`——`release/VDesk-Setup-0.3.8.exe` 122,506,278 B（sha256 `896b1d71248b308542a05aa494295c7644d7316f1581b335f80901e510ae2ccc`）、`release/VDesk-0.3.8.apk` 5,243,429 B（sha256 `ee9d04964f6b3eb8c410b25f6617c90071b467c65252f54b91fba163c3cdbceb`，`versionName` 0.3.8 / `versionCode` 8），包含 0.3.8 时间管理首页与三项补充功能（错题间隔 / 填空内联空与空宽 / 打印自动分页）以及 D32 读取降级补丁；验收：`verify:desktop` 5 步 22 项、`verify:apk` 全部通过（详见上方 0.3.8 章节）
- 安装与卸载（D28 复测）：静默安装到非 C 盘 `D:/vdesk-install-d28` 且系统 `%TEMP%` 指向不存在的 `D:/vdesk-temp-missing-install-d28` → 退出码 0、应用版本 0.2.1、桌面与开始菜单快捷方式创建、安装器自建临时目录；安装后正常 / 失效 TEMP 两种模式 `verify:desktop` 22 / 24 项全过；卸载 `/S` 退出码 0，快捷方式与安装目录全部清除
- 证据：`artifacts/verify-report-desktop-installed.json`（安装到 `D:/vdesk-install-d26` 后正常启动 5 步 22 项）、`artifacts/verify-report-desktop-installed-broken-temp.json`（系统 TEMP 指向不存在目录仍启动 5 步 24 项，应用自建临时目录）、`artifacts/verify-report-desktop-broken-temp.json`、`artifacts/verify-report-apk.json`（27 项）；静默安装 / 卸载实测：`/S /D=D:\vdesk-install-d26` 退出码 0、桌面与开始菜单快捷方式创建、卸载后快捷方式与安装目录均清除

### AI 读图与工具过程（D27 已完成）

- 读图：`fs_read` 读到图片文件时不再只返回元信息——开启视觉后会把图片作为附件交给模型（`imageAttached: true`）；系统提示新增第 8 条规则，要求 AI 先用 `fs_list` / `fs_search` 找到图片再 `fs_read`。设置页「AI 模型」新增开关 **图片输入（视觉模型）**（默认关闭，需要 gpt-4o / qwen-vl / glm-4v 等多模态模型）；关闭或用纯文本模型时，工具会返回提示让用户去开启
- 工具过程：AI 工具卡新增常显过程区（`data-tool-live`）——阶段文案 + 流式推理 / 输出（最多保留 800 字），运行中实时刷新；完成后折叠进「处理过程」，展开仍能看到过程文本
- 命题过程：`question_generate` 调用外部模型时把阶段（「正在请求模型生成题目…」）与流式 JSON 通过 `onProgress` 送进工具卡，因此「出卷」类任务能直接看到模型正在生成什么
- 证据：`artifacts/verify-report-d27.json` ok:true，5 步 26 项（视觉开关持久化、`fs_read` 工具结果 `imageAttached:true` 且不含 base64、下一轮请求带 `data:image/` 图片、工具卡过程文本长度 0→510 递增、题库 0→2、完成后处理过程默认折叠、展开后保留 611 字过程文本）；截图 `artifacts/d27-01…06-*.png`

### 化学式渲染（D28 已完成）

- 新标签 `[chem]`：行内 `[chem]H2O[/chem]` / `[chem]H+[/chem]` / `[chem]SO4^2-[/chem]` 与块级 `[chem=block]2H2 + O2 -> 2H2O[/chem]`，内部按 mhchem 语法交给 KaTeX（`\ce{}`）渲染，得到正确的下标、电荷上标与反应箭头；题干 / 选项 / 解析 / 参考答案、笔记正文、打印页与错题详情全部生效
- 渲染器与解析器：`MathNode` 支持 `chem` 模式（输出 `data-bbcode-math="chem"`），笔记 contenteditable 预览与纯文本导出同步支持；渲染失败回退显示原文，不产生 `.katex-error` 噪音
- 编辑器：笔记工具条在公式按钮后新增「化学式」按钮，弹窗输入 mhchem 原文（长于 24 字符自动使用块级标签）
- AI 提示：系统提示第 5 条与 BBCode 参考新增化学式规则（不要写成纯文本 `H2O` / `H^+`，也不要塞进 `[math]`），`question_generate` / `question_create` / `question_update` 的工具描述与命题内部提示都要求用 `[chem]`；用户要求修正旧题时 AI 会用 `question_update` 改写
- 证据：`artifacts/verify-report-d28.json` ok:true，7 步 34 项（作答页 5 处、结果页 6 处含块级方程式、打印页 5 处化学式，KaTeX 错误 0、无字面 `[chem`；编辑器插入 `[chem]H2O[/chem]`；系统提示含 `[chem]` / `化学式` / `mhchem`）；截图 `artifacts/d28-01…06-*.png`

### 0.3.2 三项更新（D29 已完成，已打包）

> 版本：源码与安装包均为 `0.3.2`（内部代号 D29）。Windows 安装包 `release/VDesk-Setup-0.3.2.exe`、Android APK `release/VDesk-0.3.2.apk`（`versionCode` 5）均已重新打包，可直接覆盖安装旧版。

#### 一、AI 助手：思考强度四档 + 「本次操作」面板同宽

- 思考强度：AI 输入框下方新增四档选择器「关闭 off / 低 low / 高 high / 最高 max」（默认 off）；非 off 时请求体下发 `reasoning_effort`，off 不下发；选择持久化到 `settings.ai.reasoningEffort`。DOM：选择器 `data-ai-thinking`（`role=radiogroup`、`aria-label="思考强度"`），选项 `data-ai-thinking-option`（`role=radio` / `aria-checked`，选中项带 `data-ai-thinking-active`）
- 「本次操作（N）」面板（`data-ai-oplist`）：从通栏收缩为与输入卡同宽（`max-w-[860px]`、居中）；1440 视口下宽 860 且与输入卡左边界一致，修复原 `px-4` 造成窄 16px 的错位

#### 二、试卷答题：答题卡模式 + 非选择题图片作答 + 退出三选一

- 答题卡模式：作答页顶部可切换「逐题 / 答题卡」（`data-answer-mode` toggle）；答题卡按题型紧凑呈现整卷（单选 / 多选 / 不定项 A–D 按钮、判断、填空 input、解答 / 主观 / 作文文本域 + 图片），与逐题共用同一份答案与 500ms 自动保存
- 图片作答：非选择题（填空 / 解答 / 主观 / 作文）支持拍照 / 上传图片，压缩后存 IndexedDB blob，`blobId` 写入 `AttemptAnswer.images`；支持缩略图、点击预览、删除，每题上限 6 张；结果页展示作答图片
- 中途退出三选一（`ExitDraftDialog`）：保存草稿并退出 / 不保存并退出 / 取消；未作答时直接退出不弹窗；「不保存」会删除未交卷 attempt 及其独占 blob（`discardAttempt`）

#### 三、手机端：侧栏抽屉化

- < 768px 下所有桌面侧边栏改为可展开 / 收起的抽屉：主导航（顶部栏菜单 `data-mobile-nav-toggle`）、AI 会话列表（`data-mobile-chat-toggle`）、笔记列表（`data-mobile-note-list-toggle`）、错题筛选（`data-mobile-wrong-filter-toggle`）、错题列表（`data-mobile-wrong-list-toggle`）；资料夹 / 试卷袋无桌面侧栏，故无抽屉
- 共享 `SideDrawer`：portal 到 body；`placement` 为 `left`（`w-[86vw] max-w-[320px]`）或 `bottom`（`h-[85vh]` 圆角顶部）；遮罩 / Esc / 关闭按钮关闭；打开时锁 body 滚动；`role=dialog` + `aria-modal`；`md` 以上不渲染；桌面布局（64px 导航、笔记 260 双栏、错题 220+380）不变

- 验收：`npm run verify:d29`（新增 `scripts/verify-d29.mjs`）覆盖上述三项 + 390×844 手机抽屉与 1440 桌面无回归；报告 `artifacts/verify-report-d29.json`（10 步 / 113 项全部通过，8 张截图）；回归 `verify:d5` / `d5b` / `d8` / `d9` / `d11` / `d15` / `d16` / `d22` / `d22b` / `d28` 均通过；已重新打包为 0.3.2（Windows 安装包 + Android APK，`versionCode` 5）

### 0.3.3 体验优化（D30 已完成，已打包）

> 版本：源码与安装包均为 `0.3.3`（内部代号 D30）。Windows 安装包 `release/VDesk-Setup-0.3.3.exe`、Android APK `release/VDesk-0.3.3.apk`（`versionCode` 6）均已重新打包，可直接覆盖安装旧版。

#### 一、答题卡模式不显示题干

- 作答页「逐题 / 答题卡」切换（`data-answer-mode-toggle`，模式值挂在 `data-answer-mode`）中，答题卡模式只呈现题号与作答控件（`data-answer-sheet-question` / `data-answer-sheet-option` / `data-answer-sheet-textarea`），不再重复显示题干（含题干图片），整卷更紧凑；切回「逐题」时题干照常显示
- 两种模式共用同一份答案与 500ms 自动保存，切换不丢作答

#### 二、思考强度改为下拉框（默认 High）

- AI 输入框下方的四档选择器由按钮组改为下拉框 `select[data-ai-thinking-select]`（可选值 off / low / high / max =「关闭 / 低 / 高 / 最高」），**默认 `high`**（`src/core/db/repos/index.ts` 的默认设置），选择持久化到 `settings.ai.reasoningEffort`
- `off` 时请求体不下发 `reasoning_effort`，其余档位下发改值

#### 三、AI 现场命题可生成非题目内容

- `question_generate` 不再只返回题目：需要讲解 / 提纲 / 素材时返回 `kind: 'material'` 的内容，按非题目内容卡片呈现，不写入题库；用户要「写复习提纲」「整理知识点」这类任务时不再被强行套成题目

#### 四、导航类工具只回复链接，不跳转界面

- 导航类工具执行后不再自动切页，只在回复下方给出可点击链接（`data-ai-reply-link-to`），由用户自己决定是否前往，避免对话被打断

#### 五、思考过程面板内部滚动

- AI 思考过程面板（`data-ai-process-scroll` / `data-ai-thought`）高度受限，新内容进来时在面板内部滚动到底部（`scrollTop` 跟随），不再把页面整体撑高、也不需要手动滚页面才能看到最新思考

#### 六、「+」添加上下文

- 输入框旁「+」（`data-ai-composer-plus` → `data-ai-attach-action`）可添加上下文：资料 / 试卷 / 错题 / 本机文件（`data-ai-attachment-kind`），选中项以 chip 呈现（`data-ai-attachment-chip`，容器 `data-ai-attachments`）并可单独移除；发送时随消息一起带给模型（消息侧 `data-ai-message-attachment`）

#### 七、多模型配置与对话内切换

- 设置 → AI 模型支持配置多个模型（`data-ai-models` / `data-ai-model-item`，可新增、编辑 `data-ai-model-edit`、启用 `data-ai-model-activate`、统计 `data-ai-model-count`）
- AI 对话页顶部新增模型下拉 `data-ai-model-select`（当前模型 `data-ai-model-current` / `data-ai-model-active`），可在对话中直接切换本会话使用的模型
- 每个模型单独记住「fs_read 读图」开关（`data-ai-model-vision`），温度参数旁新增说明（`data-ai-model-temperature-hint`）

#### 八、工具调用不限次数

- 取消单轮工具调用步数上限：设置页不再有「最大工具步数」，系统提示词也不再声明上限，Agent 循环按需持续执行直到模型给出最终答复（「停止生成」与请求超时保护保留）

#### 打包修复：core-ai 分块形成循环依赖（生产构建白屏）

- 现象：0.3.3 首次打包后 `npm run verify:desktop` 卡在等待桌面欢迎语 —— 打包版窗口停在启动页（`#boot-splash`）不再推进；经 CDP 抓页面异常定位到 `ReferenceError: Cannot access 'Qr' before initialization`（`assets/core-ai-*.js`）
- 原因：`vite.config.ts` 的 `manualChunks` 把 `src/core/ai/**` 单独拆成 `core-ai` chunk，而 core 与 core/ai 互相引用（AI client ↔ repos ↔ types），Rollup 构建时即报 `Circular chunk: core -> core-ai -> core`；跨 chunk 初始化顺序在生产构建里触发 TDZ 错误，界面白屏。dev 服务器按模块懒加载，因此不受影响
- 修复：把 `src/core/ai/**` 并回 `core` chunk（去掉 `core-ai` 分组），重新构建后生产包正常启动，`verify:desktop` 通过
- 注意：`verify:d30` 内部用 `page.evaluate` 动态 import `src/**` 源码（如 `src/core/demo/index.ts`），只能在 dev 服务器（`npm run dev`）上运行；生产构建的可用性由 `verify:desktop`（file:// 加载 asar 内产物）与 `verify:apk` 覆盖
- 验收：`npm run verify:d30`（新增 `scripts/verify-d30.mjs`，需在 dev 服务器上运行）覆盖上述八项 + 1440 桌面与 390×844 手机无回归；报告 `artifacts/verify-report-d30.json`（ok:true，八项 scope 全部覆盖），截图 `artifacts/d30-01…06-*.png`

### 0.6.0 工作台合并与专注会话更新（D43 已完成源码与验收，未打包）

> 版本：源码版本号为 `0.6.0`（内部代号 D43）。按需求本轮**未重新打包**，`release/` 中的 Windows 安装包与 Android APK 仍为 0.3.8；`android/app/build.gradle` / `scripts/build-apk.mjs` 的默认版本已升至 `0.6.0` / `versionCode 12`。

- 顶栏统一：新增 `src/components/common/PageHeader.tsx`（52px 顶栏：28×28 图标盒、标题、副标题、右侧操作），计划 / 目标 / 题库共用；AI 助手头部同步为 52px 同款图标盒、字体与底色（保留移动端会话抽屉入口）
- 计划页合并与入口调整：主导航去掉「桌面」，`/` 重定向到 `/plan`；计划页只保留 今日总览 / 任务清单 / 分区与时间 三个视图，移除「回顾」与页内「设置与备份」，顶栏与侧栏的设置入口跳转 `/settings?tab=study`（并定位到对应锚点，固定可用时间链接到 `#settings-study-fixed`）；原首页的今日计划（`TodayPlanPanel`）、还可以干、钉选目标与快速开始区并入工作台
- 固定可用时间按工作日 / 节假日分设：设置 → 学习规划「固定可用时间（工作日 / 节假日）」按分区提供两个输入 `[data-study-fixed-workday]` / `[data-study-fixed-holiday]` 与保存按钮 `[data-study-fixed-save]`，写回 `studyZones` 的 `workdayMinutes` / `holidayMinutes`
- 专注会话：移除「离开」；点「开干」先打开加时弹层选可用时间，开始后显示 计时 / 休息一下 / 完成当前任务 / 结束本轮专注 / 暂时跳过该任务；「完成当前任务」在仍有可用时间且存在下一项可执行任务时自动开始下一项、不结束专注（toast 可撤销），无可用时间或无下一项时结束本轮；当前可用时间耗尽时自动结算并结束专注；「休息一下」为 5 分钟休息，可继续开干；「暂时跳过该任务」切到下一项可执行任务；活动会话中完成叶子任务不再按剩余预估分钟预扣可用时间（非活动完成仍按预估结算）
- 相关实现：`src/core/study/session.ts` 新增 `settleWork` / `tickWork` / `endFocusSession` / `switchFocusTask` / `totalEffectiveMinutes`；`src/modules/plan/controller.ts` 管理开干 / 休息 / 继续 / 完成接力 / 跳过 / 结束 / 自动结束与撤销
- 验收：`npm run verify:d43`（`scripts/verify-d43.mjs`，dev 服务器）——四页顶栏统一样式与导航合并 / 固定可用时间保存与显示 / 设置入口与锚点 / 专注会话接力 / 可用时间耗尽自动结束 / 手机 390px 四页无横向溢出；报告 `artifacts/verify-report-d43.json`；旧脚本 `verify:d38` / `verify:d39` / `verify:d41` 已适配

### 0.5.0 出题/判题模型独立配置与新增本地模型（D42 已完成源码与验收，未打包）

> 版本：源码版本号为 `0.5.0`（内部代号 D42）。按需求本轮**未重新打包**，`release/` 中的 Windows 安装包与 Android APK 仍为 0.3.8；`android/app/build.gradle` / `scripts/build-apk.mjs` 的默认版本已升至 `0.5.0` / `versionCode 11`。

- 出题 / 判题模型独立配置：`AppSettings.ai.taskModels?: { question?: string; grading?: string }` 保存模型配置 id（缺省 / 删除后回退当前模型）；`resolveModelForTask(settings, task)` 与 `configFromTaskSettings(settings, task)` 负责解析；`question_generate`（`src/core/ai/executors/paper.ts`）与 `gradeSubjectiveWithAI`（`src/core/ai/grading.ts`）各自使用对应配置，AI 助手的普通对话仍用当前模型
- 设置 → AI 模型新增「出题与判题模型」区（`src/modules/settings/TaskModelsSection.tsx`，`[data-task-models-section]`）：出题模型 `[data-task-model="question"]`、判题模型 `[data-task-model="grading"]` 两个下拉，首项「跟随当前模型」，其余选项为已配置模型（内置小模型带「（本地）」），修改后立即保存
- 内置小模型新增两项：`lfm2.5-2.6b`「LFM2.5 2.6B」（`LiquidAI/LFM2.5-2.6B-ONNX`，2.6B，WebGPU q4f16 约 1.48GB / WASM q4 约 1.79GB，8GB 内存 / 1GB 显存建议选 WASM）与 `phi4-mini`「Phi-4-mini (ONNX)」（`onnx-community/Phi-4-mini-instruct-ONNX-GQA`，3.8B，WebGPU 约 2.95GB / WASM 约 4.34GB，8GB 内存 / 1GB 显存非常吃紧，优先 WASM）。**说明**：社区微调版 Phi-4-mini ToolSense 目前只发布了 GGUF / LoRA 权重，没有可供浏览器端 transformers.js 加载的 ONNX 版本，因此目录收录的是同基座的社区 ONNX 转换版，卡片说明中已注明
- 验收：`npm run verify:d42`（`scripts/verify-d42.mjs`，dev 服务器）——设置界面下拉 / 分别保存与刷新回显 / 解析与删除回退 / 出题工具实际请求路由（出题模型端点与模型名）/ 本地模型目录六项；报告 `artifacts/verify-report-d42.json`

### 0.4.0 计划页 Clockie 式改造（D41 已完成源码与验收，未打包）

> 版本：源码版本号为 `0.4.0`（内部代号 D41）。按需求本轮**未重新打包**，`release/` 中的 Windows 安装包与 Android APK 仍为 0.3.8；`android/app/build.gradle` / `scripts/build-apk.mjs` 的默认版本已升至 `0.4.0` / `versionCode 10`。

- 计划页（`/plan`，`src/modules/plan/PlanPage.tsx` + `controller.ts`）重做为 Clockie 式三栏布局：顶栏 `[data-plan-topbar]`（品牌「计划 / 现在该干什么」、状态 `[data-plan-status-phase]`、时钟与逻辑日 `[data-plan-clock]`、今日已投入 / 已放弃、新建任务 / 导出备份 / 离开）；桌面左侧栏 `[data-plan-sidebar]`（5 个导航 `[data-plan-nav]`、分区待办 `[data-plan-sidebar-zone]`、本机安全保存卡）；手机端顶栏下横向页签 `[data-plan-tab]`，无横向溢出
- 五个视图：今日总览（`PlanWorkbench`：Hero 开干 / 休息 / 继续 / 完成 + 计时、今日可投入 = 各分区有效时间之和、分区概览加时 / 加任务、今日排程按 mustDo / canDo / deferred / atRisk 分组、快速开始、今日已完成与撤销）、任务清单（`PlanTasks`：树形层级、分区 / 状态 / 重要度筛选、折叠、同级上移 / 下移、添加子任务、编辑、删除）、分区与时间（`PlanZones`：复用 `ZonePanel`、每周计划、分区任务卡 `[data-zone-task-card]`）、回顾（`PlanReview`：今日投入 / 完成 / 离开清空 / 连续投入、最近 7 天投入、分区投入、今日流水与撤销、今日已完成）、设置与备份（`PlanSettings`：`StudySettingsSection` + 备份）
- 开干前「你现在有多少时间？」加时弹层（`AddTimeDialog`）：`[data-plan-addtime-row]` 按分区单选 + 公共池、15m / 30m / 1h / 2h 预设与自定义分钟、实时摘要与确认开干
- 弹层内边距修复：`Modal.tsx` 将 `bodyClassName`（`p-5 sm:p-6`）作用于滚动内容容器，新建任务 / 编辑 / 加时弹层内容不再贴边
- 验收：`npm run verify:d41`（`scripts/verify-d41.mjs`）——A 工作台结构 / B 开干会话 / C 任务清单 / D 分区与时间 / E 回顾 / F 设置与备份 / G 手机 390px 五页签无溢出与弹层内边距；报告 `artifacts/verify-report-d41.json`；旧脚本 verify:d38 / verify:d39 已适配新计划页结构与页签切换

### 0.3.9 首页改版、计划与目标（D34）+ 内置小模型（D40 已完成源码与验收，未打包）

> 版本：源码版本号为 `0.3.9`（内部代号 D34 + D40）。按需求本轮**未重新打包**，`release/` 中的 Windows 安装包与 Android APK 仍为 0.3.8；`android/app/build.gradle` / `scripts/build-apk.mjs` 的默认版本已升至 `0.3.9` / `versionCode 9`。

#### 一、首页改版与开干 / 休息 / 离开会话

- 首页标题改为「Welcome Back, VLearners!」（`h1[data-desk-welcome]`），左侧大号指针钟面，去掉一句话指挥 AI 输入条与右上角的新建按钮；主体为「现在推荐」开干卡（`data-study-start`）、今日概况、今日计划与「还可以干」
- 会话计时：开干（`data-study-start`）→ 进行中显示计时（`data-study-session-timer`）与手动投入进度；休息 5 分钟（`data-study-break`，`data-study-break-timer`）；继续开干；离开（`data-study-leave`）结算已投入分钟并清空当前时间，Toast 可撤销
- 右侧「我的目标」钉选区：只显示已钉选且未完成的目标，最多 3 个（`PINNED_GOAL_LIMIT = 3`）

#### 二、计划页（/plan）与目标页（/goals）

- 侧栏新增「计划」与「目标」入口；`/plan` 集中今日计划（`TodayPlanPanel`）、可用时间与分区、每周计划、时间管理设置（嵌入 `StudySettingsSection`）与任务弹层
- `/goals` 目标管理（`src/modules/goals/GoalsPage.tsx` + `src/core/study/goals.ts`）：增删改、分类、进度、实现时间（`goalDeadlineText`）、钉选、完成；数据表 `studyGoals`（Dexie schema version 4）

#### 三、设置页分页与填空 / 打印

- 设置页分 6 页签（`data-settings-tab` / `data-settings-panel`）：`model`（AI 模型）/ `permission`（AI 权限）/ `study`（时间管理）/ `logs`（操作日志）/ `backup`（数据与备份）/ `appearance`（外观与偏好）
- 填空空宽改为预设：短 / 默认 / 中 / 长 / N 行（`BLANK_PRESET_WIDTHS = { short: 60, default: 120, medium: 200, long: 320, lines: 120 }`，`blankLines` 1–10 默认 3；`data-blank-shape-select` / `data-blank-lines-input`），卡片、作答、错题与打印全链路统一
- 打印页改为 JS 精确分页（`PrintPaperPage.tsx`：`measure + paginateBlocks`，每页内容预算 250mm），每页 `article.print-page[data-print-sheet-page]` 含页眉「VDesk试卷」+ 试卷标题、页脚「第 i 页 / 共 N 页」；去掉顶部试卷袋行
- 手机端首页修复 Hero 卡片装饰光斑横向溢出，各页文档无横向滚动

#### 四、内置小模型（D40）

- 内置 4 个 ONNX 小模型（`src/core/local-models/catalog.ts`，`BUILTIN_MODELS`）：Qwen3 0.6B (Nano)（`onnx-community/Qwen3-0.6B-ONNX-OPT`，上下文 4096，推荐）、FunctionGemma 270M（`onnx-community/functiongemma-270m-it-ONNX`，2048）、LFM3 1.7B（`onnx-community/LFM3-1.7B-ONNX`，4096，提示 1GB 显存建议用 WASM）、MiniCPM5 1B（`skjortan/MiniCPM5-1B-ONNX`，4096）
- 设备与量化：WebGPU 用 `q4f16`，WASM 用 `q4`；设备偏好 `auto` / `webgpu` / `wasm`（WebGPU 不可用或加载失败时回退 WASM 并提示），下载源 `mirror`（hf-mirror.com）/ `hf`（huggingface.co），偏好保存在 localStorage `vdesk.localModels.prefs.v1`
- 模型文件缓存于独立 IndexedDB `vdesk-local-models`（store `files`），支持分文件下载进度 / 取消、已安装检测、模型加载 / 生成互斥、卸载与删除；运行时 `src/core/local-models/runtime.ts` 基于 `@huggingface/transformers`（onnxruntime-web），下载与推理全部本地完成（`env.allowRemoteModels=false` + 自定义缓存）
- ONNX Runtime WASM 资源由 `scripts/copy-ort-wasm.mjs`（`predev` / `prebuild`）复制到 `public/ort`（asyncify 与 plain 两套）；Electron 通过自定义协议 `vdesk-ort://ort/` 提供本地 WASM；Vite 将 `@huggingface/transformers` / `onnxruntime-web` 拆为独立异步 chunk 并 `optimizeDeps.exclude`
- 设置 → AI 模型页新增「内置小模型」区（`src/modules/settings/BuiltinModelsSection.tsx`，`data-builtin-models`）：硬件探测（内存 / 核心数 / WebGPU）、当前生效设备、存储占用、每个模型的定位与适配标注、两档量化体积、下载进度 / 取消 / 卸载 / 删除、设为当前、测试运行；已有模型配置卡片（`AiModelsSection`）支持 `builtinId` 只读并保留激活 / 删除 / 测试
- AI 主线集成：`AiModelConfig.builtinId` 贯穿创建 / 规范化 / 激活；`callModel` 与 `testConnection` 对内置模型走本地分支（`localChatModel` / `pingLocalModel`，apiKey 用 `local` 占位），本地模型不进入演示模式、不下发工具（纯文本对话），支持流式输出与中止生成；Qwen3 / LFM3 / MiniCPM5 关闭 thinking（`enable_thinking: false`）

#### 验收

- `npm run verify:d39`：0.3.9 的 D34 部分（首页改版 / 计划页 / 目标页 / 设置分页 / 开干·休息·离开 / 填空预设 / 手机不溢出 / 打印页眉页脚分页）——见下方验收脚本列表；`npm run verify:d40`（`scripts/verify-d40.mjs`）：内置小模型 8 步 / 64 项全部通过，覆盖设置区与硬件探测、下载进度 / 取消 / 缓存复用、激活切换、WebGPU 回退 WASM、测试运行、本地对话流式 / 中止 / 复用已加载生成器；报告 `artifacts/verify-report-d40.json`，截图 `artifacts/d40-*.png`
- 说明：verify:d40 为桩测试（拦截 transformers 运行时脚本与模型下载 URL，使用占位文件与假 pipeline），未执行真实权重下载与推理；已通过 hf-mirror.com 的模型文件树 API 核对 4 个仓库的文件清单与字节数，与 `catalog.ts` 一致。真实 ~400 MB 权重端到端下载 / 推理因网络较慢未在验收中执行

### 0.3.8 时间管理与三补充功能（D33 已完成）

> 版本：源码与安装包均为 `0.3.8`（内部代号 D33）。Windows 安装包 `release/VDesk-Setup-0.3.8.exe`、Android APK `release/VDesk-0.3.8.apk`（`versionCode` 8）均已重新打包，含 D32 读取降级补丁，可直接覆盖安装旧版。

#### 一、首页时间管理（替换旧的快捷功能区）

- 首页顶部欢迎语改为「现在学点啥？」（`h1[data-desk-welcome]`），保留中文问候、日期与指针钟面，右上角提供「新建任务」「新建资料」「新建试卷」；AI 输入条与示例数据引导条保留
- 「现在推荐」卡：当前最该做的一项任务、所属分区、重要程度、建议时间段、进度条、「做了 15 / 25 / 45 分钟」、完成、撤销上一步；今日概况四格（今日已投入 / 今日还可用 / 今日已完成 / 今日待办）并注明今天是工作日还是节假日、当前规划模式
- 今日计划 `[data-plan-section]`：快速添加（普通 / 重要）→ 任务按「现在 / 今天优先」「可以完成」「可能做不完」「时间充裕 · 暂不安排」四组自动排序；每项显示重要程度（低 / 中 / 高 / 紧急）、关联来源（试卷 / 笔记 / 错题）、剩余分钟与建议时间段，支持 ＋15′、编辑、删除（确认框）；完成后移入今日已完成区，可撤销
- 新建 / 编辑任务弹层：标题、备注、所属分区、重要程度、预估分钟、安排方式（按今天安排 / 时间充裕时自动后延，后者时间充裕且不紧急时不占当天计划）、安排日期、软截止、硬截止
- 可用时间拆「工作日」「节假日」：每个分区分别设置工作日 / 节假日固定额度（默认学习区 120 / 180 分钟），支持给分区或公共池临时 +15′ / +30′ / +60′ / +120′、清空分区、离开并清空全部当前时间；可新建 / 编辑 / 删除分区（删除时可把任务移到未分配）；「今日还可用」取固定额度剩余与当前池（分区专属 + 公共）的较大值
- 设置页新增「时间管理」：规划模式「专注单项（按重要程度逐项完成）」/「多项并进（按重要程度分配时间，权重 1 / 2 / 4 / 8）」；每周工作日 / 节假日点亮切换；自定义日期覆盖（优先级高于每周设置）
- 「还可以干」面板：未加入计划的试卷、笔记，以及 3 天内到期（未掌握）的错题，一键加入今日计划；试卷详情 / 笔记页 / 错题本详情的标题栏也有「加入计划 / 已在计划中」按钮（`data-add-to-plan`，按来源去重）
- 「每周计划区」：周一起 7 天列，列出每天安排的任务与剩余时长，支持上一周 / 下一周 / 回到本周；点任务打开编辑弹层改安排日期，每列可「+ 添加」
- 数据：Dexie v3 新增 `studyZones / studyTasks / studyWindows / studyUsage / studyEvents / studyExceptions`（详见 docs/02-数据模型.md）；旧的今日计划自动迁移为任务；全部操作（加时 / 清空 / 离开 / 进度 / 完成）写入事件并可撤销上一步

#### 二、错题复习间隔

- 复习间隔改为「当天 → 1 → 3 → 7 → 14 → 30 天」（`REVIEW_INTERVALS = [1, 3, 7, 14, 30]`，新错题当天到期，之后按 1 / 3 / 7 / 14 / 30 天递增，封顶 30 天）
- 错题详情显示复习信息（复习次数 / 上次复习 / 下次复习）

#### 三、填空题内联空与空宽

- 填空题干支持 `{{1}}`、`{{2}}`… 内联空位；编辑弹层提供「插入空」按钮与「空的大小（宽 px）」（40–480，默认 120）
- 题目卡片预览、作答页、结果页、错题详情、打印页统一把占位符渲染为等宽下划线（作答页为输入框）；未嵌入题干的多余空仍在作答页下方逐行补足
- AI 出题 / 建题工具同步支持题干占位符与 `blankWidth` 参数

#### 四、打印试卷超一页自动分页

- 打印页去掉应用外壳的高度与内部滚动限制（`@media print` 下还原 `html/body/#root` 及 `[data-app-shell]/[data-app-scroll]` 为可见溢出），题 / 大题 / 材料不再强制整块不拆，内容超一页时按 A4 自然分页（`@page` 页边距 16mm 14mm）
- 实测 36 道解答题长卷导出 PDF 为 10 页、单题短卷为 1 页（`artifacts/d38-print-long.pdf`）

#### 验收

- 新增 `npm run verify:d38`（`scripts/verify-d38.mjs`，dev 服务器）：10 步 / 82 项全部通过，覆盖首页与时钟、今日计划增删改 / 完成 / 撤销、高级新建与时间充裕后延、每周计划、可用时间与分区、设置模式与工作日节假日 / 自定义日期、还可以干与三处一键加入计划、错题间隔、填空内联空与空宽、打印分页；报告 `artifacts/verify-report-d38.json`，截图 `artifacts/d38-01…12-*.png`
- 回归：`verify:d37` 9 步 57 项、`verify:d32` 5 步 21 项、`verify:d30` 9 步 75 项、`verify:d27` 5 步 26 项全部通过（`verify:d37` / `verify:d30` 默认端口为 5174，本轮在 5173 上以 `VDESK_URL=http://127.0.0.1:5173` 运行）；`verify:desktop` 5 步 22 项全过（file:// + asar 生产构建，启动 → 首屏 1216ms、boot→painted 457ms）；`verify:apk` 全过（0.3.8 / versionCode 8）；Windows 安装包 `release/VDesk-Setup-0.3.8.exe`、Android APK `release/VDesk-0.3.8.apk` 已产出

### 0.3.7 题目体系与 AI 体系（D31 已完成）

> 版本：源码与安装包均为 `0.3.7`（内部代号 D31）。Windows 安装包 `release/VDesk-Setup-0.3.7.exe`、Android APK `release/VDesk-0.3.7.apk`（`versionCode` 7）均已重新打包，可直接覆盖安装旧版。本轮同时改造题目 / 题库（数据层 + UI）、AI 助手（工具包 + 权限四档 + 输入条）与手机端外壳。

#### 一、大题（复合题）与全卷连续题号

- 新增题型 `group`（大题）：大题自身只有题干、题干配图与解析，可容纳多个小题与说明性内容；小题挂在 `children` 上，小题 id 只存在于大题的 `children`，不写入 `paper.questionIds`
- 试卷编辑页「新增大题」（`data-add-group`）→ 大题卡片（`data-question-group`，含大题号 `data-group-number`、小题数 `data-group-child-count`）→「小题」（`data-add-group-child`）在父卡片内添加子题（`data-question-child`）
- 题号：全卷小题连续编号，大题本身与材料 / 非题目内容不占题号（`getPaperItems` 统一给出 `index`，大题项为 `index: null` + `groupStart`）；作答页、答题卡、结果页、打印页共用同一套编号，切换页面不重新编号
- 计分：大题不计分（`score: 0`），分值落在小题上；删除大题时会清理不再被任何试卷引用的小题行；组内小题支持上 / 下移（`moveGroupChild`）与整组排序

#### 二、题库

- 侧栏新增「题库」入口（`/bank`，第 4 项，位于试卷袋之后）：学科 / 题型 / 关键词筛选（`data-bank-filter-*`）、多选与全选、批量删除（`data-bank-bulk` / `data-bank-select-all` / `data-bank-bulk-delete`）、条目编辑学科 / 标签 / 来源（`data-bank-edit-*`）、大题子项折叠预览（`data-bank-expand`）、「加入试卷」（`data-bank-add-paper`，可选目标试卷与目标大题）
- 题库存的是「题目快照」：入库时深拷贝并重新分配 id，原题后续修改不会污染题库；取出到试卷时同样按快照新建题目行
- 一键入库：任何出现题目的位置都有一个 `AddToBankButton`（`data-bank-state` = `idle` / `added`，重复入库提示 `data-bank-duplicate`）——题目卡片、大题卡片、小题卡片、题目编辑器、作答页每题、结果页每题，以及试卷编辑页的「整卷入库」（`data-whole-paper-to-bank`）
- 判重按 `originQuestionId`：同一来源题重复入库直接返回已有条目

#### 三、题目配图

- 题干配图 `stemImages` 打通录入 → 作答 → 结果 → 打印：编辑器配图区（`data-stem-images-section`）支持上传 / 粘贴 / 删除，普通题、大题、材料三类都可用；作答页（`data-answer-stem-image`）、结果页（`data-result-stem-image`）、打印页（`data-print-stem-image`）、题目卡片缩略图统一渲染

#### 四、AI 输入条：模型与思考强度合并

- 输入条下一行只保留一个控制件：`模型名 · 强度 ⌄`（同一元素同时挂 `data-ai-model-select` 与 `data-ai-thinking-select`），点开为向上弹出的面板（模型列表 + Off / Low / High / Max），右侧发送键为圆形向上箭头，贴合参考样式
- 选择即时持久化（`settings.ai.activeModelId` / `settings.ai.reasoningEffort`），刷新后保持；权限入口保留为紧凑按钮（`data-ai-confirm-toggle`）

#### 五、AI 工具包

- 57 个工具按 7 个工具包归类（`src/core/ai/permission.ts`）：资料夹 / 试卷与题目 / 题库 / 错题本 / 笔记与计划 / 作答与阅卷 / 界面与提问；注册表按前缀映射（`question_*` → 试卷与题目、`bank_*` → 题库）
- 新增 `bank_*` 7 个工具（`bank_list` / `bank_get` / `bank_add` / `bank_import` / `bank_update` / `bank_delete` / `bank_stats`），AI 可检索题库、整卷入卷 / 单题入库、从题库取题到试卷、维护条目（可撤销）
- 设置 → AI 权限页可按包开关（`data-tool-pack-toggle`），关闭的包不再下发给模型；工具调用卡显示所属工具包（`data-tool-pack`）

#### 六、权限四档

- `settings.ai.permissionMode` 四档：`readonly` 仅读取 / `restricted` 受限权限（所有修改都需审批）/ `default` 默认权限（小改直接执行，危险写与批量 ≥10 需审批）/ `full` 完全权限（不审批）
- 「仅读取」下不下发写 / 危险工具，即使模型硬调也会被 `agent` 拒绝并提示去设置切换；旧字段 `confirmWrites` 自动迁移（`true` → `restricted`）
- 审批卡会写明原因（危险写操作 / 影响 N 个对象 / 受限权限所有修改，`data-ai-confirm-reason`）

#### 七、AI 出大题

- `question_create` / `question_generate` 支持 `type: 'group'` + `children`：先建大题再按 `parentId` 建小题，兼容旧的平铺格式；系统提示新增「大题结构」与「material 非题目内容」两条规则，命题时可按资料出整道大题

#### 八、手机端：去底栏、改抽屉

- <768px 删除底部 tab 栏，只保留顶部栏菜单按钮（`data-mobile-nav-toggle`）→ 左侧抽屉（`SideDrawer`，条目 `data-mobile-nav-item`，含题库与设置），选择后关闭抽屉并跳转；桌面 64px 图标导航不变

#### 九、AI 读取文件：全模型尝试 + 接口报错自动降级（D32）

- `fs_read` 读图片不再受「图片输入（视觉模型）」开关限制：所有模型都会先尝试把图片作为多模态 `image_url` 交给模型（`settings.ai.vision` 仅作为界面标记保留，不再阻止附图）
- 接口因内容报错时自动降级：HTTP 400 / 413 / 415 / 422，或报错信息含 image / vision / multimodal / unsupported / too large / context length / payload 等关键词时，Agent 移除请求中的图片消息，把工具结果改为 `imageAttached: false` + note「当前模型接口无法接收图片内容，已降级为只返回文件信息（名称 / 类型 / 大小）」，同步更新持久化 tool 消息与工具卡，追加一条系统说明后重试一次
- 降级后的回复会明确告知用户：当前模型无法接收图片（或内容超出上限），可到「设置 → AI 模型」换用支持图片输入的多模态模型，或说明想了解文件中的哪部分内容；超长正文（> 6000 字符）同样截断并标注「正文过长，已只保留开头部分」
- 系统提示同步：读到 `imageAttached: false` + 降级 note 时不得猜测图片内容；设置页「图片输入（视觉模型）」说明改为「不标记也会尝试，接口报错时自动降级」
- 验收：新增 `npm run verify:d32`（`scripts/verify-d32.mjs` + 本地 mock OpenAI `scripts/lib/mock-d32.mjs`，dev 服务器）：5 步 / 21 项全部通过，覆盖「vision=false 也附图」「mock 返回 400 后降级重试」「持久化与工具卡同步降级」；报告 `artifacts/verify-report-d32.json`，截图 `artifacts/d32-01-attach-image.png`、`d32-02-degrade.png`
- 回归：`verify:d37` 9 步 57 项、`verify:d30` 9 步 75 项、`verify:d27` 5 步 26 项全部通过；`scripts/verify-d27.mjs` 顺带修好两处失效假设——D31 起 `ai.baseUrl / model / vision` 只是「当前模型」的镜像（`normalizeAiSettings` 会用 `models` + `activeModelId` 覆盖），脚本改为同时写入单模型配置，清理阶段改为整体还原 `ai` 快照
- 说明：本轮只改 AI 逻辑与文档，`release/` 中的 0.3.7 安装包 / APK 仍是上一轮构建（不含该补丁），需要时执行 `npm run dist:win` 与 `npm run apk:build` 重打

#### 验收

- 新增 `npm run verify:d37`（`scripts/verify-d37.mjs`，dev 服务器）覆盖上述八项 + 1440 桌面与 390×844 手机；报告 `artifacts/verify-report-d37.json`（9 步 / 57 项全部通过，21 张截图 `artifacts/d37-01…21-*.png`，控制台与页面零错误）
- 本轮修复的三个 bug：`bankRepo.findByOrigin` 误用未建索引的 `originQuestionId` 导致试卷编辑页整页崩溃（改全表 filter）；结果页 `useMemo` 写在 early-return 之后触发 `Rendered more hooks than during the previous render`；设置页工具包开关 `nextDisabled` 取反导致开关失效
- 回归与打包验收：`npm run verify:desktop` 5 步 22 项全过（file:// + asar 生产构建，启动 → 首屏 3107ms）、`npm run verify:apk` 4 步 27 项全过（元数据 / 包内资源 / 签名 / 对齐）；Windows 安装包 `release/VDesk-Setup-0.3.7.exe`、Android APK `release/VDesk-0.3.7.apk`（`versionCode` 7）已产出

### 验收脚本（可选）

需要先 `npm run dev`，再执行（使用本机 Chrome，headless）：

- `npm run verify:d2`：新建文件夹 → 进入 → 上传 → 预览放大 → 删除撤销 → 列表视图
- `npm run verify:d2b`：新建文本 → 编辑保存 → 刷新后持久化 → 重命名 → 多选删除撤销 → 级联恢复 → 空白右键菜单
- `npm run verify:d3`：50 文件上传与性能 → 排序 → 搜索/筛选 → 框选 → 拖拽移动 → 回收站 → 前进后退
- `npm run verify:d4`：新建试卷 → 录入 10 题（5 种题型）→ 回填校验 → 排序 → 改分/删题 → 刷新持久化 → 树导航
- `npm run verify:d4b`：非题目内容 / 不定项 / 试卷级分值 + 漏选分 / AI 判题配置 / 校验 / 持久化
- `npm run verify:d5`：作答与自动保存 → 刷新续答 → 交卷判分（含漏选）→ 结果页 → 错题入库 → 导出 JSON → 导入副本 → 打印卷面
- `npm run verify:d5b`：填空多答案判分 + 标记题目（答题卡角标 / 刷新保留）
- `npm run verify:d6`：错题入库 → 分类筛选 / 搜索 → 详情（原因 / 反思 / 标签 / 掌握度）→ 批量掌握度 → 复习翻卡 → 组卷 → 删除
- `npm run verify:d6c`：手动添加错题（两步录入单选 / 填空）→ 保存 → 搜索 / 标签筛选 → 组卷 → 复习 → 刷新持久化
- `npm run verify:d7`：新建笔记 → 全标签 BBCode（标题 / 样式 / 列表 / 引用 / 代码 / 链接 / 公式 / 表格 / 折叠 / 图片）→ 预览断言 → 工具栏 → 自动保存 → 刷新持久化 → 标签 / 搜索 / 置顶 / 删除
- `npm run verify:d7b`：左预览右代码双栏 → 布局顺序 → 预览只读 → 代码编辑实时预览 → 刷新持久化
- `npm run verify:d7c`：富文本规则（代码模式）：部分选中拆颜色/加粗/字号/斜体/删除线、再次应用取消、连续应用不嵌套、跨颜色边界拆分
- `npm run verify:d7d`：左只读预览 / 右代码双栏布局 → 代码编辑实时预览 → 双向同步滚动 → 预览只读 → 刷新持久化
- `npm run verify:d7e`：行内样式选区回归：部分加粗 / 再次应用取消 / 颜色部分拆分 / 字号部分拆分 / 整段加粗后，选区恰好是原选中文字（不含 BBCode 标签、不向后多选字符）
- `npm run verify:d7f`：笔记本修复回归：列表源码换行不再多出空首项、行内代码 `[icode]` 转义与工具条插入、多行引用保留换行、链接插入后光标可回车换行、刷新后渲染一致
- `npm run verify:d8`：AI 设置保存 + 测试连接（本地 mock OpenAI）→ 多工具任务（fs_list → ui_toast → note_create，笔记真实入库）→ 危险操作确认（取消不删除 / 确认后删除）→ 多会话与刷新持久化 + 控制台零错误
- `npm run verify:d9`：AI 独立页面与侧栏入口 → 演示模式徽标/横幅 → 会话管理（新建 / 重命名 / 删除）→ 整理资料夹 → 本次操作撤销 → 生成笔记 / 出复习卷 / 排计划 → 设置页操作日志撤销 → 刷新后会话恢复 + 控制台零错误
- `npm run verify:d10`：造跨模块数据 → Ctrl+K 检索命中试卷 / 题目 / 笔记并跳转 → 资料夹文件与文件夹定位 → 设置页导出 ZIP / JSON 校验结构与数量 → 覆盖导入对齐 → 合并导入只补缺 → 控制台零错误
- `npm run verify:d11`：笔记本分栏拖动 / 比例持久化 / 双击复位 / 方向键微调 → AI 演示模式过程面板（思考 + 工具合并、折叠、刷新恢复）→ mock 真实模型 `reasoning_content` 进入过程面板 + 控制台零错误
- `npm run verify:d11b`：三主题切换即时生效并持久化 → 三主题 × 五页面无白屏 → 1024 宽度无横向溢出 → 故意渲染错误触发兜底页并可返回桌面 → 控制台零错误
- `npm run verify:d13`：小目录不虚拟化（DOM 完整）→ 写入 1000 个测试文件后网格虚拟化（只渲染视口行、滚到底部可见第 1000 条、长帧 0）→ 列表视图同样虚拟化 → 虚拟行点击选中 → 清理数据回到非虚拟路径 + 控制台零错误
- `npm run verify:d14`：首次使用引导条与基线 → 一键载入示例数据并校验各表增量与「最近打开」→ 浏览试卷 / 错题 / 笔记 / 资料夹 → 设置页示例状态与示例备份导出 → 重复载入幂等 → 清除示例数据回到首次使用状态 + 控制台零错误
- `npm run verify:d15`：任意页面 `Ctrl+Alt+N` 新建笔记（含 StrictMode 不重复 / Ctrl+K / Ctrl+J 回归）→ 载入示例并注入 BBCode 题目 → 作答页 / 结果页 / 打印页断言加粗、斜体、KaTeX、内联选项、无字面标签 → 清理示例数据 + 控制台零错误
- `npm run verify:d16`：助手界面结构（欢迎语、无工作区 / 预设 / 模型选择、快捷指令菜单、变更手动确认开关）→ 开关持久化 → 开启后 fs_mkdir 先弹确认卡并确认执行 → 关闭后直接执行 → 非题目内容在编辑 / 作答 / 结果 / 打印四页无左侧竖条且打印页无标签 → 清理测试数据 + 控制台零错误
- `npm run verify:d17`：注册表校验 `ui_ask_user`（工具总数 57 / risk=read / 参数 schema）→ 演示模式触发提问卡（问题 / 3 选项 / 自由输入 / 跳过 / 等待中状态 / 无最终答复）→ 选项提交后工具完成且答复引用选择 → 自由输入回填 → 跳过按默认继续 → tool 消息持久化 → 等待中停止生成不卡死 → 清理数据 + 控制台零错误
- `npm run verify:d18`：桌面欢迎语与时段问候 + 实时钟面（表盘 / 三针 / 数字时间格式） → 今日计划基线 → 回车添加 → 勾选完成并刷新保持 → 编辑标题 / 优先级 → 删除后撤销恢复 → 以重要优先级添加 → 清理测试计划 + 控制台零错误
- `npm run verify:d19`：桌面 / 助手空态 / 一轮对话 / 题目界面 / 设置页去 AI 味断言（任务式文案、中性空态、单头像、过程与子项默认折叠可展开、无 D8/D9 占位）→ 清理测试数据 + 控制台零错误
- `npm run verify:d22`：手机外壳与笔记本移动端（桌面 1440 骨架回归 → 390×844 DPR3 触摸视口下顶部栏 / 底部 6 tab 导航 / 无横向溢出 → 笔记本列表 / 详情 / 编辑预览标签 / 返回 → 横屏 844×390 与平板 768×1024）
- `npm run verify:d22b`：逐页手机验收（桌面 / 资料夹 / 试卷袋 / 试卷编辑 / 作答 / 结果 / 错题本 / 笔记本 / AI 助手 / 设置，390×844 下关键内容可见且无横向溢出）
- `npm run verify:d25`：桌面钟面验收（SVG 表盘结构 / 40px / 12 刻度 / 三针 → 三针角度与 HH:MM:SS 一致 → 秒针每秒走 6° → 暖色 / 极简白 / 深色三套主题配色跟随令牌 → 390×844 手机视口可见且无横向溢出 + 控制台零错误）
- `npm run verify:d27`：视觉开关（设置页默认关 → 开启并持久化）→ mock 模型下 `fs_read` 读取资料夹图片（工具结果 `imageAttached:true`、无 base64，下一轮请求携带 `data:image/` 图片）→ 命题过程中工具卡常显阶段与流式 JSON（过程文本长度递增）→ 题库新增 2 题、完成后处理过程默认折叠且展开仍保留过程文本 → 清理测试数据 + 控制台零错误
- `npm run verify:d28`：作答页 / 结果页 / 打印页化学式渲染（`[chem]` + mhchem：下标、电荷上标、块级方程式，无 KaTeX 错误与字面标签）→ 笔记工具条「化学式」按钮插入 `[chem]H2O[/chem]` → 系统提示与 question_* 工具描述提示 `[chem]` → 清理示例数据 + 控制台零错误
- `npm run verify:d29`：0.3.2 三项更新验收——AI 思考强度四档（`data-ai-thinking` / 持久化 / 请求体 `reasoning_effort`）→「本次操作」面板与输入卡同宽 → 答题卡模式 / 非选择题图片作答 / 退出三选一 → 390×844 手机五个侧栏抽屉 / 1440 桌面无回归；报告 `artifacts/verify-report-d29.json`（10 步 / 113 项）
- `npm run verify:d30`：0.3.3 体验优化八项验收——答题卡模式不显示题干（逐题仍显示）→ 思考强度下拉框 `data-ai-thinking-select`（默认 High、持久化）→ `question_generate` 返回 `material` 非题目内容 → 导航类工具只在回复下方给链接（`data-ai-reply-link-to`）→ 思考过程面板内部滚动（`data-ai-process-scroll`）→ 「+」添加上下文（资料 / 试卷 / 错题 / 本机文件，`data-ai-composer-plus` / `data-ai-attachment-chip`）→ 多模型配置与对话内切换（`data-ai-models` / `data-ai-model-select` / `data-ai-model-vision` / `data-ai-model-temperature-hint`）→ 工具调用不限次数；报告 `artifacts/verify-report-d30.json`
- `npm run verify:d32`：AI 读取降级验收——`fs_read` 在未开启视觉开关时也把图片附给模型（mock 收到 `image_url`、工具结果 `imageAttached: true` 且不含 base64）→ mock 对带图请求返回 HTTP 400 后自动降级（移除图片消息、重建工具结果 `imageAttached: false` + 降级 note、带「无法交给当前模型」说明重试）→ 最终回复明确提示用户 → 持久化 tool 消息与 toolResult 同步为降级结果 → 清理数据；报告 `artifacts/verify-report-d32.json`（5 步 / 21 项）
- `npm run verify:d38`：0.3.8 验收——首页欢迎语与时钟 / 今日计划增删改·完成·撤销 / 高级新建（时间充裕后延）/ 每周计划翻周与改安排日期 / 可用时间与分区加时·清空·离开·增删改 / 设置规划模式·工作日节假日·自定义日期 / 还可以干与试卷·笔记·错题一键加入计划去重 / 错题复习间隔当天→1/3/7/14/30 天 / 填空内联空与空宽（预览·作答·打印）/ 打印分页（print 媒体样式与 PDF 页数）；报告 `artifacts/verify-report-d38.json`（10 步 / 82 项）
- `npm run verify:d39`：0.3.9 验收（dev 服务器）——首页 Welcome Back, VLearners! 与左大时钟 / 目标页增删改·钉选上限·完成 / 计划页（今日计划 / 时间 / 周计划 / 时间管理设置）/ 设置页 6 页签 / 开干→计时→休息→继续→离开结算与撤销 / 填空预设宽度（60 / 120 / 200 / 320px）与多行 / 打印页眉页脚·精确分页（短卷 1 页、长卷 N 页与 PDF 页数一致、print 媒体样式）/ 1440 与 390 手机视口无横向溢出；报告 `artifacts/verify-report-d39.json`（9 步 / 74 项）
- `npm run verify:d40`：内置小模型验收（dev 服务器，桩测试）——内置模型区与硬件探测 / 下载进度·取消·缓存复用 / 设为当前并切换 / WebGPU 回退 WASM / 测试运行 / AI 对话本地流式回复与中止 / 复用已加载生成器；报告 `artifacts/verify-report-d40.json`（8 步 / 64 项）
- `npm run verify:d42`：0.5.0 出题 / 判题模型独立配置验收（dev 服务器）——设置页出题与判题两个下拉（跟随当前 + 各配置模型）/ 分别选择并保存 `ai.taskModels` 与刷新回显 / `configFromTaskSettings` 解析与删除所选模型后回退当前模型 / `question_generate` 实际请求发往出题模型的端点与模型名 / 内置模型目录新增 LFM2.5 2.6B 与 Phi-4-mini；报告 `artifacts/verify-report-d42.json`
- `npm run verify:d41`：0.4.0 计划页 Clockie 式改造验收（dev 服务器）——工作台结构 / 开干加时弹层与会话 / 任务清单筛选排序子任务 / 分区任务卡与每周计划 / 回顾统计与流水撤销 / 设置模式持久化 / 手机 390px 五页签无溢出与弹层内边距；报告 `artifacts/verify-report-d41.json`
- `npm run verify:d43`：0.6.0 验收（dev 服务器）——四页顶栏统一样式与 `/` → `/plan` 导航合并 / 固定可用时间按工作日·节假日配置与持久化 / 设置入口与锚点 / 专注会话（开干加时·休息·继续·完成接力·暂时跳过·结束本轮·可用时间耗尽自动结束）/ 390px 手机四页无横向溢出
- `npm run verify:apk`：APK 验收（aapt2 包名 / 版本 / minSdk / targetSdk / 应用名与图标密度、包内 assets/public、方形 / 圆形 / 自适应启动器图标、apksigner 验签、zipalign 4 字节对齐）
- `npm run verify:d20`：桌面欢迎语 / 时段问候 / 日期 / 实时钟面与秒针走针 / 输入条复原 / 无衬线字体 → 助手空态标题 → 新题型（解答 / 主观 / 作文）与作文 [data-word-limit] 校验 → 作答区间距（作文 22 行、主观 7 行）→ 交卷后 AI 判题按钮与待判分 → mock 模型判分后得分与评语 → 打印页作文横线与标签 → 清理测试数据 + 控制台零错误
- `npm run verify:desktop`：启动打包后的 `VDesk.exe`（默认取 `%TEMP%\vdesk-release\win-unpacked`，可用 `VDESK_EXE` 指定）→ 通过 CDP 断言 file:// 加载构建产物、窗口标题、启动页内联且在首屏后移除、启动耗时（进程启动 → 首屏 < 15s，报告 `meta.timings`）、桌面欢迎语「现在学点啥？」/ 时段问候 / 实时钟面（表盘 + 三针）、侧边导航、今日计划新增与刷新持久化（删除经确认弹层）、设置页与 AI 助手路由、控制台零错误（`artifacts/verify-report-desktop.json`）；`VDESK_BROKEN_TEMP` 可模拟临时目录失效（`artifacts/verify-report-desktop-broken-temp.json`）

截图与 JSON 报告输出到 `artifacts/`（`verify-report*.json`）。

## AI 配置（D8 起生效）

设置 → AI 模型：填入 BaseURL、API Key、模型名即可。默认 DeepSeek：

- BaseURL: https://api.deepseek.com/v1
- Model: deepseek-chat

点「测试连接」可验证连通性（返回延迟与错误原因）。未配置 Key 时自动进入**演示模式**（本地规则引擎模拟模型、工具真实执行）；也可以手动勾选「演示模式」用本地规则体验。

## 数据说明

- 所有数据保存在浏览器 IndexedDB（库名 vdesk），刷新不丢。
- 换浏览器 / 换电脑：设置 →「数据与备份」导出 ZIP（推荐）或 `.vdesk.json`，在目标设备用「导入备份…」恢复；覆盖模式会清空本机数据，合并模式只补充缺失记录。
- 清除浏览器站点数据会丢失本地记录，请定期备份。
- 想快速看效果：桌面引导条或 设置 →「数据与备份」都可以一键载入示例数据（固定 ID、可单独清除，不影响已有数据）；仓库内 artifacts/demo/vdesk-demo.vdesk.json 是可导入的示例备份。

## 设计文档

见 [docs/README.md](docs/README.md)：需求、数据模型、架构、AI 工具协议、交互视觉、14 天开发计划、决策记录。

## 技术栈

React 18 + TypeScript + Vite + Tailwind CSS + Dexie(IndexedDB) + zustand +
lucide-react + dnd-kit + KaTeX + JSZip。
