# Kindle ChatGPT Bridge

把 Mac Chrome 中真实运行的 ChatGPT 网页，通过局域网实时桥接成适合 Kindle 浏览器阅读的轻量页面。

它读取 Chrome 已经渲染的 DOM，不调用 ChatGPT 未公开 API，不导出 Cookie，也不截图。服务端只在内存中保存传输所需的最新快照，停止后不会留下聊天正文。

> 非官方项目，与 OpenAI 或 Amazon 无隶属或合作关系。

## 当前实现

- 当前 ChatGPT 标签页的用户消息和回答实时同步
- 用户消息右缩进灰底，ChatGPT 回答使用粗黑左边框和反白标签
- 回答生成、收尾和完成状态
- 段落、标题、列表、引用、代码、简单表格、链接和真实图片
- Current 与专用 Bridge 两套独立状态
- ChatGPT 侧栏中已渲染的 Recents
- Kindle 点击 Recents 后，由固定的 Bridge 标签页打开历史对话
- Follow latest、New content、Top、Latest 和手动刷新
- 顶栏大号 `↑ 上页` / `↓ 下页` 按实际可读高度翻页，并保留约两行重叠
- Kindle 唤醒、重新聚焦和恢复联网后立即同步
- 侧边栏“强制同步”可重新加载对应的 Chrome ChatGPT 页面，再把云端最新内容同步到 Kindle
- 自动避让被占用端口
- macOS LaunchAgent 安装与卸载脚本
- 日志不记录问题和回答正文
- 卡片式 Kindle 界面、侧边菜单、底部导航和本机设置页
- 引用来源以紧凑可点击标签显示，小型 favicon 不会被误放大成正文图片
- ChatGPT 侧栏中的 Pinned 对话优先显示并标记为 `◆ 置顶`

## 要求

- macOS
- Chrome 116 或更新版本
- Python 3.8 或更新版本
- Mac 和 Kindle 位于同一局域网
- Kindle 可访问 Mac 的局域网 HTTP 服务

不需要安装 Python 包或 Node.js。

## 快速开始

### 1. 获取并启动 Mac 服务

在终端克隆并进入项目目录：

```sh
git clone https://github.com/xingdawang/kindle-chatgpt-bridge.git
cd kindle-chatgpt-bridge
./start.sh
```

输出类似：

```text
Started (PID 12345)
Mac:    http://127.0.0.1:8766
Kindle: http://<Mac局域网IP>:8766
```

如果 8766 已占用，服务会自动尝试 8767、8768，依此类推。请以脚本实际输出的 Kindle 地址为准。

如果 macOS 询问是否允许 Python 接受传入连接，请选择允许家庭或私人网络访问。不要在路由器上配置端口转发。

### 2. 加载 Chrome 扩展

1. Chrome 打开 `chrome://extensions`。
2. 开启右上角 **Developer mode**。
3. 点击 **Load unpacked**。
4. 选择：

   ```text
   <项目目录>/chrome-extension
   ```

5. 打开或重新加载 `https://chatgpt.com/`。
6. 点击扩展图标，确认显示 **Connected**。
7. 在准备镜像的 ChatGPT 标签页点击 **Use this tab as Current**。

切换到其他普通 ChatGPT 标签页时，扩展会自动把最近激活的 ChatGPT 页设为 Current。专用 Bridge 页不会成为 Current。

Kindle 菜单中的三项对话入口：

- **当前对话（Mac）**：跟随 Mac 正在使用的 ChatGPT 标签页。
- **继续阅读历史对话**：返回 Kindle 上一次选择、并在专用 Bridge 标签页中保留的历史对话；尚未选择时不可点击。
- **选择其他历史对话**：进入历史列表选择另一篇；不会替换 Mac 当前正在使用的页面。

更新项目中的扩展文件后，需要在 `chrome://extensions` 中点击该扩展的重新加载按钮，然后重新加载 ChatGPT 标签页。

### 3. Kindle 访问

在 Kindle 浏览器打开 `./start.sh` 输出的完整地址，例如：

```text
http://<Mac局域网IP>:8766
```

请为这个页面建立书签。端口只会在服务重启且原端口被占用时改变。

## 日常命令

```sh
./start.sh
./status.sh
./stop.sh
```

