package com.snspos.android;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

// Native SQLite for the Android edition. It gives worker-local.js the same
// synchronous SQL surface as the Windows edition (desktop/local/sqlite.js).
public class NativeDb {
    private static final int BACKUP_KEEP = 30;
    private static final long AUTO_BACKUP_MS = 24L * 3600_000L;
    private final Context ctx;
    private final File dataDir;
    private final File dbFile;
    private final SQLiteDatabase db;

    public NativeDb(Context context) {
        ctx = context.getApplicationContext();
        dataDir = new File(ctx.getFilesDir(), "data");
        File dbDir = new File(dataDir, "database");
        dbDir.mkdirs();
        dbFile = new File(dbDir, "pos.sqlite");
        SQLiteDatabase opened;
        try {
            opened = SQLiteDatabase.openOrCreateDatabase(dbFile, null);
        } catch (RuntimeException first) {
            SQLiteDatabase repaired = reopenFromBackup();
            if (repaired != null) opened = repaired;
            else {
                try { opened = SQLiteDatabase.openOrCreateDatabase(dbFile, null); }
                catch (RuntimeException ignored) { opened = null; }
            }
        }
        if (opened != null && !isHealthy(opened)) {
            try { opened.close(); } catch (Exception ignored) { }
            SQLiteDatabase repaired = reopenFromBackup();
            if (repaired != null) opened = repaired;
        }
        db = opened;
        try { db.execSQL("PRAGMA busy_timeout=5000"); } catch (Exception ignored) { }
        try { db.execSQL("PRAGMA foreign_keys=ON"); } catch (Exception ignored) { }
        try { db.execSQL("PRAGMA synchronous=NORMAL"); } catch (Exception ignored) { }
        autoBackup();
    }

    private boolean isHealthy(SQLiteDatabase d) {
        if (d == null) return false;
        try {
            Cursor ic = d.rawQuery("PRAGMA integrity_check", null);
            boolean healthy = true;
            if (ic != null) {
                if (ic.moveToFirst()) {
                    String v = ic.getString(0);
                    if (v == null || !v.equalsIgnoreCase("ok")) healthy = false;
                }
                ic.close();
            }
            return healthy;
        } catch (Exception error) {
            // A corrupt file must be repaired from the newest backup. Other
            // errors (for example a busy lock) do not mean the file is bad.
            String msg = String.valueOf(error.getMessage()).toLowerCase(Locale.US);
            return !(msg.contains("corrupt") || msg.contains("malformed") || msg.contains("not a database"));
        }
    }

    private SQLiteDatabase reopenFromBackup() {
        File good = null;
        for (File f : listBackups()) {
            if (f.length() > 100) { good = f; break; }
        }
        if (good == null) return null;
        try {
            File broken = new File(dbFile.getPath() + ".broken");
            if (broken.exists()) broken.delete();
            copyFile(dbFile, broken);
            copyFile(good, dbFile);
            deleteSidecars();
            return SQLiteDatabase.openOrCreateDatabase(dbFile, null);
        } catch (Exception ignored) { return null; }
    }

    private File getDir(String name) {
        File dir = new File(dataDir, name);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    // ---------- SQL ----------
    private static String firstWord(String sql) {
        int i = 0;
        while (i < sql.length() && Character.isWhitespace(sql.charAt(i))) i++;
        int start = i;
        while (i < sql.length() && (Character.isLetter(sql.charAt(i)) || sql.charAt(i) == '_')) i++;
        return sql.substring(start, i).toUpperCase(Locale.US);
    }

    private static String sqlLiteral(Object value) {
        if (value == null || value == JSONObject.NULL) return "NULL";
        if (value instanceof Boolean) return ((Boolean) value) ? "1" : "0";
        if (value instanceof Integer || value instanceof Long) return String.valueOf(((Number) value).longValue());
        if (value instanceof Double || value instanceof Float) {
            double d = ((Number) value).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) return "NULL";
            if (d == Math.rint(d) && Math.abs(d) < 9e15) return String.valueOf((long) d);
            return String.valueOf(d);
        }
        return "'" + String.valueOf(value).replace("'", "''") + "'";
    }

    // Remove string literals, quoted names and comments. Used to find real SQL
    // keywords, so text values like 'returning customer' are not keywords.
    private static String stripSqlLiterals(String sql) {
        StringBuilder out = new StringBuilder(sql.length());
        char quote = 0;
        boolean lineComment = false;
        boolean blockComment = false;
        for (int i = 0; i < sql.length(); i++) {
            char ch = sql.charAt(i);
            char nx = i + 1 < sql.length() ? sql.charAt(i + 1) : 0;
            if (lineComment) {
                if (ch == '\n') { lineComment = false; out.append('\n'); }
                continue;
            }
            if (blockComment) {
                if (ch == '*' && nx == '/') { blockComment = false; out.append(' '); i++; }
                continue;
            }
            if (quote != 0) {
                if (ch == quote) { if (nx == quote) i++; else quote = 0; }
                continue;
            }
            if (ch == '\'' || ch == '"' || ch == '`') { quote = ch; out.append(' '); continue; }
            if (ch == '-' && nx == '-') { lineComment = true; i++; continue; }
            if (ch == '/' && nx == '*') { blockComment = true; i++; continue; }
            out.append(ch);
        }
        return out.toString();
    }

