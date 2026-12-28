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

import com.snspos.android.EscPos;
import com.topwise.cloudpos.aidl.AidlDeviceService;
import com.topwise.cloudpos.aidl.printer.AidlPrinter;
import com.topwise.cloudpos.aidl.printer.AidlPrinterListener;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// Topwise built-in printer (also used by Hala terminals and other Topwise-based
// Android POS devices). The vendor service is com.android.topwise.topusdkservice.
public class TopwiseAdapter extends BuiltInAdapter {
    private static final String SERVICE_PACKAGE = "com.android.topwise.topusdkservice";
    private static final String SERVICE_CLASS = "com.android.topwise.topusdkservice.service.DeviceService";
    private static final String ACTION = "topwise_cloudpos_device_service";

    private volatile boolean tried = false;
    private volatile boolean bound = false;
    private volatile ServiceConnection connection = null;
    private volatile AidlPrinter printer = null;
    private volatile int dots = 384;
    private volatile String model = "";
    private final CountDownLatch settled = new CountDownLatch(1);

    public TopwiseAdapter(Context context) { super(context); }

    @Override public String id() { return "topwise"; }
    @Override public String brand() { return "Topwise / Hala"; }
    @Override public int dots() { return dots; }
    @Override public String model() { return model; }

    @Override public void init(Handler main) {
        main.post(new Runnable() {
            @Override public void run() {
                if (tried) return;
                tried = true;
                try {
                    Intent intent = new Intent();
                    intent.setAction(ACTION);
                    intent.setClassName(SERVICE_PACKAGE, SERVICE_CLASS);
                    ServiceConnection conn = new ServiceConnection() {
                        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
                            try {
                                AidlDeviceService device = AidlDeviceService.Stub.asInterface(binder);
                                if (device != null) {
                                    IBinder pb = device.getPrinter();
                                    if (pb != null) {
                                        AidlPrinter p = AidlPrinter.Stub.asInterface(pb);
                                        try { p.getPrinterState(); } catch (Throwable ignored) { }
                                        printer = p;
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
                            printer = null;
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
        if (printer != null) return true;
        try { settled.await(2500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
        return printer != null;
    }

    @Override public String printPages(Activity activity, List<Bitmap> pages, boolean cut) {
        AidlPrinter p = printer;
        if (p == null) return "The Topwise printer is not ready. Restart the app and try again.";
        synchronized (this) {
            try {
                int state = p.getPrinterState();
                if (state == 1) return "The printer is out of paper.";
                if (state == 2) return "The printer is too hot. Wait a moment and try again.";
                if (state == 3) return "The printer has an error.";
                if (state == 4) return "The printer is not on.";
                if (state == 5) return "The printer is busy.";
            } catch (Throwable ignored) { }
            for (Bitmap page : pages) {
                final CountDownLatch latch = new CountDownLatch(1);
                final String[] errorText = new String[]{""};
                try {
                    Bitmap img = EscPos.scaleToWidth(page, Math.min(dots, page.getWidth()));
                    p.printBmp(0, img.getWidth(), 0, img, new AidlPrinterListener.Stub() {
                        @Override public void onError(int code) throws RemoteException {
                            errorText[0] = "The printer reported an error (" + code + "). Check the paper.";
                            latch.countDown();
                        }
                        @Override public void onPrintFinish() throws RemoteException {
                            latch.countDown();
                        }
                    });
                } catch (Throwable error) {
                    return message(error);
                }
                try {
                    if (!latch.await(30, TimeUnit.SECONDS)) return "The printer did not finish the job.";
                } catch (InterruptedException ignored) { }
                if (errorText[0] != null && !errorText[0].isEmpty()) return errorText[0];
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