查看只包含请求路径、不包含聊天正文的日志：

```sh
tail -f logs/server.log
```

## 开机自动启动

安装当前用户的 LaunchAgent：

```sh
./install.sh
```

卸载：

```sh
./uninstall.sh
```

安装脚本会在 `~/Library/LaunchAgents` 写入
`com.local.kindle-chatgpt-bridge.plist`，并引用当前项目的绝对路径。移动项目目录后需要重新运行安装脚本。升级自旧名称时，安装脚本会移除原来的 `com.local.chatgpt-kindle-translator.plist`。

## 数据流

### Current 实时同步

```text
ChatGPT 当前标签页
  → content script 监听 DOM
  → 扩展后台转发结构化 JSON
  → Python 服务的 current_view
  → Kindle 按版本轮询并局部更新消息
```

生成时 Kindle 默认每秒检查；完成后降到约七秒。扩展对 DOM 变化做防抖和内容指纹去重。

### Recents 和 Bridge

```text
ChatGPT 已渲染的侧栏链接
  → 扩展上传 recent_id 映射
  → Kindle 只提交 recent_id
  → 带状态的命令队列
  → 扩展复用或创建固定 Bridge 标签页
  → Bridge DOM 上传到 bridge_view
  → Kindle 显示历史对话
```

`current_view` 和 `bridge_view` 永不互相覆盖。连续点击多个历史对话时，较新的请求会使旧请求失效。

### 强制同步

对话底部的 **刷新** 仍然只重新提取 Chrome 当前已经显示的内容，速度快，也不会重新加载网页。

侧边栏底部的 **强制同步** 会执行完整流程：

```text
Kindle 发出强制同步命令
  → 扩展检查是否正在生成回答或存在未发送草稿
  → 安全时重新加载对应的 ChatGPT 标签页
  → 等待新页面完成首次 DOM 提取
  → 上传最新对话或历史列表
  → Kindle 显示“强制同步完成”
```

在 Mac 当前对话页中，它重新加载 Current 标签页；在历史阅读页中，它重新加载 Bridge 标签页；在选择历史页中，它重新加载可用的 ChatGPT 标签页并重新提取侧栏列表。

为避免数据丢失，ChatGPT 正在生成回答或输入框中有尚未发送的文字时，强制同步会被拒绝并在 Kindle 上说明原因。该功能不调用 ChatGPT 内部接口，也不读取或传输 Cookie。

### 图片同步

```text
ChatGPT 已渲染的图片
  → 扩展读取 img 地址
  → 文字和图片占位先同步
  → 扩展使用当前 Chrome 会话下载可信 OpenAI 图片
  → 二进制上传到 Mac 内存缓存
  → Kindle 从 /api/images/... 读取
```

普通 HTTPS 图片可以先尝试直接显示；`chatgpt.com`、`openai.com`、`oaiusercontent.com` 和 `oaistatic.com` 图片会优先转存到局域网服务。扩展不会导出 Cookie，Python 服务也不会获得 Chrome Cookie。

支持 PNG、JPEG、GIF、WebP 和 BMP。默认单张图片上限 12MB，总内存缓存 64MB：

```json
{
  "images": {
    "max_single_image_mb": 12,
    "memory_cache_mb": 64
  }
}
```

缓存只存在于 Python 进程内存中。停止或重启服务后会自动清空。

## Kindle 界面设置

底部导航进入 **设置**，可以修改：

- 字体大小
- 行距
- 默认是否跟随最新回答
- 生成时和空闲时的检查频率

所有设置均使用普通按钮组，不依赖 Silk 的原生下拉菜单；点击后立即保存。设置保存在 Kindle 浏览器的 `localStorage` 中，不会发送到 ChatGPT。

顶栏的 `↑ 上页` 和 `↓ 下页` 是 46px 高的大按钮，两个按钮之间额外留有触控间距，并按照当前窗口高度、固定顶栏、底部导航和约两行重叠空间计算翻页距离。浏览器地址栏改变可视区域后，下一次翻页会自动重新计算。

## 第一阶段加载优化

