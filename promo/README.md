# 宣传动画

25 秒、1920×1080、30fps 的产品短片，纯代码渲染，没有用任何模板或素材。

- `out/study-workbench-promo.mp4` — 成片（H.264 + AAC 环境音，约 1.8 MB）
- `out/teaser.gif` — 无声循环片段，用于 README
- `out/cover.png` — 封面 / 社交预览图
- `render.py` — 全部画面与声音的生成脚本

## 重新渲染

```bash
pip install pillow numpy imageio-ffmpeg
python3 render.py still 6.4     # 单帧预览
python3 render.py video         # 全片 + 封面 + GIF
```

需要 `ffmpeg`（脚本会优先用 `imageio-ffmpeg` 自带的二进制，找不到再退回系统 `ffmpeg`）。

## 画面结构

| 时间 | 场景 |
| --- | --- |
| 0 – 3s | 片头：logo 与标题 |
| 3 – 9.2s | 今日任务：勾选、进度环、连续打卡 |
| 9.2 – 15.8s | 拍照讲题：快门、照片飞进对话、讲解逐行出现 |
| 15.8 – 20.8s | 错题本 + 手机扫码配对 |
| 20.8 – 26.5s | 结尾：仓库地址与三个标签 |

字体用的是系统自带的 STHeiti / Hiragino / SF Pro / Menlo，声音是用 numpy 合成的低频铺底 + 勾选轻响 + 快门声。