    // Replace ? placeholders outside string literals and comments with typed SQL values.
    private static String bindSql(String sql, JSONArray params) {
        if (params == null || params.length() == 0) return sql;
        StringBuilder out = new StringBuilder(sql.length() + 32);
        int p = 0;
        char quote = 0;
        boolean lineComment = false;
        boolean blockComment = false;
        for (int i = 0; i < sql.length(); i++) {
            char ch = sql.charAt(i);
            char nx = i + 1 < sql.length() ? sql.charAt(i + 1) : 0;
            if (lineComment) {
                out.append(ch);
                if (ch == '\n') lineComment = false;
                continue;
            }
            if (blockComment) {
                out.append(ch);
                if (ch == '*' && nx == '/') { out.append(nx); i++; blockComment = false; }
                continue;
            }
            if (quote != 0) {
                out.append(ch);
                if (ch == quote) {
                    if (nx == quote) { out.append(nx); i++; } else quote = 0;
                }
                continue;
            }
            if (ch == '\'' || ch == '"' || ch == '`') { quote = ch; out.append(ch); continue; }
            if (ch == '-' && nx == '-') { lineComment = true; out.append(ch); continue; }
            if (ch == '/' && nx == '*') { blockComment = true; out.append(ch); out.append(nx); i++; continue; }
            if (ch == '?') {
                Object value = (p < params.length() && !params.isNull(p)) ? params.opt(p) : null;
                out.append(sqlLiteral(value));
                p++;
                continue;
            }
            out.append(ch);
        }
        return out.toString();
    }

    public synchronized String exec(String sql, String paramsJson) {
        try {
            return execUnsafe(sql, paramsJson);
        } catch (Throwable error) {
            JSONObject out = new JSONObject();
            try {
                String msg = error.getMessage();
                out.put("__sqlError", msg == null || msg.isEmpty() ? "The local database could not save the change." : msg);
            } catch (Exception ignored) { }
            return out.toString();
        }
    }

    private synchronized String execUnsafe(String sql, String paramsJson) throws Exception {
        String text = sql == null ? "" : sql.trim();
        if (text.isEmpty()) return "[]";
        JSONArray params;
        try { params = new JSONArray(paramsJson == null ? "[]" : paramsJson); }
        catch (Exception e) { params = new JSONArray(); }
        String bound = bindSql(text, params);
        JSONArray rows = new JSONArray();
        // Find keywords only in real SQL. Leading comments and text values such
        // as 'returning customer' must not change how the statement runs.
        String clean = stripSqlLiterals(bound);
        String head = firstWord(clean);
        boolean hasReturning = Pattern.compile("\\bRETURNING\\b", Pattern.CASE_INSENSITIVE)
                .matcher(clean).find();
        boolean returnsRows = head.equals("SELECT") || head.equals("PRAGMA") || head.equals("WITH")
                || head.equals("EXPLAIN") || head.equals("VALUES") || hasReturning;
        if (returnsRows) {
            try {
                Cursor c = db.rawQuery(bound, null);
                try {
                    String[] names = c.getColumnNames();
                    int n = names.length;
                    while (c.moveToNext()) {
                        JSONObject row = new JSONObject();
                        for (int i = 0; i < n; i++) {
                            int type = c.getType(i);
                            Object value;
                            if (type == Cursor.FIELD_TYPE_NULL) value = JSONObject.NULL;
                            else if (type == Cursor.FIELD_TYPE_INTEGER) value = c.getLong(i);
                            else if (type == Cursor.FIELD_TYPE_FLOAT) value = c.getDouble(i);
                            else if (type == Cursor.FIELD_TYPE_BLOB) value = Base64.encodeToString(c.getBlob(i), Base64.NO_WRAP);
                            else value = c.getString(i);
                            row.put(names[i], value);
                        }
                        rows.put(row);
                    }
                } finally { c.close(); }
            } catch (Throwable queryError) {
                // A statement such as WITH ... UPDATE can carry no RETURNING rows.
                String msg = String.valueOf(queryError.getMessage()).toLowerCase(Locale.US);
                if (head.equals("WITH") && !hasReturning
                        && (msg.contains("does not return data") || msg.contains("no result")
                        || msg.contains("query or rawquery") || msg.contains("not a query"))) {
                    db.execSQL(bound);
                    return rows.toString();
                }
                throw queryError;
            }
        } else {
            db.execSQL(bound);
        }
        return rows.toString();
    }