- 带版本号的 CSS 和 JavaScript 在 Kindle 端缓存一周；版本变化时会自动更新。
- HTML、CSS、JavaScript 和较大的 JSON 响应支持 gzip 压缩。
- 服务使用 HTTP/1.1 复用连接，减少局域网往返和重复握手。
- 页面会合并首次执行、`pageshow`、重新聚焦等短时间内重复的数据请求。
- 扩展会缓存已确认的服务端口，正常轮询不再每秒额外请求一次 `/api/health`；连接失败或手动重新发现时才重新扫描。
- 对话正文先显示，图片继续使用懒加载和后台转存，不阻塞文字阅读。

## 端口配置

服务端配置位于 [config.json](./config.json)：

```json
{
  "server": {
    "preferred_port": 8766,
    "port_search_span": 50
  }
}
```

扩展默认扫描同样的范围。如果修改这两个值，也要在扩展的 **Settings** 中修改 Preferred port 和扫描数量。

运行时实际端口保存在 `.runtime/server.json`，该文件不会提交到 Git。

## Chrome DOM 提取策略

提取器位于：

- `chrome-extension/extractor.js`
- `chrome-extension/normalizer.js`

当前选择顺序：

1. `data-message-author-role`
2. `data-testid^="conversation-turn-"`
3. `main article`

回答生成状态优先检测 Stop 按钮；Stop 消失后等待内容稳定约 1.8 秒，再标记为 Complete。由于 ChatGPT 没有为扩展提供稳定 DOM 合约，这些选择器将来可能需要调整。

Recents 仅来自当前侧栏中已经渲染的 `/c/...` 链接。侧栏折叠、懒加载或虚拟列表可能导致实际数量少于配置上限；打开侧栏后按 Kindle 上的 Refresh 通常可以更新。

## Silk 80 兼容处理

- 纯 HTTP、普通 `fetch` 轮询
- 单栏布局，以约 465 CSS 像素宽度设计
- 不使用动画、阴影、渐变、hover、拖拽或 Clipboard
- 不使用 Wake Lock、Fullscreen 或 WebSocket 作为 Kindle 通道
- 不使用平滑滚动
- 代码使用 `pre-wrap`、`word-break` 和 `overflow-wrap` 降级
- 页面只替换发生变化的消息节点
- 图片限制在消息卡片宽度内并保持原始比例
- `pageshow`、`visibilitychange`、`focus` 和 `online` 时立即恢复
- 所有 ChatGPT 内容均通过 `textContent` 创建，绝不执行返回的 HTML

## 故障排查

### 扩展显示 Local service not found

1. 运行 `./status.sh`。
2. 点击扩展中的 **Rediscover local service**。
3. 检查扩展 Settings 的端口范围是否和 `config.json` 一致。

### Kindle 无法打开地址

1. 确认 Mac 和 Kindle 在同一 Wi-Fi。
2. 用 Mac 打开 `./status.sh` 输出的局域网地址。
3. 检查 macOS 防火墙是否允许 Python 接受传入连接。
4. 某些启用了客户端隔离的访客 Wi-Fi 不允许设备互访。

### 页面显示“等待 ChatGPT”

1. 重新加载 ChatGPT 标签页，让 content script 注入。
2. 点击扩展图标。
3. 点击 **Use this tab as Current**。
4. 确认 ChatGPT 对话已在页面中正常显示。

### Recents 为空

在 Chrome 展开 ChatGPT 左侧栏，等待列表出现，再在 Kindle 的 Recents 页面点击 Refresh。

## 测试

运行：

```sh
PYTHONPYCACHEPREFIX="$PWD/.runtime/pycache" python3 -m unittest discover -v
```

JavaScript 不需要构建。开发时可以用 Node 的 `--check` 做语法检查。

## 已知限制

- ChatGPT DOM 变化后可能需要更新选择器。
- 非常长的对话如果 ChatGPT 没有把旧消息保留在 DOM 中，扩展无法提取未渲染部分。
- Recents 只能看到侧栏当前已经加载的记录。
- “Complete”是基于 DOM 稳定和 Stop 按钮的启发式判断。
- SVG 和超过配置大小的图片会显示为占位提示。
- 部分第三方、防盗链或已过期的临时图片地址仍可能无法加载。
- 第一版不支持 Kindle 输入新问题、语音、Canvas、复杂引用卡片或完整宽表格重排。
- 本工具面向可信家庭局域网。它不应暴露到公网。
