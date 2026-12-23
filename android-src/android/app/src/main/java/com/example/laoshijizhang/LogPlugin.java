package com.example.laoshijizhang;

import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileWriter;
import java.io.BufferedReader;
import java.io.FileReader;

@CapacitorPlugin(name = "AppLog")
public class LogPlugin extends Plugin {

    @PluginMethod
    public void read(PluginCall call) {
        JSObject r = new JSObject();
        r.put("text", CrashLogger.read(getContext()));
        call.resolve(r);
    }

    /** Web 层的错误也写进同一个文件，导的时候一起带走 */
    @PluginMethod
    public void write(PluginCall call) {
        String tag = call.getString("tag", "网页");
        String msg = call.getString("msg", "");
        CrashLogger.append(getContext(), tag, msg);
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        CrashLogger.clear(getContext());
        call.resolve();
    }

    /** 供分享用：把日志拷一份到 cache，返回路径 */
    @PluginMethod
    public void exportFile(PluginCall call) {
        try {
            Context c = getContext();
            String text = CrashLogger.read(c);
            if (text == null || text.isEmpty()) text = "（还没有记录）\n";
            File dir = new File(c.getCacheDir(), "share");
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, "记账日志.txt");
            FileWriter w = new FileWriter(f, false);
            w.write(text);
            w.close();
            JSObject r = new JSObject();
            r.put("path", f.getAbsolutePath());
            call.resolve(r);
        } catch (Exception e) {
            call.reject("导出失败：" + e.getMessage());
        }
    }
}
