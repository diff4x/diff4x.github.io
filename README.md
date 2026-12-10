# diff4x's digital swamp

> 本人觉得有趣的、有启发性的、阴暗的东西，以及各类总结、备忘、导航。
---

# 💡 查阅（访客）

单页双栏静态站点：左栏显示正文或媒体，右栏为目录与搜索框。首次访问后支持离线查阅；阅读进度、已阅标记、摘抄、收藏与历史均保存在本地浏览器，多标签页互不干扰。

## 1.1 布局、目录与本地记录

- **首页与侧栏**：首页为书签页（含外链、壁纸、月历与小工具）；右栏顶部 `←` / `→` 可调侧栏宽度。
- **目录**：分类旁标 `[近期更新/总数]`（72 小时内更新高亮）；右侧 `[Mark]` / `[UnMark]` 标记已读并同步至历史与搜索结果。
- **顶部 `bookmark` 悬停菜单**：
  - `What's new?`：文件更新记录与最新评论双标签，点击直达，支持悬停看图、右击试播与提醒开关。
  - `History`：最近 50 条打开记录，可就地标记已读；支持 `[Pin]` / `[Unpin]` 在列表顶部开辟固定栏保留副本（至多 10 条，FIFO，新固定置顶）；目录重建时自动清理已失效的死链与无效标记。
  - `Fav`：收藏歌曲后显示，一键播放收藏列表。
  - `Excerpts`：按书名归档的个人摘抄本，支持编辑、排序与复制。
- **版本更新**：发版后侧栏底部出现橙色更新条，点击自动保存当前阅读/播放/搜索现场，刷新后原位恢复。

## 1.2 搜索

- **范围与预览**：按 `\` 聚焦搜索框；打开电子书时自动切入“搜本书”（工具条可切回“全站”）。悬停条目查看高亮上下文或大图；工具条支持后缀过滤（可反选）与 HTML 年月过滤（搜索 `202610` 或 `2610` 可按月定位）；`[💬 N]` 表示评论数，`🔒` 为作者本地私有条目。
- **容错（噪值 `0–5`）**：允许相邻字间夹杂无关字符；单空格不计噪，换行与句末标点（`。！？；!?;`）不可跨越。实际容错上限为 $\min(\text{noise}, \text{len} > 25 ? 0 : \lfloor \text{len} / 2 \rfloor)$：

  | 搜索词长度 | 1 | 2–3 | 4–5 | 6–25 | $\ge 26$ |
  | :--- | :---: | :---: | :---: | :---: | :---: |
  | 噪值 3 时的最大字间杂字数 | 0 | 1 | 2 | 3 | 0 |

- **近义（`近义`）**：按词林与公开语料词频扩展相关词；蓝底高亮（原词黄底），仅精确匹配，不叠加噪值。
- **布尔组合（`@[...]`）**：支持 `&` / `|` / `!` / `()`，最多 26 个形参（`a`–`z`），至少须有一个正向词。词后方括号独立控制：`[]` 沿用全局，`[N]` 设噪值（$0\text{–}5$），`[NM]` 设噪值 $N$ 与近义开关 $M \in \{0,1\}$。
  - 示例：`@[a&!(b|c)]飞机[31]大炮[]机枪[0]` → 含“飞机”（噪 3、开近义）且不含“大炮”或“机枪”（噪 0）。

## 1.3 阅读、媒体与工具

- **HTML 正文**：记忆滚动位置（至多 500 篇 LRU），右侧跟随目录；代码块支持一键复制与双击临时编辑；图片灯箱支持缩放拖拽；左上角 `diff` 对比任意两版历史快照（最多 10 版，含缩略定位条）；线上 `💬` 支持 GitHub 评论。
- **电子书（均支持 `Ctrl+F` 搜本书）**：
  - **TXT**：横向多栏无缝滚屏；点顶部居中横条调排版与编码（自动识别 UTF-8 / GB18030 / Big5 / UTF-16）；按 `B` 记书签。
  - **PDF**：保留大纲与缩放；顶栏可切换反色阅读与搜本书；双击正文切换选字与抓手。
  - **EPUB**：支持目录跳转、跨章检索与进度记忆。
- **图库 / 全景 / 视频 / 音乐**：
  - 图库支持滚轮/双指缩放与 `As Wallpaper` 设为首页壁纸（右下角 `🎨` 管理轮播）；红框 `pano_*` 双击进入 360° 全景。
  - 视频记忆进度；`.mkv` 自动挂载同名 `.vtt` 字幕。
  - 音乐悬浮窗支持收藏与全库循环；右上角 `🎵` 单击显隐、双击销毁。
- **小工具与移动端**：书签页内置 `txn_parser`（`txnl` 记账流水分析，语法见 2.5 节）、`❓ README` 通用 Markdown 渲染浮窗（支持深浅主题、右侧目录与历史快照 `Diff` 对比，含段内词级高亮、「仅看变更」折叠与章节变更标点）与 `❓ guestbook` 免登录留言板；触屏设备底部自动挂载虚拟触控板，提供光标、缩放、框选、拖拽与键鼠手势替代。

## 1.4 备份与缓存重置

- **备份与迁移**：搜索框输入 `@bomb` 回车可导出 `.json` 备份（收藏、已阅、历史、偏好、进度、摘抄）并清库（本地模式执行“保留所选，清理其余”时保留会话密钥 `sessionStorage.__swamp_client_key__`，全部清理方案则一并清空）；新环境输入 `@rebirth` 回车导入恢复（每 7 天提醒一次备份）。
- **缓存修复**：网址加 `?repair=1` 并确认，重置离线缓存与索引库，不删除摘抄本、已阅标记、收藏与历史。

## 1.5 快捷键与手势速查

| 场景 | 按键 / 手势 | 作用 |
| :--- | :--- | :--- |
| 全局 | `\` | 聚焦搜索框 |
| 搜索区 | 中击 · `Esc` · 右击历史项 | 清空收起 · 失焦关闭 · 删除该词及缓存 |
| 搜索结果 / `What's new?` | 右击摘要 · 右击音视频 | 开关自动滚屏 · 弹窗试播或暂停（记忆进度） |
| 侧栏 | 右键单击 · 右键双击 · 双击条目 | 全局书签菜单 · 原生菜单 · 复制文件名 |
| HTML / 电子书 | 划选 1 字 · 划选 2 字以上 | 显示拼音 · 弹出 `✏️` 加入摘抄本 |
| 图库 / 视频 / 电子书 | 中击 | 切换全屏 |
| TXT / PDF / EPUB | `Ctrl+F` | 聚焦搜索框并切至“搜本书” |
| TXT 阅读器 | `B` · `Space` / `PgUp` / `PgDn` · `←` / `→` | 加书签 · 翻屏 · 横向微滚 |
| 图库 / 全景 | `←` / `→` · `Space` · 双击 `pano_*` | 切图 · 聚焦跳页框 · 打开 360° 全景 |
| 视频播放器 | `Space` · `a`/`d` · `w`/`s` · `z`/`c` · `[`/`]` · `x` | 播放/暂停 · 进退 3 s · 音量 · 切集 · 字幕延迟（$\pm 0.5\text{ s}$）· 全屏 |

---

# 💡 内容更新（作者）

本地服务、构建、媒体批处理、街景上传与补丁管理集成于单一原生程序 `_build/swamp.exe`，双击启动即开本地服务（默认 `127.0.0.1:8000`）与 5 标签页桌面控制台。

## 2.1 启动与配置

- **运行态**：标题栏与系统托盘同步显示版本号及网络心跳（绿/红球）；点 `X` 隐藏到托盘，右键托盘 `Exit` 退出并回收仿真子进程；运行日志落盘 `_build/temp/swamp_runtime.log`。点 `Open Site` 经 `/__auth` 下发 `HttpOnly` 会话 Cookie。
- **两层配置（优先级：`privy/local.toml` > `swamp.toml`）**：

  | 配置文件 | 入库 | 内容 |
  | :--- | :---: | :--- |
  | `_build/swamp.toml` | 是 | 站点标题/域名、Giscus ID、端口/构建/WebP/心跳默认项、`[build.media_exclude]`、预缓存 Glob、Pack 预设、`[synonyms]` |
  | `_build/privy/local.toml` | 否 | 本机私有外部路径：`vscode_path`、`img_input_dir`、`webp_output_dir2`、`keep_takeout_zip_folder`（不回退读 `swamp.toml`）；可选覆写端口或日志级别 |
  | `_build/privy/*` | 否 | `credentials.json`、`tokens.json`（Tasks）；`streetview_{credentials,tokens}.json`（街景）；`upcoming_tasks.json`；`txn.txt` |

## 2.2 写作与维护

- **HTML 笔记**：
  - 「常规」页点 `新建页面` 写入 `<span id="anchor">时间戳-分类</span>` 并打开 VS Code。
  - 本地正文页左上角点 `edit` 进入监听态（绿色 `edit ●`）：更新 `#anchor` 并唤起 VS Code，后续 `Ctrl+S` 自动原位重载；右击 `edit ●` 停止，双击右上角标题手动重载。
  - `<pre>` 内直接写纯文本：行首 `# ` 转标题入目录；4/8/12/16 空格缩进自动块级着色；图片名（默认查 `gallery/img/`）与 `http(s)://` 自动转 `<img>` / `<a>`；其余 `<` `>` `&` 自动转义。`<p>` / `<p th>` 内用 `|` 分列成表格（`<p th>` 首行渲染为表头，自动过滤空行、补齐缺列并解析表内 `http(s)://` 链接），`<code 语言>` 触发 Prism 高亮。
  - 文件名约定：`_xxx.html` 为超大页（正文不入切片/缓存，页内与标题可搜）；`__xxx.html` 为私有页（须被 `.gitignore` 忽略，仅进本地 `shadow_data`）；`gallery/` 下 `pano_*` 为全景图。
- **双语对照页**：本地编辑草稿自动暂存 `AlignDrafts`，点「固化」剥离运行期 DOM 后原子写回原文件；线上自动去除可编辑状态。
- **书签维护**：本地书签页支持拖入外链、跨区移动与拖至 `del` 删除（原子写盘）。

### HTML 笔记书写与解析规范

所有笔记正文限定于唯一一个 `<pre>...</pre>` 标签内，由 `content.js` + Wasm `format_markdown` 联合解析。

