package com.example.laoshijizhang;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 通知内容先排进 SharedPreferences，等 Web 层来取。
 *
 * 两个上限一起降，因为这里是明文字段、而且是「等待消费」的临时区：
 *   · 条数：200 → 20。一天十来笔，20 条够覆盖几小时的离线时间。
 *   · 寿命：30 分钟。过期的取的时候直接丢。
 *
 * 为什么是 30 分钟而不是更短：通知没有二次来源。
 * 短信丢了还能从短信库重扫（scanInbox），通知过了就没了。
 * 设太短的话，「中午没开 App，晚上开了」那一批账就补不回来。
 * 想更严改这一个常量即可。
 */
final class NotifyQueue {
    private static final String PREF = "ledger_notify";
    private static final String KEY = "queue";
    private static final int CAP = 20;
    private static final long TTL_MS = 30 * 60 * 1000L;

    private NotifyQueue() {}

    static void push(Context c, String pkg, String title, String text, long t) {
        try {
            SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
            JSONArray arr = fresh(new JSONArray(p.getString(KEY, "[]")));

            JSONObject o = new JSONObject();
            o.put("pkg", pkg == null ? "" : pkg);
            o.put("title", title == null ? "" : title);
            o.put("text", text == null ? "" : text);
            o.put("time", t);
            arr.put(o);

            p.edit().putString(KEY, tail(arr, CAP).toString()).apply();
        } catch (Exception ignored) { }
    }

    /** 取走并清空。取的时候再按寿命过一遍 —— push 之后可能又过了很久 */
    static String drain(Context c) {
        SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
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
