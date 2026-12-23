# 更新服务器

给 App 提供版本清单、安装包、热更包。整套就一个目录，Win / Mac 都能跑。

## 起服务

```bash
python server/start.py
```

会打印一个 `https://xxx.serveousercontent.com` 地址。手机能直接访问。

## 目录

```
server/
├── start.py          # 一键启动（本地服务 + 公网隧道）
├── serve.py          # 静态服务，带 CORS
└── data/             # ← 所有对外内容放这里
    ├── release.json  # 版本清单 + 更新公告
    ├── app-latest.apk
    └── updates/      # 热更包（以后用）
```

## 为什么不用 Cloudflare Tunnel

校园网把 Cloudflare 整个 IP 段挡了（DNS 能解析，TCP 连不上）。
serveo 走 SSH，能通。

## 换设备

把整个 `server/` 目录拷过去，装好 Python 和 OpenSSH，跑 `start.py` 就行。

## 已知限制

- **地址每次重启都会变**（免费版）。要固定地址得付钱或用自定义域名。
- **延迟偏高**（实测 3–5 秒），商用不行，个人用够。
- **电脑休眠就断**。要长期跑，关掉睡眠。
