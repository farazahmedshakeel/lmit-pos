package com.snspos.android;

import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// JavaScript bridge exposed to the WebView as window.snsAndroid.
public class SnsBridge {
    private final MainActivity activity;
    private final PrinterEngine engine;
    private final NativeDb db;
    private final ExecutorService io = Executors.newCachedThreadPool();

    public SnsBridge(MainActivity activity, PrinterEngine engine) {
        this.activity = activity;
        this.engine = engine;
        this.db = new NativeDb(activity);
    }

    public void close() {
        try { io.shutdown(); } catch (Exception ignored) { }
        try { db.close(); } catch (Exception ignored) { }
    }

    // ---------- synchronous storage calls from the local POS worker ----------
    @JavascriptInterface
    public String sqlExec(String sql, String paramsJson) {
        return db.exec(sql, paramsJson);
    }

    @JavascriptInterface
    public String sqlIntegrity() {
        return db.integrityCheck() ? "ok" : "fail";
    }

    @JavascriptInterface
    public String readDataFile(String rel) {
        return db.readDataFile(rel);
    }

    @JavascriptInterface
    public boolean writeDataFile(String rel, String content) {
        return db.writeDataFile(rel, content);
    }

    @JavascriptInterface
    public boolean backupDatabase(String name) {
        return db.backupTo(name);
    }

    @JavascriptInterface
    public String deviceInfo() {
        JSONObject out = new JSONObject();
        try {
            String brand = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
            String model = Build.MODEL == null ? "" : Build.MODEL;
            out.put("ok", true);
            out.put("platform", "android");
            out.put("brand", brand);
            out.put("manufacturer", brand);
            out.put("model", model);
            out.put("name", (brand + " " + model).trim());
            out.put("device", Build.DEVICE == null ? "" : Build.DEVICE);
            out.put("sdk", Build.VERSION.SDK_INT);
            out.put("appVersion", MainActivity.versionName(activity));
        } catch (Exception ignored) { }
        return out.toString();
    }

    // ---------- async native calls (answered through window.__snsNativeDone) ----------
    @JavascriptInterface
    public void httpRequest(final String id, final String payloadJson) {
        io.execute(new Runnable() {
            @Override public void run() {
                activity.nativeDone(id, NativeHttp.request(payloadJson));
            }
        });
    }

    @JavascriptInterface
    public void listPrinters(final String id, final String payloadJson) {
        io.execute(new Runnable() {
            @Override public void run() {
                activity.nativeDone(id, engine.listPrintersJson().toString());
            }
        });
    }

    @JavascriptInterface
    public void pairedBluetooth(final String id, final String payloadJson) {
        io.execute(new Runnable() {
            @Override public void run() {
                activity.nativeDone(id, engine.pairedBluetoothJson().toString());
            }
        });
    }

    @JavascriptInterface
    public void probeTarget(final String id, final String payloadJson) {
        io.execute(new Runnable() {
            @Override public void run() {
                activity.nativeDone(id, engine.probeTarget(payloadJson).toString());
            }
        });
    }

    @JavascriptInterface
    public void printRaw(final String id, final String payloadJson) {
        io.execute(new Runnable() {
            @Override public void run() {
                activity.nativeDone(id, engine.printRaw(activity, payloadJson).toString());
            }
        });
    }

    @JavascriptInterface
    public void printHtml(final String id, final String payloadJson) {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                HtmlPrinter.start(activity, id, payloadJson);
            }
        });
    }

    @JavascriptInterface
    public void ensureBluetoothPermission(final String id, final String payloadJson) {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                activity.requestBluetoothPermission();
                JSONObject o = new JSONObject();
                try { o.put("ok", true); } catch (Exception ignored) { }
                activity.nativeDone(id, o.toString());
            }
        });
    }

    // ---------- saved files (reports, labels, backups) ----------
    @JavascriptInterface
    public void saveBase64File(final String id, final String payloadJson) {
        io.execute(new Runnable() {
            @Override public void run() {
                JSONObject out = new JSONObject();
                try {
                    JSONObject p = new JSONObject(payloadJson == null ? "{}" : payloadJson);
                    String name = safeName(p.optString("name", "file"));
                    String mime = p.optString("mime", "application/octet-stream");
                    String b64 = p.optString("base64", "");
                    byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                    String where;
                    if (Build.VERSION.SDK_INT >= 29) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                        values.put(MediaStore.Downloads.MIME_TYPE, mime);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/SnS PoS");
                        Uri uri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri == null) throw new IllegalStateException("Could not create the file.");
                        OutputStream os = activity.getContentResolver().openOutputStream(uri);
                        if (os == null) throw new IllegalStateException("Could not open the file.");
                        try { os.write(bytes); os.flush(); } finally { os.close(); }
                        where = "Downloads/SnS PoS/" + name;
                    } else {
                        File baseDir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                        if (baseDir == null) baseDir = activity.getFilesDir();
                        File dir = new File(baseDir, "SnS PoS");
                        if (!dir.exists()) dir.mkdirs();
                        File file = new File(dir, name);
                        FileOutputStream os = new FileOutputStream(file);
                        try { os.write(bytes); os.flush(); } finally { os.close(); }
                        where = file.getAbsolutePath();
                    }
                    out.put("ok", true);
                    out.put("path", where);
                    activity.showToast("Saved: " + where);
                } catch (Throwable error) {
                    try {
                        out.put("ok", false);
                        out.put("error", error.getMessage() == null ? "Could not save the file." : error.getMessage());
                    } catch (Exception ignored) { }
                    activity.showToast("Could not save the file.");
                }
                activity.nativeDone(id, out.toString());
            }
        });
    }

    private static String safeName(String name) {
        String clean = String.valueOf(name == null ? "" : name).replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (clean.isEmpty()) clean = "file";
        while (clean.startsWith(".")) clean = clean.substring(1);
        if (clean.isEmpty()) clean = "file";
        return clean.length() > 120 ? clean.substring(clean.length() - 120) : clean;
    }
}