| 语法项 | 书写规则 | 解析边界与注意事项 |
| :--- | :--- | :--- |
| 换行与分段 | 原生换行与空行 | 禁用 `<br>`；严禁使用 `<p>` 写普通段落；不支持 `**加粗**`、`*斜体*`、`` `反引号` ``、`- ` 列表、`> ` 引用、`[字](链)` 等标准 Markdown 修饰 |
| 标题 | 行首顶格 `# ` 至 `###### ` | 自动提取进右侧 `#toc` 目录并生成层级编号（`data-number`），标题内无需手写序号 |
| 块级缩进着色 | 行首 4 的倍数半角空格 | 仅识别半角空格（禁 Tab）；支持 0 / 4 / 8 / 12 / 16 共 5 档（超过 16 空格仍归入 16 空格档）；`content.css` 统筹 `h1–h6`、`.lv0` 与 `.lv4–.lv16` 的 3 套整体风格 + 原版对照（表格色固定不变），由 `src/js/content.js` 顶部 `CONTENT_THEME` / `H_STYLE` / `LV0_STYLE` / `LV_WIDTH` 切换 |
| 裸链接 | 直接写 `http://` 或 `https://` | 正则截断于空白/引号/尖括号；URL 两侧（尤其是右侧）必须留空格或换行，避免吞入中文、句号或右括号 |
| 图片防误触 | 裸写 `*.jpg/jpeg/png/webp/gif` | 非 `<code>` 区域内命中后缀会自动渲染为 `<img>`（默认查 `../gallery/img/`）；纯文本提及文件名勿裸写完整后缀 |
| 代码块 | 顶格 `<code 语言>` … `</code>` | 开闭标签各占一行；语言取唯一无值裸属性（全小写 Prism 标识，C++/C#/F# 写 `cpp`/`csharp`/`fsharp`，纯文本写 `text`，省略会回退为 `java`）；内部所有 `<` 必须转义为 `&lt;` |
| 表格 | 顶格 `<p>` 或 `<p th>` … `</p>` | 开闭标签各占一行，行内用 `|` 分列（自动去空白、滤空行、按最大列数补齐缺列）；`<p th>` 将首行渲染为 `<th>` 表头，`<p>` 为无表头键值表；单元格支持自动解析 `http(s)://` 裸链接，不可换行或嵌套 HTML；禁用首尾 `|` 与 `---` 分隔线 |
| HTML 字符安全 | 正文出现 `<tag>` / 泛型 / 占位符 | 浏览器先于 JS 解析 HTML，尖括号起始的 `<` 须写 `&lt;` 或改用自然语言，避免被吞掉 |

- **AI 协作摘抄 Prompt（完整版）**：

```text
请将指定内容（或上一轮回答的核心要点）整理为可直接粘贴进我个人 HTML 笔记 `<pre>...</pre>` 内部的正文片段，严格遵守以下书写与渲染规范：

【输出外壳】
- 仅输出放入 `<pre>` 内部的正文内容，禁止包含 `<!doctype>`、`<html>`、`<body>`、`<pre>` 等外层标签。
- 将最终结果整体包裹在一个 Markdown 代码块（```text ... ```）中输出，保证行首空格与 `&lt;` 转义不被聊天界面吞掉，便于一键复制。

【严禁使用的语法】
- 禁止使用任何标准 Markdown 修饰语法：不要出现 `**加粗**`、`*斜体*`、`~~删除线~~`、`` `行内代码` ``、`- ` / `* ` 无序列表符、`> ` 引用、`---` 分割线、`[文字](URL)` 超链接、```` ``` ```` 代码围栏。
- 禁止使用 `<br>` 换行（直接使用原生换行和空行分段）。
- 禁止使用 `<p>` 写普通段落（`<p>` 在本系统中专用于渲染表格）。

【标题与自动目录】
- 标题：行首顶格用 1~6 个 `#` 加一个半角空格表示 H1~H6（如 `# 主标题`、`## 子标题`），不要超过 5 级为佳。
- 不要在标题中手写 `1.`、`1.1` 等章节编号，页面目录和标题上标会自动生成层级编号。

【层级缩进与排版】
- 用「行首 4 的倍数个半角空格」表达归属层级，严禁使用 Tab 或全角空格，行首不要加 `-`、`*`、`•`。
- 有效层级最多 5 档（0 / 4 / 8 / 12 / 16 空格，最高上限 16 空格）。
- 高密度提炼，去掉寒暄、过渡句和废话；上一级行点出主题，下一级缩进 4 空格展开要点。

【链接与图片防误触】
- 链接直接写 `http://` 或 `https://` 开头的完整裸 URL，两侧（尤其是右侧）必须用空格或换行隔开，绝不能紧贴中文、标点或括号。
- 非 `<code>` 区域内，裸写 `.jpg/.jpeg/.png/.webp/.gif` 结尾的字符串会被转为 `<img>`；仅提及文件名时请勿裸写完整后缀。

【代码块】
- 顶格使用 `<code 语言>` 和 `</code>` 包裹，开闭标签各占一行。
- 语言使用全小写 Prism 规范裸属性（如 `sh`、`bash`、`batch`、`powershell`、`py`、`js`、`ts`、`c`、`cpp`、`csharp`、`java`、`go`、`rust`、`sql`、`html`、`css`、`json`、`yaml`、`toml`、`ini`、`nginx`、`docker`、`log`；纯文本/输出/伪代码写 `text`），严禁省略语言属性。
- 代码区内部所有 `<` 必须转义为 `&lt;`。

【表格】
- 顶格使用 `<p>`（无表头键值表）或 `<p th>`（首行作表头）与 `</p>` 包裹，开闭标签各占一行。
- 每行代表一行数据，列间用 `|` 分隔；严禁在行首和行尾加 `|`，严禁添加 `|---|---|` 分隔线。
- 单元格内支持 `http(s)://` 裸链接（两侧留空格），不可换行、不可含 `|`、不可嵌套 HTML 标签。

【正文 HTML 标签安全】
- 正文中形如 `<tag>`、`List<T>`、`<占位符>` 的尖括号内容，请将 `<` 转义为 `&lt;` 或改用中文引号表述。
```

- **已配置全局规范时的场景短口令**：

| 场景 | 极短触发口令 |
| :--- | :--- |
| 常规摘抄 | 按我的 HTML 笔记规范整理上一轮回答 |
| 多轮压缩 | 按我的 HTML 笔记规范合并整理本轮全部讨论，去重去试错 |
| 纯原理树 | 按我的 HTML 笔记规范把上述原理拆成多级缩进树，不要写大段散文 |
| 实操归档 | 按我的 HTML 笔记规范整理成实操步骤和命令清单 |
| 对比表格 | 按我的 HTML 笔记规范做一份对比表加结论 |
| 踩坑复盘 | 按我的 HTML 笔记规范按现象、根因、解法、避坑整理刚才的报错 |
| 追加小节 | 按我的 HTML 笔记规范整理成从 ## 开始的追加小节，不要 # 标题 |

## 2.3 构建与发布

前端源码直接运行于 `src/js/`、`src/css/` 与 `/sw.js`，本地改动刷新即生效。发布三步：

1. **构建（`gen`）**：扫描 HTML/媒体，生成数据切片、`synonyms.js`、`core-list.js`、`/sw.js` 与 `idle-list.txt`，输出断图/大小写/私有图引用/时间戳检查报告；通过隔离隐私检查后原子提交。
2. **仿真（`sim (<sim_port>)`）**：在仿真端口（默认 `9000`，可在端口栏修改保存）以隐身窗口模拟线上环境，关闭 `/__api`、`_build`、`shadow*`、`html/__*` 及 `.gitignore` 忽略路径。
3. **推送（`gen + push` / `push`）**：填 Commit 说明后，依次完成磁盘产物复核、`.gitignore` 校验、未推送历史与暂存区隐私扫描（命中即 `git reset` 中止），全部通过后推往 `origin`。

## 2.4 同义词配置（「同义词」页）

以只读词林 `_build/swamp-server/assets/cilin.txt`（`=` 等义扩词，`#`/`@` 仅分词保护）为底，左栏编辑自定义规则（写回 `_build/swamp.toml`），右栏对照 `oov_report.txt` 高频未收录词，改完点 `保存并重建构建`。

```json
{
  "dropEqCodes": ["Bh08A38"],
  "pruneWords": { "code7": ["词1", "词2"] },
  "splitFixes": { "保险丝冰箱": ["保险丝", "冰箱"] },
  "stopExpand": ["指针", "堆栈", "对象"],
  "groups": [
    { "c5": "Bo01A", "words": ["电动机", "电机", "马达"] },
    { "c5": "Dd06A", "exclusive": false, "words": ["报错", "异常"] }
  ],
  "aliases": {
    "梯子": ["VPN", "翻墙", "代理"]
  }
}
```

- `groups` 双向扩展（`exclusive` 默认 `true`，覆盖词林旧义项）；`aliases` 单向召回；`stopExpand` 仅保护分词不扩词；`dropEqCodes` / `pruneWords` / `splitFixes` 用于清洗脏行与黏连词。

| 领域 | 常用 `c5` 码 | 领域 | 常用 `c5` 码 |
| :--- | :--- | :--- | :--- |
| AI / 算法 | `Dk01A` | 影视 | `Dk29D` |
| 网络 / 编程 | `Dd06A` | 音乐 | `Dk28A` / `Dk28B` |
| 电脑 / 机械 | `Bo01A` | 徒步 | `Fb01A` |
| 手机 / 电路 | `Bo04A` | 装备 | `Bp29D` |

公开语料文档频次（$N$ 为公开 HTML 总数）按 7 档加权：

| 后缀 | 文档数条件 | 候选乘数 | 消歧加分 | 含义 |
| :--- | :--- | :---: | :---: | :--- |
| 无后缀 | $DF = 0$ | 0.62 | $+0.00$ | 公开正文未出现，保留入口 |
| `:1` | $DF = 1$ | 1.00 | $+0.25$ | 孤篇专词或媒体名 |
| `:2` | $2 \le DF \le 3$ | 1.12 | $+0.45$ | 低频高区分度词 |
| `:3` | $DF \ge 4$ 且 $DF / N \le 8\%$ | 1.18 | $+0.60$ | 主题特征词（最高权） |
| `:4` | $8\% < DF / N \le 20\%$ | 1.00 | $+0.35$ | 常见实词 |
| `:5` | $20\% < DF / N \le 40\%$ | 0.68 | $+0.10$ | 偏泛词，轻度降权 |
| `:6` | $DF / N > 40\%$ | 0.38 | $+0.00$ | 全站高频泛词，强降权 |

## 2.5 本地工具

- **批量转 WebP（「常规」页）**：扫描 `img_input_dir`，静态链接 `libwebp` 输出到 `gallery/img/`（可选 `webp_output_dir2`），原图不覆盖归档至 `history/`，新文件名进剪贴板；勾 `替换 HTML 引用` 会先备份再同步改写站内相对图库引用（跳过 `<code>` 块与 `http(s)://` 外链）。
- **导入 Google Keep（「常规」页）**：读取 `keep_takeout_zip_folder` 下压缩包，支持 `single`（需同时打 `single` 与至少一个分类标签，多标签按去重稳定顺序拼为 `|` 分类链且“日记”置前不覆盖）与 `merge`；图片转 WebP（多帧 GIF 缩放保留）；单级或多级分类链含“日记”分段（如 `日记`、`日记|2026`、`私密|日记`）均强制补 `__` 前缀并将配图归档至 `gallery/diary/`。
- **上传 Google 街景（「街景上传」页）**：拖入或选择 `.jpg`/`.jpeg`，填写经纬度、朝向、地点 ID 与时间执行 3 阶段上传（成功后回填 `Photo ID`，支持增量元数据更新）。
- **Google Tasks**：凭据与令牌存于 `_build/privy/`，过期在「常规」页点 `重新授权 Tasks`。

