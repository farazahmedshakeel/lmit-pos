package com.snspos.android;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Handler;
import android.util.Base64;

import com.snspos.android.adapters.BuiltInAdapter;
import com.snspos.android.adapters.IminAdapter;
import com.snspos.android.adapters.IposAdapter;
import com.snspos.android.adapters.PaxAdapter;
import com.snspos.android.adapters.SunmiAdapter;
import com.snspos.android.adapters.TopwiseAdapter;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// Universal Android printing engine.
// One engine handles every printer type:
//   - built-in printers through manufacturer adapters (SUNMI, iMin, PAX, Topwise/Hala, iPOS)
//   - network ESC/POS printers over TCP (Wi-Fi / Ethernet)
//   - Bluetooth SPP printers
//   - USB OTG / host ESC/POS printers
//   - the Android system print service (Save as PDF, vendor print plugins)
// Manufacturer adapters are additive: add one adapter class for a new brand.
public class PrinterEngine {
    public static final String STATUS_CONNECTED = "connected";
    public static final String STATUS_NEEDS_PERMISSION = "needs_permission";
    public static final String STATUS_OFFLINE = "offline";

    public static class Target {
        public String id = "";
        public String name = "";
        public String displayName = "";
        public String description = "";
        public String source = "";      // builtin, bluetooth, usb, tcp, system
        public String transport = "";   // sunmi, imin, pax, topwise, ipos, tcp, bluetooth, usb, system
        public String adapter = "";     // builtin adapter id (sunmi, imin, pax, topwise, ipos)
        public String brand = "";
        public String address = "";
        public int port = 0;
        public int paperMm = 80;
        public int dots = 576;
        public boolean active = true;
        public boolean recommended = false;
        public boolean requiresPermission = false;
        public String status = STATUS_CONNECTED;

        public JSONObject toJson() throws Exception {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("name", name);
            o.put("displayName", displayName.isEmpty() ? name : displayName);
            o.put("description", description);
            o.put("source", source);
            o.put("transport", transport);
            o.put("adapter", adapter);
            o.put("brand", brand);
            o.put("address", address);
            o.put("port", port);
            o.put("paperMm", paperMm);
            o.put("dots", dots);
            o.put("kind", dots >= 576 ? "80" : "58");
            o.put("active", active);
            o.put("connected", STATUS_CONNECTED.equals(status));
            o.put("status", status);
            o.put("requiresPermission", requiresPermission);
            o.put("recommended", recommended);
            o.put("isDefault", false);
            return o;
        }
    }

    public static class Result {
        public boolean ok;
        public String error = "";
        static Result ok() { Result r = new Result(); r.ok = true; return r; }
        static Result fail(String message) {
            Result r = new Result();
            r.ok = false;
            r.error = message == null || message.isEmpty() ? "The printer did not accept the job." : message;
            return r;
        }
    }

    private final Context ctx;
    private final List<BuiltInAdapter> builtins = new ArrayList<>();
    private volatile boolean inited = false;

    public PrinterEngine(Context context) {
        ctx = context.getApplicationContext();
    }

    // Must run on the main thread once when the app starts.
    public void init(Handler main) {
        if (inited) return;
        inited = true;
        builtins.add(new SunmiAdapter(ctx));
        builtins.add(new IminAdapter(ctx));
        builtins.add(new PaxAdapter(ctx));
        builtins.add(new TopwiseAdapter(ctx));
        builtins.add(new IposAdapter(ctx));
        for (BuiltInAdapter adapter : builtins) {
            try { adapter.init(main); } catch (Throwable ignored) { }
        }
    }

    public void release() {
        for (BuiltInAdapter adapter : builtins) {
            try { adapter.release(); } catch (Throwable ignored) { }
        }
    }

    private BuiltInAdapter adapter(String id) {
        for (BuiltInAdapter a : builtins) if (a.id().equals(id)) return a;
        return null;
    }

    private List<String> availableAdapters() {
        List<String> out = new ArrayList<>();
        for (BuiltInAdapter a : builtins) {
            try { if (a.isAvailable()) out.add(a.id()); } catch (Throwable ignored) { }
        }
        return out;
    }

