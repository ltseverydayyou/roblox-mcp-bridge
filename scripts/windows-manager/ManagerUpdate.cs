using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;

namespace RobloxMcpWebManager
{
    internal sealed class ManagerRelease
    {
        public readonly string Version;
        public readonly string Url;
        public readonly string Sha256;
        public readonly long Size;
        public ManagerRelease(string version, string url, string hash, long size)
        {
            Version = version; Url = url; Sha256 = hash; Size = size;
        }
    }

    internal static class ManagerUpdate
    {
        public static string NormalizeVersion(string value)
        {
            string text = (value ?? "").Trim().TrimStart('v', 'V');
            var match = Regex.Match(text, @"^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$");
            if (!match.Success) throw new FormatException("Invalid manager version: " + text);
            for (int i = 1; i <= 4; i++) if (match.Groups[i].Success) Int32.Parse(match.Groups[i].Value, CultureInfo.InvariantCulture);
            string revision = match.Groups[4].Success && match.Groups[4].Value != "0" ? "." + match.Groups[4].Value : "";
            return Int32.Parse(match.Groups[1].Value) + "." + Int32.Parse(match.Groups[2].Value) + "." + Int32.Parse(match.Groups[3].Value) + revision + match.Groups[5].Value;
        }

        public static int CompareVersions(string left, string right)
        {
            string a = NormalizeVersion(left), b = NormalizeVersion(right);
            string[] aa = a.Split(new[] { '-' }, 2), bb = b.Split(new[] { '-' }, 2);
            string[] an = aa[0].Split('.'), bn = bb[0].Split('.');
            for (int i = 0; i < 4; i++)
            {
                int x = i < an.Length ? Int32.Parse(an[i]) : 0, y = i < bn.Length ? Int32.Parse(bn[i]) : 0;
                if (x != y) return x.CompareTo(y);
            }
            if (aa.Length == 1 || bb.Length == 1) return aa.Length == bb.Length ? 0 : aa.Length == 1 ? 1 : -1;
            string[] ap = aa[1].Split('.'), bp = bb[1].Split('.');
            for (int i = 0; i < Math.Max(ap.Length, bp.Length); i++)
            {
                if (i >= ap.Length || i >= bp.Length) return ap.Length.CompareTo(bp.Length);
                long x, y;
                bool xn = Int64.TryParse(ap[i], out x), yn = Int64.TryParse(bp[i], out y);
                int cmp = xn && yn ? x.CompareTo(y) : xn != yn ? xn ? -1 : 1 : String.CompareOrdinal(ap[i], bp[i]);
                if (cmp != 0) return cmp;
            }
            return 0;
        }

        public static Dictionary<string, object> SelectAsset(Dictionary<string, object> release)
        {
            if (release.ContainsKey("draft") && Convert.ToBoolean(release["draft"])) return null;
            if (release.ContainsKey("prerelease") && Convert.ToBoolean(release["prerelease"])) return null;
            if (release.ContainsKey("upcoming_release") && Convert.ToBoolean(release["upcoming_release"])) return null;
            if (!release.ContainsKey("tag_name")) return null;
            string tag = Convert.ToString(release["tag_name"]);
            string version;
            try { version = NormalizeVersion(tag); } catch { return null; }
            if (version.IndexOf('-') >= 0) return null;
            string expected = "RobloxMcpManager-v" + version + ".exe";
            var container = release.ContainsKey("assets") ? release["assets"] as Dictionary<string, object> : null;
            System.Collections.IEnumerable assets = container != null && container.ContainsKey("links") ? container["links"] as System.Collections.IEnumerable : null;
            if (assets == null) return null;
            foreach (object raw in assets)
            {
                var asset = raw as Dictionary<string, object>;
                if (asset != null && asset.ContainsKey("name") && String.Equals(Convert.ToString(asset["name"]), expected, StringComparison.Ordinal)) return asset;
            }
            return null;
        }

        public static string ValidateAssetUrl(string value, string version)
        {
            var uri = new Uri(value, UriKind.Absolute);
            string expected = "/ltseverydayyou/roblox-mcp-bridge/-/releases/v" + version + "/downloads/RobloxMcpManager-v" + version + ".exe";
            if (uri.Scheme != "https" || !String.Equals(uri.Host, "gitlab.com", StringComparison.OrdinalIgnoreCase) || uri.Port != 443 || !String.IsNullOrEmpty(uri.UserInfo) || Uri.UnescapeDataString(uri.AbsolutePath) != expected || !String.IsNullOrEmpty(uri.Query) || !String.IsNullOrEmpty(uri.Fragment)) throw new InvalidOperationException("The manager release asset URL does not match this release.");
            return uri.AbsoluteUri;
        }
    }
}
