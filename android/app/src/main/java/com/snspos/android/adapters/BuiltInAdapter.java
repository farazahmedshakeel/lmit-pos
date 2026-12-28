package com.snspos.android.adapters;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.os.Handler;

import java.util.List;

// One adapter per built-in printer interface. Add a new manufacturer by adding
// one subclass and registering it in PrinterEngine; nothing else changes.
public abstract class BuiltInAdapter {
    protected final Context ctx;

    protected BuiltInAdapter(Context context) {
        ctx = context.getApplicationContext();
    }

    /** Stable id: sunmi, imin, pax, topwise, ipos. */
    public abstract String id();

    /** Brand shown to the cashier. */
    public abstract String brand();

    /** Start binding / probing the manufacturer service. Called on the main thread. */
    public abstract void init(Handler main);

    /** True when the built-in printer service is present on this device. */
    public abstract boolean isAvailable();

    /** Printable dots of the paper head (384 for 58mm, 576 for 80mm). */
    public abstract int dots();

    /** Model name or empty string. */
    public abstract String model();

    /** True when the printer accepts raw ESC/POS bytes directly. */
    public boolean supportsRaw() { return false; }

    /** Most adapters print images through ESC/POS raster bytes. */
    public String printRaw(byte[] data) {
        return "This printer needs image printing.";
    }

    /** Print already-rendered page bitmaps (each page has the printer's dot width). */
    public String printPages(Activity activity, List<Bitmap> pages, boolean cut) {
        return "This printer cannot print images.";
    }

    /** Release any service binding. */
    public void release() { }

    protected static String message(Throwable error) {
        if (error == null) return "Printer error.";
        String msg = error.getMessage();
        return msg == null || msg.isEmpty() ? error.getClass().getSimpleName() : msg;
    }
}
