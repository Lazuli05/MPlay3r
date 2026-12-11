package app.mplay3r;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Keeps the last second of decoded audio (mono) and turns the newest 2048
 * samples into log-spaced band levels 0..1, the same way the desktop engine
 * does (engine/src/spectrum.rs), so visualizers look alike on both.
 */
@OptIn(markerClass = UnstableApi.class)
public final class SpectrumTap implements TeeAudioProcessor.AudioBufferSink {
    static final int FFT_SIZE = 2048;
    private static final double MIN_HZ = 30.0;
    private static final double MAX_HZ = 16000.0;
    private static final double FLOOR_DB = 70.0;
    /** Audio reaches the tee this long before it is heard (the output buffer). */
    private static final double LATENCY_SECS = 0.12;

    private final float[] ring = new float[1 << 18];
    private long written = 0;
    private int sampleRate = 0;
    private int channels = 0;
    private int encoding = C.ENCODING_INVALID;

    private final float[] window = new float[FFT_SIZE];
    private final float windowSum;
    private final float[] re = new float[FFT_SIZE];
    private final float[] im = new float[FFT_SIZE];

    public SpectrumTap() {
        float sum = 0;
        for (int i = 0; i < FFT_SIZE; i++) {
            window[i] = (float) (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)));
            sum += window[i];
        }
        windowSum = sum;
    }

    @Override
    public synchronized void flush(int sampleRateHz, int channelCount, int encoding) {
        this.sampleRate = sampleRateHz;
        this.channels = channelCount;
        this.encoding = encoding;
        this.written = 0;
    }

    @Override
    public synchronized void handleBuffer(ByteBuffer buffer) {
        if (channels <= 0) return;
        ByteBuffer b = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN);
        int bytesPerSample;
        switch (encoding) {
            case C.ENCODING_PCM_16BIT: bytesPerSample = 2; break;
            case C.ENCODING_PCM_24BIT: bytesPerSample = 3; break;
            case C.ENCODING_PCM_32BIT:
            case C.ENCODING_PCM_FLOAT: bytesPerSample = 4; break;
            case C.ENCODING_PCM_8BIT: bytesPerSample = 1; break;
            default: return;
        }
        int frameBytes = bytesPerSample * channels;
        int mask = ring.length - 1;
        while (b.remaining() >= frameBytes) {
            float sum = 0;
            for (int ch = 0; ch < channels; ch++) sum += read(b, bytesPerSample);
            ring[(int) (written & mask)] = sum / channels;
            written++;
        }
    }

    private float read(ByteBuffer b, int bytes) {
        switch (encoding) {
            case C.ENCODING_PCM_16BIT: return b.getShort() / 32768f;
            case C.ENCODING_PCM_24BIT: {
                int v = (b.get() & 0xff) | ((b.get() & 0xff) << 8) | (b.get() << 16);
                return v / 8388608f;
            }
            case C.ENCODING_PCM_32BIT: return b.getInt() / 2147483648f;
            case C.ENCODING_PCM_FLOAT: return b.getFloat();
            case C.ENCODING_PCM_8BIT: return ((b.get() & 0xff) - 128) / 128f;
            default: b.position(b.position() + bytes); return 0;
        }
    }

    /** Band levels 0..1 for what is being heard now. */
    public double[] bands(int count) {
        double[] out = new double[count];
        int rate;
        synchronized (this) {
            rate = sampleRate;
            long end = written - (long) (LATENCY_SECS * rate);
            if (rate <= 0 || end < FFT_SIZE) return out;
            int mask = ring.length - 1;
            long start = end - FFT_SIZE;
            for (int i = 0; i < FFT_SIZE; i++) {
                re[i] = ring[(int) ((start + i) & mask)] * window[i];
                im[i] = 0;
            }
        }
        fft(re, im);
        double binHz = (double) rate / FFT_SIZE;
        double maxHz = Math.min(MAX_HZ, rate / 2.0);
        int lastBin = FFT_SIZE / 2 - 1;
        double norm = 2.0 / windowSum;
        for (int band = 0; band < count; band++) {
            double lo = MIN_HZ * Math.pow(maxHz / MIN_HZ, (double) band / count);
            double hi = MIN_HZ * Math.pow(maxHz / MIN_HZ, (double) (band + 1) / count);
            int kLo = clamp((int) Math.floor(lo / binHz), 1, lastBin);
            int kHi = clamp((int) Math.ceil(hi / binHz), kLo + 1, lastBin + 1);
            double peak = 0;
            for (int k = kLo; k < kHi; k++) peak = Math.max(peak, Math.hypot(re[k], im[k]));
            double db = 20 * Math.log10(peak * norm + 1e-12);
            out[band] = Math.max(0, Math.min(1, (db + FLOOR_DB) / FLOOR_DB));
        }
        return out;
    }

    private static int clamp(int v, int lo, int hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    /** In-place iterative radix-2 FFT. */
    private static void fft(float[] re, float[] im) {
        int n = re.length;
        for (int i = 1, j = 0; i < n; i++) {
            int bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                float t = re[i]; re[i] = re[j]; re[j] = t;
                t = im[i]; im[i] = im[j]; im[j] = t;
            }
        }
        for (int len = 2; len <= n; len <<= 1) {
            double ang = -2 * Math.PI / len;
            float wr = (float) Math.cos(ang), wi = (float) Math.sin(ang);
            for (int i = 0; i < n; i += len) {
                float cr = 1, ci = 0;
                for (int k = 0; k < len / 2; k++) {
                    int a = i + k, b = a + len / 2;
                    float xr = re[b] * cr - im[b] * ci;
                    float xi = re[b] * ci + im[b] * cr;
                    re[b] = re[a] - xr; im[b] = im[a] - xi;
                    re[a] += xr; im[a] += xi;
                    float nr = cr * wr - ci * wi;
                    ci = cr * wi + ci * wr;
                    cr = nr;
                }
            }
        }
    }
}
