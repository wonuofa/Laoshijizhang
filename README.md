# 老实记账很枯燥吧

一个只在自己手机里记账的 App。

没有账号，没有云同步，没有广告，没有会员。数据存在手机的 IndexedDB 里，卸载就没了。

> 公开源码里的个人标识换成了占位符：`YOUR_BUCKET`（对象存储桶）、`feedback@example.com`（反馈邮箱）、
> `com.wonuofa.ledger`（Android 包名）。Releases 里的成品用这份脱敏源码打包（不含作者个人邮箱）；
> 其中 APK 已接入作者的更新通道，能直接收到后续更新。自建/自己发版时把占位符换成你自己的即可。

<!-- 截图：把图片放进 docs/ 后取消下面这行注释 -->
<!-- ![界面](docs/preview.png) -->

## 它和别的记账 App 有什么不一样

**一、口径按"钱到底动没动"算**

- 用花呗买 500：**现金不动，欠款 +500**，净资产当场下降
- 退款 5 块：**冲减原来那笔支出**，不算收入
- 为滑雪预留 800：**真的从可用现金里扣掉**，花掉之后只锁剩下那部分
- 净资产 = 总现金 + 基金 − 花呗欠款 − 我欠的 + 别人欠我的

这几条大多数记账 App 不这么做。做错任何一条，整套账就歪了。

**二、把支出拆成四种钱**

```
生存   吃喝交通房租 —— 不花不行
想要   手办演出周边 —— 每月固定额度
锁定   活动钱包里的 —— 已经预留，不能动
欠款   花呗、借出去的 —— 不是你的钱
```

所以它能回答"这个月还能不能买那个 300 块的东西"。

**三、有个"炒股模式"**

把支出曲线画成 K 线，净资产叫"净值"，月度复盘叫"看盘"。

不是装饰。记账最难的是坚持，而"看自己的净值在动"比"填表格"有意思一点。

## 快速开始

### 直接拿来用（不用编译）