### 交易流水解析器（`txnl`）

个人记账语言，配合 `src/tpl/txn_parser.html` + `src/js/txn_parser.js` 实现文本即数据库、多主体共享与解析即核算。本地经 `GET /__api/ops/txn` 自动加载 `_build/privy/txn.txt` 且点击行号跳 VS Code，线上可手动选文件解析。

```text
<file>        ::= { <line> | <comment> | <empty> }+
<line>        ::= <year_line> | <month_line> | <flow_line>
<year_line>   ::= <4_digit_number>
<month_line>  ::= <1_to_2_digit_number>
<flow_line>   ::= <src> <dst> [<cat>] <amount> [<date>] [<note>]
<src/dst>     ::= <account> | "i" | "e"
<account>     ::= "a".."m" | "n".."z"    /* ♂️ a..m | ♀️ n..z */
<cat>         ::= "s" | "z" | "j" | "w" | "y" | "q" | "r" | "f"
<amount>      ::= <expr>                 /* 支持四则运算与括号，无空格，末位四舍五入到分 */
<expr>        ::= ["-"] <term> { ("+" | "-") <term> }
<term>        ::= <factor> { ("*" | "/") <factor> }
<factor>      ::= <number> | "(" <expr> ")"
<number>      ::= <digit>+ [ "." <digit>+ ]
<date>        ::= "d" <1_to_2_digit_number>
<note>        ::= " " <text>
<comment>     ::= "#" <text>
```

- **规则**：最新流水插在顶部，自顶向下归属最近月份行与年份行；信用 `0` 本位（账单记负、溢缴记正）；收入 `i` / 支出 `e`（必带分类）/ 中转（目标账户）；退款记负向支出冲销；确切日期附 `d<日>`；备注以空格起，注释以 `#` 起。
- **账户与分类**：`a`/`b`/`c` 现金/储蓄/信用（♂️），`n`/`o`/`p` 现金/储蓄/信用（♀️）；支出分类 `s` 食物、`z` 住所、`w` 网络、`j` 交通、`y` 医疗、`r` 日化、`f` 服饰、`q` 其它。
- **流水示例**：

```text
# ------------------- sample_txn.txt ---------------------
oef-100 外套颜色不对,退款                    # 负向支出冲销，避免虚高收支
oef100 外套                                 # 储蓄(♀️) -> 支出(服饰) 100
cew1000 订阅PlayBoy                         # 信用(♂️) -> 支出(网络) 1000
bp800 替♀️还帐                              # 储蓄(♂️) -> 中转 -> 信用(♀️) 800
ci1000 赏金                                 # 信用(♂️) 收入 1000
bes(86.4+13.6)/3 三人AA                     # 四则运算 = 33.33
bew116.3+5*(-2)d3 两件退货各冲5              # 当月03号 = 106.3
oew50 给♂️充话费                            # 财务共享记法
bew50 用向♀️借来的钱充话费                   # 严格AA记法：支出 + 债权中转
ob50 借给♂️
ab100
ba300
1
2026
aej20d03 加油
ob100 转帐给♂️
ci-200 初始本金                              # 初始信用账单（负债）
12
ai500 初始本金
bi1000 初始本金
pi800 初始本金                               # 初始信用溢缴
oi2000 初始本金
11
2025
```

- **解析与债权筛选**：支持语法纠错、账务概要、债权核算、12 个月趋势、组合筛选、实时汇率换算与按文件名快照。查 `♀️` 对 `♂️` 原始债权：来源选 ♀️ 全部账户、去向选 ♂️ 全部账户点 `GO`；净债权 = `(♀️→♂️ 中转额) - (♂️→♀️ 中转额)`。

## 2.6 常见问题

- **OAuth 过期**：Tasks 在「常规」页点 `重新授权 Tasks`；街景在「街景上传」页先 `清除令牌` 再 `登录授权`。
- **构建或安全异常**：点 `selfcheck` 跑 111 项自检；原生崩溃日志在 `_build/temp/backup/swamp_panic.log`。
- **补丁回滚**：见 3.2.5。

---

# 💡 架构迭代（作者和 AI）

适用于修改前端（`src/`、`/sw.js`）、Rust（`_build/swamp-server/`）或 Wasm，以及与 AI 协作迭代。分三节：

- **3.1 给作者**：系统设计主线、隐性耦合与修改切入点。
- **3.2 协作约定**：作者与 AI 共同遵守的文件边界、六条硬边界、补丁包规范与代码规约。
- **3.3 给 AI**：架构规格、跨边界契约与数据流管线，作为新会话的完整上下文基线。

---

## 3.1 给作者：系统逻辑梳理

### 3.1.1 一个仓库，两个面

全站设计的核心约束是：**同一个 Git 仓库同时承载“零后端的公网静态站”和“带私有日记、可写本地文件、可连 IDE 热重载的个人工作台”**。

| | 公网面（GitHub Pages） | 本地面（`swamp.exe`） |
| :--- | :--- | :--- |
| 形态 | 纯静态，无后端代码 | `127.0.0.1` 伴生服务 + 5 标签页桌面控制台 |
| 运行 | 浏览器内 5 个上下文各自独立运行 | 事务构建、HTML 保存监听、媒体/街景服务、补丁回填 |
| 私有内容 | 私有正文严禁进入公网切片/缓存（公网按设计保留 `localOnly` 目录标题/时间戳与私有媒体路径占位） | 本地可读、可写、可搜，私有正文仅落本地 `shadow*` |

两个面之间**唯一合法的环境开关**是 `store.online_flag`（`"0"` 为本地 `Serve`；`"1"` 为仿真 `Sim` 或线上生产）。

### 3.1.2 五条主要流程与设计动机

#### ① 构建与发布：先隔离检查，再原子换入

1. 取单飞构建锁 `GEN_LOCK`，防止并发构建互相覆盖。
2. 切片与清单先写到系统临时目录 `%TEMP%/swamp_staging_data_*`（脱离同步盘文件锁与私有副本残留），`synonyms.js` 暂存在内存；此期间正式目录不动。
3. 公开页引用了私有图时单独告警，不自动误剪。
4. 独立从磁盘重新读取全部公开页作排除集，再用 Aho-Corasick（24 字窗口、步长 12）线性扫描全部公网产物。
5. 确认零泄露后，才逐文件原子提交到正式目录，并原地更新 `/sw.js` 的版本与仿真端口。
6. 推送前（`services/git_push.rs`）按顺序过检：磁盘公网产物 → `.gitignore` → 前置扫描已有未推送提交历史（含 `-m --diff-filter=d`，放行纯删除清理历史私有文件）→ `git add -A` 并扫描暂存区（`--diff-filter=d`，命中新增/修改/重命名私有文件即 `git reset`）→ 提交并终检待推历史 → `git push`。

> 独立重读公开原文作排除集，是为了避免构建流水线自身出 bug 时用中间态自证清白。窗口 24 字、步长 12，针对未变形纯文本子串可使任意不短于 35 字的连续私有片段至少完整落入一个检查窗口（不含编码/拆分变形、二进制文件或与公开正文重合的片段）。

#### ② 离线更新与防撕裂：旧页面保持在旧版本内运行

1. 发版后新 SW 进入 `install`：先从旧缓存桶捞出有变更的 `/html/*` 与 `/*.md`（如 `/README.md`）压缩存入 `MainDB.html_snapshots`。
2. 逐个拉取新资源（附 `?v={hash}`）并对响应体做 IEEE CRC32 校验，不匹配则绕过缓存重试一次；走 `core-bundle.json` 批量解包时同样校验 `bundleRes.ok` 与每项文本的 CRC32，不匹配项回退单拉；16 个核心文件（`CRITICAL_URLS`）任一失败即中止安装。
3. 新 SW 停在 `waiting`，不强行接管。
4. 用户未点“更新”时，旧 SW 持续拦截 `/src/js/core-list.js`，用自己内存里的 `FILE_MANIFEST` 现场合成响应，将代码、清单与切片锁死在同一版本。
5. 点击更新后发 `SKIP_WAITING`；`controllerchange` 触发 `snapshot.js` 拍摄一次性现场，刷新后确认路径仍在 `lite_data` 中再原位恢复。

#### ③ 统一检索：主线程只拿目录壳，计算和缓存放后台

1. 输入先查 `MainDB.search_cache`（500 条 LRU）。
2. 未命中交由 Web Worker：Worker 内 Wasm 常驻全文与评论内存库，配 1 MB 语料 Bloom、256 KB 评论 Bloom、4 档文档 `DocFilter` 与首字 256-bit `ScanPlan` 加速。
3. 以 8 ms 自适应时间片扫描，借 `MessageChannel` 让出调度；新输入一到，旧 `token` 立即作废。
4. Wasm 命中后叠加当前打开页 DOM 实时计数与评论索引，最后套用 `#sf-bar` 后缀/年月筛选。
5. 打开 TXT / PDF / EPUB 时向 `__DOC_SEARCH_BRIDGE__` 注册 Provider，复用主站搜索框、主线程 Wasm 与共享的 `book-search.js`；查近义词传 `skipCorpusFilter: true` 绕开全站 Bloom，提取与搜索缓存独立存于 `BookDB`（避免更新笔记清空 `MainDB.search_cache` 时连带清掉电子书提取文本）。

#### ④ 写作、渲染与历史：写的时候尽量简单，显示的时候防注入

1. HTML 笔记在 `<pre>` 里写纯文本，按需穿插原生 `<p>` 表格与 `<code>`。
2. 浏览器解析后 `<p>` / `<code>` 成为元素节点，纯文本成为直属文本节点。
3. `content.js` 仅把直属文本节点交给 Wasm 的 `format_markdown`：先全量转义 `& < > " '`，再把图片名与 URL 转为 `<img>` / `<a>`。
4. 本地点 `edit`：更新 `#anchor` → 直接拉起 `Code.exe` → 25 s 长轮询 `watch-html`（`watcher.rs` 广播 + 2 s SHA-256 兜底）→ `Ctrl+S` 后记住 `scrollY` 原位重载。
5. HTML 历史 Diff 统一由 SW 在发版/`gen` 时留底（`MainDB.html_snapshots`，至多 10 版）。

#### ⑤ 本地控制、补丁回填与重启交接

