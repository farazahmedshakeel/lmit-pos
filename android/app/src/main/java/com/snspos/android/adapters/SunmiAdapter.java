package com.snspos.android.adapters;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.RemoteException;

import com.snspos.android.EscPos;
import com.sunmi.peripheral.printer.InnerPrinterCallback;
import com.sunmi.peripheral.printer.InnerPrinterManager;
import com.sunmi.peripheral.printer.InnerResultCallback;
import com.sunmi.peripheral.printer.SunmiPrinterService;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// SUNMI built-in printer through the official printerlibrary service.
public class SunmiAdapter extends BuiltInAdapter {
    private volatile SunmiPrinterService service;
    private volatile boolean tried = false;
    // Most SUNMI terminals use 58mm paper. Keep 384 dots until the service
    // confirms an 80mm head so a receipt is never clipped on the right side.
    private volatile int dots = 384;
    private volatile String model = "";
    private final CountDownLatch bound = new CountDownLatch(1);

    public SunmiAdapter(Context context) { super(context); }

    @Override public String id() { return "sunmi"; }
    @Override public String brand() { return "SUNMI"; }
    @Override public int dots() { return dots; }
    @Override public String model() { return model; }

    @Override public void init(Handler main) {
        main.post(new Runnable() {
            @Override public void run() {
                if (tried) return;
                tried = true;
                try {
                    boolean ok = InnerPrinterManager.getInstance().bindService(ctx, new InnerPrinterCallback() {
                        @Override protected void onConnected(SunmiPrinterService s) {
                            try {
                                if (s != null && InnerPrinterManager.getInstance().hasPrinter(s)) {
                                    try { model = s.getPrinterModal(); } catch (Throwable ignored) { }
                                    try {
                                        int paper = s.getPrinterPaper();
                                        // Sunmi: 0 = 58mm, 1 = 80mm on most models; some return millimetres.
                                        if (paper == 1 || paper == 80) dots = 576;
                                        else if (paper == 0 || paper == 58) dots = 384;
                                    } catch (Throwable ignored) { }
                                    service = s;
                                }
                            } catch (Throwable ignored) { }
                            bound.countDown();
                        }
                        @Override protected void onDisconnected() {
                            service = null;
                            bound.countDown();
                        }
                    });
                    if (!ok) bound.countDown();
                } catch (Throwable error) {
                    bound.countDown();
                }
            }
        });
    }

    @Override public boolean isAvailable() {
        if (service != null) return true;
        try { bound.await(2500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
        return service != null;
    }

    private static byte[] slice(byte[] data, int from, int length) {
        byte[] out = new byte[length];
        System.arraycopy(data, from, out, 0, length);
        return out;
    }

    private TransferResult send(byte[] data) {
        SunmiPrinterService s = service;
        if (s == null) return TransferResult.fail("The built-in printer is not ready. Restart the app and try again.");
        int chunkSize = 4096;
        for (int off = 0; off < data.length; off += chunkSize) {
            int len = Math.min(chunkSize, data.length - off);
            final byte[] part = slice(data, off, len);
            final CountDownLatch latch = new CountDownLatch(1);
            final boolean[] success = new boolean[]{true};
            final String[] errorText = new String[]{""};
            try {
                s.sendRAWData(part, new InnerResultCallback() {
                    @Override public void onRunResult(boolean isSuccess) throws RemoteException {
                        success[0] = isSuccess;
                        latch.countDown();
                    }
                    @Override public void onReturnString(String result) throws RemoteException { }
                    @Override public void onRaiseException(int code, String msg) throws RemoteException {
                        success[0] = false;
                        errorText[0] = msg == null ? ("Printer error " + code) : msg;
                        latch.countDown();
                    }
                    @Override public void onPrintResult(int code, String msg) throws RemoteException {
                        if (code != 0) {
                            success[0] = false;
                            errorText[0] = msg == null ? ("Printer error " + code) : msg;
                        }
                        latch.countDown();
                    }
                });
            } catch (Throwable error) {
                return TransferResult.fail(message(error));
            }
            try {
                if (!latch.await(20, TimeUnit.SECONDS)) return TransferResult.fail("The built-in printer did not answer. Check the paper and try again.");
            } catch (InterruptedException ignored) { }
            if (!success[0]) {
                return TransferResult.fail(errorText[0] == null || errorText[0].isEmpty() ? "The built-in printer could not print this job." : errorText[0]);
            }
        }
        return TransferResult.ok();
    }

    @Override public boolean supportsRaw() { return true; }

    @Override public String printRaw(byte[] data) {
        return send(data).error;
    }

    @Override public String printPages(Activity activity, List<Bitmap> pages, boolean cut) {
        return send(EscPos.pagesToBytes(pages, cut, true)).error;
    }

    public static class TransferResult {
        public boolean ok;
        public String error = "";
        static TransferResult ok() { TransferResult r = new TransferResult(); r.ok = true; return r; }
        static TransferResult fail(String e) { TransferResult r = new TransferResult(); r.ok = false; r.error = e; return r; }
    }
}
