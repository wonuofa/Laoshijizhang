package com.example.laoshijizhang;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 下载更新包并唤起系统安装器。
 *
 * 为什么要原生：Web 层没法把下载的文件交给自己安装 —— 那等于让网页随便装 App。
 * 这个插件只做三件事：下载到 App 私有目录、给文件起正确的 .apk 名字、用 FileProvider
 * 把 Uri 交给系统安装器。真正的安装动作仍然由用户点确认。
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {

    @PluginMethod
    public void downloadAndInstall(final PluginCall call) {
        final String url = call.getString("url");
        final String fileName = call.getString("fileName", "update.apk");
        if (url == null || url.isEmpty()) {
            call.reject("缺少下载地址");
            return;
        }

        // Android 8+ 要求用户显式允许「安装未知来源应用」，没开就把他带到设置页
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                i.setData(Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.reject("请先允许「安装未知应用」，回来再点一次");
            } catch (Exception e) {
                call.reject("打不开权限设置，请手动到系统设置里允许安装未知应用");
            }
            return;
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    File dir = new File(getContext().getExternalFilesDir(null), "updates");
                    if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建下载目录");
                    // 先删旧的，否则装了旧包还以为是新的
                    File out = new File(dir, fileName);
                    if (out.exists() && !out.delete()) throw new Exception("删不掉上一个安装包");

                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setInstanceFollowRedirects(true);
                    conn.connect();

                    int code = conn.getResponseCode();
                    if (code != 200) throw new Exception("服务器返回 HTTP " + code);
                    long total = conn.getContentLengthLong();

                    InputStream in = conn.getInputStream();
                    FileOutputStream fos = new FileOutputStream(out);
                    byte[] buf = new byte[8192];
                    long done = 0;
                    int n;
                    int lastPct = -5;
                    while ((n = in.read(buf)) > 0) {
                        fos.write(buf, 0, n);
                        done += n;
                        if (total > 0) {
                            int pct = (int) (done * 100 / total);
                            if (pct - lastPct >= 5) {
                                lastPct = pct;
                                final int p = pct;
                                getActivity().runOnUiThread(new Runnable() {
                                    public void run() {
                                        JSObject d = new JSObject();
                                        d.put("pct", p);
                                        notifyListeners("progress", d);
                                    }
                                });
                            }
                        }
                    }
                    fos.flush();
                    fos.close();
                    in.close();

                    if (out.length() < 1024) throw new Exception("下载到的文件不完整");

                    final File apk = out;
                    getActivity().runOnUiThread(new Runnable() {
                        public void run() {
                            try {
                                install(apk);
                            } catch (Exception e) {
                                call.reject("装不上：" + e.getMessage());
                                return;
                            }
                            call.resolve();
                        }
                    });
                } catch (final Exception e) {
                    if (conn != null) conn.disconnect();
                    getActivity().runOnUiThread(new Runnable() {
                        public void run() {
                            call.reject(e.getMessage() == null ? "下载失败" : e.getMessage());
                        }
                    });
                }
            }
        }).start();
    }

    private void install(File apk) {
        Uri uri = FileProvider.getUriForFile(getContext(),
                getContext().getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
    }
}