    // ---------- permissions ----------
    private boolean hasBluetoothPermission() {
        if (Build.VERSION.SDK_INT < 31) return true;
        return ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasSystemPrintService() {
        try {
            Intent intent = new Intent("android.printservice.PrintService");
            List<ResolveInfo> services = ctx.getPackageManager().queryIntentServices(intent, 0);
            return services != null && !services.isEmpty();
        } catch (Throwable ignored) { return false; }
    }

    private static boolean looksLikePrinter(String label) {
        String low = label == null ? "" : label.toLowerCase();
        return low.contains("innerprinter") || low.contains("printer") || low.contains("thermal")
                || low.contains("pos") || low.contains("spp") || low.contains("mpt") || low.contains("pt-")
                || low.contains("rp") || low.contains("blue") || low.contains("label");
    }

    // ---------- discovery ----------
    private boolean loopbackPrinter() {
        try {
            Socket s = new Socket();
            try {
                s.connect(new InetSocketAddress("127.0.0.1", 9100), 250);
                return true;
            } finally { try { s.close(); } catch (Exception ignored) { } }
        } catch (Exception ignored) { return false; }
    }

    public List<Target> detect() {
        List<Target> list = new ArrayList<>();
        String model = (Build.MANUFACTURER == null ? "" : Build.MANUFACTURER) + " " + (Build.MODEL == null ? "" : Build.MODEL);

        // Manufacturer-built-in adapters (auto-detected).
        for (BuiltInAdapter a : builtins) {
            boolean ok = false;
            try { ok = a.isAvailable(); } catch (Throwable ignored) { }
            if (!ok) continue;
            Target t = new Target();
            t.id = "builtin:" + a.id();
            t.source = "builtin";
            t.transport = a.id();
            t.adapter = a.id();
            t.brand = a.brand();
            t.dots = a.dots() >= 576 ? 576 : 384;
            t.paperMm = t.dots >= 576 ? 80 : 58;
            t.status = STATUS_CONNECTED;
            t.active = true;
            String m = a.model();
            t.name = "Built-in printer (" + a.brand() + (m == null || m.isEmpty() ? "" : " " + m) + ")";
            t.displayName = t.name;
            t.description = "Automatically detected " + a.brand() + " built-in printer · " + t.paperMm + "mm";
            list.add(t);
        }

        // A built-in printer service that exposes local ESC/POS on port 9100
        // (Android POS terminals and printer daemons that do not publish an SDK).
        if (loopbackPrinter()) {
            Target t = new Target();
            t.id = "builtin:tcp9100";
            t.source = "builtin";
            t.transport = "tcp";
            t.brand = "Local service";
            t.address = "127.0.0.1";
            t.port = 9100;
            t.dots = 576;
            t.paperMm = 80;
            t.name = "Built-in printer (local 9100)";
            t.displayName = t.name;
            t.description = "Automatically detected built-in printer service · 127.0.0.1:9100";
            list.add(t);
        }

        // Bluetooth: paired printers. All paired devices are returned so the
        // "Add printer" window can list them even when the name is unusual.
        Target inner = null;
        if (hasBluetoothPermission()) {
            try {
                BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                if (adapter != null) {
                    Set<BluetoothDevice> bonded = adapter.getBondedDevices();
                    if (bonded != null) {
                        for (BluetoothDevice device : bonded) {
                            String label = "";
                            try { label = device.getName() == null ? "" : device.getName(); } catch (Exception ignored) { }
                            if (!looksLikePrinter(label)) continue;
                            Target t = new Target();
                            t.id = "bluetooth:" + device.getAddress();
                            t.source = "bluetooth";
                            t.transport = "bluetooth";
                            t.brand = "Bluetooth";
                            t.address = device.getAddress();
                            t.dots = 384;
                            t.paperMm = 58;
                            t.name = "Bluetooth printer (" + (label.isEmpty() ? device.getAddress() : label) + ")";
                            t.displayName = t.name;
                            t.description = "Paired Bluetooth printer · " + (label.isEmpty() ? device.getAddress() : label) + " · 58mm";
                            boolean on = false;
                            try { on = adapter.isEnabled(); } catch (Exception ignored) { }
                            t.status = on ? STATUS_CONNECTED : STATUS_OFFLINE;
                            t.active = on;
                            if (inner == null && label.toLowerCase().contains("innerprinter")) inner = t;
                            list.add(t);
                        }
                    }
                }
            } catch (Throwable ignored) { }
        }

        // USB OTG / host printers.
        try {
            UsbManager manager = (UsbManager) ctx.getSystemService(Context.USB_SERVICE);
            if (manager != null) {
                for (UsbDevice device : manager.getDeviceList().values()) {
                    boolean printer = false;
                    for (int i = 0; i < device.getInterfaceCount(); i++) {
                        UsbInterface intf = device.getInterface(i);
                        if (intf.getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER
                                || intf.getInterfaceClass() == UsbConstants.USB_CLASS_VENDOR_SPEC) {
                            for (int e = 0; e < intf.getEndpointCount(); e++) {
                                if (intf.getEndpoint(e).getType() == UsbConstants.USB_ENDPOINT_XFER_BULK
                                        && intf.getEndpoint(e).getDirection() == UsbConstants.USB_DIR_OUT) printer = true;
                            }
                        }
                    }
                    if (!printer) continue;
                    Target t = new Target();
                    t.id = "usb:" + device.getDeviceName();
                    t.source = "usb";
                    t.transport = "usb";
                    t.brand = "USB";
                    t.address = device.getDeviceName();
                    t.dots = 576;
                    t.paperMm = 80;
                    String product = "";
                    try { product = device.getProductName() == null ? "" : device.getProductName(); } catch (Exception ignored) { }
                    String label = product.isEmpty() ? ("USB printer " + device.getVendorId() + ":" + device.getProductId()) : product;
                    t.name = "USB printer (" + label + ")";
                    t.displayName = t.name;
                    t.description = "USB OTG / host printer · " + label;
                    boolean granted = false;
                    try { granted = manager.hasPermission(device); } catch (Exception ignored) { }
                    t.requiresPermission = !granted;
                    t.status = granted ? STATUS_CONNECTED : STATUS_NEEDS_PERMISSION;
                    t.active = true;
                    list.add(t);
                }
            }
        } catch (Throwable ignored) { }

        // Android system print service: universal fallback for any brand that
        // provides an Android print plugin (and Save as PDF).
        Target sys = new Target();
        sys.id = "system";
        sys.source = "system";
        sys.transport = "system";
        sys.brand = "Android";
        sys.dots = 576;
        sys.paperMm = 80;
        sys.name = "System print service";
        sys.displayName = sys.name;
        sys.description = hasSystemPrintService()
                ? "Android print dialog · Save as PDF and installed print services"
                : "Android system print dialog · Save as PDF";
        sys.status = STATUS_CONNECTED;
        sys.active = true;
        list.add(sys);

        // Automatic choice: hardware built-in first (in adapter order), then a
        // local 9100 service, then InnerPrinter Bluetooth, USB, other Bluetooth,
        // and finally the system print service.
        Target best = null;
        for (Target t : list) {
            if ("builtin".equals(t.source) && !"tcp".equals(t.transport)) { best = t; break; }
        }
        if (best == null) {
            for (Target t : list) if ("builtin".equals(t.source)) { best = t; break; }
        }
        if (best == null && inner != null) best = inner;
        if (best == null) {
            for (Target t : list) if ("usb".equals(t.source)) { best = t; break; }
        }
        if (best == null) {
            for (Target t : list) if ("bluetooth".equals(t.source)) { best = t; break; }
        }
        if (best == null) best = sys;
        best.recommended = true;
        return list;
    }

    public JSONObject listPrintersJson() {
        JSONObject out = new JSONObject();
        try {
            List<Target> targets = detect();
            JSONArray arr = new JSONArray();
            for (Target t : targets) arr.put(t.toJson());
            JSONArray adapters = new JSONArray();
            for (String id : availableAdapters()) adapters.put(id);
            out.put("ok", true);
            out.put("printers", arr);
            out.put("bluetoothPermission", hasBluetoothPermission());
            out.put("adapters", adapters);
            out.put("device", ((Build.MANUFACTURER == null ? "" : Build.MANUFACTURER) + " " + (Build.MODEL == null ? "" : Build.MODEL)).trim());
        } catch (Throwable error) {
            try {
                out.put("ok", false);
                out.put("printers", new JSONArray());
                out.put("error", "Could not read the printer list.");
            } catch (Exception ignored) { }
        }
        return out;
    }

    // All paired Bluetooth devices (for the Add printer window).
    public JSONObject pairedBluetoothJson() {
        JSONObject out = new JSONObject();
        JSONArray arr = new JSONArray();
        try {
            if (!hasBluetoothPermission()) {
                out.put("ok", false);
                out.put("permission", false);
                out.put("devices", arr);
                out.put("error", "Allow nearby devices (Bluetooth) to list paired printers.");
                return out;
            }
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter != null) {
                Set<BluetoothDevice> bonded = adapter.getBondedDevices();
                if (bonded != null) {
                    for (BluetoothDevice device : bonded) {
                        String label = "";
                        try { label = device.getName() == null ? "" : device.getName(); } catch (Exception ignored) { }
                        JSONObject o = new JSONObject();
                        o.put("name", label.isEmpty() ? device.getAddress() : label);
                        o.put("address", device.getAddress());
                        o.put("printerLike", looksLikePrinter(label));
                        arr.put(o);
                    }
                }
            }
            out.put("ok", true);
            out.put("devices", arr);
        } catch (Throwable error) {
            try { out.put("ok", false); out.put("devices", arr); out.put("error", "Could not read Bluetooth devices."); }
            catch (Exception ignored) { }
        }
        return out;
    }

