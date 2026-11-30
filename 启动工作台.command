#!/bin/bash
# 双击这个文件启动学习工作台
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "没有找到 Node.js，请先安装 Node.js 18 或更高版本。"
  read -r -p "按回车退出..."
  exit 1
fi

AUTO_OPEN=1 exec node server.js
