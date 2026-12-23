package com.example.laoshijizhang;

import android.Manifest;
import android.database.Cursor;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "Sms",
    permissions = {
        @Permission(alias = "sms", strings = {
            Manifest.permission.READ_SMS,
            Manifest.permission.RECEIVE_SMS
        })
    }
)
public class SmsPlugin extends Plugin {

    @PluginMethod
    public void checkAccess(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", getPermissionState("sms") == PermissionState.GRANTED);
        call.resolve(r);
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            JSObject r = new JSObject();
            r.put("granted", true);
            call.resolve(r);
            return;
        }
        requestPermissionForAlias("sms", call, "onPermResult");
    }

    @PermissionCallback
    public void onPermResult(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", getPermissionState("sms") == PermissionState.GRANTED);
        call.resolve(r);
    }

    /** 打开系统里的「应用详情」页，用户从那里能进权限管理 */
    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            i.setData(Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("打不开设置页，请手动到「设置 → 应用设置 → 记账」");
        }
    }

    /** 取走队列里攒的短信（取完即清空） */
    @PluginMethod
    public void drain(PluginCall call) {
        JSObject r = new JSObject();
        try {
            r.put("items", new JSArray(SmsQueue.drain(getContext())));
        } catch (Exception e) {
            r.put("items", new JSArray());
        }
        r.put("granted", getPermissionState("sms") == PermissionState.GRANTED);
        call.resolve(r);
    }

    /**
    /**
     * 兜底扫收件箱。默认扫最近 100 条、不限时间 —— 先确认库里到底有没有，
     * 再谈解析。返回发送方统计，方便判断是哪一环断了。
     */
    @PluginMethod
    public void scanInbox(PluginCall call) {
        JSArray out = new JSArray();
        JSArray senders = new JSArray();
        JSObject r = new JSObject();
        boolean granted = getPermissionState("sms") == PermissionState.GRANTED;
        r.put("granted", granted);
        if (!granted) {
            r.put("items", out); r.put("total", 0); r.put("senders", senders);
            call.resolve(r);
            return;
        }
        Cursor c = null;
        try {
            int limit = call.getInt("limit", 100);
            long since = call.getLong("sinceMs", 0L);
            String addrLike = call.getString("addrLike", null);
            String bodyLike = call.getString("bodyLike", null);

            StringBuilder sb = new StringBuilder();
            java.util.ArrayList<String> args = new java.util.ArrayList<>();
            if (since > 0) { sb.append("date > ?"); args.add(String.valueOf(since)); }
            if (addrLike != null && !addrLike.isEmpty()) {
                if (sb.length() > 0) sb.append(" AND ");
                sb.append("address LIKE ?"); args.add(addrLike);
            }
            if (bodyLike != null && !bodyLike.isEmpty()) {
                if (sb.length() > 0) sb.append(" AND ");
                sb.append("body LIKE ?"); args.add(bodyLike);
            }
            String sel = sb.length() > 0 ? sb.toString() : null;
            String[] selArgs = args.isEmpty() ? null : args.toArray(new String[0]);

            String uriStr = call.getString("uri", "content://sms/inbox");
            c = getContext().getContentResolver().query(
                Uri.parse(uriStr),
                new String[] { "address", "body", "date" },
                sel, selArgs, "date DESC");
            int total = 0;
            java.util.LinkedHashMap<String, Integer> cnt = new java.util.LinkedHashMap<>();
            if (c != null) {
                total = c.getCount();
                int iAddr = c.getColumnIndex("address");
                int iBody = c.getColumnIndex("body");
                int iDate = c.getColumnIndex("date");
                while (c.moveToNext() && out.length() < limit) {
                    String addr = c.getString(iAddr);
                    String body = c.getString(iBody);
                    long t = c.getLong(iDate);
                    String key = addr == null ? "?" : addr;
                    cnt.put(key, (cnt.containsKey(key) ? cnt.get(key) : 0) + 1);
                    org.json.JSONObject o = new org.json.JSONObject();
                    o.put("sender", addr == null ? "" : addr);
                    o.put("body", body == null ? "" : body);
                    o.put("time", t);
                    out.put(o);
                }
            }
            r.put("items", out);
            r.put("total", total);
            for (java.util.Map.Entry<String, Integer> e : cnt.entrySet()) {
                org.json.JSONObject o = new org.json.JSONObject();
                o.put("addr", e.getKey());
                o.put("n", e.getValue());
                senders.put(o);
            }
            r.put("senders", senders);
        } catch (Exception e) {
            r.put("items", out);
            r.put("total", -1);
            r.put("error", String.valueOf(e.getMessage()));
        } finally {
            if (c != null) c.close();
        }
        call.resolve(r);
    }
}
