package app.mplay3r;

import android.content.Context;

import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;

/**
 * The one player for the whole app. The UI (through PlayerPlugin) and the
 * background service (PlaybackService) share it, so playback carries on with
 * the screen off and the lock screen controls the same queue.
 */
@OptIn(markerClass = UnstableApi.class)
public final class PlayerHolder {
    private static ExoPlayer player;
    private static SpectrumTap tap;

    private PlayerHolder() {}

    public static synchronized ExoPlayer get(Context context) {
        if (player != null) return player;
        Context app = context.getApplicationContext();
        tap = new SpectrumTap();
        DefaultRenderersFactory renderers = new DefaultRenderersFactory(app) {
            @Override
            protected AudioSink buildAudioSink(Context c, boolean enableFloatOutput, boolean enableAudioTrackPlaybackParams) {
                // The tee copies decoded PCM to the spectrum analyser on its way to the speaker.
                return new DefaultAudioSink.Builder(c)
                        .setEnableFloatOutput(enableFloatOutput)
                        .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                        .setAudioProcessors(new AudioProcessor[] { new TeeAudioProcessor(tap) })
                        .build();
            }
        };
        AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build();
        player = new ExoPlayer.Builder(app, renderers)
                .setAudioAttributes(attributes, /* handleAudioFocus= */ true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build();
        return player;
    }

    public static synchronized SpectrumTap tap() {
        return tap;
    }
}
