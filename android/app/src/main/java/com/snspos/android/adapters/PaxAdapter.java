package com.snspos.android.adapters;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;

import com.pax.dal.IDAL;
import com.pax.dal.IPrinter;
import com.pax.neptunelite.api.NeptuneLiteUser;
import com.snspos.android.EscPos;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// PAX built-in printer through the PAX NeptuneLite API (DAL).
// Works on PAX PayDroid terminals that have the Neptune service installed
// (A920, A930, A60, A80, Aries and others). Requires the PAX SDK jar and the
// com.pax.permission.PRINTER manifest permission.
public class PaxAdapter extends BuiltInAdapter {
    private volatile boolean tried = false;
    private volatile IPrinter printer;
    private volatile int dots = 384;
    private volatile String model = "";
    private final CountDownLatch settled = new CountDownLatch(1);

    public PaxAdapter(Context context) { super(context); }

    @Override public String id() { return "pax"; }
    @Override public String brand() { return "PAX"; }
    @Override public int dots() { return dots; }
    @Override public String model() { return model; }

    @Override public void init(Handler main) {
        main.post(new Runnable() {
            @Override public void run() {
                if (tried) return;
                tried = true;
                try {
                    IDAL dal = NeptuneLiteUser.getInstance().getDal(ctx);
                    if (dal != null) {
                        IPrinter p = dal.getPrinter();
                        if (p != null) {
                            try { p.init(); } catch (Throwable ignored) { }
                            try {
                                int line = p.getDotLine();
                                if (line >= 500) dots = 576;
                                else if (line >= 300) dots = 384;
                            } catch (Throwable ignored) { }
                            String m = android.os.Build.MODEL;
                            model = m == null ? "" : m;
                            printer = p;
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    settled.countDown();
                }
            }
        });
    }

    @Override public boolean isAvailable() {
        if (printer != null) return true;
        try { settled.await(3000, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) { }
        return printer != null;
    }

    @Override public String printPages(Activity activity, List<Bitmap> pages, boolean cut) {
        IPrinter p = printer;
        if (p == null) return "The PAX printer is not ready. Restart the app and try again.";
        synchronized (this) {
            try {
                p.init();
            } catch (Throwable error) {
                return message(error);
            }
            try {
                int status = p.getStatus();
                if (status == 2) return "The printer is out of paper. Load paper and try again.";
                if (status == 8) return "The printer is too hot. Wait a moment and try again.";
                if (status == 9) return "The printer voltage is too low. Check the power.";
                if (status == 4 || status == -4) return "The printer has an error.";
                if (status == -2) return "This job is too large for the PAX printer.";
            } catch (Throwable ignored) { /* status check is best effort */ }
            for (Bitmap page : pages) {
                try {
                    Bitmap img = EscPos.scaleToWidth(page, Math.min(dots, page.getWidth()));
                    p.printBitmap(img);
                } catch (Throwable error) {
                    return message(error);
                }
            }
            try {
                int rc = p.start();
                if (rc != 0) return "The PAX printer could not print this job (code " + rc + "). Check the paper.";
            } catch (Throwable error) {
                return message(error);
            }
            // start() only starts the print. Wait until the printer is ready again
            // so the paper is not cut while the receipt is still printing.
            long deadline = System.currentTimeMillis() + 30000;
            while (System.currentTimeMillis() < deadline) {
                int status;
                try { status = p.getStatus(); } catch (Throwable ignored) { break; }
                if (status == 0) break;
                if (status == 2) return "The printer is out of paper. Load paper and try again.";
                if (status == 8) return "The printer is too hot. Wait a moment and try again.";
                if (status == 4 || status == -4 || status == -2) return "The printer stopped before the job finished.";
                try { Thread.sleep(100); } catch (InterruptedException ignored) { break; }
            }
            if (cut) {
                try { p.cutPaper(0); } catch (Throwable ignored) { }
            }
            return "";
        }
    }
}
