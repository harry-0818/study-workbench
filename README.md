# 学习工作台（高中九科）

<p align="center">
  <a href="promo/out/study-workbench-promo.mp4"><img src="promo/out/teaser.gif" width="720" alt="学习工作台宣传片"></a>
</p>

一个跑在本机的**高中全科**学习工作台：今日任务、专注计时、打卡、错题本，接入 DeepSeek 的讲题区，手机也能直接拍照上传。数学、物理、化学的公式用 LaTeX 渲染，语文、英语、政史地的文本题同样能讲。数据存在本机 `data/` 目录，电脑和手机同步。

## 启动

双击 `启动工作台.command`，或：

```bash
cd study-workbench
node server.js
```

电脑上打开 http://127.0.0.1:8787。

## 科目

九科全开，每科有独立的对话历史和讲解策略：

**语文 · 数学 · 英语 · 物理 · 化学 · 生物 · 政治 · 历史 · 地理**

- 讲题区顶部切换科目，输入框提示、示例题、老师人设都会跟着换：数学讲推导，语文讲答题模板，物理先做受力分析，政史地先搭框架。
- 科目之间互不干扰，聊天记录各自独立保存。
- 错题本跨科目统一收，每条按科目打标，导出 Markdown 时也带科目。
- 任务可以标任意科目，默认四项分别来自数学、英语、语文、物理，随时可改。

## 手机拍照上传

1. 手机和电脑连**同一个 Wi-Fi**。
2. 电脑上点右上角 **📱**，弹出二维码。
3. 手机相机扫码，直接打开工作台（链接里带着配对令牌，不用输密码）。
4. 手机上点 **📷 拍照 / 上传**，走系统相机界面（iPhone、Android 都一样），拍完自动压缩、上传。

拍完的照片会立刻出现在电脑端的对话里（每 2.5 秒同步一次），错题本也会带上原图。手机上勾任务、打卡，电脑端同样能看到。

局域网访问有三点要注意：

- 只有本机（127.0.0.1）免令牌；其他设备必须用带 `token` 的配对链接，令牌保存在 `data/token`，别把链接发给别人。
- 局域网是 HTTP，同一网络里的人理论上能抓包，建议在自家 Wi-Fi 用。
- 首次启动如果 macOS 弹「是否允许接受传入连接」，选**允许**。

## 配置 DeepSeek

任选一种：

1. **页面右上角 ⚙ → 填 API Key**（推荐）。Key 只存在浏览器里，每次请求经本地服务转发给 `api.deepseek.com`，不写进文件。
2. **环境变量启动**：

```bash
DEEPSEEK_API_KEY=sk-xxxx node server.js
```

可选环境变量：`DEEPSEEK_MODEL`（默认 `deepseek-flash`）、`DEEPSEEK_BASE_URL`、`PORT`、`HOST`（默认 `0.0.0.0`，只想本机用就设 `127.0.0.1`）。

| 模型 | 特点 |
| --- | --- |
| `deepseek-flash`（默认） | 快，**支持看图**，拍照直接讲 |
| `deepseek-v4-pro` | 慢，难题更稳，**不支持看图**，照片先走本机 OCR |

## 每天 18:00 提醒

- 页面开着会弹横幅 + 桌面通知（设置里开启）。
- 页面没开时，对话里的定时任务也会在 18:00 提醒。

## 目录

```
study-workbench/
├── server.js               # 本地服务：静态页 / DeepSeek 转发 / OCR / 同步 / 图片
├── public/
│   ├── index.html
│   ├── app.js              # 任务 / 计时 / 拍照 / 讲题 / 错题本 / 同步
│   └── style.css
├── bin/
│   ├── ocr.swift           # 本机 OCR 源码（Vision 框架）
│   └── ocr                 # 编译好的可执行文件
├── data/                   # 运行时生成：state.json、images/、token
├── 启动工作台.command
└── README.md
```

## 说明

- 公式用 `$...$` / `$$...$$`，页面用 KaTeX 渲染（走 CDN，离线时显示原文）。
- 错题本可导出 Markdown。
- 数据按日期分桶，换一天任务重置为默认四项。
- `bin/ocr` 是 arm64 可执行文件，缺失时启动会自动用 `swiftc` 重新编译（需要 Xcode 命令行工具）。
- 同步是「整份状态 + 版本号」的简单策略，单人在两台设备间用没问题；同时改同一条内容时以最后写入的为准。

## License

[MIT](LICENSE) © 2026 harry-0818

## 宣传片

25 秒的成片在 [promo/out/study-workbench-promo.mp4](promo/out/study-workbench-promo.mp4)，画面全部由 [promo/render.py](promo/render.py) 代码渲染，可以改文案重新生成。