1. 服务只绑定 `127.0.0.1` 并校验 Host 白名单。
2. `/__api/*` 过五重鉴权：`Origin`、`Sec-Fetch-Site`、每会话随机 `X-Swamp-Client` 密钥头（防同机跨端口复用 Cookie）、常量时间比对的 `HttpOnly` Cookie，以及 32 MB 限体。
3. 补丁回填：硬禁 `.git` / `.vscode` / `privy` 等路径并逐条校核规范化路径与符号链接越界；构建配置与同源前端代码默认不勾选且触发 Diff 审阅门禁（GUI 弹窗二次确认后允许手动跳过以兼容无 VS Code 环境；仅构建配置全部审阅后才解锁自动编译），同秒连续回填分配唯一快照目录且原子写盘回滚。
4. 自动编译交接：等待 `active_ops == 0` → 停 `sim` → `server_handle.join()` → 经 `SWAMP_HANDOFF_TOKEN` 把令牌传给 `build.bat`（其在独立 `setlocal` 子过程清空该变量后再调 `cargo` / `wasm-pack`）→ 通过 111 项 `--selftest` 后覆写 `swamp.exe` → 新进程继承令牌，旧浏览器标签页无感续用。

> 补充：Tasks 与街景上传共用 `/__oauth/callback`（PKCE S256，先核 `state` 再消费，`oauth_pending` 互斥）；凭据可共用，但刷新令牌分存 `tokens.json` 与 `streetview_tokens.json`，将只读任务权限与街景发布权限隔离。

### 3.1.3 隐性耦合：修改时需留意的 7 处联动

| 改了这里（A） | 会牵连这里（B） | 漏改的后果 |
| :--- | :--- | :--- |
| `lib.rs` 的匹配、评分或位域打包 | `content.js`、`shared-utils.js`、`book-search.js`、`search-{ui,preview}.js`、`{pdf,epub,txt}-viewer.js`，以及 `search-engine.js` 的 `SEARCH_ALGO_VER` | 高亮颜色错乱、区间裁决冲突，或旧缓存顶替新结果 |
| `content.js` / `selection-tools.js` 往 `body` 挂新浮层 | `bilingual.js` 的 `garbageSelectors` | 双语页点“固化”时，运行期挂件被永久写进 HTML 源码 |
| `index.html` 的 `viewport width=1024` | `touchpad.js` 虚拟光标与缩放坐标换算 | 移动端虚拟触控板指针整体漂移 |
| `pdf-viewer.css` 高亮样式，或升级 PDF.js | `color: transparent` 透出 Canvas；v6 私有 `#renderingDone` 改挂 `_textHighlighter` | 高亮块遮住正文文字，或翻页后高亮消失 |
| `side.js` 目录树重建逻辑 | `side.js` 自渲染与 `index.js` 的 `RENDER_CATALOG` 两处都会触发，须重调 `attachMarkButtonsToDOM` 并触发死链清理（`pruneDeadHistoryEntries` / `MarkSystem.prune`，带空树与 `_isBombing` 护栏） | 刷新后侧栏 `[Mark]` 按钮消失，或误清/漏清已删条目的历史与标记 |
| `epub-viewer.js` 章节重载回调 | Bibi 对长书卸载重装 iframe 会让旧 `Text` 节点脱离文档（须检查 `isConnected` 并按 `contentDocument` 重绑交互） | 翻远再翻回章节时高亮、跳转、拼音摘抄与触控板静默失效 |
| 热更新恢复视频播放进度 | `lightbox-logic.js`（`loadedmetadata`）与 `snapshot.js`（`readyState >= 1`）写入先后 | 顺序颠倒导致旧进度覆盖热更瞬间的新进度 |

### 3.1.4 切入点与编译动作

动手前确认三点：① 改动在哪一层（前端 / Rust / Wasm）；② 是否碰触 3.2.2 六条硬边界；③ 是否命中 3.1.3 耦合表。

| 改动位置 | 改完后必需动作 |
| :--- | :--- |
| `src/js/*.js`、`src/css/*.css`、`src/tpl/*.html`、`sw.js` | 本地刷新即生效；发布前点一次 `gen`（更新 `core-list.js` 与 `/sw.js`） |
| Rust 服务端源码（`_build/swamp-server/src/**`，不含 `lib.rs`） | `build.bat` 选 `[1]` 重编 `swamp.exe` |
| `_build/swamp-server/src/lib.rs`（Wasm） | `build.bat` 选 `[2]`（或 `[3]`），再点 `gen` |
| `_build/swamp.toml` 的 `[synonyms]` | 在控制台「同义词」页点 `保存并重建构建` |

`_build/swamp-server/build.bat` 三个选项（构建目录统一位于 `%LOCALAPPDATA%\swamp-cargo-target`，避开同步盘文件锁）：
- `[1]` 编译 `swamp.exe`：先通过全部 111 项 `--selftest`，再带重试覆写 `_build/swamp.exe` 并交接令牌重启。
- `[2]` 编译 Wasm：经 `wasm-stage` 执行 `wasm-pack` + `wasm-opt -Oz`，复制 `.wasm` 与胶水脚本至 `src/wasm/`；完成后必须执行 `gen`。
- `[3]` 全部编译：依次执行 `[1]` 和 `[2]` 并启动新版控制台。

### 3.1.5 本地编译环境配置（便携 MinGW64 + GNU 工具链）

编译 `_build/swamp.exe` 与 `src/wasm/` 可直接复用本地便携版 `mingw64`，搭配 `rustup-init.exe` 与 `wasm-pack-init.exe` 组成轻量构建环境，无需安装 Visual Studio。

- **一次配置长期复用**：工具链、`wasm32` 目标库与 `wasm-pack` 均持久化在用户目录（`~/.rustup`、`~/.cargo`），后续迭代只需直接运行 `build.bat`。
  1. **配置 `mingw64` 路径**：将便携包 `bin` 目录加入系统或用户环境变量 `PATH`；新开终端执行 `gcc --version` 确认生效。
  2. **安装 Rust（GNU 工具链）**：运行 `rustup-init.exe`：选 `Customize installation`，将 `Default host triple` 设为 **`x86_64-pc-windows-gnu`**，其余项一路回车保持默认。
  3. **添加 Wasm 目标库**：新开终端执行 `rustup target add wasm32-unknown-unknown`。
  4. **安装 `wasm-pack`**：双击运行官方 `wasm-pack-init.exe` 完成自动配置（或从 GitHub Releases 下载便携压缩包，将 `wasm-pack.exe` 直接放进 `%USERPROFILE%\.cargo\bin\`）。
  5. **环境自检**：新开终端依次确认以下三项均正常：
     - `rustc -vV` 输出包含 `host: x86_64-pc-windows-gnu`；
     - `rustup target list --installed` 列出 `wasm32-unknown-unknown`；
     - `wasm-pack --version` 正常返回版本号。

- **注意事项**：
  - **便携包运行时对齐（MSVCRT vs UCRT）**：`x86_64-pc-windows-gnu` 默认匹配 **MSVCRT** 版 MinGW64；若便携包为较新的 **UCRT** 版且在编译 C 依赖时出现链接符号冲突，请更换为 MSVCRT 版 MinGW64（可用 `gcc -v` 查看 `Target` 核对）。
  - **勿用 `cargo install wasm-pack`**：MinGW 下源码编译易因底层 C/OpenSSL 依赖失败，坚持用 `wasm-pack-init.exe` 或官方预编译包（Release 文件名虽带 `msvc`，作为独立工具在 GNU 环境下完全通用）。
  - **首次编 Wasm 需连通 GitHub**：初次执行 `wasm-pack build` 时会自动拉取并缓存 `wasm-bindgen-cli` 与 `wasm-opt`，缓存落盘后后续构建不再重复下载。
  - **终端重载与依赖边界**：修改 `PATH` 或装完工具后需重开终端生效；本仓库当前依赖（`rustls-tls`、`windows-sys`、`libwebp` 等）均适配 GNU 工具链，仅当未来引入强绑定 Windows 原生 C++ SDK 的新 crate 时，才需考虑补装 MSVC Build Tools。
---

## 3.2 协作约定

作者与 AI 共同遵守；AI 动手前须先完整阅读本节。

### 3.2.1 文件边界

AI 补丁只能修改**源码区**；**产物区**由 `gen` 或 `build.bat` 独占生成，**私有区**严禁读取、修改或打包。路径约定：`src/`、`/sw.js` 相对仓库根；Rust 源码（`src/*.rs`、`src/{builder,gui,services,media}/`）相对 `_build/swamp-server/`。

- **源码区（允许修改）**：
  - `index.html`（`PARAM-BEGIN..END` 之间除外）、`sw.js`（版本号与仿真端口由 `gen` 原地更新）、`README.md`、`LICENSE`、`THIRD_PARTY_LICENSES.md`、`.gitignore`、`_build/swamp.toml`；
  - `_build/swamp-server/{Cargo.toml, Cargo.lock, build.bat, .cargo/config.toml, src/**}`；
  - `html/*.html`；
  - `src/js/*.js`（28 个源码文件，含 `pano.js`、`md-viewer.js`，不含 `core-list.js`、`synonyms.js`、`pinyinData.js`）、`src/css/*.css`（11 个，含 `font.css`、`md-viewer.css`）；
  - `src/tpl/*.html`（9 个）。
- **产物区（禁止手改）**：`src/js/core-list.js`、`src/js/synonyms.js`、`src/js/data/*`、`src/wasm/*`、`src/discussion_id_mapper.json`、`gallery/img/idle-list.txt`（另含预置词典 `src/js/pinyinData.js`）。
- **私有与临时区（`.gitignore` 忽略，禁止修改或打包）**：
  - `_build/privy/`：`local.toml`、`credentials.json`、`tokens.json`、`streetview_{credentials,tokens}.json`、`upcoming_tasks.json`、`txn.txt`；
  - `_build/temp/`：`swamp_runtime.log`、`oov_report.txt`、`synonyms.sha256`、`backup/`（`staging_data_*` 与 `diff_preview/` 置于系统 `%TEMP%`）；
  - `.git/`、`.vscode/`。

### 3.2.2 架构硬边界

六条承重约束不得破坏；确需调整必须先与作者讨论：

1. **公私隔离（Fail-Closed）**
   - `.gitignore` 缺失或无有效规则时，构建（`gen`）、仿真（`sim`）与推送（`push`）均拒绝执行；私有页必须以 `__` 开头（`keep2html` 导入“日记”自动补齐）。
   - `Sim` 联动 `.gitignore` 拦截私有资源；任何新增公网产物必须纳入 Aho-Corasick 与推送四重检查；私有词频永不进入 `synonyms.js`。
2. **本机信任边界**
   - 涉及启动外部进程或搬动目录的 4 项路径（`vscode_path`、`img_input_dir`、`webp_output_dir2`、`keep_takeout_zip_folder`），只认不入库的 `_build/privy/local.toml`。
   - 入库的 `_build/swamp.toml` 写回前必须通过 `SwampToml` 预校验，`webp_output_dir` 限定在仓库根目录内。
3. **同源与路径安全**
   - 街景已收口至桌面端，全站零外部工具脚本 CDN，零 `eval`。
   - 静态服务仅做一次 URL 解码，并在 `canonicalize` 后的真实路径上复核；`validate_title` 同步拦截 Windows 保留设备名；打开 VS Code 优先直启 `Code.exe` 绕开 `cmd.exe`；`PUT /__api/files/html` 仅允许覆写已有双语对照页。
   - **零 `script-src 'unsafe-inline'` 与防 XSSI 隔离**：服务端 `CSP_SERVE_HEADER_VALUE` / `CSP_HEADER_VALUE`（约束 `script-src`/`worker-src`/`object-src`/`base-uri`/`frame-ancestors`，不含 `default-src`）、`AUTH_HANDOFF_CSP_HEADER_VALUE`（`/__auth` 经外置路由 `/__auth/handoff.js` 执行）以及全部站点页面模板的 `<meta CSP>`（含 `default-src`）均已移除 `script-src 'unsafe-inline'`（除 `pdf.html` 外仍保留 `style-src 'unsafe-inline'`，主站与阅读器含 `'wasm-unsafe-eval'`）；服务端全路由下发 `Cross-Origin-Resource-Policy: same-origin`，且 `Serve` 模式下直接拒绝 `Sec-Fetch-Site: cross-site` 非顶层文档导航静态请求（403）；灯箱 `about:blank` 与 EPUB 章节通过前置清洗（DOMPurify）与章节 `<meta CSP>`（`script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'`）阻断脚本与外联，`epub-sandbox-guard.js` 在 Chromium / Firefox 下锁定 `sandbox="allow-same-origin"`（引擎层封死章节内脚本），Safari / iOS WebKit 回退 `allow-same-origin allow-scripts` 以兼容父窗口事件；Bibi 同步清洗导航目录、白名单化 SVG `xml-stylesheet`、转义封面与章节 `<title>`、改用纯 `TreeWalker` 提取正文并拦截协议相对/根路径/未匹配站内链接。
4. **线程与生命周期**
   - 浏览器主线程不持有全站 HTML 正文。
   - 多标签页靠 `SiteCore` 20 个隔离键与 `SiteCore.createBus` 的 `tabId` 隔离；`bus` 仅 `SEARCH_CACHE_CLEARED` 跨标签广播（另设专用通道 `swamp_auth_sync` 与 `swamp_bookdb_sync`）。
   - `@bomb` 清库前须先 `.close()` 全部 IDB 连接并将 iframe 置为 `about:blank`（本地模式 Plan A 会在清库前后暂存并写回 `sessionStorage.__swamp_client_key__`）。
   - Rust 阻塞 I/O 走 `spawn_blocking`；GUI 异步任务经 `g.state.rt_handle` 派发；全量构建受单飞锁 `GEN_LOCK` 保护。
5. **单一事实源与门禁**
   - `MainDB` Schema、20 个隔离键、`createStore`、`createBus`、音频/壁纸路径清洗均只在 `site-core.js` 定义。
   - 环境分支只认 `store.online_flag`（无 `localStorage` 的 `/sw.js` 除外）。
   - 任何替换 `_build/swamp.exe` 的改动都必须通过全部 111 项 `--selftest`。
6. **历史契约与锚点不可变**
   - `store.lightbox_stauts`、`store.bookmarkhtml_modifing`、`MainDB.html_snapshots`、`__TXT_SEARCH_BRIDGE__`、`<span id="anchor">`、`<a id="end_flag">`、`_f`、`_uncategorized` 均为跨文件契约，禁止“顺手改名或纠错”。
   - 所有构建产物由 `gen` 独占生成，禁止手改。

### 3.2.3 协作流程与补丁包要求

1. **先方案、后交付**：第一轮先读代码给方案，明确改动文件及是否触及 3.2.1 / 3.2.2 边界；作者确认后再输出增量 `.zip`。
2. **补丁包格式**：路径从仓库根起算（不套顶层目录）；只放本次新增或修改的**完整源码文件**（不放 diff 片段、不省略未改部分、不夹带产物或私有文件）。
3. **编码与换行**：`.bat`/`.cmd` 为 UTF-8 无 BOM + CRLF；`.ps1` 为 UTF-8 带 BOM + CRLF；其余文件严格保留原换行风格。
4. **验证文档**：可放根目录 `PATCH_NOTES.md`（回填自动跳过）；回复正文须显式列出：删/改名文件、改 `local.toml`、重编 `swamp.exe` 或 Wasm、执行 `gen`。
5. **文档同步**：改动涉及入口、配置、契约、安全策略或自检数量时，同轮更新 `README.md`。

### 3.2.4 代码编排与注释规约

改源码时按最终态整理：清掉过时/过程性/复述代码注释、`TODO` 与死代码。大规模存量重排单独成批，不与功能改动混包。

- **JS**（`src/js/*.js`、`sw.js` 及模板内 `<script>`）自上而下 6 段：① 1–3 行文件头 `/** ... */` → ② 导入与反脱壳守卫 → ③ 常量与带单位阈值短注 → ④ 模块运行态 → ⑤ 功能方法（`// --- 单元名 ---` 分组，仅前置条件/位域/副作用写 1–2 行注）→ ⑥ 初始化与导出（不引发 TDZ，不改早期副作用时序）。
- **CSS**（`src/css/*.css`）：首行首字节 `@charset "UTF-8";`；6 段顺序（文件头 → `:root` → 全局与滚动条 → 主体布局 → 独立浮窗 → `@keyframes`/`@media`）；4 空格缩进，双冒号伪元素。
- **Rust**（`src/**/*.rs`）：属性与 `//!` 头 → 导入（`std` → 外部 crate → `crate::`）→ 常量/静态量 → 数据结构与 `impl` → 核心业务（`// --- 单元名 ---`）→ 入口与分组自检。
- **Windows `.bat`**：UTF-8 无 BOM + CRLF；前两行 `@echo off` + `chcp 65001 >nul`；括号块内禁 `::`，改用 `rem` 且不含裸 `% & | < > ^`。

