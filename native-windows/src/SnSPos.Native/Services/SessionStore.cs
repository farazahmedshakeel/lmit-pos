using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace SnSPos.Native.Services;

// Saves the local session cookie for this Windows user, encrypted with Windows DPAPI.
public static class SessionStore
{
    private sealed class SavedSession
    {
        public string Cookie { get; set; } = "";
        public string Csrf { get; set; } = "";
    }

    private static string FilePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SnS PoS Native", "session.dat");

    public static (string Cookie, string Csrf)? Load()
    {
        try
        {
            if (!File.Exists(FilePath)) return null;
            var protectedBytes = File.ReadAllBytes(FilePath);
            var bytes = ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.CurrentUser);
            var data = JsonSerializer.Deserialize<SavedSession>(Encoding.UTF8.GetString(bytes));
            if (data is null || string.IsNullOrWhiteSpace(data.Cookie)) return null;
            return (data.Cookie, data.Csrf);
        }
        catch { return null; }
    }

    public static void Save(string cookie, string csrf)
    {
        try
        {
            var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new SavedSession { Cookie = cookie, Csrf = csrf }));
            var protectedBytes = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            File.WriteAllBytes(FilePath, protectedBytes);
        }
        catch { /* session is still valid for this run */ }
    }

    public static void Clear()
    {
        try { if (File.Exists(FilePath)) File.Delete(FilePath); } catch { /* ignore */ }
    }
}