    // ---------- targets ----------
    public Target targetFromJson(JSONObject o) {
        if (o == null) return null;
        Target t = new Target();
        t.id = o.optString("id", "");
        t.name = o.optString("name", o.optString("displayName", ""));
        t.displayName = o.optString("displayName", t.name);
        t.description = o.optString("description", "");
        t.source = o.optString("source", "");
        t.transport = o.optString("transport", t.source);
        t.adapter = o.optString("adapter", "");
        t.brand = o.optString("brand", "");
        t.address = o.optString("address", "");
        t.port = o.optInt("port", 0);
        t.paperMm = o.optInt("paperMm", 80);
        if (t.paperMm <= 0) t.paperMm = 80;
        t.dots = o.optInt("dots", 0);
        if (t.dots <= 0) t.dots = t.paperMm <= 58 ? 384 : 576;
        t.dots = t.dots >= 576 ? 576 : 384;
        t.active = o.optBoolean("active", true);
        t.status = o.optString("status", STATUS_CONNECTED);
        if ("builtin".equals(t.transport) || "sunmi".equals(t.transport) || "imin".equals(t.transport)
                || "pax".equals(t.transport) || "topwise".equals(t.transport) || "ipos".equals(t.transport)) {
            if (t.adapter.isEmpty()) t.adapter = "builtin".equals(t.transport) ? "" : t.transport;
            t.source = "builtin";
        }
        return t;
    }

