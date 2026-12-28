package com.snspos.android;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final int REQ_FILE = 4101;
    private static final int REQ_BT = 4102;

    private WebView webView;
    private SnsBridge bridge;
    private PrinterEngine engine;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        engine = new PrinterEngine(this);
        engine.init(new Handler(Looper.getMainLooper()));
        bridge = new SnsBridge(this, engine);

        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(Color.parseColor("#10282c"));
            getWindow().setNavigationBarColor(Color.parseColor("#10282c"));
        }

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setUserAgentString(s.getUserAgentString() + " SnSPoS-Android/" + versionName());
        webView.setBackgroundColor(Color.WHITE);
        webView.setWebViewClient(new AssetClient(this, false));
        webView.setWebChromeClient(new Chrome());
        webView.addJavascriptInterface(bridge, "snsAndroid");
        webView.setKeepScreenOn(true);
        webView.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(webView);
        webView.loadUrl("https://pos.local/");
        // Android 12+ needs the runtime permission before paired printers are visible.
        if (Build.VERSION.SDK_INT >= 31 && !hasBluetoothPermission()) requestBluetoothPermission();
    }

    public PrinterEngine getPrinterEngine() { return engine; }

    static String versionName(Context ctx) {
        try {
            return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
        } catch (Exception error) { return "1.0.0"; }
    }

    private String versionName() { return versionName(this); }

    private boolean hasBluetoothPermission() {
        if (Build.VERSION.SDK_INT < 31) return true;
        return checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    public void requestBluetoothPermission() {
        if (Build.VERSION.SDK_INT >= 31 && !hasBluetoothPermission()) {
            try {
                requestPermissions(new String[]{Manifest.permission.BLUETOOTH_CONNECT}, REQ_BT);
            } catch (Exception ignored) { }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_BT) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        webView.evaluateJavascript("window.dispatchEvent(new Event('sns-bt-permission'))", null);
                    } catch (Exception ignored) { }
                }
            });
        }
    }

    // Runs a JS callback from the native side. Safe to call from any thread.
    public void nativeDone(final String id, final String json) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    String script = "window.__snsNativeDone(" + JSONObject.quote(String.valueOf(id)) + ","
                            + JSONObject.quote(String.valueOf(json)) + ")";
                    webView.evaluateJavascript(script, null);
                } catch (Exception ignored) { }
            }
        });
    }

    public void showToast(final String message) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                try { Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show(); } catch (Exception ignored) { }
            }
        });
    }

    // A hidden WebView for HTML -> image or Android system print rendering.
    public WebView createPrintWebView() {
        WebView wv = new WebView(this);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUseWideViewPort(false);
        s.setLoadWithOverviewMode(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMediaPlaybackRequiresUserGesture(false);
        wv.setBackgroundColor(Color.WHITE);
        return wv;
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePathCallback != null) {
                try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) { }
            }
            filePathCallback = callback;
            try {
                Intent intent = params.createIntent();
                if (intent == null) intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                startActivityForResult(Intent.createChooser(intent, "Select file"), REQ_FILE);
                return true;
            } catch (Exception error) {
                filePathCallback = null;
                return false;
            }
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage message) {
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE) {
            if (filePathCallback != null) {
                Uri[] result = null;
                try {
                    if (resultCode == RESULT_OK && data != null) {
                        if (data.getClipData() != null) {
                            int n = data.getClipData().getItemCount();
                            result = new Uri[n];
                            for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                        } else if (data.getData() != null) {
                            result = new Uri[]{data.getData()};
                        }
                    }
                } catch (Exception ignored) { }
                try { filePathCallback.onReceiveValue(result); } catch (Exception ignored) { }
                filePathCallback = null;
            }
        }
    }

    @Override
    public void onBackPressed() {
        new AlertDialog.Builder(this)
                .setTitle("SnS PoS")
                .setMessage("Close the app?")
                .setPositiveButton("Close", new android.content.DialogInterface.OnClickListener() {
                    @Override public void onClick(android.content.DialogInterface dialog, int which) { finish(); }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    @Override
    protected void onDestroy() {
        try { if (webView != null) { webView.removeJavascriptInterface("snsAndroid"); webView.destroy(); } } catch (Exception ignored) { }
        try { if (engine != null) engine.release(); } catch (Exception ignored) { }
        try { if (bridge != null) bridge.close(); } catch (Exception ignored) { }
        super.onDestroy();
    }
}
