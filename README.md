# dsh-defuddle

把网页链接变成**结构化数据 + 干净 Markdown**，存成文件，并自动登记到 [dsh-knowledge](https://github.com/sibetlyf/dsh-knowledge) 成为可检索的知识文档。

底层正文抽取用 [defuddle](https://github.com/kepano/defuddle)（Obsidian Web Clipper 同款引擎），插件只做 DSH 侧的输入校验、编码处理、落盘命名和知识库联动。

## 它能做什么

对一个链接：

1. 抓取页面（HTTP/HTTPS，自动处理跳转、GBK/GB18030 等非 UTF-8 编码、大小和超时限制）；
2. 用 defuddle 识别正文，去掉导航、广告、推荐位、页脚；
3. 得到结构化数据：标题、作者、发布时间、站点、摘要、语言、封面、favicon、词数、JSON-LD 精简信息；
4. 生成带 YAML frontmatter 的 Markdown；
5. 保存到工作目录（默认 `documents/web-clips/`）；
6. 调 `@cmjt/dsh-knowledge` 的 `knowledge_doc_link`，把这份 Markdown 登记成外链知识文档，之后能被知识库搜索/召回。

同一 URL 再次保存会更新原文件，并在知识库里刷新同一个文档，不会堆副本。

## 安装

要求：DSH `0.2.x`，Node.js ≥ 20；知识库联动需要已安装并启用 `dsh-knowledge`。

### 本机 link（开发用）

```powershell
# 1. 装到 web profile（会把包加进 profile 的 dependencies）
dsh plugin --profile web add link:G:/dsh-test/dsh-defuddle

# 2. 把插件加进该 profile 的 bundle 列表
#    编辑 ~/.dsh/profiles/web/package.json，在 dsh.profile.bundles 里加 "dsh-defuddle"
#    然后重启 DSH（dsh web）
```

重启后在对话里说“把 https://example.com/xxx 存成 Markdown”即可，Agent 会调用 `defuddle_save`。

### 发布到 npm 之后

```powershell
dsh plugin --profile web add @cmjt/dsh-defuddle
```

再把 `"@cmjt/dsh-defuddle"` 加进 profile 的 `dsh.profile.bundles`。

### 内部 registry（moma）

`@cmjt/dsh-defuddle@0.2.2` 已发布到团队 Verdaccio：`http://36.138.53.195:4873/`（`latest` 指向 0.2.2）。

```powershell
dsh plugin --profile web add @cmjt/dsh-defuddle --registry=http://36.138.53.195:4873/
```

如果本机 `~/.npmrc` 没有该 registry 的 token，先配置：

```powershell
npm config set //36.138.53.195:4873/:_authToken=<TOKEN> --location=user
```

装完同样把 `"dsh-defuddle"` 加进 `dsh.profile.bundles` 并重启 DSH。

## 工具

### `defuddle_extract` — 只读取

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `url` | string，必填 | http(s) 链接，或本地 HTML 文件路径 |
| `includeMarkdown` | boolean | 默认 false；true 时返回正文 Markdown |
| `maxCharacters` | integer | Markdown 最多返回多少字符，默认 6000，上限 100000 |
| `language` | string | 偏好语言（BCP 47，如 `zh`、`en`） |
| `contentSelector` | string | 手动指定正文 CSS 选择器 |
| `removeImages` | boolean | 去掉正文图片 |

返回：

```json
{
  "page": {
    "title": "把网页变成 Markdown 的三种取舍",
    "url": "https://example.com/articles/web-to-markdown",
    "finalUrl": "https://example.com/articles/web-to-markdown",
    "site": "示例站点",
    "domain": "example.com",
    "author": "李亚峰",
    "published": "2026-03-04T09:30:00+08:00",
    "description": "正文抽取不是把 HTML 拍平……",
    "language": "zh-CN",
    "image": "https://example.com/images/cover.png",
    "favicon": "https://example.com/favicon.ico",
    "wordCount": 265,
    "extractor": "generic",
    "markdownChars": 546,
    "schema": { "items": [{ "type": "Article", "headline": "…" }], "count": 1 }
  },
  "preview": "正文抽取不是把 HTML 拍平……",
  "markdown": "（只有 includeMarkdown=true 时才有）",
  "truncated": false
}
```

### `defuddle_save` — 落盘 + 知识库

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `url` | string，必填 | http(s) 链接，或本地 HTML 文件路径 |
| `path` | string | 以 `.md` 结尾当完整文件路径，否则当目录；相对路径按会话工作目录解析 |
| `name` | string | 文件名（不含 `.md`），省略时用网页标题 |
| `overwrite` | boolean | 同名但 URL 不同也覆盖，默认 false（另存 `-2`） |
| `knowledge` | boolean | 是否登记到 dsh-knowledge，默认 true |
| `saveHtml` | boolean | 是否同时保存原始 HTML 并归档进知识库制品库，默认 false（HTML 噪声大） |
| `knowledgeBaseId` | string | 指定知识库 id，省略用 default 或插件配置 |
| `tags` | string[] | frontmatter 标签，最多 20 个 |
| `language` | string | 偏好语言 |
| `contentSelector` | string | 手动指定正文 CSS 选择器 |
| `previewChars` | integer | 回执里的正文预览字符数，默认 600 |

返回里 `file.action` 有三种：`created`、`updated`（同 URL 更新 / 显式路径 / overwrite）、`copied`（不同 URL 同名另存）。`knowledge.status` 有 `linked`、`skipped`、`unavailable`、`unsupported`、`failed`。开启 `saveHtml` 时还会返回 `htmlFile`（原始 HTML 路径、大小）和 `knowledgeHtml`（`archived` / `skipped` / `unavailable` / `failed`）。

命令行式的回执长这样：

```
已保存：documents/web-clips/把网页变成 Markdown 的三种取舍.md（新建，1.6 KB）
《把网页变成 Markdown 的三种取舍》— 示例站点 · 李亚峰 · 265 词 · Markdown 1010 字
知识库：已登记外链文档（entryId 0f3…，知识库 default）
HTML 原文：documents/web-clips/把网页变成 Markdown 的三种取舍.html（4.2 KB，已入库（entryId 8a1…））
```

### HTML 原文入库（默认关闭）

`saveHtml` 默认关闭：原始页面 HTML 带大量导航、脚本和样式噪声，直接存并不好看。需要留存原文时显式传 `saveHtml: true`，抓到的 HTML 会以同名 `.html` 和 `.md` 并排保存，并调用知识库的 `knowledge_artifact_archive` 作为**制品**归档；Markdown 始终是可检索正文。

知识库默认只有一条 Markdown 记录；开启 `saveHtml` 后才追加逐字节的 HTML 原文快照。

## 剪贴板监听（会话内）

插件带一个浏览器半片：**自动检测链接默认关闭**，需要先在 设置 → `网页剪贴板` 打开。打开后，当你处在会话中（输入框可见）且窗口在前台时，每 4 秒检查一次系统剪贴板；发现**新的** `http(s)` 链接会在右下角弹出确认卡片：

- **抓取并添加附件** → 点下后**卡片立即关闭**，抓取在后台跑；完成后把生成的 Markdown 以文件粘贴的方式放进输入框，并弹一条“抓取完成，已添加为附件”的提示（可点“查看”）；
- **查看** → 完成提示上的“查看”按钮，或直接点击输入框里的附件卡片，会弹出 Markdown 预览；
- **忽略** → 关闭卡片，不重复提示同一个链接。

实现细节：

- 剪贴板由 Host 端 `Get-Clipboard` 读取（Web 端 `navigator.clipboard` 需要用户手势/权限，不可靠），浏览器只轮询本机接口；
- 只在窗口聚焦、且页面上存在可见的 `contenteditable` 输入框时检测；
- 同一链接只提示一次；卡片可关闭，不阻塞对话；
- 点“忽略”后，该 URL 记入 `localStorage`（`defuddle:dismissedUrls`），**刷新页面或再次复制同一链接都不会再弹**；
- **开关**：设置 → `网页剪贴板` → “剪贴板链接检测”，**默认关闭**，打开后即时生效（无需刷新/重启）；状态存于 `~/.dsh/defuddle/settings.json`。

> 附件依赖输入框对文件粘贴的处理；如果某个版本不接受程序化粘贴，文件仍会保存到 `网页抓取/`，卡片会显示已保存状态。

## 直接保存接口（不经 Agent）

插件在本机 DSH 端口上注册了一个 HTTP 接口，抓取、落盘、写入知识库一条龙，不经过模型：

```powershell
curl.exe -X POST http://127.0.0.1:3080/defuddle-api/save `
  -H "content-type: application/json" `
  -d '{"url":"https://example.com/article","knowledgeBaseName":"网页抓取"}'
```

参数：

| 字段 | 说明 |
| --- | --- |
| `url` | 必填，http(s) 链接或本地 HTML 路径 |
| `path` / `name` | 可选，保存目录 / 文件名 |
| `knowledge` | 默认 true；false 只存文件 |
| `knowledgeBaseName` | 目标知识库名，缺省用插件配置 |
| `saveHtml` | 默认 false；true 时额外保存 HTML |
| `tags` | frontmatter 标签数组 |

返回 `{ ok, file, page, knowledge, ... }`，其中 `knowledge.entryId` 是知识库条目 id。健康检查：

```powershell
curl.exe http://127.0.0.1:3080/defuddle-api/health
```

接口只接受本机回环请求（`127.0.0.1`/`::1`），不会暴露到局域网。

## 与 dsh-knowledge 的联动

不是复制数据库、也不 import 知识库内部模块，而是走宿主公共的 `tools` 服务调用知识库操作：

```
defuddle_save
  → 写 md 文件
  → tools.execute('knowledge', { action: 'call', tool: 'knowledge_doc_link', arguments: { path, title } })
  → 知识库条目
  → 写 html 文件
  → tools.execute('knowledge', { action: 'call', tool: 'knowledge_artifact_archive', arguments: { path: htmlPath } })
  → 知识库制品
```

新版 dsh-knowledge 只暴露一个 `knowledge` 组合工具（操作用 `action/tool/arguments` 派发）；旧版把 `knowledge_doc_link` 作为独立工具。插件两种都支持，按可见性自动选择。

这样知识库换本地/远程实现、换版本都不影响插件；没装知识库时文件照常保存，只是回执里说明未登记。

几点行为：

- **外链不复制**：知识库只存源文件绝对路径、sha256、mtime 和解析后的 Markdown；文件更新后重新保存即刷新同一文档。
- **同一路径复用**：同一 URL 落到同一文件，知识库条目也跟着更新，不会重复。
- **显式指定知识库**：`knowledgeBaseId` 参数或插件配置 `knowledgeBaseId`。
- **远程知识库**：`knowledge_doc_link` 依赖本地 linked source 能力；远程后端会返回 `unsupported`，回执里写清楚。

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: defuddle
  config:
    outputDir: documents/web-clips
    knowledgeLink: true
    knowledgeBaseName: ''
    saveHtml: false
    maxHtmlBytes: 20000000
    allowPrivateHosts: false
```

插件自带的 `cordis.patch.yml` 也写入了同一组默认值，可用 `--dump-config` 核对最终合并结果。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `outputDir` | `documents/web-clips` | 默认输出目录，相对路径按工作目录解析 |
| `requestTimeoutMs` | `20000` | 单页抓取超时 |
| `maxHtmlBytes` | `20000000` | 响应体上限（字节），默认 20 MB，可调至 40000000 |
| `userAgent` | 内置 Chrome UA | 覆盖抓取 UA |
| `acceptLanguage` | `zh-CN,zh;q=0.9,en;q=0.8` | Accept-Language |
| `allowPrivateHosts` | `false` | 允许抓 localhost / 内网地址（测试用，默认拒绝） |
| `allowLocalFiles` | `true` | 允许把本地 HTML 文件当输入 |
| `useAsyncExtractors` | `false` | 允许 defuddle 站点评分器再请求第三方 API |
| `saveHtml` | `false` | 保存原始 HTML 并归档进知识库制品库（默认关闭） |
| `knowledgeLink` | `true` | 保存时是否自动登记知识库 |
| `knowledgeBaseId` | `""` | 默认知识库 id，空表示 default |
| `knowledgeTimeoutMs` | `20000` | 知识库登记超时 |
| `filenameMaxLength` | `80` | 文件名主干最大长度 |

## 主控（dsh-orchestrator）能力模块

包内含 `orchestrator.module.yml`，并在 `package.json` 声明：

```json
"dsh": { "orchestrator": { "module": "./orchestrator.module.yml" } }
```

启用了本插件的 profile 中，主控设置会自动列出模块 `@cmjt/dsh-defuddle`，默认给 Lead 和通用执行都配上 `defuddle_extract`、`defuddle_save` 及使用说明（可在设置里改）。工具名按精确注册名匹配；模块名必须等于包名。

## 安全边界

- 默认拒绝内网/本机地址，防止 `302 → 127.0.0.1` 这类 SSRF；跳转后的地址会再检查一次。
- 限制响应体大小、抓取超时，并在读取过程中超限即取消。
- 只接受 `text/html` / `application/xhtml+xml`；PDF、图片等直接拒绝并说明原因。
- 拒绝 URL 中带账号密码；写入文件时只生成 `.md`。
- 本地文件读取可用 `allowLocalFiles: false` 关掉。

## 安装后的使用示例

对 Agent 说：

- “读取 https://stephango.com/saw，告诉我作者和核心观点。”（走 `defuddle_extract`）
- “把这篇存成 Markdown，放 `notes/web/`。”（走 `defuddle_save`，`path=notes/web`）
- “抓下来整理进知识库，标签加 web、tooling。”（走 `defuddle_save`，自动 `knowledge_doc_link`）
- “这个链接再存一次，更新之前那篇。”（同一 URL 命中原文件 + 同一知识库文档）

## 开发

```powershell
npm install
npm run build            # src → dist/host.js + client/client.js（均已提交，改源码后必须重新构建）
npm test                 # 58 个用例：抽取、编码、命名、落盘、知识库桥接、工具注册

# 每次改完版本，发布到团队 registry（moma）并核对 latest
npm run release
```

`release` 会依次执行 `build → test → npm publish --registry http://36.138.53.195:4873/ → 回读版本`，失败会停在对应步骤。**版本号更新后必须跑一次，确认 dist-tags.latest 指向新版本。**

目录：

```
src/
  host.js      插件入口（name / inject / apply）
  runtime.js   配置归一化、抓取→抽取→保存主流程
  tools.js     defuddle_extract / defuddle_save
  net.js       HTTP 抓取、编码、大小/超时/内网限制
  extract.js   defuddle 封装、元数据兜底、JSON-LD 精简
  markdown.js  frontmatter 与 Markdown 渲染
  store.js     保存路径、同名去重、同 URL 更新
  knowledge.js knowledge_doc_link 桥接
  json.js      工具输出的无损 JSON 清洗
dist/host.js   构建产物，DSH 实际加载的入口
test/          节点原生测试 + HTML fixture
```

> 为什么有 `dist/`：DSH 的 ESM 模块缓存按文件 URL 生效，改源码后热重载仍可能拿到旧模块。把 host 端打成单文件后，重新构建就是一个新的模块图，重启或热重载都能拿到新代码。`npm run build` 用 esbuild，依赖保持 external。
>
> 开发提示：DSH 会热重载 profile 的 `cordis.patch.yml`，但不会让已加载的 ESM 模块失效；改完插件源码并 `npm run build` 后，需要重启 DSH 才会加载新代码。

设计取舍见 [docs/设计说明.md](docs/设计说明.md)。

## 已知限制

- 需要登录、纯前端渲染（SPA）或强反爬的页面可能抽不到正文，会明确报“没有抽到正文”，不会保存空文件。
- 域名不做 DNS 解析级的 SSRF 检查（避免代理环境误判），只做字面地址判断；需要更严格时可在网关层再加。
- 知识库联动依赖 `knowledge_doc_link`（本地知识库的 linked source 能力）；远程知识库不支持时回执会标 `unsupported`。
- 正文里的相对链接由 defuddle 按页面 URL 解析；本地 HTML 文件没有真实 URL 时，相对资源会解析成 `file://`。

## 许可证

MIT。正文抽取引擎来自 [defuddle](https://github.com/kepano/defuddle)，Copyright (c) 2025 Steph Ango (@kepano)，MIT License；详见 [LICENSE](LICENSE)。