    // Resolve a target object / saved printer by stored name or id; fall back to auto.
    public Target resolve(String wanted, JSONObject explicitTarget) {
        if (explicitTarget != null) {
            Target t = targetFromJson(explicitTarget);
            if (t != null && !t.transport.isEmpty()) return t;
        }
        List<Target> list = detect();
        String key = wanted == null ? "" : wanted.trim();
        if (!key.isEmpty()) {
            for (Target t : list) if (key.equals(t.id) || key.equals(t.name) || key.equals(t.displayName)) return t;
        }
        for (Target t : list) if (t.recommended) return t;
        return list.isEmpty() ? null : list.get(0);
    }

    private Result dispatchTarget(Activity activity, Target target, byte[] escpos) {
        if (target == null) return Result.fail("No printer was found. Open Settings > Printers and add a printer.");
        String transport = target.transport == null ? "" : target.transport;
        if (transport.isEmpty()) transport = target.source;
        switch (transport) {
            case "sunmi":
            case "imin":
            case "pax":
            case "topwise":
            case "ipos": {
                BuiltInAdapter a = adapter(transport);
                if (a == null) return Result.fail("This built-in printer type is not supported.");
                if (!a.isAvailable()) return Result.fail("The built-in printer is not available. Check that this device has a working built-in printer.");
                if (!a.supportsRaw()) return Result.fail("This built-in printer prints documents as images. Use the Print button in the app.");
                String err = a.printRaw(escpos);
                return err == null || err.isEmpty() ? Result.ok() : Result.fail(err);
            }
            case "tcp": {
                if (target.address == null || target.address.trim().isEmpty()) return Result.fail("The network printer has no IP address.");
                return sendTcp(target.address.trim(), target.port <= 0 ? 9100 : target.port, escpos);
            }
            case "bluetooth":
                return sendBluetooth(target.address, escpos);
            case "usb":
                return sendUsb(activity, target.address, escpos);
            case "system":
                return Result.fail("The system print service uses the Android print window. Choose a built-in or network printer for direct printing.");
            default:
                return Result.fail("This printer type is not supported.");
        }
    }

