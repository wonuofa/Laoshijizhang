package com.example.laoshijizhang;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 装上崩溃兜底：任何未捕获异常都会先写进日志，再交回系统去崩
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread t, Throwable e) {
                try { CrashLogger.logCrash(getApplicationContext(), e); } catch (Exception ignored) { }
                if (prev != null) prev.uncaughtException(t, e);
            }
        });
        try { CrashLogger.logStart(getApplicationContext()); } catch (Exception ignored) { }

        // 自定义插件必须在 super.onCreate 之前注册，否则 Web 层调不到
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(SmsPlugin.class);
        registerPlugin(NotifyPlugin.class);
        registerPlugin(LogPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
