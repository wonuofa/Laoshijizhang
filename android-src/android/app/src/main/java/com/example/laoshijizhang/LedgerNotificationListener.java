package com.example.laoshijizhang;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/**
 * 读通知栏。短信 App 收到银行短信、或银行 App 自己推的到账提醒，
 * 都会在这里出现 —— 这是小米上唯一还能拿到交易信息的通路。
 *
 * 三道关，任何一道不过就直接 return，**连队列都不进**：
 *   ① 验证码类：含一次性凭证的通知一律丢弃
 *   ② 来源：只认支付 / 银行 / 短信这几类 App
 *   ③ 内容：得有点「钱味」才留
 *
 * 为什么①排在最先：验证码和记账毫无关系，留在磁盘上没有任何用处，
 * 只有风险。它不该「被存下来再删掉」，而是根本不该被存。
 */
public class LedgerNotificationListener extends NotificationListenerService {

    private static final String[] HINTS = {
        "元", "余额", "账户", "银行", "支付", "消费", "支出", "收入", "转账", "到账", "扣款", "借记"
    };

    /**
     * 一次性凭证类关键词。命中就丢 —— 不入队、不解析、不上报。
     * 覆盖：平台登录码、银行支付验证码、取件码、动态口令。
     */
    private static final String[] SECRET = {
        "验证码", "校验码", "动态码", "动态密码", "短信密码", "登录码",
        "取货码", "提货码", "激活码", "口令", "一次性密码", "OTP", "安全码"
    };

    /** 明确要收的来源 */
    private static final String[] PKG_ALLOW = {
        "com.tencent.mm",                    // 微信
        "com.eg.android.AlipayGphone",       // 支付宝
        "com.unionpay",                      // 云闪付
    };

    /** 银行 / 支付类包名里常见的片段 */
    private static final String[] PKG_HINT = {
        "bank", "icbc", "cmb", "abchina", "boc", "ccb", "bocom", "psbc",
        "ceb", "citic", "spdb", "cmbc", "cib", "pingan", "alipay", "tenpay", "unionpay"
    };

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            if (sbn == null || sbn.getNotification() == null) return;
            Bundle e = sbn.getNotification().extras;
            if (e == null) return;

            String title = str(e.getCharSequence(Notification.EXTRA_TITLE));
            String text = str(e.getCharSequence(Notification.EXTRA_TEXT));
            String big = str(e.getCharSequence(Notification.EXTRA_BIG_TEXT));
            String sub = str(e.getCharSequence(Notification.EXTRA_SUB_TEXT));

            // bigText 通常是完整版，优先用它
            String body = big.length() > text.length() ? big : text;
            if (body.isEmpty()) body = sub;

            String all = title + " " + body;
            String pkg = sbn.getPackageName();

            // ① 验证码类：直接丢，什么都不留
            if (containsAny(all, SECRET)) return;

            // ② 来源不对：别的 App 弹什么进来都不收
            if (!pkgAllowed(pkg, all)) return;

            // ③ 没有「钱味」：微信聊天、群消息全挡在这
            if (!containsAny(all, HINTS)) return;

            NotifyQueue.push(getApplicationContext(), pkg, title, body,
                    sbn.getPostTime() > 0 ? sbn.getPostTime() : System.currentTimeMillis());
        } catch (Exception ignored) { }
    }

    private static boolean containsAny(String s, String[] words) {
        if (s == null || s.isEmpty()) return false;
        for (String w : words) if (s.contains(w)) return true;
        return false;
    }

    /**
     * 这个 App 的通知值不值得看。
     *
     * 短信类应用一定要放行 —— 银行短信是主要来源，各厂商的短信 App
     * 包名又五花八门（com.android.mms / com.miui.smsextra / ...messaging），
     * 穷举不了，只能按特征认；但短信 App 也会弹快递、运营商广告，
     * 所以额外要求内容里出现「银行 / 信用卡 / 借记卡」。
     */
    private static boolean pkgAllowed(String pkg, String all) {
        if (pkg == null || pkg.isEmpty()) return false;
        String low = pkg.toLowerCase();

        for (String p : PKG_ALLOW) {
            if (pkg.equals(p) || pkg.startsWith(p)) return true;
        }
        for (String h : PKG_HINT) {
            if (low.contains(h)) return true;
        }
        if (low.contains("mms") || low.contains("messag") || low.contains("sms")) {
            return all.contains("银行") || all.contains("信用卡") || all.contains("借记卡");
        }
        return false;
    }

    private static String str(CharSequence cs) {
        return cs == null ? "" : cs.toString();
    }
}
