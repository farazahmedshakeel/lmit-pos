package com.snspos.android;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.view.View;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

// Renders receipts, kitchen tickets, reports and labels from the app's own HTML
// (same fonts, RTL shaping and layout as the POS UI) and sends them to the
// engine: as page bitmaps to built-in printers, as ESC/POS raster to network /
// Bluetooth / USB printers, or through the Android print dialog (system).
public class HtmlPrinter {
    private static final int CHUNK_ROWS = 400;
    private static final int MAX_CSS_HEIGHT = 6500;
    private static final String MEASURE_JS = "(async()=>{try{if(document.fonts&&document.fonts.ready)await document.fonts.ready;"
            + "const imgs=[].slice.call(document.images);await Promise.all(imgs.map(function(i){return i.complete?Promise.resolve():"
            + "new Promise(function(r){i.addEventListener('load',r,{once:true});i.addEventListener('error',r,{once:true});});}));}"
            + "catch(e){}await new Promise(function(r){setTimeout(r,80);});"
            + "return Math.ceil(Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0,1));})()";

    private static void fail(MainActivity activity, String id, String message) {
        try {
            JSONObject out = new JSONObject();
            out.put("ok", false);
            out.put("error", message == null || message.isEmpty() ? "The print did not start." : message);
            activity.nativeDone(id, out.toString());
        } catch (Exception ignored) { }
    }

    private static void cleanup(FrameLayout root, FrameLayout holder, WebView webView) {
        try { holder.removeView(webView); } catch (Exception ignored) { }
        try { webView.destroy(); } catch (Exception ignored) { }
        try { root.removeView(holder); } catch (Exception ignored) { }
    }

    // Entry point, called on the UI thread by the bridge.
    public static void start(final MainActivity activity, final String id, String payloadJson) {
        JSONObject payload;
        try { payload = new JSONObject(payloadJson == null ? "{}" : payloadJson); }
        catch (Exception error) { fail(activity, id, "Bad print request."); return; }
        final String html = payload.optString("html", "");
        if (html.trim().isEmpty()) { fail(activity, id, "Nothing to print."); return; }
        final double widthMm = payload.optDouble("widthMm", 80);
        final String jobKind = payload.optString("jobKind", "");
        final String deviceName = payload.optString("deviceName", "");
        final JSONObject targetJson = payload.optJSONObject("target");
        final PrinterEngine engine = activity.getPrinterEngine();
        final PrinterEngine.Target target = engine.resolve(deviceName, targetJson);
        if (target == null) {
            fail(activity, id, "No printer was found. Open Settings > Printers and add a printer.");
            return;
        }
        String transport = target.transport == null || target.transport.isEmpty() ? target.source : target.transport;
        if ("system".equals(transport)) {
            startSystemPrint(activity, id, html, jobKind);
            return;
        }
        startRaster(activity, id, engine, target, html, widthMm, jobKind);
    }

