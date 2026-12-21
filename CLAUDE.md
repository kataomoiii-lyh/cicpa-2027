# CLAUDE.md —— 站点维护与协作说明

## 项目是什么
CICPA（中国注册会计师）2027 专业阶段备考站：用于每天在手机 / iPad / 电脑上打开，看当天的会计大题（计算分析题、综合题）、复习卡、变形小题，并查看学习进度和关键日期。
纯静态站点，部署在 GitHub Pages：<https://kataomoiii-lyh.github.io/cicpa-2027/>（main 分支根目录，推送后约 1 分钟生效）。

## 你的任务
在本地改进 **界面美观度与性能**。只改 UI 文件：`index.html`、`css/`、`js/`、`assets/`、`manifest.webmanifest`、`sw.js`。

## 界面与性能偏好（必须遵守）
- 所有界面文字用**简体中文**。
- **iPhone（Safari，约 390px 宽）、iPad（竖屏 + 横屏）、桌面浏览器都必须正常显示**，这是硬性要求：保留 viewport meta、`safe-area-inset`、点击目标 ≥ 44px、正文字号不小于 16px、**固定浅色背景（站长 2026-12-21 指定，不做深色模式，不跟随系统切换）**、表格 / 会计分录在容器内横向滚动而不撑破页面。
- 界面要干净、好看、快：不要引入重型框架、不要依赖外部 CDN；保持“无构建步骤”，直接 `index.html + css + js` 即可运行。
- 保留“添加到主屏幕”能力（`manifest.webmanifest` + `assets/apple-touch-icon.png`）。

## ⚠️ 数据由另一个助手每天自动写入——不要动
`data/` 目录由另一个助手“CICPA备考管家”**每天自动提交**（它会新增题目文件、改 `progress.json`）。因此：
1. **不要修改 `data/` 的 JSON 结构或文件布局**。若确实需要新增字段，只能“向后兼容地新增”（旧数据没有该字段也要能正常显示），并同步更新本文件，且不要重命名 / 删除现有字段。
2. **每次开始修改前先 `git pull --rebase`**，避免与自动提交冲突；改完及时 `git push`。
3. 前端读取数据时必须容忍缺字段（例如 `cards`、`variant` 为空数组时对应区块不显示）。
4. 不要把 `data/` 里的内容硬编码进 UI 文件。

## 目录结构
```
index.html              入口（单页，hash 路由：#/ #/roadmap #/summaries #/summary/s-acc-19 #/summary/s-acc-19/quiz #/problems #/problem/p1 #/problem/p1/cards #/cards #/timer #/progress #/dates #/backup）
css/style.css           样式（CSS 变量 + 固定浅色 + 响应式）
js/study.js             本机学习记录：计时、自测判分、清单、备份合并（只读写 localStorage，不碰页面），先于 app.js 加载
js/app.js               页面与数据读取（原生 JS，无依赖）
assets/                 图标（apple-touch-icon.png 180px，icon-192/512.png）
manifest.webmanifest    PWA 清单
sw.js                   离线缓存（Service Worker，联网优先，断网时用上次缓存）
data/index.json         清单：{version, updated, problems:["problems/0001.json",…], dates:"dates.json"}
data/progress.json      进度与状态
data/problems/NNNN.json 每道大题一个文件（NNNN = 题号补零到 4 位）
data/dates.json         关键日期 {items:[{start,end,when,label,note,estimate}]}
data/roadmap.json       学习路线（可选，见下文“学习路线数据约定”）
data/summaries/*.json   章节总结（可选，见下文“章节总结数据约定”）
```
前端取数方式（`js/app.js` 的 `load()`）：
- `index.json`、`progress.json`、`dates.json` 和清单里**最后 3 道题**：每次都带 `?v=时间戳` + `cache:'no-store'`，保证早上推题、下午补卡片立即可见。
- 更早的题：不带时间戳，用 `cache:'no-cache'` 走 ETag 校验（没变化只回 304）。管家若修改旧题，最多约 10 分钟（GitHub Pages CDN 缓存）后可见；点页脚“刷新数据”会全部重新校验。
- 先取“清单 + 进度 + 最新 3 道”就渲染，更早的题在后台补齐；切回页面（离开超过 30 秒）只更新清单、进度、日期和最新 3 道。
- `data/roadmap.json` 直接按文件名读取，不需要写进 `index.json`；没有这个文件时，路线页显示“还没上线”，首页不显示清单。章节总结和更早的题一样在后台补齐。
- 数据没变化就不重绘；有变化时重绘会保留展开的解析、翻开的答案和滚动位置。
- `sw.js` 对所有同源 GET 请求“联网优先”，成功即写入缓存（缓存键去掉 `?v=`）；断网时用缓存，并在页面顶部提示“当前离线”。

## 数据格式（不要改）
**大题** `data/problems/NNNN.json`（单个对象）：
```json
{ "id":"p1", "n":1, "date":"2026-12-15", "subject":"会计", "topic":"所得税", "title":"…", "type":"计算分析题|综合题",
  "question":["题干每段一个字符串"], "requirements":["各小问，不带序号"],
  "solution":[{"title":"小问名","lines":["解析每行一个字符串"]}],
  "journal":["分录，每行一个字符串，用全角空格对齐"], "expansion":["考点发散"], "points":["考点清单"],
  "cards":[{"q":"","a":""}], "variant":[{"q":"","a":""}] }
```
- `cards` / `variant` 早上推题时为 `[]`，下午 1 点由管家补全。
- 状态与排序：以 `n` 升序，最新一题 = `n` 最大。