### 3.2.5 作者侧操作：打包、回填与回滚

- **打包给 AI（「打包协作」页）**：三态目录树勾选源码（预设存于 `_build/swamp.toml`），支持 `选中 Git 改动`；私有区、`.gitignore` 忽略项、越界符号链接与生成物（`src/js/{core-list,synonyms,pinyinData}.js`）自动排除；输出到 `Downloads`，支持 `仅 ZIP` / `仅 MD`（默认 200 KB 分卷）/ `ZIP + MD`。
- **审阅与回填（「回填补丁」页）**：左栏双击或拖入 `.zip`（或用原生 `GetOpenFileNameW` 对话框选择）→ 中栏双击文件用 VS Code `--diff` 审阅 → 右栏管理 `backup` 清理（删除前校验 `symlink_metadata`，不跟随符号链接）。
  - 硬禁止写入 `.git/`、`.vscode/`、`_build/privy/` 等禁区；拒绝含大小写冲突条目的 ZIP。
  - 构建/配置类标 `[构建配置·未查看]`，同源前端代码与页面（`index.html`、`sw.js`、`src/tpl/**`、`src/wasm/**`、`html/**` 以及任意 `.js`/`.mjs`/`.cjs`/`.wasm`/`.html`/`.htm`，涵盖 `src/third/**` 与 `src/js/data/*.js`）标 `[站点代码·未查看]`，均默认不勾选；`execute_apply_zip` 在提供审阅集合时强制复核全部已看 Diff，GUI 在未查看时弹警告框并允许作者手动确认跳过（仅构建配置全部审阅后才解锁“回填后退出并运行 `build.bat`”）。
  - 默认勾选 `覆盖前备份`（落盘 `_manifest.json`，中途报错亦保留）与 `规范 bat/ps1 编码`。
- **一键回滚**：在 `回滚快照` 下拉选对应 `ai_apply_*` 点 `回滚此快照`，还原被覆写文件并删除新增文件。

---

## 3.3 给 AI：架构规格

> **基线快照**：单 Crate 双目标 Rust 工程 `_build/swamp-server`（`v1.0.2`，MIT，26 个 `src/**/*.rs`，含 `src/gui/{win_helpers,layout,treeview,commands}.rs`，无 `rayon`，三方依赖见 `THIRD_PARTY_LICENSES.md`）+ 纯静态前端（9 个 `src/tpl/*.html`、根目录 `sw.js` + 28 个 `src/js/*.js`、11 个 `src/css/*.css`，零外部工具脚本 CDN，全站零 `script-src 'unsafe-inline'`）+ 16 个 Wasm 导出 + 111 项 `--selftest`。
>
> **阅读顺序与审计去锚定声明**：先读 3.2 确认边界 → 查 3.3.3 路由表定位源码与改后动作 → 动手前对照 3.1.3 耦合表与 3.3.7 契约；文档与源码冲突时以源码为准并在同轮同步修订。**本文档仅记录当前设计意图与已知边界，不构成安全性或正确性背书；开展独立代码审计时须直接核验源码与运行时行为，不得直接采信本文档中的安全定性描述。**

### 3.3.1 运行拓扑

**本地原生端（`_build/swamp.exe`）**：
- Win32 Per-Monitor HiDPI 5 标签页控制台（`gui.rs` + `gui/{win_helpers,layout,treeview,commands}.rs` + `Arc<GuiMailbox>`）：Tab 0 常规 / Tab 1 打包协作 / Tab 2 回填补丁 / Tab 3 同义词 / Tab 4 街景上传；文件选择统一使用原生 `GetOpenFileNameW`。
- Axum HTTP（Serve 为 `127.0.0.1:<port>`，Sim 为 `<sim_port>`，默认 `8000` / `9000`）：`host_guard` → `security_headers` → Router。
- 事务构建器（`builder/*`）：单飞锁 `GEN_LOCK`，负责数据切片、同义词、缓存清单、`/sw.js` 渲染与隐私隔离检查。
- 文件监听器（`watcher.rs`）：监控 `html/` 目录，VS Code 保存后广播文件名驱动重载。
- 伴生与媒体服务：VPN 心跳、Tasks 轮询、Street View 上传、WebP、Keep2HTML、Pack/Apply；桌面端并发操作由 `GuiMailbox` 单飞锁（`Push` / `Webp` / `Keep` / `StreetView` / `ApplyRollback` / `DownloadsCleanup`）保护。

**浏览器自治端（5 个执行上下文 + 2 个独立标签页工具）**：
1. **顶层主控**（`index.html` + `site-core.js` + `index.js` + 懒加载模块）：持有 `window.sharedWasm`、`window.data`（轻量 4 元组，无 HTML 正文）、`__DOC_SEARCH_BRIDGE__`、`VirtualCursor`、`callLocalApi` 及 `MainDB` / `BookDB` 代理。
2. **`#side` iframe**（`side.html` + `side.js`）：目录树、`SideDB` 已读记录、右键全局书签。
3. **`#content` iframe**：bookmark、html（`content` + `bilingual`）、`about:blank` 灯箱、pdf、epub、txt。
4. **Web Worker**（`worker.js` + Wasm + `synonyms.js`）：常驻全文与评论内存库，8 ms 抢占式扫描与摘要提取。
5. **Service Worker**（`/sw.js`）：离线缓存、在线合成 `core-list.js`、HTML 历史快照留底。
- **独立标签页工具**：`txn_parser.html`、`pano.html`。

