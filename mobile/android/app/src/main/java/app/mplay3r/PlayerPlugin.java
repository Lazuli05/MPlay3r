package app.mplay3r;

import android.content.ComponentName;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * The phone's playback engine, as the UI sees it. Mirrors the desktop
 * engine's commands (setQueue, setUpcoming, play, next, seek...) and pushes
 * "status" and "spectrum" events shaped like the desktop's.
 */
@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "MPlayer")
public class PlayerPlugin extends Plugin {
    private static final int SPECTRUM_BANDS = 64;
    private static final double RESTART_THRESHOLD_SECS = 3.0;

    private ExoPlayer player;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ListenableFuture<MediaController> controller;
    private boolean spectrumOn = false;
    private String error = null;

    private final Runnable statusTick = new Runnable() {
        @Override
        public void run() {
            pushStatus();
            if (player != null && player.isPlaying()) main.postDelayed(this, 100);
        }
    };

    private final Runnable spectrumTick = new Runnable() {
        @Override
        public void run() {
            if (!spectrumOn || player == null || !player.isPlaying()) return;
            SpectrumTap tap = PlayerHolder.tap();
            if (tap != null && hasListeners("spectrum")) {
                double[] bands = tap.bands(SPECTRUM_BANDS);
                JSArray arr = new JSArray();
                for (double b : bands) {
                    try { arr.put(Math.round(b * 1000) / 1000.0); } catch (JSONException ignored) { }
                }
                JSObject o = new JSObject();
                o.put("bands", arr);
                notifyListeners("spectrum", o);
            }
            main.postDelayed(this, 33);
        }
    };

