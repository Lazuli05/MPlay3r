package app.mplay3r;

import android.content.ContentUris;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Size;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Serves covers of songs stored on the phone to the page as
 * https://localhost/_mplay3r_art/<media id>?s=<px>, so the UI can use plain
 * <img> tags for them, the same as for covers from a library server.
 */
public class ArtWebViewClient extends BridgeWebViewClient {
    private static final String PREFIX = "/_mplay3r_art/";

    private final Bridge bridge;

    public ArtWebViewClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getPath();
        if (path != null && path.startsWith(PREFIX) && "localhost".equals(url.getHost())) {
            return art(path.substring(PREFIX.length()), url.getQueryParameter("s"));
        }
        return super.shouldInterceptRequest(view, request);
    }

    private WebResourceResponse art(String idText, String sizeText) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "max-age=86400");
        headers.put("Access-Control-Allow-Origin", "*");
        try {
            long id = Long.parseLong(idText);
            int size = sizeText != null ? Math.max(64, Math.min(1024, Integer.parseInt(sizeText))) : 320;
            if (Build.VERSION.SDK_INT < 29) return notFound(headers);
            Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id);
            Bitmap bmp = bridge.getContext().getContentResolver().loadThumbnail(uri, new Size(size, size), null);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 88, out);
            return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new ByteArrayInputStream(out.toByteArray()));
        } catch (Exception e) {
            return notFound(headers);
        }
    }

    private static WebResourceResponse notFound(Map<String, String> headers) {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
    }
}
