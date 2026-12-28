package com.snspos.android;

import android.graphics.Bitmap;

import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import java.util.List;

// ESC/POS helpers shared by the built-in adapters and the standard transports
// (network, Bluetooth, USB). Bitmaps are converted to 1-bit raster commands
// (GS v 0), which most ESC/POS thermal printers accept.
public class EscPos {
    public static final byte[] INIT = new byte[]{0x1B, 0x40};
    public static final byte[] FEED = new byte[]{0x1B, 0x64, 0x03};
    public static final byte[] CUT = new byte[]{0x1D, 0x56, 0x42, 0x00};
    public static final byte[] DRAWER = new byte[]{0x1B, 0x70, 0x00, 0x19, (byte) 0xFA};

    public static void writeRaster(ByteArrayOutputStream out, Bitmap bmp, int threshold) {
        if (bmp == null) return;
        int w = bmp.getWidth();
        int h = bmp.getHeight();
        if (w <= 0 || h <= 0) return;
        int bytesPerRow = (w + 7) / 8;
        int[] pixels = new int[w * h];
        bmp.getPixels(pixels, 0, w, 0, 0, w, h);
        out.write(0x1D); out.write(0x76); out.write(0x30); out.write(0x00);
        out.write(bytesPerRow & 0xFF); out.write((bytesPerRow >> 8) & 0xFF);
        out.write(h & 0xFF); out.write((h >> 8) & 0xFF);
        byte[] row = new byte[bytesPerRow];
        for (int y = 0; y < h; y++) {
            Arrays.fill(row, (byte) 0);
            int base = y * w;
            for (int x = 0; x < w; x++) {
                int c = pixels[base + x];
                int a = (c >>> 24) & 0xFF;
                int r = (c >> 16) & 0xFF;
                int g = (c >> 8) & 0xFF;
                int b = c & 0xFF;
                int lum = (r * 77 + g * 150 + b * 29) >> 8;
                if (a > 64 && lum < threshold) row[x >> 3] |= (byte) (0x80 >> (x & 7));
            }
            out.write(row, 0, bytesPerRow);
        }
    }

    public static byte[] pagesToBytes(List<Bitmap> pages, boolean cut, boolean init) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (init) out.write(INIT, 0, INIT.length);
        for (Bitmap page : pages) {
            writeRaster(out, page, 160);
        }
        out.write(FEED, 0, FEED.length);
        if (cut) out.write(CUT, 0, CUT.length);
        return out.toByteArray();
    }

    // Scale a bitmap to an exact pixel width, keeping aspect ratio.
    public static Bitmap scaleToWidth(Bitmap src, int width) {
        if (src == null || width <= 0 || src.getWidth() == width) return src;
        int height = Math.max(1, Math.round(src.getHeight() * (width / (float) src.getWidth())));
        return Bitmap.createScaledBitmap(src, width, height, true);
    }
}