    // Print rendered page bitmaps on any direct printer (built-in, network, BT, USB).
    public Result printPages(Activity activity, Target target, List<Bitmap> pages, boolean cut) {
        if (target == null) return Result.fail("No printer was found. Open Settings > Printers and add a printer.");
        if (pages == null || pages.isEmpty()) return Result.fail("Nothing to print.");
        String transport = target.transport == null ? "" : target.transport;
        if (transport.isEmpty()) transport = target.source;
        switch (transport) {
            case "sunmi":
            case "imin":
            case "pax":
            case "topwise":
            case "ipos": {
                BuiltInAdapter a = adapter(transport);
                if (a == null) return Result.fail("This built-in printer type is not supported.");
                if (!a.isAvailable()) return Result.fail("The built-in printer is not available. Check that this device has a working built-in printer.");
                String err = a.printPages(activity, pages, cut);
                return err == null || err.isEmpty() ? Result.ok() : Result.fail(err);
            }
            default: {
                byte[] bytes = EscPos.pagesToBytes(pages, cut, true);
                return dispatchTarget(activity, target, bytes);
            }
        }
    }

    // Raw ESC/POS text/commands (structured jobs, saved network printers, test).
    public Result printEscPos(Activity activity, Target target, byte[] bytes) {
        return dispatchTarget(activity, target, bytes);
    }

