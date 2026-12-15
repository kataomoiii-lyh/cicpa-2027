# CLAUDE.md —— 给皇上的 Claude 的工作说明

## 项目是什么
CICPA（中国注册会计师）2027 专业阶段备考站：皇上（Yunheng）每天用手机 / iPad / 电脑打开，看当天的会计大题（计算分析题、综合题）、复习卡、变形小题，并查看学习进度和关键日期。
纯静态站点，部署在 GitHub Pages：<https://kataomoiii-lyh.github.io/cicpa-2027/>（main 分支根目录，推送后约 1 分钟生效）。

## 你的任务
在这台 Windows 电脑上改进 **界面美观度与性能**。只改 UI 文件：`index.html`、`css/`、`js/`、`assets/`、`manifest.webmanifest`。

## 皇上的偏好（必须遵守）
- 所有界面文字用**简体中文**。
- **iPhone（Safari，约 390px 宽）、iPad（竖屏 + 横屏）、桌面浏览器都必须正常显示**，这是硬性要求：保留 viewport meta、`safe-area-inset`、点击目标 ≥ 44px、正文字号不小于 16px、深色模式（`prefers-color-scheme`）、表格 / 会计分录在容器内横向滚动而不撑破页面。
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
index.html              入口（单页，hash 路由：#/ #/problems #/problem/p1 #/cards #/progress #/dates）
css/style.css           样式（CSS 变量 + 深色模式 + 响应式）
js/app.js               全部逻辑（原生 JS，无依赖）
assets/                 图标（apple-touch-icon.png 180px，icon-192/512.png）
manifest.webmanifest    PWA 清单
data/index.json         清单：{version, updated, problems:["problems/0001.json",…], dates:"dates.json"}
data/progress.json      进度与状态
data/problems/NNNN.json 每道大题一个文件（NNNN = 题号补零到 4 位）
data/dates.json         关键日期 {items:[{start,end,when,label,note,estimate}]}
```
前端取数方式：先 `fetch('data/index.json')`，再按清单取各题文件和 `progress.json`；所有请求带 `?v=时间戳` 且 `cache:'no-store'`，保证每日更新立即可见。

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
git add index.html css js assets manifest.webmanifest CLAUDE.md README.md
git commit -m "ui: …"
git push
```
推送后等约 1 分钟，手机上强制刷新验证。

## 改完自查清单
- 390px 宽（iPhone）：无横向溢出，底部导航不遮挡内容，刘海 / Home 条区域安全。
- iPad 竖屏 / 横屏：布局合理，不是把手机页面简单拉宽。
- 深色模式文字对比度足够。
- 会计分录块可横向滚动。
- 断网或数据加载失败时有友好提示。