    public synchronized boolean integrityCheck() {
        try {
            Cursor c = db.rawQuery("PRAGMA integrity_check", null);
            try {
                if (c.moveToFirst()) return "ok".equalsIgnoreCase(c.getString(0));
            } finally { c.close(); }
        } catch (Exception ignored) { }
        return false;
    }

    // ---------- app data files ----------
    private File safeFile(String rel) {
        String clean = String.valueOf(rel == null ? "" : rel).replace('\\', '/');
        while (clean.startsWith("/")) clean = clean.substring(1);
        File f = new File(dataDir, clean);
        try {
            String base = dataDir.getCanonicalPath();
            String target = f.getCanonicalPath();
            if (!target.startsWith(base + File.separator)) return null;
        } catch (Exception e) { return null; }
        return f;
    }

    public synchronized String readDataFile(String rel) {
        try {
            File f = safeFile(rel);
            if (f == null || !f.exists() || f.isDirectory()) return null;
            byte[] buf = new byte[(int) f.length()];
            FileInputStream in = new FileInputStream(f);
            try {
                int off = 0;
                while (off < buf.length) {
                    int n = in.read(buf, off, buf.length - off);
                    if (n < 0) break;
                    off += n;
                }
                return new String(buf, 0, off, StandardCharsets.UTF_8);
            } finally { in.close(); }
        } catch (Exception e) { return null; }
    }

    public synchronized boolean writeDataFile(String rel, String content) {
        try {
            File f = safeFile(rel);
            if (f == null) return false;
            File parent = f.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            File tmp = new File(f.getPath() + ".tmp");
            OutputStreamWriter out = new OutputStreamWriter(new FileOutputStream(tmp), StandardCharsets.UTF_8);
            try { out.write(content == null ? "" : content); } finally { out.close(); }
            if (f.exists()) f.delete();
            if (tmp.renameTo(f)) return true;
            // Some file systems fail the rename. Copy the finished file instead.
            copyFile(tmp, f);
            try { tmp.delete(); } catch (Exception ignored) { }
            return f.exists();
        } catch (Exception e) { return false; }
    }

    // ---------- backups ----------
    private File backupsDir() { return getDir("backups"); }

    private List<File> listBackups() {
        File[] files = backupsDir().listFiles();
        List<File> out = new ArrayList<>();
        if (files != null) {
            for (File f : files) if (f.isFile() && f.getName().endsWith(".sqlite")) out.add(f);
        }
        out.sort(new Comparator<File>() {
            @Override public int compare(File a, File b) { return Long.compare(b.lastModified(), a.lastModified()); }
        });
        return out;
    }

    private static boolean copyFile(File from, File to) {
        try {
            File parent = to.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            FileInputStream in = new FileInputStream(from);
            try {
                FileOutputStream out = new FileOutputStream(to);
                try {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    out.flush();
                    try { out.getFD().sync(); } catch (Exception ignored) { }
                } finally { out.close(); }
            } finally { in.close(); }
            return true;
        } catch (Exception ignored) { return false; }
    }

    // Write every WAL page into the main file before a backup copy. Use a query
    // because PRAGMA wal_checkpoint returns rows.
    private void checkpoint() {
        Cursor c = null;
        try {
            c = db.rawQuery("PRAGMA wal_checkpoint(FULL)", null);
            if (c != null) c.moveToFirst();
        } catch (Exception ignored) {
        } finally {
            try { if (c != null) c.close(); } catch (Exception ignored) { }
        }
    }

    private void deleteSidecars() {
        for (String suffix : new String[]{"-wal", "-shm"}) {
            File side = new File(dbFile.getPath() + suffix);
            if (side.exists()) side.delete();
        }
    }

    public synchronized boolean backupTo(String name) {
        try {
            String clean = String.valueOf(name == null ? "" : name).replaceAll("[^A-Za-z0-9._-]", "");
            if (clean.isEmpty()) return false;
            if (!clean.endsWith(".sqlite")) clean += ".sqlite";
            File target = new File(backupsDir(), clean);
            checkpoint();
            boolean copied = copyFile(dbFile, target);
            if (!copied || !target.exists() || target.length() <= 0) {
                try { target.delete(); } catch (Exception ignored) { }
                return false;
            }
            List<File> all = listBackups();
            for (int i = BACKUP_KEEP; i < all.size(); i++) {
                try { all.get(i).delete(); } catch (Exception ignored) { }
            }
            return true;
        } catch (Exception e) { return false; }
    }

    private void autoBackup() {
        try {
            List<File> list = listBackups();
            long now = System.currentTimeMillis();
            if (list.isEmpty() || now - list.get(0).lastModified() > AUTO_BACKUP_MS) {
                java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US);
                backupTo("pos-" + fmt.format(new java.util.Date(now)) + "-auto.sqlite");
            }
        } catch (Exception ignored) { }
    }

    public synchronized void close() {
        try { db.close(); } catch (Exception ignored) { }
    }
}