    // ---------- transports ----------
    private static void sleepQuiet(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) { }
    }

    private Result sendTcp(String host, int port, byte[] data) {
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress(host, port), 6000);
            socket.setSoTimeout(15000);
            OutputStream out = socket.getOutputStream();
            out.write(data);
            out.flush();
            sleepQuiet(150);
            return Result.ok();
        } catch (Throwable error) {
            return Result.fail("Could not reach the printer at " + host + ":" + port + ". Check the Wi-Fi and the printer power.");
        } finally {
            try { socket.close(); } catch (Exception ignored) { }
        }
    }

    private Result sendBluetooth(String address, byte[] data) {
        if (!hasBluetoothPermission()) return Result.fail("Allow nearby devices (Bluetooth) in Android settings to use this printer.");
        if (address == null || address.isEmpty()) return Result.fail("The Bluetooth printer address is missing.");
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) return Result.fail("This device has no Bluetooth.");
            BluetoothDevice device = adapter.getRemoteDevice(address);
            try { if (adapter.isDiscovering()) adapter.cancelDiscovery(); } catch (Exception ignored) { }
            BluetoothSocket socket = null;
            try {
                socket = device.createRfcommSocketToServiceRecord(UUID.fromString("00001101-0000-1000-8000-00805F9B34FB"));
                socket.connect();
            } catch (Throwable first) {
                // Some printers expose SPP on channel 1 only.
                try {
                    if (socket != null) socket.close();
                    java.lang.reflect.Method m = device.getClass().getMethod("createRfcommSocket", int.class);
                    socket = (BluetoothSocket) m.invoke(device, 1);
                    socket.connect();
                } catch (Throwable second) {
                    return Result.fail("Could not connect to the Bluetooth printer. Pair it in Android settings and turn the printer on.");
                }
            }
            try {
                OutputStream out = socket.getOutputStream();
                out.write(data);
                out.flush();
                sleepQuiet(200);
                return Result.ok();
            } finally { try { socket.close(); } catch (Exception ignored) { } }
        } catch (Throwable error) {
            return Result.fail("Could not connect to the Bluetooth printer. Pair it in Android settings and turn the printer on.");
        }
    }

    private UsbDevice findUsbDevice(UsbManager manager, String path) {
        for (UsbDevice d : manager.getDeviceList().values()) {
            if (path != null && !path.isEmpty() && path.equals(d.getDeviceName())) return d;
        }
        return null;
    }

    private UsbDevice waitForUsbPermission(final Activity activity, UsbManager manager, final UsbDevice device) {
        if (manager.hasPermission(device)) return device;
        final CountDownLatch latch = new CountDownLatch(1);
        final boolean[] granted = new boolean[]{false};
        final String action = activity.getPackageName() + ".USB_PERMISSION";
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (action.equals(intent.getAction())) {
                    UsbDevice extra = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                    if (extra != null && extra.getDeviceName().equals(device.getDeviceName())) {
                        granted[0] = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                        latch.countDown();
                    }
                }
            }
        };
        try {
            IntentFilter filter = new IntentFilter(action);
            if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            else activity.registerReceiver(receiver, filter);
            Intent intent = new Intent(action);
            intent.setPackage(activity.getPackageName());
            // Android 12+ fills the device and permission extras into this intent,
            // so the intent must be mutable there. Older systems want immutable.
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                    | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : PendingIntent.FLAG_IMMUTABLE);
            final PendingIntent pi = PendingIntent.getBroadcast(activity, 0, intent, piFlags);
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try { manager.requestPermission(device, pi); } catch (Throwable ignored) { }
                }
            });
            latch.await(45, TimeUnit.SECONDS);
        } catch (Throwable ignored) {
        } finally {
            try { activity.unregisterReceiver(receiver); } catch (Exception ignored) { }
        }
        return granted[0] ? device : null;
    }

    private Result sendUsb(Activity activity, String path, byte[] data) {
        try {
            UsbManager manager = (UsbManager) ctx.getSystemService(Context.USB_SERVICE);
            if (manager == null) return Result.fail("USB is not available.");
            UsbDevice device = findUsbDevice(manager, path);
            if (device == null) return Result.fail("The USB printer is not connected.");
            device = waitForUsbPermission(activity, manager, device);
            if (device == null) return Result.fail("USB permission was not given for this printer.");
            UsbInterface targetInterface = null;
            UsbEndpoint outEndpoint = null;
            for (int i = 0; i < device.getInterfaceCount() && outEndpoint == null; i++) {
                UsbInterface intf = device.getInterface(i);
                for (int e = 0; e < intf.getEndpointCount(); e++) {
                    UsbEndpoint ep = intf.getEndpoint(e);
                    if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.getDirection() == UsbConstants.USB_DIR_OUT) {
                        targetInterface = intf;
                        outEndpoint = ep;
                        break;
                    }
                }
            }
            if (targetInterface == null || outEndpoint == null) return Result.fail("This USB device has no printer output endpoint.");
            UsbDeviceConnection connection = manager.openDevice(device);
            if (connection == null) return Result.fail("Could not open the USB printer.");
            try {
                if (!connection.claimInterface(targetInterface, true)) return Result.fail("Could not use the USB printer interface.");
                int chunk = Math.max(64, outEndpoint.getMaxPacketSize()) * 16;
                if (chunk > 16384) chunk = 16384;
                for (int off = 0; off < data.length; off += chunk) {
                    int len = Math.min(chunk, data.length - off);
                    byte[] part = new byte[len];
                    System.arraycopy(data, off, part, 0, len);
                    int sent = connection.bulkTransfer(outEndpoint, part, len, 15000);
                    if (sent < 0) return Result.fail("The USB printer did not accept the data.");
                }
                sleepQuiet(150);
                return Result.ok();
            } finally {
                try { connection.releaseInterface(targetInterface); } catch (Exception ignored) { }
                try { connection.close(); } catch (Exception ignored) { }
            }
        } catch (Throwable error) {
            return Result.fail(error.getMessage() == null ? "The USB printer failed." : error.getMessage());
        }
    }

    private Result sendTcpRaw(String host, int port, byte[] data) {
        return sendTcp(host, port, data);
    }

    // ---------- bridge operations ----------
    // /local-print: raw ESC/POS bytes for saved network printers and built-ins.
    public JSONObject printRaw(Activity activity, String payloadJson) {
        JSONObject out = new JSONObject();
        try {
            JSONObject payload = new JSONObject(payloadJson == null ? "{}" : payloadJson);
            String base64 = payload.optString("base64", "");
            if (base64.isEmpty()) {
                out.put("ok", false);
                out.put("error", "Nothing to print.");
                return out;
            }
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            JSONObject p = payload.optJSONObject("printer");
            JSONObject explicit = payload.optJSONObject("target");
            String host = p == null ? "" : p.optString("host", "").trim();
            int port = p == null ? 9100 : p.optInt("port", 9100);
            String name = p == null ? "" : p.optString("name", "");
            Result result;
            String printerName = name;
            if (!host.isEmpty()) {
                result = sendTcpRaw(host, port <= 0 ? 9100 : port, bytes);
            } else {
                Target target = resolve(name, explicit);
                if (target != null) printerName = target.name;
                result = dispatchTarget(activity, target, bytes);
            }
            out.put("ok", result.ok);
            out.put("printed", result.ok);
            out.put("printer", printerName);
            if (!result.ok) out.put("error", result.error);
        } catch (Throwable error) {
            try {
                out.put("ok", false);
                out.put("error", error.getMessage() == null ? "The printer did not accept the job." : error.getMessage());
            } catch (Exception ignored) { }
        }
        return out;
    }

    // Connection check used by the printer manager UI.
    public JSONObject probeTarget(String payloadJson) {
        JSONObject out = new JSONObject();
        try {
            JSONObject payload = new JSONObject(payloadJson == null ? "{}" : payloadJson);
            JSONObject targetJson = payload.optJSONObject("target");
            Target t = targetJson != null ? targetFromJson(targetJson) : resolve(payload.optString("name", ""), null);
            if (t == null) {
                out.put("ok", false);
                out.put("error", "Printer not found.");
                return out;
            }
            String transport = t.transport == null || t.transport.isEmpty() ? t.source : t.transport;
            out.put("printer", t.name);
            switch (transport) {
                case "tcp": {
                    Socket s = new Socket();
                    try {
                        s.connect(new InetSocketAddress(t.address, t.port <= 0 ? 9100 : t.port), 4000);
                        out.put("ok", true);
                        out.put("status", STATUS_CONNECTED);
                    } catch (Throwable e) {
                        out.put("ok", false);
                        out.put("status", STATUS_OFFLINE);
                        out.put("error", "Could not reach " + t.address + ":" + (t.port <= 0 ? 9100 : t.port) + ".");
                    } finally { try { s.close(); } catch (Exception ignored) { } }
                    return out;
                }
                case "bluetooth": {
                    if (!hasBluetoothPermission()) {
                        out.put("ok", true);
                        out.put("status", STATUS_NEEDS_PERMISSION);
                        out.put("error", "Allow nearby devices (Bluetooth) to connect.");
                        return out;
                    }
                    try {
                        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                        if (adapter == null || !adapter.isEnabled()) {
                            out.put("ok", false); out.put("status", STATUS_OFFLINE); out.put("error", "Bluetooth is off.");
                            return out;
                        }
                        BluetoothDevice device = adapter.getRemoteDevice(t.address);
                        int bond = device.getBondState();
                        if (bond != BluetoothDevice.BOND_BONDED) {
                            out.put("ok", false); out.put("status", STATUS_OFFLINE); out.put("error", "Pair this printer in Android Bluetooth settings first.");
                            return out;
                        }
                        BluetoothSocket socket = null;
                        try {
                            socket = device.createRfcommSocketToServiceRecord(UUID.fromString("00001101-0000-1000-8000-00805F9B34FB"));
                            socket.connect();
                            out.put("ok", true); out.put("status", STATUS_CONNECTED);
                        } catch (Throwable e) {
                            out.put("ok", false); out.put("status", STATUS_OFFLINE); out.put("error", "Could not connect. Turn the printer on and check the pairing.");
                        } finally { try { if (socket != null) socket.close(); } catch (Exception ignored) { } }
                    } catch (Throwable e) {
                        out.put("ok", false); out.put("status", STATUS_OFFLINE); out.put("error", "Bluetooth check failed.");
                    }
                    return out;
                }
                case "usb": {
                    UsbManager manager = (UsbManager) ctx.getSystemService(Context.USB_SERVICE);
                    UsbDevice device = manager == null ? null : findUsbDevice(manager, t.address);
                    if (device == null) {
                        out.put("ok", false); out.put("status", STATUS_OFFLINE); out.put("error", "The USB printer is not connected.");
                        return out;
                    }
                    boolean granted = manager.hasPermission(device);
                    out.put("ok", true);
                    out.put("status", granted ? STATUS_CONNECTED : STATUS_NEEDS_PERMISSION);
                    out.put("requiresPermission", !granted);
                    return out;
                }
                case "system":
                    out.put("ok", true);
                    out.put("status", STATUS_CONNECTED);
                    return out;
                default: {
                    BuiltInAdapter a = adapter(transport);
                    if (a == null || !a.isAvailable()) {
                        out.put("ok", false);
                        out.put("status", STATUS_OFFLINE);
                        out.put("error", "The built-in printer is not available.");
                        return out;
                    }
                    out.put("ok", true);
                    out.put("status", STATUS_CONNECTED);
                    return out;
                }
            }
        } catch (Throwable error) {
            try { out.put("ok", false); out.put("error", "Connection check failed."); } catch (Exception ignored) { }
            return out;
        }
    }
}
