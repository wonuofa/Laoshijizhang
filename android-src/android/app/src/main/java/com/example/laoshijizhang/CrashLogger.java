package com.example.laoshijizhang;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 崩溃日志。
 *
 * 为什么必须放原生：JS 崩了就跑不起来，抓不到自己的崩溃。
 * 只有 Java 层的 Thread.setDefaultUncaughtExceptionHandler 能记录到闪退。
 *
 * 写在哪里：getExternalFilesDir("logs")/app.log，滚动保留最近 300 行。
 * 这个目录不需要任何权限，也随 App 卸载一起删。
 */
final class CrashLogger {

    private static final String DIR = "logs";
    private static final String FILE = "app.log";
    private static final int MAX_LINES = 300;

    private CrashLogger() {}

    private static File logFile(Context c) {
        File dir = new File(c.getExternalFilesDir(null), DIR);
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, FILE);
    }

    private static String ts() {
        return new SimpleDateFormat("MM-dd HH:mm:ss", Locale.CHINA).format(new Date());
    }

    static synchronized void append(Context c, String tag, String msg) {
        try {
            File f = logFile(c);
            StringBuilder sb = new StringBuilder();
            // 读旧的，裁到上限
            if (f.exists()) {
                StringBuilder old = new StringBuilder();
                BufferedReader r2 = new BufferedReader(new FileReader(f));
                String line;
                int n = 0;
                while ((line = r2.readLine()) != null) { old.append(line).append('\n'); n++; }
                r2.close();
                if (n > MAX_LINES) {
                    String[] arr = old.toString().split("\n");
                    StringBuilder cut = new StringBuilder();
                    for (int i = Math.max(0, arr.length - MAX_LINES); i < arr.length; i++) {
                        cut.append(arr[i]).append('\n');
                    }
                    old = cut;
                }
                sb = old;
            }
            FileWriter w = new FileWriter(f, false);
            w.write(sb.toString());
            w.write(ts() + " [" + tag + "] " + msg + "\n");
            w.close();
        } catch (Exception ignored) { }
    }

    static void logStart(Context c) {
        String ver = "?";
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            ver = pi.versionName + "(" + pi.getLongVersionCode() + ")";
        } catch (Exception ignored) { }
        append(c, "启动", "v" + ver + " · Android " + Build.VERSION.RELEASE
                + " · " + Build.MANUFACTURER + " " + Build.MODEL);
    }

    static void logCrash(Context c, Throwable t) {
        StringWriter sw = new StringWriter();
        t.printStackTrace(new PrintWriter(sw));
        String[] lines = sw.toString().split("\n");
        StringBuilder sb = new StringBuilder("崩溃：");
        // 只留前 25 行，太长的堆栈没用
        for (int i = 0; i < Math.min(lines.length, 25); i++) {
            if (i > 0) sb.append("\n        ");
            sb.append(lines[i].trim());
        }
        append(c, "崩溃", sb.toString());
    }

    static String read(Context c) {
        try {
            File f = logFile(c);
            if (!f.exists()) return "";
            StringBuilder sb = new StringBuilder();
            BufferedReader r = new BufferedReader(new FileReader(f));
            String line;
            while ((line = r.readLine()) != null) sb.append(line).append('\n');
            r.close();
            return sb.toString();
        } catch (Exception e) {
            return "读取日志失败：" + e.getMessage();
        }
    }

    static void clear(Context c) {
        try {
            File f = logFile(c);
            if (f.exists()) f.delete();
        } catch (Exception ignored) { }
    }
}
