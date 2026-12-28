package com.snspos.android.adapters;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Handler;
import android.os.RemoteException;

import com.imin.printer.INeoPrinterCallback;
import com.imin.printer.InitPrinterCallback;
import com.imin.printer.PrinterHelper;
import com.snspos.android.EscPos;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// iMin built-in printer through the iMin Printer SDK 2.0 (Neo printer service).
public class IminAdapter extends BuiltInAdapter {
    private volatile boolean tried = false;
    private volatile boolean connected = false;
    private volatile int dots = 384;
    private final CountDownLatch settled = new CountDownLatch(1);

    public IminAdapter(Context context) { super(context); }

    @Override public String id() { return "imin"; }
    @Override public String brand() { return "iMin"; }
    @Override public int dots() { return dots; }

    @Override public String model() {
        return Build.MODEL == null ? "" : Build.MODEL;
    }

    @Override public void init(Handler main) {
        main.post(new Runnable() {
            @Override public void run() {
                if (tried) return;
                tried = true;
                try {
                    boolean requested = PrinterHelper.getInstance().initPrinterService(ctx, new InitPrinterCallback() {
                        @Override public void onConnected() {
                            connected = true;
                            settled.countDown();
                        }
                        @Override public void onDisconnected() {
                            connected = false;
                            settled.countDown();
                        }
                    });
                    if (!requested) settled.countDown();
                } catch (Throwable error) {
                    settled.countDown();
                }
            }
        });
    }

    private boolean ready() {
        try {
            if (connected && PrinterHelper.getNeoPrinterService() != null) return true;
        } catch (Throwable ignored) { }
        return false;
    }

    @Override public boolean isAvailable() {
        if (ready()) return true;
        try { settled.await(2500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
        if (!ready()) return false;
        // A few iMin handhelds are 58mm; most desktop models are 80mm. Be safe:
        // a narrower image prints with margins on 80mm and is never cut on 58mm.
        String all = ((Build.MODEL == null ? "" : Build.MODEL) + " " + (Build.DEVICE == null ? "" : Build.DEVICE)).toLowerCase();
        if (all.contains("k1") || all.contains("d4") || all.contains("80")) dots = 576;
        else dots = 384;
        return true;
    }

    private static byte[] slice(byte[] data, int from, int length) {
        byte[] out = new byte[length];
        System.arraycopy(data, from, out, 0, length);
        return out;
    }

    private String send(byte[] data) {
        if (!ready()) return "The built-in printer is not ready. Restart the app and try again.";
        int chunkSize = 4096;
        for (int off = 0; off < data.length; off += chunkSize) {
            int len = Math.min(chunkSize, data.length - off);
            final byte[] part = slice(data, off, len);
            final CountDownLatch latch = new CountDownLatch(1);
            final boolean[] success = new boolean[]{true};
            final String[] errorText = new String[]{""};
            try {
                PrinterHelper.getInstance().sendRAWData(part, new INeoPrinterCallback() {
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
                return message(error);
            }
            try {
                if (!latch.await(20, TimeUnit.SECONDS)) return "The built-in printer did not answer. Check the paper and try again.";
            } catch (InterruptedException ignored) { }
            if (!success[0]) {
                return errorText[0] == null || errorText[0].isEmpty() ? "The built-in printer could not print this job." : errorText[0];
            }
        }
        return "";
    }

    @Override public boolean supportsRaw() { return true; }

    @Override public String printRaw(byte[] data) {
        return send(data);
    }

    @Override public String printPages(Activity activity, List<Bitmap> pages, boolean cut) {
        return send(EscPos.pagesToBytes(pages, cut, true));
    }
}
