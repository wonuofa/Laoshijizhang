package com.example.laoshijizhang;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 短信进来时 App 可能没在前台（甚至没启动），没法直接推给 WebView。
 * 所以先落到 SharedPreferences 里排成一个队列，等 Web 层来取（drain）。
 *
 * 三道收紧：
 *   ① 验证码类短信**根本不入队** —— 它不是账，留着只有风险
 *   ② 条数 200 → 20
 *   ③ 寿命 10 分钟（比通知短，因为短信丢了还能从短信库重扫，通知丢了就没了）
 *
 * 这里是明文，改不了「存在磁盘上」这个事实，只能让它待得更短、装得更少、
 * 而且不带一次性凭证。
 */
final class SmsQueue {
    private static final String PREF = "ledger_sms";
    private static final String KEY = "queue";
    private static final int CAP = 20;
    private static final long TTL_MS = 10 * 60 * 1000L;

    /** 一次性凭证类关键词，和通知那头保持一致 */
    private static final String[] SECRET = {
        "验证码", "校验码", "动态码", "动态密码", "短信密码", "登录码",
        "取货码", "提货码", "激活码", "口令", "一次性密码", "OTP", "安全码"
    };

    private SmsQueue() {}

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    static void push(Context c, String sender, String body, long timeMs) {
        try {
            String b = body == null ? "" : body;

            // ① 验证码短信不入队。这类短信可能带「支付」「元」这些字，
            //    光靠后面的解析挡不住，所以在入口就掐掉。
            for (String w : SECRET) {
                if (b.contains(w)) return;
            }

            SharedPreferences p = prefs(c);
            JSONArray arr = fresh(new JSONArray(p.getString(KEY, "[]")));

            JSONObject o = new JSONObject();
            o.put("sender", sender == null ? "" : sender);
            o.put("body", b);
            o.put("time", timeMs);
            arr.put(o);

            p.edit().putString(KEY, tail(arr, CAP).toString()).apply();
        } catch (Exception ignored) { }
    }

    /** 取走并清空 */
    static String drain(Context c) {
        SharedPreferences p = prefs(c);
        String s = p.getString(KEY, "[]");
        p.edit().putString(KEY, "[]").apply();
        try {
            return tail(fresh(new JSONArray(s)), CAP).toString();
        } catch (Exception e) {
            return "[]";
        }
    }

    /** 只留没过期的 */
    private static JSONArray fresh(JSONArray arr) {
        long edge = System.currentTimeMillis() - TTL_MS;
        JSONArray out = new JSONArray();
        try {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                if (o.optLong("time", 0L) >= edge) out.put(o);
            }
        } catch (Exception ignored) { }
        return out;
    }

    /** 只留最后 n 条 */
    private static JSONArray tail(JSONArray arr, int n) {
        if (arr.length() <= n) return arr;
        JSONArray cut = new JSONArray();
        for (int i = arr.length() - n; i < arr.length(); i++) cut.put(arr.opt(i));
        return cut;
    }
}
