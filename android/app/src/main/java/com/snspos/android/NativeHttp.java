package com.snspos.android;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

// HTTP client used by the Android WebView for cloud sync, internet checks and
// LAN printer protocols (ePOS, WebPRNT, print agents). It has no browser CORS
// limits and works with the device's own network and certificates.
public class NativeHttp {
    public static String request(String payloadJson) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        try {
            JSONObject payload = new JSONObject(payloadJson == null ? "{}" : payloadJson);
            String url = payload.optString("url", "");
            String method = payload.optString("method", "GET").toUpperCase();
            int timeout = Math.max(1000, Math.min(120000, payload.optInt("timeoutMs", 15000)));
            URL u = new URL(url);
            String protocol = u.getProtocol().toLowerCase();
            if (!protocol.equals("http") && !protocol.equals("https")) throw new IllegalArgumentException("Bad address.");
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.setInstanceFollowRedirects(true);
            conn.setUseCaches(false);
            JSONObject headers = payload.optJSONObject("headers");
            if (headers != null) {
                java.util.Iterator<String> it = headers.keys();
                while (it.hasNext()) {
                    String key = it.next();
                    String value = headers.optString(key, "");
                    String lower = key.toLowerCase();
                    if (lower.equals("host") || lower.equals("content-length") || lower.equals("connection")
                            || lower.equals("accept-encoding") || lower.equals("origin") || lower.equals("referer")) continue;
                    try { conn.setRequestProperty(key, value); } catch (Exception ignored) { }
                }
            }
            conn.setRequestProperty("Accept-Encoding", "gzip");
            String body = null;
            if (payload.has("body") && !payload.isNull("body")) body = payload.optString("body", null);
            if (body != null && !method.equals("GET") && !method.equals("HEAD")) {
                conn.setDoOutput(true);
                byte[] data = body.getBytes(StandardCharsets.UTF_8);
                try { conn.setFixedLengthStreamingMode(data.length); } catch (Exception ignored) { }
                OutputStream os = conn.getOutputStream();
                try { os.write(data); os.flush(); } finally { os.close(); }
            }
            int status = conn.getResponseCode();
            String statusText = conn.getResponseMessage() == null ? "" : conn.getResponseMessage();
            InputStream stream = status >= 400 ? conn.getErrorStream() : null;
            if (stream == null) {
                // An error response can have no body. Do not call getInputStream
                // for it: that throws and hides the real HTTP status.
                try { stream = conn.getInputStream(); } catch (Exception ignored) { stream = null; }
            }
            String text = "";
            if (stream != null) {
                try {
                    String encoding = conn.getContentEncoding();
                    if (encoding != null && encoding.toLowerCase().contains("gzip")) stream = new GZIPInputStream(stream);
                    ByteArrayOutputStream buf = new ByteArrayOutputStream();
                    byte[] chunk = new byte[16 * 1024];
                    int n;
                    while ((n = stream.read(chunk)) > 0) buf.write(chunk, 0, n);
                    text = new String(buf.toByteArray(), StandardCharsets.UTF_8);
                } finally { try { stream.close(); } catch (Exception ignored) { } }
            }
            JSONObject headerOut = new JSONObject();
            JSONArray cookies = new JSONArray();
            Map<String, List<String>> fields = conn.getHeaderFields();
            if (fields != null) {
                for (Map.Entry<String, List<String>> e : fields.entrySet()) {
                    String key = e.getKey();
                    if (key == null || e.getValue() == null || e.getValue().isEmpty()) continue;
                    if (key.equalsIgnoreCase("Set-Cookie")) {
                        for (String c : e.getValue()) cookies.put(c);
                        headerOut.put(key, e.getValue().get(0));
                    } else {
                        StringBuilder joined = new StringBuilder();
                        for (int i = 0; i < e.getValue().size(); i++) {
                            if (i > 0) joined.append(", ");
                            joined.append(e.getValue().get(i));
                        }
                        headerOut.put(key, joined.toString());
                    }
                }
            }
            out.put("failed", false);
            out.put("ok", status >= 200 && status < 400);
            out.put("status", status);
            out.put("statusText", statusText);
            out.put("headers", headerOut);
            out.put("setCookies", cookies);
            out.put("body", text);
        } catch (Throwable error) {
            try {
                out.put("failed", true);
                out.put("ok", false);
                out.put("error", error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage());
            } catch (Exception ignored) { }
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) { }
        }
        return out.toString();
    }
}