    // ---------- Android system print dialog ----------
    private static void startSystemPrint(final MainActivity activity, final String id, String html, final String jobKind) {
        final FrameLayout root = activity.findViewById(android.R.id.content);
        final FrameLayout holder = new FrameLayout(activity);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(820, 1200);
        holder.setLayoutParams(lp);
        holder.setTranslationX(-30000);
        root.addView(holder);
        final WebView wv = activity.createPrintWebView();
        holder.addView(wv, new FrameLayout.LayoutParams(820, 1200));
        final AssetClient client = new AssetClient(activity, true);
        final boolean[] started = new boolean[]{false};
        final boolean[] done = new boolean[]{false};
        final Handler handler = new Handler(Looper.getMainLooper());
        client.setFinishListener(new AssetClient.FinishListener() {
            @Override public void onFinished(WebView view) {
                if (started[0]) return;
                started[0] = true;
                handler.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (done[0]) return;
                        done[0] = true;
                        try {
                            PrintManager pm = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                            if (pm == null) {
                                fail(activity, id, "System printing is not available on this device.");
                                cleanup(root, holder, wv);
                                return;
                            }
                            String jobName = "kitchen".equals(jobKind) ? "Kitchen ticket"
                                    : ("receipt".equals(jobKind) ? "Receipt" : "SnS PoS document");
                            PrintAttributes attrs = new PrintAttributes.Builder().build();
                            PrintDocumentAdapter adapter = wv.createPrintDocumentAdapter(jobName);
                            pm.print(jobName, adapter, attrs);
                            JSONObject out = new JSONObject();
                            out.put("ok", true);
                            out.put("printed", true);
                            out.put("printer", "System print service");
                            activity.nativeDone(id, out.toString());
                            handler.postDelayed(new Runnable() {
                                @Override public void run() { cleanup(root, holder, wv); }
                            }, 180000);
                        } catch (Throwable error) {
                            fail(activity, id, "The system print window could not open.");
                            cleanup(root, holder, wv);
                        }
                    }
                }, 900);
            }
        });
        wv.setWebViewClient(client);
        wv.loadDataWithBaseURL("https://pos.local/", html, "text/html", "utf-8", null);
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (done[0]) return;
                done[0] = true;
                fail(activity, id, "The document did not load in time.");
                cleanup(root, holder, wv);
            }
        }, 15000);
    }

    // ---------- raster rendering for direct printers ----------
    private static void startRaster(final MainActivity activity, final String id, final PrinterEngine engine,
                                    final PrinterEngine.Target target, final String html,
                                    final double requestedWidthMm, final String jobKind) {
        final FrameLayout root = activity.findViewById(android.R.id.content);
        final FrameLayout holder = new FrameLayout(activity);
        final WebView wv = activity.createPrintWebView();
        final AssetClient client = new AssetClient(activity, true);
        final Handler handler = new Handler(Looper.getMainLooper());
        final boolean[] done = new boolean[]{false};
        final boolean[] scheduled = new boolean[]{false};

        double widthMm = requestedWidthMm > 0 ? requestedWidthMm : 80;
        if (widthMm > 300) widthMm = 300;
        int cssWidth = (int) Math.round(widthMm * 96.0 / 25.4);
        if (cssWidth < 80) cssWidth = 80;
        int dots = (int) Math.round(widthMm * 203.0 / 25.4);
        if (widthMm >= 70 && widthMm <= 74) dots = 576;
        else if (widthMm >= 46 && widthMm <= 50) dots = 384;
        int maxDots = Math.max(203, target.dots);
        if (dots > maxDots) dots = maxDots;
        if (dots < 120) dots = Math.min(maxDots, 384);
        final int finalDots = dots;
        final float density = activity.getResources().getDisplayMetrics().density <= 0 ? 1f : activity.getResources().getDisplayMetrics().density;
        final int layoutWidth = Math.max(80, Math.round(cssWidth * density));
        final int[] layoutHeight = new int[]{1};

        int startHeight = Math.max(600, layoutWidth * 2);
        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(layoutWidth, startHeight);
        holder.setLayoutParams(hp);
        holder.setTranslationX(-30000);
        root.addView(holder);
        holder.addView(wv, new FrameLayout.LayoutParams(layoutWidth, startHeight));

        final Runnable abort = new Runnable() {
            @Override public void run() {
                if (done[0]) return;
                done[0] = true;
                fail(activity, id, "The receipt did not finish loading. Try again.");
                cleanup(root, holder, wv);
            }
        };

        client.setFinishListener(new AssetClient.FinishListener() {
            @Override public void onFinished(WebView view) {
                wv.evaluateJavascript(MEASURE_JS, new ValueCallback<String>() {
                    @Override public void onReceiveValue(String value) {
                        if (done[0]) return;
                        final double first = parseHeight(value);
                        if (first > 0) {
                            scheduleRender(first);
                            return;
                        }
                        // Older WebView builds do not resolve promises in evaluateJavascript.
                        // Measure again after local fonts and images have loaded.
                        final String plainJs = "Math.ceil(Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0,1))";
                        wv.evaluateJavascript(plainJs, new ValueCallback<String>() {
                            @Override public void onReceiveValue(final String firstPlain) {
                                if (done[0]) return;
                                handler.postDelayed(new Runnable() {
                                    @Override public void run() {
                                        if (done[0]) return;
                                        wv.evaluateJavascript(plainJs, new ValueCallback<String>() {
                                            @Override public void onReceiveValue(String plain) {
                                                if (done[0]) return;
                                                double h = Math.max(parseHeight(firstPlain), parseHeight(plain));
                                                if (h <= 0) h = 700;
                                                scheduleRender(h);
                                            }
                                        });
                                    }
                                }, 450);
                            }
                        });
                    }
                    private void scheduleRender(double rawHeight) {
                        if (scheduled[0] || done[0]) return;
                        scheduled[0] = true;
                        // Never cut a long document silently; the missing lines would
                        // be lost from the paper copy. Ask for the system print service.
                        if (rawHeight + 2 > MAX_CSS_HEIGHT + 2) {
                            done[0] = true;
                            fail(activity, id, "This document is too long to print directly. Choose the system print service for reports.");
                            cleanup(root, holder, wv);
                            return;
                        }
                        double cssHeight = rawHeight + 2;
                        handler.postDelayed(new Runnable() {
                            @Override public void run() {
                                if (done[0]) return;
                                renderAndSend(activity, id, engine, target, root, holder, wv, layoutWidth, finalDots, cssHeight, density, jobKind, done, handler);
                            }
                        }, 120);
                    }
                });
            }
        });
        wv.setWebViewClient(client);
        wv.loadDataWithBaseURL("https://pos.local/", html, "text/html", "utf-8", null);
        handler.postDelayed(abort, 15000);
    }

    private static double parseHeight(String raw) {
        if (raw == null) return 0;
        String s = raw.trim();
        if (s.startsWith("\"") && s.endsWith("\"") && s.length() >= 2) s = s.substring(1, s.length() - 1);
        try { return Double.parseDouble(s); } catch (Exception ignored) { return 0; }
    }

    private static void renderAndSend(final MainActivity activity, final String id, final PrinterEngine engine,
                                      final PrinterEngine.Target target, final FrameLayout root, final FrameLayout holder,
                                      final WebView wv, int layoutWidth, int dots, double heightCss, float density,
                                      final String jobKind, final boolean[] done, final Handler handler) {
        final int layoutHeight = Math.max(1, (int) Math.ceil(heightCss * density));
        // Keep the rendering layer within a safe memory size.
        long layerPixels = (long) layoutWidth * (long) layoutHeight;
        if (layerPixels > 24000000L) {
            done[0] = true;
            fail(activity, id, "This document is too long to print directly. Choose the system print service for reports.");
            cleanup(root, holder, wv);
            return;
        }
        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(layoutWidth, layoutHeight);
        holder.setLayoutParams(hp);
        FrameLayout.LayoutParams wp = new FrameLayout.LayoutParams(layoutWidth, layoutHeight);
        wv.setLayoutParams(wp);
        wv.requestLayout();
        wv.setLayerType(View.LAYER_TYPE_SOFTWARE, null);

        final int finalDots = dots;
        final int finalLayoutWidth = layoutWidth;
        final float scale = finalDots / (float) layoutWidth;
        final int totalDots = (int) Math.ceil(layoutHeight * scale);
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (done[0]) return;
                done[0] = true;
                List<Bitmap> pages = new ArrayList<>();
                try {
                    wv.measure(android.view.View.MeasureSpec.makeMeasureSpec(finalLayoutWidth, android.view.View.MeasureSpec.EXACTLY),
                            android.view.View.MeasureSpec.makeMeasureSpec(layoutHeight, android.view.View.MeasureSpec.EXACTLY));
                    wv.layout(0, 0, finalLayoutWidth, layoutHeight);
                    for (int y0 = 0; y0 < totalDots; y0 += CHUNK_ROWS) {
                        int rows = Math.min(CHUNK_ROWS, totalDots - y0);
                        Bitmap page = Bitmap.createBitmap(finalDots, rows, Bitmap.Config.ARGB_8888);
                        Canvas canvas = new Canvas(page);
                        canvas.drawColor(Color.WHITE);
                        canvas.translate(0, -y0);
                        canvas.scale(scale, scale);
                        wv.draw(canvas);
                        pages.add(page);
                    }
                } catch (Throwable error) {
                    for (Bitmap b : pages) { try { b.recycle(); } catch (Exception ignored) { } }
                    fail(activity, id, "The document could not be rendered for printing. Try the system print service.");
                    cleanup(root, holder, wv);
                    return;
                }
                cleanup(root, holder, wv);
                final List<Bitmap> built = pages;
                final boolean cut = true;
                new Thread(new Runnable() {
                    @Override public void run() {
                        PrinterEngine.Result result;
                        try {
                            result = engine.printPages(activity, target, built, cut);
                        } catch (Throwable error) {
                            result = PrinterEngine.Result.fail(error.getMessage() == null ? "The printer did not accept the job." : error.getMessage());
                        }
                        for (Bitmap b : built) { try { b.recycle(); } catch (Exception ignored) { } }
                        try {
                            JSONObject out = new JSONObject();
                            out.put("ok", result.ok);
                            out.put("printed", result.ok);
                            out.put("printer", target.name == null ? "" : target.name);
                            if (!result.ok) out.put("error", result.error);
                            activity.nativeDone(id, out.toString());
                        } catch (Exception ignored) { }
                    }
                }, "sns-print").start();
            }
        }, 150);
    }
}