去 **[Releases](https://github.com/wonuofa/Laoshijizhang/releases/latest)** 下载：

- **`Laoshijizhang-v1.3.6.apk`** —— 安卓安装包（App 1.3.6，内置内容 1.3.6.15；允许未知来源安装；已接入作者更新通道，可收热更/冷更）
- **`Laoshijizhang-single.html`** —— 单文件网页版（电脑/手机浏览器直接打开，不需要服务器；无自动更新）

### 自己改、自己部署

clone 本仓库（`master`）改源码。**里面把个人标识换成了占位符**：`YOUR_BUCKET`（对象存储桶）、
`feedback@example.com`（反馈邮箱）、`com.wonuofa.ledger`（Android 包名）——部署前替换成你自己的。
网页版说明与构建脚本在 `web` 分支。

本地跑网页版（数据同样只在本机）：

```bash
python app/serve.py 8890
# 打开 http://127.0.0.1:8890
```

## 自动记账

开启后读系统通知栏，识别银行短信、微信支付、支付宝的支付通知，放进待确认。

**记得到的**：微信外部支付、支付宝付款、银行卡消费
**记不到的**：微信转账 / 红包 / 零钱、支付宝余额 / 花呗、现金

原因在微信和支付宝自己不弹系统通知，读不到。

### 它不当间谍

读通知这个权限**实际上是全量的** —— 系统不给你按 App 或按内容筛选的能力，一旦授权，
技术上所有通知都过这个口子。所以只能靠代码自觉，而代码在 `LedgerNotificationListener.java` 里，
可以自己看：

1. **验证码类一律丢弃**。命中「验证码 / 校验码 / 动态码 / 动态密码 / 短信密码 / 登录码 /
   取货码 / 提货码 / 激活码 / 口令 / 一次性密码 / 安全码」就 return，
   **不进队列、不落盘、不解析**。
2. **来源白名单**。只收微信、支付宝、云闪付，以及包名含 bank/icbc/cmb/boc… 的银行 App；
   短信类应用还要求正文里有「银行 / 信用卡 / 借记卡」。
3. **临时队列很小**。通知 20 条 / 30 分钟过期，短信 20 条 / 10 分钟过期，
   过期的在写入和读取两端都会被丢掉。

三条都在原生层，不在网页层 —— 所以即使网页层被换掉（热更新），这三条也不会变。

## 更新机制

App 里有两条通道：

| | 换什么 | 什么时候用 |
|---|---|---|
| 热更新 | 只换网页那一层（JS/CSS/HTML） | 改文字、调样式、修 bug |
| 冷更新 | 换整个 APK | 加权限、换图标、改原生插件 |

清单是一个静态 JSON（源码里是占位地址 `YOUR_BUCKET`，你要换成自己的腾讯云 COS 或域名），App 启动时拉一次。

**如果你自己改了代码重新编译**，记得改 `app/js/update.js` 第一行：

```js
const UPDATE_SRC = 'https://你的域名/release.json';
```

以及 `app/js/app.js` 里的 `STAT_URL`（不想要统计就删掉那次调用）。

Releases 里的公开 APK 已经指向作者的更新通道，所以能直接收到后续更新；自己从源码打的包默认是占位地址，改成自己的并发布新版后，旧版才会跟着热更新。

## 匿名统计

默认开启，一天最多上报一次：**随机生成的 8 位编号 + 版本号 + 机型**。

没有账目、没有位置、没有账号。首次启动会弹窗告知，点「不参与」就完全停止。

设置里能看到自己的编号。

## 目录结构

```
app/                前端（核心）
  js/store.js       数据模型：口径都在这里
  js/chart.js       18 张图，纯 Canvas 手绘，零依赖
  js/anim.js        K 线逐笔播放
  js/sms.js         通知解析与判重
  js/update.js      热更新 / 冷更新
  js/ui.js          渲染
  js/app.js         交互
  js/setup.js       初始化引导
  test_*.py         自动化测试
  serve.py          本地服务
  build_web.py      打包（产出去 app/dist，不含数据）

ledger/             早期版本（Excel 驱动），保留但不再开发
server/             发版脚本：打包、上传、统计

android-src/        安卓工程（完整，可直接编译）
  android/app/src/main/java/com/wonuofa/ledger/
    LedgerNotificationListener.java   读通知：三道关，验证码类直接丢
    NotifyQueue.java / SmsQueue.java  临时队列：20 条，10/30 分钟过期
    SmsPlugin.java                    读短信库
    NotifyPlugin.java                 取队列
    ApkUpdaterPlugin.java             冷更新（下载并安装 APK）
    MainActivity.java / SmsReceiver.java / LogPlugin.java / CrashLogger.java
```

## 构建 APK

完整工程在 `android-src/`，原生源码（读通知、读短信、热更新）都在 `android-src/android/app/src/main/java/com/wonuofa/ledger/`，
可以直接看、可以审。

**需要**：Android SDK（compileSdk 35）+ JDK 17 + Node 18+

```bash
# ① 装依赖（capacitor 插件从 npm 来）
cd android-src
npm install

# ② 生成网页层，放进 www
cd ..
python app/build_web.py
cp -r app/dist/* android-src/www/          # Windows: xcopy /E /Y app\dist\* android-src\www\

# ③ 同步到原生工程，编译
cd android-src
npx cap copy android
cd android
./gradlew assembleDebug        # 或 assembleRelease（需要签名，见下）
```

产物在 `android-src/android/app/build/outputs/apk/`。

**签名**：`android-src/android/keystore.properties.example` 复制成 `keystore.properties`，填自己的证书路径和密码。
没有这个文件也能编，`assembleRelease` 只会产出未签名的包。

⚠️ **同一个包名必须用同一个签名**。换了密钥就只能卸载重装，数据会清零。
如果你只是想自己改着用，把 `applicationId` 改成自己的（比如 `com.yourname.ledger`），别跟官方版撞。

`app/data/ledger.json` 是**作者自己的账目**，只在本机开发时存在，不会也绝不应该跟着分发。

## 网页版

同一份前端代码，也能在浏览器里跑 —— 不需要安卓。

**但网页版没有自动记账。** 浏览器拿不到系统通知和短信，它只能手动记。
这是安卓独有的东西，也是这个项目最核心的部分。

完整说明和可以直接用的成品在 **`web` 分支**：

```bash
git checkout web
```

里面有：

```
web/README.md            两种形态怎么选、能做什么、数据存在哪
web/dist/记账-单文件版.html   一个文件，双击就能用
web/build.bat / build.sh     一键构建
```

master 上也有构建脚本，只是不带成品：

```bash
python app/build_web.py       # 生成网页版目录（app/dist）
python app/build_single.py    # 打成一个 html
```

## 数据备份

设置 →「导出完整备份」。换手机、重装前必须做一次。

数据只在这一台设备上，**没有服务器副本，丢了找不回来**。

## License

个人使用随便改。**禁止商业使用**（包括上架应用商店、收取费用、插入广告）。
详见 [LICENSE](LICENSE)。
