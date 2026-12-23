#!/bin/sh
# 一键构建网页版：先在 app/dist 生成目录版，再打成单文件
set -e
cd "$(dirname "$0")/.."
python3 app/build_web.py
python3 app/build_single.py
echo "单文件已生成：记账-单文件版.html"
