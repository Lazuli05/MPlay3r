package app.mplay3r;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

/**
 * Lists the music stored on the phone, from Android's media index (so no
 * folder walking or tag parsing is needed here).
 */
@CapacitorPlugin(
    name = "MLibrary",
    permissions = {
        @Permission(alias = "audio", strings = { Manifest.permission.READ_MEDIA_AUDIO }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class LibraryPlugin extends Plugin {

    private String alias() {
        return Build.VERSION.SDK_INT >= 33 ? "audio" : "storage";
    }

    @PluginMethod
    public void permission(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", getPermissionState(alias()) == PermissionState.GRANTED);
        call.resolve(o);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState(alias()) == PermissionState.GRANTED) {
            permission(call);
        } else {
            requestPermissionForAlias(alias(), call, "permissionDone");
        }
    }

    @PermissionCallback
    private void permissionDone(PluginCall call) {
        permission(call);
    }

    @PluginMethod
    public void scan(PluginCall call) {
        if (getPermissionState(alias()) != PermissionState.GRANTED) {
            call.reject("no permission to read music", "PERMISSION");
            return;
        }
        getBridge().execute(() -> {
            try {
                call.resolve(query());
            } catch (Exception e) {
                call.reject("could not read the media index: " + e.getMessage());
            }
        });
    }

    private JSObject query() {
        ContentResolver cr = getContext().getContentResolver();
        Uri base = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        boolean q = Build.VERSION.SDK_INT >= 29;
        boolean r = Build.VERSION.SDK_INT >= 30;
        String[] cols = {
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.ALBUM,
            "album_artist",
            MediaStore.Audio.Media.TRACK,
            MediaStore.Audio.Media.YEAR,
            MediaStore.Audio.Media.DURATION,
            MediaStore.Audio.Media.DATE_MODIFIED,
            MediaStore.Audio.Media.SIZE,
            MediaStore.Audio.Media.DISPLAY_NAME,
            q ? MediaStore.Audio.Media.RELATIVE_PATH : MediaStore.Audio.Media.DATA,
            r ? MediaStore.Audio.Media.GENRE : MediaStore.Audio.Media.TITLE,
            r ? MediaStore.Audio.Media.DISC_NUMBER : MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.MIME_TYPE,
        };
        JSArray tracks = new JSArray();
        String where = MediaStore.Audio.Media.IS_MUSIC + " != 0";
        try (Cursor c = cr.query(base, cols, where, null, null)) {
            if (c != null) {
                while (c.moveToNext()) {
                    long id = c.getLong(0);
                    String name = c.getString(10);
                    String folder = c.getString(11);
                    if (name == null) continue;
                    if (folder == null) folder = "";
                    if (!q) {
                        // Older Android: DATA is the full path; keep what's under the storage root.
                        int i = folder.lastIndexOf('/');
                        folder = i >= 0 ? folder.substring(0, i + 1) : "";
                        folder = folder.replaceFirst("^/storage/[^/]+/(\\d+/)?", "");
                    }
                    if (!folder.isEmpty() && !folder.endsWith("/")) folder += "/";
                    int trackField = c.isNull(5) ? 0 : c.getInt(5);
                    int disc = trackField >= 1000 ? trackField / 1000 : 0;
                    int trackNo = trackField % 1000;
                    if (r && !c.isNull(13)) {
                        Integer d = leadingInt(c.getString(13));
                        if (d != null) disc = d;
                    }
                    JSObject t = new JSObject();
                    t.put("mediaId", id);
                    t.put("uri", ContentUris.withAppendedId(base, id).toString());
                    t.put("path", "phone:/" + folder + name);
                    t.put("title", c.getString(1));
                    t.put("artist", unknownToNull(c.getString(2)));
                    t.put("album", unknownToNull(c.getString(3)));
                    t.put("albumArtist", c.getColumnIndex("album_artist") >= 0 ? c.getString(4) : null);
                    t.put("trackNo", trackNo > 0 ? trackNo : JSONObject.NULL);
                    t.put("discNo", disc > 0 ? disc : JSONObject.NULL);
                    t.put("year", c.isNull(6) || c.getInt(6) <= 0 ? JSONObject.NULL : c.getInt(6));
                    t.put("genre", r ? c.getString(12) : null);
                    t.put("duration", c.getLong(7) / 1000.0);
                    t.put("mtime", c.getLong(8) * 1000);
                    t.put("size", c.getLong(9));
                    t.put("mime", c.getString(14));
                    tracks.put(t);
                }
            }
        }
        JSObject out = new JSObject();
        out.put("tracks", tracks);
        return out;
    }

    private static String unknownToNull(String s) {
        return s == null || s.isEmpty() || "<unknown>".equals(s) ? null : s;
    }

    private static Integer leadingInt(String s) {
        if (s == null) return null;
        int i = 0;
        while (i < s.length() && Character.isDigit(s.charAt(i))) i++;
        if (i == 0) return null;
        try { return Integer.parseInt(s.substring(0, i)); } catch (NumberFormatException e) { return null; }
    }
}