**进度** `data/progress.json`：
```json
{ "asOf":"2026-12-15", "currentSubject":"会计", "currentTopic":"所得税", "currentPhase":"寒假：先啃会计",
  "problemStatus":[{"id":"p1","status":"待做|已做完|没懂，待复讲","note":""}],
  "phases":[{"name","focus","status":"未开始|进行中|已完成"}],
  "subjects":[{"name","phase","status","note"}], "topics":[{"name","status","note"}],
  "log":[{"date":"12 月 15 日","text":""}] }
```
- `problemStatus.status` 只会是 “待做”“已做完”“没懂，待复讲” 三种；UI 的计数按“已做完”统计。
- 浏览器 localStorage 里的本机标记只是附加功能，**事实来源是 `data/progress.json`**。

## 本地预览
```powershell
git pull --rebase
python -m http.server 8000
# 浏览器打开 http://localhost:8000/ ；手机 / iPad 预览用电脑局域网 IP:8000，或用开发者工具的设备模拟
```
没有 Python 时可用 `npx serve .`。注意不能直接双击打开 index.html（file:// 下 fetch 会被拦）。

## 发布
```powershell
git pull --rebase
git add index.html css js assets manifest.webmanifest sw.js CLAUDE.md README.md
git commit -m "ui: …"
git push
```
推送后等约 1 分钟，手机上强制刷新验证。

## 改完自查清单
- 390px 宽（iPhone）：无横向溢出，底部导航不遮挡内容，刘海 / Home 条区域安全。
- iPad 竖屏 / 横屏：布局合理，不是把手机页面简单拉宽。
- 系统开着深色模式时，页面仍是浅色；文字对比度足够。
- 会计分录：宽屏为“科目 | 借方 | 贷方”三列；手机上科目可折行、金额始终可见（解析不出金额时退回原样显示，可横向滚动）。
- iPad 横屏（≥1024px）题目详情为左右两栏。
- 断网后刷新仍能打开，并显示“当前离线”提示。
- 断网或数据加载失败时有友好提示。

## 章节总结数据约定（v2）
- 每份章节总结一个文件：`data/summaries/<文件名>.json`（例如 `data/summaries/acc-19.json`、`data/summaries/acc-27.json`）。
- `data/index.json` 可含 `"summaries": ["summaries/acc-19.json", ...]`，按学习顺序排列。
- `data/progress.json` 可含 `"summaryStatus": [{"id":"s-acc-19","status":"未读|已读|需重读","note":""}]`；正式状态以 `data/progress.json` 为准，前端“已读”按钮仅存本机。
- 路由：`#/summaries`（列表）、`#/summary/<id>`（正文）。单份总结必填 `id`、`subject`、`title`、`date`、`sections`；`blocks` 仅支持 `text`、`list`、`table`、`journal`、`warn` 五种类型（未知类型跳过）。
- **公开仓库内容红线**：所有内容必须原创，不放任何辅导机构原题或照抄教材，不写入姓名、学校、行程等个人信息。

### 自测题格式（能判分的写法）
- `selfTest[].q`：`【单选】题干` 或 `【多选】题干`，换行后每行一个选项，`A. …`；`selfTest[].a`：`B。解析` 或 `ABD。解析`。
- 格式对不上的题不计分，自动退回“显示答案”的翻卡。答对率 ≥ 80% 才建议做大题。
- `related` 写相关大题的 id（如 `["p1","p2"]`）：达标后显示这些大题，大题页也会出现“先看本章总结”。

## 学习路线数据约定（`data/roadmap.json`）
```json
{ "version":1, "updated":"2026-12-21",
  "subjects":[{"name":"会计","short":"会计"}],
  "segments":[{"id","subject","name":"第 0 段","title","kind":"主线|副线","start":"2026-12-22","end":"2026-12-27","chapters":["章节 id"],
    "days":[{"date":"2026-12-22","tasks":[{"type":"summary|problem|cards","id":"s-acc-19"},{"type":"text","text":"…"}]}], "daily":"没有逐日安排时每天显示的一句话"}],
  "chapters":[{"id","subject","ch":"19","name","pace":"快过|细学","summary":"s-acc-19","need":3,"topics":["大题 topic 名"],"status":"已完成"}] }
```
- 改计划只改这个文件：调日期改 `start` / `end`，排每天任务改 `days`。`days` 和 `daily` 都可省略，省略时首页按“先读总结，再做本段大题”自动排。
- `need` 是本章要做完的大题数。`topics` 用来把大题归到章节，省略时用章节名匹配大题的 `topic`。
- 章节状态自动算：未学 → 已读总结 → 刷题中 → 已完成（总结已读 + 自测达标 + 做完 `need` 道）。写了 `"status":"已完成"` 就直接显示已完成。

## 本机记录（localStorage，不进仓库）
- 键名 `cicpa:status / cards / sum / quiz / tasks / goals / log`，每个都是“键 → 值”的表；`cicpa:mt` 记每个键最后改动的时间；`cicpa:timer` 是正在进行的计时。
- 计时只存开始时刻，时长现算，所以锁屏、关页都不影响。网页关着时不能推送提醒；超过 3 小时的提醒要打开网页才会出现。
- 备份合并规则：同一个键以改动时间较新的为准，删除也算改动；导入前自动留一份，可撤销一次。
- iPhone / iPad 上，主屏幕图标打开的版本和 Safari 各存各的，请固定用一个。
- **每周目标、学习时长只留在本机，不要写进代码或 `data/`。**
