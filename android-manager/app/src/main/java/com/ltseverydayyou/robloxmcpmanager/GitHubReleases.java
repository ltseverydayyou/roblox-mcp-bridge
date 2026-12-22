package com.ltseverydayyou.robloxmcpmanager;

import org.json.JSONArray;
import org.json.JSONObject;

final class GitHubReleases {
    static final String API = "https://api.github.com/repos/ltseverydayyou/roblox-mcp-bridge/releases";
    private static final String DOWNLOAD = "https://github.com/ltseverydayyou/roblox-mcp-bridge/releases/download/";

    private GitHubReleases() {}

    static JSONArray assets(JSONObject release) {
        return release.optBoolean("draft") ? null : release.optJSONArray("assets");
    }

    static String assetUrl(JSONObject release, JSONObject asset) {
        String tag = release.optString("tag_name", "");
        String name = asset.optString("name", "");
        String url = DOWNLOAD + tag + "/" + name;
        if (!tag.matches("[A-Za-z0-9][A-Za-z0-9._-]*") || !name.matches("[A-Za-z0-9][A-Za-z0-9._-]*") ||
            !url.equals(asset.optString("browser_download_url", "")) || !"uploaded".equals(asset.optString("state"))) {
            throw new SecurityException("Invalid GitHub release download.");
        }
        return url;
    }

    static String digest(JSONObject asset, long maximum) {
        String digest = asset.optString("digest", "");
        long size = asset.optLong("size", 0);
        if (!digest.matches("(?i)sha256:[0-9a-f]{64}") || size <= 0 || size > maximum)
            throw new SecurityException("Invalid GitHub asset digest or size.");
        return digest;
    }

    static void validateDownloadUrl(String value) {
        if (!value.startsWith(DOWNLOAD) ||
            !value.substring(DOWNLOAD.length()).matches("[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*")) {
            throw new SecurityException("Update downloads must use this project's GitHub release over HTTPS.");
        }
    }
}