### 3.3.2 三态运行矩阵

| 能力维度 | 本地服务 Serve（`online_flag="0"`） | 线上仿真 Sim（`online_flag="1"`） | 线上生产 GitHub Pages（`online_flag="1"`） |
| :--- | :--- | :--- | :--- |
| 监听与入口 | `127.0.0.1:<port>` + 5 标签页窗 | `127.0.0.1:<sim_port>`（隐身 Chrome，无窗） | `https://<github_page>` |
| 响应头 / 页面 CSP | `CSP_SERVE_HEADER_VALUE`（零 `script-src 'unsafe-inline'`，不含 `giscus.app`）+ `CORP: same-origin` + 页面 `<meta CSP>`；`.svg` 为 `sandbox` | `CSP_HEADER_VALUE`（零 `script-src 'unsafe-inline'`，含 `giscus.app`）+ `CORP: same-origin` + 页面 `<meta CSP>`；`.svg` 为 `sandbox` | 页面 `<meta CSP>`（含 `default-src`，零 `script-src 'unsafe-inline'`） |
| 控制面 `/__api/*` | 挂载（5 重鉴权 + 32 MB 限体） | 不挂载 | 不存在 |
| `_build/**` 访问 | 静态兜底全拒；`txn.txt` 走 `GET /__api/ops/txn`，`upcoming_tasks` 走 `GET /__api/tasks` | 整目录拒绝 | 不入库 |
| 私有内容访问 | 可读可搜（`html/__*.html`、`shadow*`、私有图库） | `.gitignore` 缺失直接拒绝启动；硬拦 `shadow*`、`html/__*`、`gallery/diary` 并联动 `.gitignore` 返回 404 | 不入库（目录标 `🔒`，切片占位 `"localOnly"`） |
| SW `fetch` 策略 | Network-Only（`no-store`），断网回退缓存；放行 `/__api`、`/__auth*`、`/__oauth` | Cache-First；活跃 SW 实时合成 `core-list.js` | 同 Sim |
| 站内写能力 | HTML `edit` 热重载、双语固化、书签拖拽、`txn_parser` 跳行 | 全部关闭（双语页移除 `contenteditable`） | 全部关闭 |
| 评论与同步 | 不弹 Giscus 窗，保留评论索引入口 | 加载映射表与 Giscus 弹窗 | 完整启用，每 10 分钟同步 `comments.json` |

### 3.3.3 需求到源码的路由表

动作缩写：`exe` = `build.bat [1]`，`wasm` = `build.bat [2]`，`gen` = 全量构建。

| 业务域 / 常见任务 | 首选源码文件与关键符号 | 必查联动项 | 改后必需动作 |
| :--- | :--- | :--- | :--- |
| 全文、模糊、近义、ADS 检索与评分 | `_build/swamp-server/src/lib.rs`（`ScanPlan`、`weigh_section_hits`、`scan_docs_ads`）、`src/js/{worker,search-engine}.js` | 改匹配或评分语义须递增 `SEARCH_ALGO_VER` | 改 `lib.rs`：`wasm` + `gen`；仅改 JS：`gen` |
| 搜索 UI、筛选条、悬浮预览 | `src/js/search-ui.js`（`#sf-bar`）、`src/js/search-preview.js`、`src/css/index.css` | `index.html` 直接声明 `<div id="searchResults/searchHistory">`，样式集中在 `index.css` | `gen` |
| 同义词词林扩展与 OOV 报告 | `src/builder/{synonyms.rs,synonyms_tpl.js}`、`_build/swamp.toml` 的 `[synonyms]` | 搜全站用 Bloom，搜电子书必传 `skipCorpusFilter: true` | 改 Rust：`exe` + `gen`；仅改规则：控制台重建 |
| HTML 渲染、页内高亮、代码工具、HTML Diff | `src/js/{content,selection-tools}.js`、`src/lib.rs`（`format_markdown`、`compute_lcs_diff`）、`src/css/content.css` | `<pre>` 先全量转义再替换图/链；新增挂 `body` 运行期 DOM 须补入 `bilingual.js` `garbageSelectors` | 改 `lib.rs`：`wasm` + `gen`；否则 `gen` |
| 双语对照页编辑与固化 | `src/js/bilingual.js`、`src/css/bilingual.css`、`src/tpl/bilingual.html`、`src/api_files.rs`（`put_html`） | `bilingual.js` 恢复草稿后派发 `bilingual-draft-restored` 供 `content.js` 重绘高亮；`put_html` 校验双语特征 | 改 Rust：`exe`；改前端：`gen` |
| 电子书阅读与书内搜（TXT / PDF / EPUB） | `src/tpl/{txt,epub,pdf}.html`、`src/js/{book-search,pdf-viewer,txt-viewer,epub-viewer,epub-sandbox-guard,selection-tools,book-db}.js`、`src/css/{pdf,txt,epub}-viewer.css` | `BookDB` v2 经 `cache_meta` 零载荷淘汰且仅删书时清理；PDF.js v6 用 `_textHighlighter` 适配文本层 | `gen` |
| 图库、视频灯箱、全景与悬浮音乐 | `src/js/{lightbox-logic,audio-player,pano,shared-utils}.js`、`src/tpl/pano.html` | 灯箱 `about:blank` 禁内联脚本；`pano.js` 校验 `/gallery/` 路径；进度持久化走 `shared-utils.js` | `gen` |
| 侧边栏目录、已读标记、右键菜单 | `src/js/side.js`、`src/css/side.css`、`src/tpl/side.html`、`src/js/deferred-features.js` | `buildCatalogFromLiteData` 重建 DOM 后须重调 `attachMarkButtonsToDOM` 并触发 `last_li_a` / `pinned_history` / `SideDB.marks` 死链清理 | `gen` |
| 离线缓存、防撕裂、热更新与自愈 | `sw.js`、`src/js/{index,snapshot,site-core}.js` | 新增离线静态资源须命中 `swamp.toml` `precache.include`；核心资源纳入 `CRITICAL_URLS`；大包解包逐项核 CRC32 | `gen` |
| 本地编辑热重载、书签拖拽、摘抄、评论 | `src/api_ops.rs`（`post_edit`、`get_watch_html`）、`src/js/{bookmark,excerpts,comments}.js` | `#anchor` 与 `#end_flag` 为硬锚点契约；壁纸控制区用 `.wp-controls` | 改 Rust：`exe`；改 JS：`gen` |
| 通用 Markdown 渲染浮窗 | `src/js/md-viewer.js`、`src/css/md-viewer.css`、`src/tpl/bookmark.html`、`src/js/bookmark.js` | `a[data-md-src]` 左单击发 `OPEN_MD_POPUP`、中击跳转线上；复用 `MainDB.html_snapshots` 与 Wasm `compute_lcs_diff` 提供块级 + 段内词级 Diff、`仅看变更` 折叠、Minimap 与目录标点；`What's new?` 附 `[diff]` 直达 | `gen` |
| 触屏虚拟触控板 | `src/js/touchpad.js`、`src/css/{index,touchpad}.css` | 依赖 `index.html` / `txn_parser.html` 的 `width=1024` 与各 iframe 顶部 `VirtualCursor.attach(window)`；顶层与 iframe 共用 `tpDispatchSyntheticOp` | `gen` |
| 全量构建、模板渲染、隐私隔离检查 | `src/builder/{mod,generator,html_utils}.rs` | 新增公网产物须纳入 `assert_no_private_leak` 与 `verify_public_outputs_clean`；`index.html` 注入 `<script type="application/json" id="site-param">` | `exe` + `gen` |
| 控制台 GUI、打包回填、Git 推送、街景、Tasks | `src/{gui,main,config,security,static_fs}.rs`、`src/gui/{win_helpers,layout,treeview,commands}.rs`、`src/services/{pack_apply,git_push,tasks,street_view,watcher,log_bus}.rs` | 新增 API 或安全规则须同步补充 `security.rs` 自检；桌面长任务接入 `BusySlot` 单飞锁 | `exe` |
| 独立工具页与媒体批处理 | `src/tpl/txn_parser.html`、`src/js/txn_parser.js`、`src/css/touchpad.css`、`src/media/{webp,keep2html}.rs` | 独立页触屏自动挂载 `touchpad.js`（`tp-standalone`）；`txn_parser.js` 经 `GET /__api/ops/txn` 读取本地流水；`keep2html` 日记强制 `__` 前缀 | 改 Rust：`exe`；改前端：`gen` |

### 3.3.4 编译目标、核心依赖与第三方库

**单 Crate 双目标编译（Windows）**：
- **原生端（`--bin swamp`）**：`--profile release-exe`（`opt-level="s"`、`lto=true`、`codegen-units=1`、`strip=true`、`panic="unwind"`，崩溃写 `_build/temp/backup/swamp_panic.log`）。核心 crate：`axum 0.7`、`tokio 1`、`reqwest 0.12`（`rustls-tls`）、`aho-corasick 1`、`similar 2`、`image 0.25` + `webp 0.3`（静态 `libwebp`）、`zip 2`、`notify 6`、`ignore 0.4`、`globset 0.4`、`windows-sys 0.59`。`build.bat` 通过全部 111 项 `--selftest` 后才带重试覆写 `_build/swamp.exe`。
- **Wasm 端（`--lib`，`compute_intensive_task_processor`，`cdylib`）**：`wasm-pack build --target web`（`.cargo/config.toml` 开启 `+simd128`），`release` 为 `opt-level="z"`、`panic="abort"` + `wasm-opt -Oz`。先暂存 `%LOCALAPPDATA%\swamp-cargo-target\wasm-stage` 再复制 `.wasm` 与胶水 JS 至 `src/wasm/`。

**同源第三方库及其定制**：
- **PDF.js（`6.5.438`）**：`pdf.html` 无 `script-src 'unsafe-inline'`；`enableScripting: false` 双重锁定；v6 私有 `#renderingDone` 由 `pdf-viewer.js` 通过 `pageView._textHighlighter` 适配；预缓存 `en-US` 与 `zh-CN/*.ftl`。
- **Bibi（`1.2.0`）**：`epub.html`（完整 `<meta CSP>`、零 `script-src 'unsafe-inline'`）分层约束——`sanitizer.js`（DOMPurify 2.0.12）前置清洗 HTML/SVG/NAV（禁用表单/脚本/嵌入/外源 `<link>` 与 `<meta http-equiv>`）、`bibi.js` 写 UTF-8 Blob 前以函数式替换注入章节 `<meta CSP>`（阻断脚本、外联、子框架与表单）、白名单化 SVG `xml-stylesheet`、转义封面/章节 `<title>` 与报错文案、以纯 `TreeWalker` 替代父帧二次 `innerHTML` 解析并拦截协议相对/根路径/未匹配站内链接、`epub-sandbox-guard.js` 在 Chromium / Firefox 下锁定 `sandbox="allow-same-origin"`（Safari / iOS WebKit 回退 `allow-same-origin allow-scripts`）；外层同源 `epub-viewer.js` 按 `contentDocument` 接管拼音、摘抄、灯箱手势与 `VirtualCursor` 穿透，并在跳转前校验 `isConnected` 刷新失活节点索引。
- **Photo Sphere Viewer（`2.9`）+ three.js（`2.3`）**：`pano.html` + `pano.js` 使用早期 PSV 构造器，严检 `?src=` 仅限同源 `/gallery/*.{jpg,jpeg,png,webp,gif}`。
- **Prism / encoding.js / confetti**：分别用于 HTML 代码高亮、TXT 编码兜底、更新彩纸。