    @Override
    public void load() {
        player = PlayerHolder.get(getContext());
        player.addListener(new Player.Listener() {
            @Override
            public void onEvents(@NonNull Player p, @NonNull Player.Events events) {
                main.removeCallbacks(statusTick);
                main.post(statusTick);
                if (events.contains(Player.EVENT_IS_PLAYING_CHANGED) && p.isPlaying()) startSpectrum();
            }

            @Override
            public void onMediaItemTransition(MediaItem item, int reason) {
                error = null;
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException e) {
                error = e.getMessage() != null ? e.getMessage() : e.getErrorCodeName();
                // Like the desktop engine: skip a track that can't be played.
                if (player.hasNextMediaItem()) {
                    player.seekToNextMediaItem();
                    player.prepare();
                    player.play();
                }
                pushStatus();
            }
        });
        // Binding the session service keeps playback alive in the background
        // and shows the media notification while playing.
        SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), PlaybackService.class));
        controller = new MediaController.Builder(getContext(), token).buildAsync();
    }

    @Override
    protected void handleOnDestroy() {
        main.removeCallbacksAndMessages(null);
        if (controller != null) MediaController.releaseFuture(controller);
    }

    // ---- queue ----

    private List<MediaItem> items(PluginCall call) throws JSONException {
        JSArray arr = call.getArray("items", new JSArray());
        List<MediaItem> out = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.getJSONObject(i);
            MediaMetadata.Builder md = new MediaMetadata.Builder()
                    .setTitle(o.optString("title", null))
                    .setArtist(o.optString("artist", null))
                    .setAlbumTitle(o.optString("album", null));
            String art = o.optString("art", "");
            if (!art.isEmpty()) md.setArtworkUri(Uri.parse(art));
            out.add(new MediaItem.Builder()
                    .setMediaId(o.getString("id"))
                    .setUri(o.getString("uri"))
                    .setMediaMetadata(md.build())
                    .build());
        }
        return out;
    }

    @PluginMethod
    public void setQueue(PluginCall call) {
        main.post(() -> {
            try {
                List<MediaItem> list = items(call);
                int start = Math.max(0, Math.min(call.getInt("start", 0), Math.max(0, list.size() - 1)));
                boolean wasPlaying = player.getPlayWhenReady();
                if (list.isEmpty()) {
                    player.clearMediaItems();
                } else {
                    player.setMediaItems(list, start, 0);
                    player.prepare();
                    player.setPlayWhenReady(wasPlaying);
                }
                call.resolve();
            } catch (JSONException e) {
                call.reject("bad queue: " + e.getMessage());
            }
        });
    }

    /** Replaces everything after the current track, without interrupting it. */
    @PluginMethod
    public void setUpcoming(PluginCall call) {
        main.post(() -> {
            try {
                List<MediaItem> list = items(call);
                if (player.getMediaItemCount() == 0 || player.getPlaybackState() == Player.STATE_ENDED) {
                    player.setMediaItems(list, 0, 0);
                    player.prepare();
                    call.resolve();
                    return;
                }
                int cur = player.getCurrentMediaItemIndex();
                int count = player.getMediaItemCount();
                if (cur + 1 < count) player.removeMediaItems(cur + 1, count);
                player.addMediaItems(list);
                call.resolve();
            } catch (JSONException e) {
                call.reject("bad queue: " + e.getMessage());
            }
        });
    }

    // ---- transport ----

    private void restartIfEnded() {
        if (player.getPlaybackState() == Player.STATE_ENDED || player.getPlaybackState() == Player.STATE_IDLE) {
            if (player.getMediaItemCount() == 0) return;
            if (player.getPlaybackState() == Player.STATE_ENDED) player.seekTo(player.getCurrentMediaItemIndex(), 0);
            player.prepare();
        }
    }

    @PluginMethod
    public void play(PluginCall call) {
        main.post(() -> { restartIfEnded(); player.play(); call.resolve(); });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        main.post(() -> { player.pause(); call.resolve(); });
    }

    @PluginMethod
    public void toggle(PluginCall call) {
        main.post(() -> {
            if (player.isPlaying() || (player.getPlayWhenReady() && player.getPlaybackState() == Player.STATE_BUFFERING)) {
                player.pause();
            } else {
                restartIfEnded();
                player.play();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> { player.pause(); player.stop(); call.resolve(); pushStatus(); });
    }

    @PluginMethod
    public void next(PluginCall call) {
        main.post(() -> {
            if (player.hasNextMediaItem()) player.seekToNextMediaItem();
            else { player.pause(); player.stop(); }
            call.resolve();
        });
    }

    @PluginMethod
    public void previous(PluginCall call) {
        main.post(() -> {
            int i = player.getCurrentMediaItemIndex();
            if (player.getCurrentPosition() / 1000.0 > RESTART_THRESHOLD_SECS || i == 0) player.seekTo(0);
            else player.seekTo(i - 1, 0);
            restartIfEnded();
            call.resolve();
        });
    }

    @PluginMethod
    public void jump(PluginCall call) {
        int index = call.getInt("index", 0);
        main.post(() -> {
            if (index >= 0 && index < player.getMediaItemCount()) {
                player.seekTo(index, 0);
                if (player.getPlaybackState() == Player.STATE_IDLE || player.getPlaybackState() == Player.STATE_ENDED) player.prepare();
                player.play();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        double secs = call.getDouble("seconds", 0.0);
        main.post(() -> { player.seekTo((long) (Math.max(0, secs) * 1000)); call.resolve(); });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        double v = call.getDouble("volume", 1.0);
        main.post(() -> { player.setVolume((float) Math.max(0, Math.min(1, v))); call.resolve(); });
    }

    @PluginMethod
    public void setSpectrum(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        main.post(() -> {
            spectrumOn = on;
            if (on) startSpectrum();
            call.resolve();
        });
    }

    private void startSpectrum() {
        main.removeCallbacks(spectrumTick);
        if (spectrumOn) main.post(spectrumTick);
    }

    // ---- status ----

    @PluginMethod
    public void status(PluginCall call) {
        main.post(() -> call.resolve(statusObject()));
    }

    private void pushStatus() {
        if (player != null && hasListeners("status")) notifyListeners("status", statusObject());
    }

    private JSObject statusObject() {
        JSObject s = new JSObject();
        int state = player.getPlaybackState();
        boolean active = player.getMediaItemCount() > 0 && state != Player.STATE_IDLE && state != Player.STATE_ENDED;
        boolean playing = player.isPlaying() || (player.getPlayWhenReady() && state == Player.STATE_BUFFERING);
        MediaItem item = active ? player.getCurrentMediaItem() : null;
        s.put("state", item == null ? "stopped" : playing ? "playing" : "paused");
        s.put("index", item == null ? -1 : player.getCurrentMediaItemIndex());
        s.put("path", item == null ? null : item.mediaId);
        s.put("positionSecs", item == null ? 0 : player.getCurrentPosition() / 1000.0);
        long dur = player.getDuration();
        s.put("durationSecs", item == null || dur == C.TIME_UNSET ? 0 : dur / 1000.0);
        s.put("volume", player.getVolume());
        s.put("error", error);
        Format f = item == null ? null : player.getAudioFormat();
        if (f != null) {
            JSObject fmt = new JSObject();
            String mime = f.sampleMimeType != null ? f.sampleMimeType : "";
            fmt.put("codec", codecName(mime));
            fmt.put("sampleRate", f.sampleRate == Format.NO_VALUE ? 0 : f.sampleRate);
            fmt.put("channels", f.channelCount == Format.NO_VALUE ? 0 : f.channelCount);
            int bits = bitsOf(f.pcmEncoding);
            fmt.put("bitsPerSample", bits > 0 ? bits : JSONObject.NULL);
            s.put("format", fmt);
        } else {
            s.put("format", JSONObject.NULL);
        }
        s.put("output", JSONObject.NULL);
        return s;
    }

    private static String codecName(String mime) {
        switch (mime) {
            case "audio/flac": return "flac";
            case "audio/mpeg": return "mp3";
            case "audio/mp4a-latm": return "aac";
            case "audio/alac": return "alac";
            case "audio/opus": return "opus";
            case "audio/vorbis": return "vorbis";
            case "audio/raw": return "pcm";
            default: return mime.startsWith("audio/") ? mime.substring(6) : mime;
        }
    }

    private static int bitsOf(int encoding) {
        switch (encoding) {
            case C.ENCODING_PCM_8BIT: return 8;
            case C.ENCODING_PCM_16BIT: return 16;
            case C.ENCODING_PCM_24BIT: return 24;
            case C.ENCODING_PCM_32BIT: return 32;
            default: return 0;
        }
    }
}
