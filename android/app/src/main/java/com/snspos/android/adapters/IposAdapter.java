package com.snspos.android.adapters;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.IBinder;
import android.os.RemoteException;

import com.iposprinter.iposprinterservice.IPosPrinterCallback;
import com.iposprinter.iposprinterservice.IPosPrinterService;
import com.snspos.android.EscPos;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// Generic iPos printer service used by many OEM Android POS terminals
// (Telpo, Centerm, MTwo, Netum, Newpos and others that ship the Lzy iPos service).
public class IposAdapter extends BuiltInAdapter {
    private static final String SERVICE_PACKAGE = "com.iposprinter.iposprinterservice";
    private static final String SERVICE_ACTION = "com.iposprinter.iposprinterservice.IPosPrintService";

    private volatile boolean tried = false;
    private volatile boolean bound = false;
    private volatile ServiceConnection connection;
    private volatile IPosPrinterService service;
    private volatile int dots = 384;
    private volatile String model = "";
    private final CountDownLatch settled = new CountDownLatch(1);

    public IposAdapter(Context context) { super(context); }

    @Override public String id() { return "ipos"; }
    @Override public String brand() { return "iPOS"; }
    @Override public int dots() { return dots; }
    @Override public String model() { return model; }

    @Override public void init(Handler main) {
        main.post(new Runnable() {
            @Override public void run() {
                if (tried) return;
                tried = true;
                try {
                    Intent intent = new Intent();
                    intent.setAction(SERVICE_ACTION);
                    intent.setPackage(SERVICE_PACKAGE);
                    ServiceConnection conn = new ServiceConnection() {
                        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
                            try {
                                IPosPrinterService s = IPosPrinterService.Stub.asInterface(binder);
                                if (s != null) {
                                    int status = s.getPrinterStatus();
                                    if (status >= 0 && status <= 5) {
                                        service = s;
                                        String m = android.os.Build.MODEL;
                                        model = m == null ? "" : m;
                                    }
                                }
                            } catch (Throwable ignored) {
                            } finally {
                                settled.countDown();
                            }
                        }
                        @Override public void onServiceDisconnected(ComponentName name) {
                            service = null;
                        }
                    };
                    connection = conn;
                    boolean ok = ctx.bindService(intent, conn, Context.BIND_AUTO_CREATE);
                    if (!ok) settled.countDown();
                    else bound = true;
                } catch (Throwable error) {
                    settled.countDown();
                }
            }
        });
    }

    @Override public boolean isAvailable() {
        if (service != null) return true;
        try { settled.await(2500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
        return service != null;
    }

    private static class Callback extends IPosPrinterCallback.Stub {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile boolean success = true;
        @Override public void onRunResult(boolean isSuccess) {
            success = isSuccess;
            latch.countDown();
        }
        @Override public void onReturnString(String result) { }

        boolean await() {
            try { return latch.await(25, TimeUnit.SECONDS) && success; }
            catch (InterruptedException ignored) { return false; }
        }
    }

    @Override public String printPages(Activity activity, List<Bitmap> pages, boolean cut) {
        IPosPrinterService s = service;
        if (s == null) return "The iPOS printer is not ready. Restart the app and try again.";
        synchronized (this) {
            for (int i = 0; i < pages.size(); i++) {
                Bitmap page = EscPos.scaleToWidth(pages.get(i), Math.min(dots, pages.get(i).getWidth()));
                try {
                    Callback initCb = new Callback();
                    s.printerInit(initCb);
                    if (!initCb.await()) return "The printer did not answer. Check the paper and try again.";
                    // iPos printBitmap requires a bitmap width of 384 pixels or less.
                    Bitmap printImg = EscPos.scaleToWidth(page, Math.min(384, page.getWidth()));
                    Callback bmpCb = new Callback();
                    s.printBitmap(1, 10, printImg, bmpCb);
                    if (!bmpCb.await()) return "The printer could not print this job.";
                    Callback perfCb = new Callback();
                    s.printerPerformPrint(i == pages.size() - 1 ? (cut ? 40 : 20) : 0, perfCb);
                    if (!perfCb.await()) return "The printer could not finish the job.";
                } catch (Throwable error) {
                    return message(error);
                }
            }
            return "";
        }
    }

    @Override public void release() {
        if (bound && connection != null) {
            try { ctx.unbindService(connection); } catch (Throwable ignored) { }
            bound = false;
        }
    }
}