### 3.3.5 跨边界契约

#### Wasm 导出面（16 个）、位域与内部版本号（`src/lib.rs`）

- **数据建库（4）**：`build_and_set_data`、`doc_count`、`set_comments`、`comment_doc_count`。
- **检索与摘要（9）**：`bloom_might_match`、`prepare_search`、`scan_prepared_range`、`prepare_ads_search`、`scan_prepared_ads_range`、`prepare_comment_search`、`scan_prepared_comments_range`、`get_snippets`、`get_snippets_ads`。
- **渲染与页内（3）**：`format_markdown`、`find_content_matches_multi`、`compute_lcs_diff`。

`find_content_matches_multi` 返回 `{ count, matches: Uint32Array }`，每 3 个 `u32` 为 `[start_u16, end_u16, packed_meta]`：
- `bits 0..7`（`meta & 0xff`）：`noise`（0–255）；
- `bits 8..9`（`(meta >> 8) & 3`）：`tier`（`0` 原词，`1` 1-hop/自定义/别名，`2` 双槽组合）；
- `bits 16..23`（`(meta >>> 16) & 0xff`）：`weight`（10–100）。

全站统一匹配、裁决与评分（Wasm、`content.js`、`search-engine.js`、`book-search.js` 必须一致）：
- **匹配规则**：有效噪值上限 $\min(\text{noise}, \text{len} > 25 ? 0 : \lfloor \text{len}/2 \rfloor)$；单空白不计噪，连续空白 $>1$ 计噪；`\n`、`\r`、`。！？；!?;` 为硬边界；统一全角转半角与小写折叠。
- **重叠裁决**：`tier` 升序 → `noise` 升序 → `weight` 降序 → 覆盖长度降序。
- **评分**：标题基分 5000（每噪 $-500$，同义封顶 4500，饱和 $k=1$）；正文基分 100（每噪 $-10$，同义封顶 450，饱和 $k=4$）；按权重降序求和 $\sum v_i \cdot k/(k+i)$；叠加文档最小原词噪值保底分（噪 0 加 10000，1 加 3000，2 加 2200，3 加 1500，4 加 900，其余 500）。

| 内部技术版本号 | 位置 | 递增时机 |
| :--- | :--- | :--- |
| `SEARCH_ALGO_VER = 1` | `src/js/search-engine.js`（自动透传 `BookDB`） | 改动 Wasm 匹配、高亮或评分语义，需失效旧搜索缓存时 |
| `BOOK_SCHEMA_VER = 1` | `src/js/book-db.js` | 改动电子书提取/搜索载荷结构时 |
| `MAINDB_VERSION = 1` / `BOOK_DB_VERSION = 2` | `site-core.js` / `book-db.js` | 增删 IDB ObjectStore 或索引时 |
| `SYN_ALGO_VERSION = "cilin-1hop-df-v5.1"` | `src/builder/synonyms.rs` | 改动同义词词林算法或格式时 |

#### `BroadcastChannel` 三通道与 `window.top` 直连

- **`bus`**（由 `SiteCore.createBus` 统一创建）：信封 `{ type, payload, from, target, tabId }`（`target` 取 `index` / `side` / `content` / `*`）。所有接收端丢弃 `tabId !== myTab` 的消息，唯一跨标签例外为 `SEARCH_CACHE_CLEARED`。
  - 目录/导航：`REQUEST_CATALOG` / `RENDER_CATALOG`、`#{html,gallery,video,audio,ebook} a`、`SYNC_CURRENT`、`show_current`、`update_bookmark_menu`、`mask`、`adj_side_width`。
  - 视图/播放：`image`/`video`/`pdf`/`epub`/`txt`/`audio`、`play_fav_list`/`PLAY_PRESET_AUDIO`/`UPDATE_FAV_LIST`/`AUDIO_PLAYING_STATE`、`lightbox`、`reload_bookmark`。
  - 检索/高亮：`quick_search`、`CLEAR_SEARCH`、`DESTROY_HIGHLIGHT`、`REFRESH_HIGHLIGHT`、`LOCAL_SEARCH_{COUNT,RESULT,SNIPPETS,SNIPPETS_RESULT}`、`SEARCH_CACHE_CLEARED`。
  - 外围/系统：`load_comments`/`sh_comments`/`cm_count`/`COMMENT_COUNTS`、`OPEN_EXCERPTS_NOTEBOOK`/`SAVE_EXCERPT`、`OPEN_MD_POPUP`、`show_changelog`、`{SHOW,CLOSE}_GLOBAL_BOOKMARKS`、`show_update_banner` → `execute_update`、`SIM_POINTER`。
- **`swamp_auth_sync`**：同源端口隔离的每会话 `clientKey` 同步（`CLIENT_KEY` / `REQUEST_CLIENT_KEY`），供独立标签页获取 `X-Swamp-Client`。
- **`swamp_bookdb_sync`**：同步 `BookDB v2` 内存热缓存（`memSearchLRU`）跨标签页失效。
- **`window.top` 直连句柄**：`SiteCore`、`sharedWasm`、`ensureSharedWasm`、`__DOC_SEARCH_BRIDGE__`（别名 `__TXT_SEARCH_BRIDGE__`）、`VirtualCursor`、`callLocalApi`、`pinyinData`、`commentCounts`、`lite_data`、`sim_port`、`parseAdsQuery`、`buildAdsPositiveTerms`、`buildTermSpecs`、`hasTermSpecs`、`ensureTermSpecs`、`takeSnapshot`、`_isBombing`。

#### 本地控制面 HTTP（仅 Serve 模式挂载）

全路由过 `host_guard_middleware`（`localhost:<port>` / `127.0.0.1:<port>`）+ `security_headers_middleware`（含 `Cross-Origin-Resource-Policy: same-origin`）；`Serve` 模式下 `static_fs` 额外拦截 `Sec-Fetch-Site: cross-site` 非顶层文档导航请求（403）。`/__api/*` 过 `api_auth_middleware`（`Origin` 白名单——`GET`/`HEAD` 允许缺省、写接口必带；`Sec-Fetch-Site: same-origin`；常量时间每会话随机 `X-Swamp-Client`；常量时间 `HttpOnly` Cookie `swamp_session`）并叠加路由层 32 MB `DefaultBodyLimit`。

| 路由 | 方法 | 职责与约束 |
| :--- | :--- | :--- |
| `/__auth` | GET | 核销一次性 60 s `?code=`，下发 `swamp_session` Cookie（`HttpOnly; SameSite=Strict`）并在 `<meta name="swamp-client-key">` 写入当前 `clientKey`，以 `AUTH_HANDOFF_CSP_HEADER_VALUE`（`script-src 'self'`）加载 `/__auth/handoff.js` |
| `/__auth/handoff.js` | GET | `/__auth` 外置过渡脚本（`Cache-Control: no-store`）：读取并移除 `<meta>` 中的 `clientKey`，写入 `sessionStorage` 并经 `swamp_auth_sync` 广播；用 `navigator.locks.query()` 探测 `swamp_main_tab`，已有主页则自关，否则跳 `/` |
| `/__auth/refresh` | POST | 401 自动续签：校验 `Origin`、`Sec-Fetch-Site`、`X-Swamp-Client: 1` 与 `Content-Type: application/json`；单次仅弹一个 Win32 确认框（拒绝冷却 10 s），通过后通过 `Set-Cookie` 重发 Cookie 并在 JSON 响应体返回 `clientKey` |
| `/__oauth/callback` | GET | Tasks 与 Street View 共用：先核 `state` 再消费 `PendingOAuth`；CSP `script-src 'none'` |
| `/__api/health`、`/__api/tasks` | GET | 探活；返回内存中近期到期 Tasks |
| `/__api/files/html` | PUT | 原子写盘双语页（带 BOM，仅限 `html/` 下已存在且含双语特征的页面） |
| `/__api/bookmarks` | POST | 原子增删移 `src/tpl/bookmark.html` 书签并更新 `#end_flag` 毫秒时间戳 |
| `/__api/ops/edit`、`/__api/ops/watch-html` | POST / GET | 更新 `<span id="anchor">` 并唤起 VS Code；25 s 长轮询监听保存广播 + 2 s SHA-256 兜底，`shutting_down` 立即退出 |
| `/__api/ops/txn` | GET / POST | GET 返回 `_build/privy/txn.txt` 文本供 `txn_parser.html` 自动加载；POST 唤起 VS Code `-g txn.txt:<line>` 跳行 |
| `/__api/ops/{explorer,cli}` | POST | 打开仓库根目录；按 `effective_config()` 触发 `gen` |

#### 配置 Schema 与标记块（`_build/swamp.toml`）

- 顶级段：`[site]`、`[giscus]`、`[server]`、`[build]`（含 `[build.media_exclude]`、`[build.precache]`）、`[media]`、`[tray]`、`[pack]`、`[synonyms]`。
- GUI 写回采用**标记块替换 + `toml::from_str::<SwampToml>` 预校验 + 原子替换**：
  - Pack 预设边界：`# === PACK-PRESETS-BEGIN ===` .. `# === PACK-PRESETS-END ===`；
  - 自定义同义词边界：`# === SYNONYMS-CUSTOM-BEGIN ===` .. `# === SYNONYMS-CUSTOM-END ===`；
  - 端口保存（`save_server_ports`）同时检查并同步 `_build/privy/local.toml` 中的显式端口覆盖，防止遮蔽。

#### 存储 Schema 与淘汰规则

`SiteCore.createStore` 默认写 `localStorage`；以下 20 个 `TAB_SCOPED_KEYS` 自动路由 `sessionStorage`：`resource_type`、`content_src`、`pdf_path`、`epub_path`、`txt_path`、`image_path`、`video_path`、`song_path`、`imagelist`、`videolist`、`playlist`、`last_html`、`lightbox_stauts`、`jump_from_search`、`jump_from_search_ex`、`giscus_jump`、`keyword`、`bookmarkhtml_modifing`、`bookmarkhtml_linksHash`、`force_refresh_cache`。

