package com.snspos.android;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

// Serves the bundled SnS PoS web app from assets under the virtual https origin
// https://pos.local. The same files are used by the Electron app and the browser.
public class AssetClient extends WebViewClient {
    public interface FinishListener { void onFinished(WebView view); }

    private static final String HOST = "pos.local";
    private final Context ctx;
    private final boolean blockExternal;
    private FinishListener finishListener;

    public AssetClient(Context context, boolean blockExternal) {
        ctx = context.getApplicationContext();
        this.blockExternal = blockExternal;
    }

    public void setFinishListener(FinishListener listener) {
        finishListener = listener;
    }

    private static String mimeFor(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff")) return "application/font-woff";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".otf")) return "font/otf";
        if (p.endsWith(".xml")) return "application/xml";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".wav")) return "audio/wav";
        return "application/octet-stream";
    }

    private WebResourceResponse notFound() {
        byte[] body = "Not found".getBytes();
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(body));
    }

    private WebResourceResponse serve(Uri uri) {
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
        if (path.contains("..")) return notFound();
        if ("/admin.html".equals(path) || "/download.html".equals(path)) return notFound();
        // The app uses path routes such as /s/<slug>; all of them show index.html.
        if (path.startsWith("/s/")) path = "/index.html";
        String asset;
        if (path.equals("/worker-local.js")) asset = "worker-local.js";
        else if (path.startsWith("/lib/")) asset = path.substring(1);
        else asset = "public" + path;
        try {
            InputStream stream = ctx.getAssets().open(asset);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", "*");
            String mime = mimeFor(asset);
            String charset = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg") ? "utf-8" : null;
            return new WebResourceResponse(mime, charset, 200, "OK", headers, stream);
        } catch (IOException error) {
            return notFound();
        }
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (uri == null) return null;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);
        if (HOST.equals(host) && (scheme.equals("https") || scheme.equals("http"))) return serve(uri);
        if (blockExternal && (scheme.equals("http") || scheme.equals("https"))) return notFound();
        return null;
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return handleUrl(request.getUrl());
    }

    // Older WebViews call this overload instead of WebResourceRequest.
    @Override
    @SuppressWarnings("deprecation")
    public boolean shouldOverrideUrlLoading(WebView view, String url) {
        return handleUrl(url == null ? null : Uri.parse(url));
    }

    private boolean handleUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);
        if (HOST.equals(host) || scheme.equals("about") || scheme.equals("data") || scheme.equals("blob")) return false;
        if (blockExternal) return true;
        if (scheme.equals("http") || scheme.equals("https") || scheme.equals("mailto") || scheme.equals("tel")) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception ignored) { }
            return true;
        }
        return false;
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        if (finishListener != null) finishListener.onFinished(view);
    }
}
