package com.ltseverydayyou.robloxmcpmanager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class GitLabReleases {
    static final String API = "https://gitlab.com/api/v4/projects/87649006/releases";
    private static final String PROJECT = "https://gitlab.com/ltseverydayyou/roblox-mcp-bridge";

    private GitLabReleases() {}

    static JSONArray assets(JSONObject release) {
        JSONObject assets = release.optJSONObject("assets");
        return assets == null ? null : assets.optJSONArray("links");
    }

    static String assetUrl(JSONObject release, JSONObject asset) {
        String tag = release.optString("tag_name", "");
        String name = asset.optString("name", "");
        if (!tag.matches("[A-Za-z0-9][A-Za-z0-9._-]*") || !name.matches("[A-Za-z0-9][A-Za-z0-9._-]*")) {
            throw new SecurityException("Invalid GitLab release asset name.");
        }
        String url = PROJECT + "/-/releases/" + tag + "/downloads/" + name;
        if (!url.equals(asset.optString("direct_asset_url", ""))) {
            throw new SecurityException("The release asset is outside this GitLab project.");
        }
        return url;
    }

    static JSONObject metadata(String url) throws Exception {
        validateDownloadUrl(url);
        HttpURLConnection connection = (HttpURLConnection) new URL(url + ".json").openConnection();
        try {
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(10_000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("User-Agent", "roblox-mcp-manager-android");
            int code = connection.getResponseCode();
            if (code != 200) throw new IllegalStateException("GitLab release metadata returned HTTP " + code);
            if (connection.getContentLengthLong() > 16_384) throw new SecurityException("Release metadata is too large.");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] bytes = new byte[4096];
                int count;
                while ((count = input.read(bytes)) != -1) {
                    if (output.size() + count > 16_384) throw new SecurityException("Release metadata is too large.");
                    output.write(bytes, 0, count);
                }
                JSONObject result = new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
                String name = url.substring(url.lastIndexOf('/') + 1);
                if (result.optInt("schema", 0) != 1 || !name.equals(result.optString("name", ""))
                    || !result.optString("digest", "").matches("(?i)sha256:[0-9a-f]{64}")
                    || result.optLong("size", 0) <= 0 || result.optLong("size", 0) > 200L * 1024L * 1024L) {
                    throw new SecurityException("The GitLab release checksum metadata is invalid.");
                }
                return result;
            }
        } finally {
            connection.disconnect();
        }
    }

    static void validateDownloadUrl(String value) throws Exception {
        URL url = new URL(value);
        String prefix = "/ltseverydayyou/roblox-mcp-bridge/-/releases/";
        if (!"https".equals(url.getProtocol()) || !"gitlab.com".equalsIgnoreCase(url.getHost())
            || (url.getPort() != -1 && url.getPort() != 443) || url.getUserInfo() != null
            || url.getQuery() != null || url.getRef() != null || !url.getPath().startsWith(prefix)
            || !url.getPath().substring(prefix.length()).matches("[A-Za-z0-9][A-Za-z0-9._-]*/downloads/[A-Za-z0-9][A-Za-z0-9._-]*")) {
            throw new SecurityException("Update downloads must use this project's GitLab release over HTTPS.");
        }
    }
}