| 存储 | 名称 / 版本 | Store / 内容 | 上限与清理规则 |
| :--- | :--- | :--- | :--- |
| Cache | `core-cache-{BUILD_VERSION}` | 站点壳、静态脚本样式、HTML、Wasm、`synonyms.js`、`sw-manifest.json` | 新 SW `activate` 时删除旧桶 |
| Cache | `media-cache` | `/audio/`、`/video/`、`/gallery/`、`/ebook/`、字体、PDF 附属资源 | Cache-First；音视频 `Range` 首播透传并后台单飞缓存整文件（单文件上限 80 MB，超限自动跳过），命中后 `blob.slice` 合成 `206`（非单段 Range 回退返回新构造 `200 Response`）实现离线拖动播放；字体换 query 时定向清理 |
| IDB | `MainDB` v1 | `chunks`、`update_logs`、`search_cache`、`sys_state`、`html_snapshots` | `search_cache` 500 条 LRU（单次命中 $>300$ 不入库）；`html_snapshots` 覆盖 `/html/*` 与 `/*.md`（每篇 10 版 `deflate-raw`，线上由 SW `install` 留档、本地由 `checkReadmeUpdate` 自动留档） |
| IDB | `BookDB` v2 | `book_extracts`、`search_cache`、`cache_meta`（TXT/PDF/EPUB） | 提取 30 本 / 32 MB（单本 12 MB）；搜索 600 条 / 16 MB（单书 80 条、单条 512 KB）；$>4\text{ KB}$ 压缩；`cache_meta` + 内存 48 条热表零载荷淘汰；仅删书时 `pruneDeletedBooks` 回收 |
| IDB | `ExcerptsDB`、`SideDB`、`AlignDrafts`（v1） | 摘抄（`books`）、已读（`marks`）、双语草稿（`draft_texts`） | 持久保留（`SideDB.marks` 在目录重建时自动清理失效路径）；`@bomb` 删库前须显式 `.close()` |
| 本地 | `_build/temp/` | `swamp_runtime.log`（800 条，启动超 1000 条或 512 KB 瘦身）、`oov_report.txt`、`synonyms.sha256`、`backup/` | 受 `.gitignore` 与 HTTP 默认拒绝保护；启动自动清扫异常残留 |

### 3.3.6 四条数据流管线

#### 管线 A：事务构建与公私隔离（`swamp gen` / `push`）

1. **单飞构建锁**：`GEN_LOCK.try_lock()`。
2. **暂存事务与隔离检查**：
   - 内存准备 `index.html` 的 `<title>` 与 `<script type="application/json" id="site-param">` 注入；加载 `.gitignore`（无有效规则直接中止）。
   - 区分 `all_image_set` 与 `public_image_set`（联动 `git check-ignore`）；扫描 `html/*.html` 强校验 `__` 被忽略与 `<title>` 唯一；`extract_body_text` 仅剥离合法 `<[A-Za-z/!?]...>` 并保留 `\n` 硬边界；写入 `core-bundle.json` 的公开 HTML 保持原样字节文本以与 CRC32 对齐。
   - 扫描媒体目录：`canonicalize` + `visited_dirs` 防环，禁用 `_f`/`__proto__`/`constructor`/`prototype`，联动 `git check-ignore`。
   - 系统 `%TEMP%/swamp_staging_data_<pid>_<ms>_<seq>`（RAII `StagingDirGuard` 5 次退避清理）写出 `lite_data.js`、`fat_data_*.json`、`shadow*`、`core-bundle.json`；`synonyms.js` 内存暂存；仅当 `(path, hash, source)` 变化时推进 `BUILD_VERSION`。
   - **Aho-Corasick 滑窗泄露检查**：独立重读磁盘公开 HTML 作排除集；存在私有页时，剥离 `#anchor` 正文（短行合并）切 24 字/步长 12 窗口（忽略 $<4$ 非空字符片段），对全部公网文本产物（含 `lite_data.js`、经 `prune_deleted_private_records` 清洗的 `discussion_id_mapper.json` 与仅基于 `public_image_set` 生成的 `gallery/img/idle-list.txt`，放行活跃私有页已知文件名/标题/时间戳）做精确子串扫描；命中即中止，正式目录零改动。
   - **原子提交**：依次写 `src/js/synonyms.js`、`index.html`、`discussion_id_mapper.json`，逐文件 `write_bytes_atomic` 提交 `src/js/data/` 并清废切片，写 `src/js/core-list.js`，幂等原地更新 `/sw.js` 版本号与仿真端口，最后写 `idle-list.txt`。
3. **推送门禁（`services/git_push.rs`）**：`verify_public_outputs_clean`（纯 `push`）→ 加载 `.gitignore` → 前置扫未推送历史（`git log -m --name-only --diff-filter=d -z`）→ `git add -A` 并以 `is_private_push_path` 与 `.gitignore` 并集扫暂存区（`--diff-filter=d`，命中即 `git reset`）→ `git commit` → 终检待推历史 → `git push`。

#### 管线 B：冷启动、SW 防撕裂与现场恢复

1. **首屏与认证**：`index.html` 非阻塞加载 `font.css`（`media="print"`，首帧由 `index.js` 切 `all`）→ 内嵌 JSON 参数块 `#site-param` → `defer` 加载 `site-core.js` / `index.js` → `index.js` 解析参数、持有 `swamp_main_tab` 共享 Web Lock 并于 `DOMContentLoaded` 并发挂载 `#side`、`#content` 与 `core-list.js`；搜索栈与 `sharedWasm` 延后预热，真冷启错峰延后首次 `/sw.js` 注册与 `fat_data` 拉取。
2. **自愈与防撕裂**：`?repair=1` 精确匹配并 `confirm()` 二次确认；线上活跃 SW 拦截 `/src/js/core-list.js` 内存合成响应。
3. **SW 安装对账**：变更 `/html/*` 压缩存 `MainDB.html_snapshots`；变更 $>15$ 个或首装走 `core-bundle.json`（校验 `bundleRes.ok` 且解包逐项核 CRC32，不匹配项回退单拉），否则逐个 `?v={hash}` + CRC32 对账（失败 `cache:'reload'` 重试）；`CRITICAL_URLS` 16 项任一失败即中止安装；`synonyms.js` 或 Wasm 变更写 `pending_search_cache_clear` 于 `activate` 清库。
4. **数据同步与恢复**：`loadScripts`（90 s 看门狗）并行预热 Worker 与 `MainDB.chunks` → `RENDER_CATALOG` → 校验并恢复 `ss_restore_strict` → 差分拉取 `fat_data_*.json`（零失败才 `saveBatch` 并清搜索缓存）→ Worker `BUILD_DATA`（45 s 看门狗）→ 对账媒体与 `BookDB.pruneDeletedBooks` → 闲时预热基础字体、`comments.js`、`deferred-features.js`、触屏 `touchpad.js`。

#### 管线 C：检索、渲染与历史 Diff

- **全站检索**：Worker 持有 1 MB 语料 Bloom、256 KB 评论 Bloom、4 档 `DocFilter`、256-bit `ScanPlan`；8 ms 自适应切片（16–4096 篇）借 `MessageChannel` 让步，`token` 变即作废。ADS 支持最多 26 形参、8 层嵌套，双端拒绝空文档恒真表达式并按非否定/低噪/长词短路。
- **同义词与电子书内搜**：`synonyms_tpl.js`（`cilin-1hop-df-v5.1`）经整词直达 → `#`/`@` 与 `stopExpand` 保护 → DP 分词 + 5 级 LCA 消歧 + 7 档 DF 乘数 + `K`/`L` 降权。电子书三端共用 `book-search.js`（`runSectionAdsScan`、`resolveBookSnippets`、`flashHitPulse`），查近义必传 `skipCorpusFilter: true`。
- **渲染与 HTML Diff**：`content.js` 仅把 `<pre>` 直属文本节点送 `format_markdown` 先全量转义再生成 `<img>`/`<a>`；HTML Diff 跟踪 `inCode` 防改语言时嵌套 `<code>`。

#### 管线 D：补丁回填、安全交接与伴生服务

- **三级防线**：硬禁 `.git/`、`.vscode/`、`_build/{privy,temp,secrets,backup}/`、`target/`、`html/__*`、`shadow*`、`cilin.txt`、`protocol.key`、`{,streetview_}{credentials,tokens}.json` 及穿越/8.3 短名/设备名；构建配置与同源前端代码/页面默认不勾选并过 Diff 审阅门禁（GUI 弹窗确认后可手动跳过；ZIP 64 MB / 单文件 64 MB / 总量 256 MB，拒大小写冲突）。
- **两遍写盘与交接**：Pass 1 全量校验规范化路径与符号链接越界 → Pass 2 抢占唯一备份目录，`ManifestGuard` 保护下原子写盘（回滚同检边界并 `write_bytes_atomic`）→ 自动编译经 `WM_APP_EXIT_AND_BUILD` 等 `active_ops == 0`、停 `sim`、`server_handle.join()` 后经 `SWAMP_HANDOFF_TOKEN` 交接令牌（`build.bat` 子过程清空该变量防泄露给 `cargo`/`wasm-pack`）。
- **伴生服务**：Tasks 与 Street View 共用 PKCE OAuth（`reqwest::Url` 严检 HTTPS/443/空 userinfo 并禁自动重定向，Street View `uploadUrl` 限 `https://*.googleapis.com:443`）；`keep2html` 解压限单文件 64 MB / 总量 512 MB，支持 `"IN_PROGRESS"` 中断自愈。

### 3.3.7 容易误改的契约与安全细节

3.1.3 的 7 处耦合与 3.2.2 的六条硬边界外，另须注意：

- **保留拼写与命名**：`store.lightbox_stauts`、`store.bookmarkhtml_modifing`（横跨 `site-core`/`index`/`lightbox-logic`/`snapshot`）；`MainDB.html_snapshots`；`window.__TXT_SEARCH_BRIDGE__` 与 `__DOC_SEARCH_BRIDGE__` 双别名；`lite_data.js` 保留键 `_f` 与 `_uncategorized`。
- **DOM 与样式隐性契约**：HTML 锚点 `<span id="anchor">YYYYMMDDHHMMSS-分类链</span>`（`post_edit` 兼容无时间戳旧页自动补全）；`bookmark.html` 的 `<a id="end_flag" href="...">`；`pdf-viewer.css` 高亮保持 `color: transparent`；`index.html` 保持 `width=1024`。
- **删库与异步红线**：`@bomb` 清库前必须先关闭 `MainDB`/`BookDB`/`ExcerptsDB`/`SideDB`/`AlignDrafts` 并将 iframe 置为 `about:blank`（期间 `_isBombing = true`）；GUI 派发 Tokio 异步任务用 `g.state.rt_handle.spawn(async move { ... })`，避免与被 move 的 `st` 冲突。
- **信任边界**：完全信任源仅有 `_build/privy/local.toml`（3.2.2 第 2 条）；受限源为 `_build/swamp.toml`（`webp_output_dir` 限仓库内、`heartbeat_url` 限 `http(s)://`、写回须 `SwampToml` 校验）、AI 补丁 `.zip`、Keep `.zip`、外部网页；VS Code 直启失败回退路径会拦截全部 cmd 元字符；111 项 `--selftest` 为编译发布的硬门禁。