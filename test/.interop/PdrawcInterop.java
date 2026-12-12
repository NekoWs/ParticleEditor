import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.EdECPoint;
import java.security.spec.EdECPublicKeySpec;
import java.security.spec.NamedParameterSpec;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.Inflater;
import java.util.zip.InflaterInputStream;

/** 独立验证 Node(WebCrypto) 生成的 .pdrawc：签名验签 + 二进制布局解析。 */
public class PdrawcInterop {
    private static final byte[] MAGIC = {0x50, 0x44, 0x43, 0x31};
    private static final int VERSION = 24;

    public static void main(String[] args) throws Exception {
        Path bin = Paths.get(args[0]);
        Path exp = Paths.get(args[1]);
        byte[] file = Files.readAllBytes(bin);
        Map<String, String> expected = readKv(exp);
        Map<String, String> actual = new LinkedHashMap<>();

        actual.put("fileLength", String.valueOf(file.length));

        byte[] unsigned = Arrays.copyOfRange(file, 0, file.length - 64);
        byte[] signature = Arrays.copyOfRange(file, file.length - 64, file.length);
        byte[] pub = readPub(unsigned);
        boolean ok = verify(pub, unsigned, signature);
        actual.put("verify", ok ? "true" : "false");
        if (!ok) {
            dump(actual, expected);
            System.out.println("FAIL: signature verification failed");
            System.exit(1);
        }

        ByteReader header = new ByteReader(unsigned);
        byte[] magic = header.bytes(4);
        actual.put("magic", Arrays.equals(magic, MAGIC) ? "PDC1" : "BAD");
        int version = header.varint();
        actual.put("version", String.valueOf(version));
        header.bytes(32); // pubkey

        // v17：body 一律 raw-deflate 压缩（编辑器端 decodePdrawc 同款）
        byte[] bodyBytes = inflateRaw(header.remainingBytes());
        ByteReader r = new ByteReader(bodyBytes);

        actual.put("loop", String.valueOf(r.u8()));

        int texCount = r.varint();
        actual.put("texCount", String.valueOf(texCount));
        String tex0Name = "";
        int tex0PngLen = 0;
        for (int i = 0; i < texCount; i++) {
            String name = r.str();
            int pngLen = r.varint();
            r.bytes(pngLen);
            if (i == 0) { tex0Name = name; tex0PngLen = pngLen; }
        }
        actual.put("tex0Name", tex0Name);
        actual.put("tex0PngLen", String.valueOf(tex0PngLen));

        int particleCount = r.varint();
        actual.put("particleCount", String.valueOf(particleCount));
        for (int i = 0; i < particleCount; i++) {
            r.bytes(4);
            r.f32(); r.f32(); r.f32();
            int flags = r.u8();
            r.u8();
            r.f32(); r.f32(); r.f32();
            r.f32(); r.f32(); r.f32();
            r.varint();
            if ((flags & 8) != 0) r.varint();
            if ((flags & 4) != 0) { r.str(); r.varint(); }
            if ((flags & 2) != 0) readUV(r);
            if (version >= 19) actual.put("particle" + i + "render", readRenderOptions(r, version));
        }

        int groupCount = r.varint();
        actual.put("groupCount", String.valueOf(groupCount));
        StringBuilder members = new StringBuilder();
        for (int i = 0; i < groupCount; i++) {
            int gflags = r.u8();
            if (i == 0) actual.put("group0flags", String.valueOf(gflags));
            int n = r.varint();
            for (int j = 0; j < n; j++) {
                int m = r.varint();
                if (i == 0) { if (j > 0) members.append(','); members.append(m); }
            }
        }
        actual.put("group0members", members.toString());

        int guvCount = r.varint();
        actual.put("groupUVCount", String.valueOf(guvCount));
        for (int i = 0; i < guvCount; i++) { r.varint(); readUV(r); }

        int fxCount = r.varint();
        actual.put("fxCount", String.valueOf(fxCount));
        int fx0seed = 0, fx0blend = 0, fx0varCount = 0;
        String fx0source = "", fx0var0name = "";
        int fx0var0kfCount = 0;
        for (int i = 0; i < fxCount; i++) {
            r.f32(); r.f32(); r.f32();
            String source = r.str();
            int seed = r.varint();
            r.varint(); // duration
            r.varint(); // st
            int flags = r.u8();
            if ((flags & 1) != 0) { r.str(); r.varint(); }
            if ((flags & 2) != 0) readUV(r);
            int varCount = r.varint();
            for (int j = 0; j < varCount; j++) {
                String name = r.str();
                r.f32();
                int kfCount = readKfCount(r);
                if (i == 0 && j == 0) { fx0var0name = name; fx0var0kfCount = kfCount; }
            }
            if (version >= 19) actual.put("fx" + i + "render", readRenderOptions(r, version));
            if (i == 0) { fx0source = source; fx0seed = seed; fx0blend = flags; fx0varCount = varCount; }
        }
        actual.put("fx0source", fx0source);
        actual.put("fx0seed", String.valueOf(fx0seed));
        actual.put("fx0blend", String.valueOf(fx0blend));
        actual.put("fx0varCount", String.valueOf(fx0varCount));
        actual.put("fx0var0name", fx0var0name);
        actual.put("fx0var0kfCount", String.valueOf(fx0var0kfCount));

        // 摄像机（v6+）：id/name/pos/target/roll/fov/flags
        int camCount = r.varint();
        actual.put("camCount", String.valueOf(camCount));
        String cam0id = "";
        for (int i = 0; i < camCount; i++) {
            String id = r.str();
            r.str();
            r.f32(); r.f32(); r.f32();
            r.f32(); r.f32(); r.f32();
            r.f32(); r.f32();
            r.u8();
            if (i == 0) cam0id = id;
        }
        actual.put("cam0id", cam0id);

        // 文字对象（v15+）
        int textCount = r.varint();
        actual.put("textCount", String.valueOf(textCount));
        String text0id = "";
        int text0charCount = 0;
        String text0char0particles = "";
        for (int i = 0; i < textCount; i++) {
            String id = r.str();
            r.str(); r.str(); r.str();
            r.varint(); r.str();
            r.bytes(4);
            int flags = r.u8();
            if ((flags & 2) != 0) { r.bytes(4); r.varint(); }
            r.u8();
            r.f32(); r.f32();
            r.varint();
            if ((flags & 4) != 0) r.varint();
            int charCount = r.varint();
            for (int c = 0; c < charCount; c++) {
                r.varint(); r.varint();
                r.f32(); r.f32(); r.f32();
                r.f32(); r.f32();
                int pn = r.varint();
                StringBuilder ids = new StringBuilder();
                for (int k = 0; k < pn; k++) {
                    int ix = r.varint();
                    if (k > 0) ids.append(',');
                    ids.append(ix);
                }
                if (i == 0 && c == 0) text0char0particles = ids.toString();
            }
            if (i == 0) { text0id = id; text0charCount = charCount; }
        }
        actual.put("text0id", text0id);
        actual.put("text0charCount", String.valueOf(text0charCount));
        actual.put("text0char0particles", text0char0particles);

        // 音频对象（v16+；v18 起带可关键帧的播放属性）
        int audioCount = r.varint();
        actual.put("audioCount", String.valueOf(audioCount));
        String audio0id = "";
        int audio0fmt = 0;
        long audio0vol = 0, audio0speed = 0, audio0pan = 0, audio0fadeIn = 0, audio0fadeOut = 0;
        for (int i = 0; i < audioCount; i++) {
            String id = r.str();
            r.str();
            int fmt = r.u8();
            r.varint(); r.varint();
            float vol = r.f32();
            float speed = r.f32();
            float pan = r.f32();
            int fadeIn = r.varint();
            int fadeOut = r.varint();
            int hopCount = r.varint();
            r.f32(); r.f32(); r.f32();
            int beatCount = r.varint();
            for (int b = 0; b < beatCount; b++) r.varint();
            int dataLen = r.varint();
            r.bytes(dataLen);
            if (hopCount > 0) {
                r.bytes(hopCount * 2); r.bytes(hopCount * 2); r.bytes(hopCount * 2);
                r.bytes(hopCount); r.bytes(hopCount); r.bytes(hopCount * 16);
            }
            if (i == 0) {
                audio0id = id; audio0fmt = fmt;
                // 浮点用「×1000 取整」比较：避免两端数字转字符串的格式差异
                audio0vol = Math.round(vol * 1000);
                audio0speed = Math.round(speed * 1000);
                audio0pan = Math.round(pan * 1000);
                audio0fadeIn = fadeIn;
                audio0fadeOut = fadeOut;
            }
        }
        actual.put("audio0id", audio0id);
        actual.put("audio0fmt", String.valueOf(audio0fmt));
        actual.put("audio0vol", String.valueOf(audio0vol));
        actual.put("audio0speed", String.valueOf(audio0speed));
        actual.put("audio0pan", String.valueOf(audio0pan));
        actual.put("audio0fadeIn", String.valueOf(audio0fadeIn));
        actual.put("audio0fadeOut", String.valueOf(audio0fadeOut));

        int trackCount = r.varint();
        actual.put("trackCount", String.valueOf(trackCount));
        int t0pr = 0, t0mode = 0, t0idCount = 0, t0kfCount = 0;
        int t1ref0kind = -1, t1ref1kind = -1;
        int t2pr = -1, t2ref0kind = -1, t2idCount = 0, t2kfCount = 0;
        for (int i = 0; i < trackCount; i++) {
            int pr = r.u8();
            int mode = r.u8();
            int idCount = r.varint();
            for (int j = 0; j < idCount; j++) {
                int kind = r.u8();
                r.varint();
                if (i == 1 && j == 0) t1ref0kind = kind;
                if (i == 1 && j == 1) t1ref1kind = kind;
                if (i == 2 && j == 0) t2ref0kind = kind;
            }
            int kfCount = readTrackKf(r);
            if (i == 0) { t0pr = pr; t0mode = mode; t0idCount = idCount; t0kfCount = kfCount; }
            if (i == 2) { t2pr = pr; t2idCount = idCount; t2kfCount = kfCount; }
        }
        actual.put("track0pr", String.valueOf(t0pr));
        actual.put("track0mode", String.valueOf(t0mode));
        actual.put("track0idCount", String.valueOf(t0idCount));
        actual.put("track0kfCount", String.valueOf(t0kfCount));
        actual.put("track1ref0kind", String.valueOf(t1ref0kind));
        actual.put("track1ref1kind", String.valueOf(t1ref1kind));
        actual.put("track2pr", String.valueOf(t2pr));
        actual.put("track2ref0kind", String.valueOf(t2ref0kind));
        actual.put("track2idCount", String.valueOf(t2idCount));
        actual.put("track2kfCount", String.valueOf(t2kfCount));

        actual.put("remaining", String.valueOf(r.remaining()));

        dump(actual, expected);

        boolean allPass = true;
        for (String key : expected.keySet()) {
            String a = actual.get(key);
            String e = expected.get(key);
            boolean pass = e.equals(a);
            if (!pass) allPass = false;
            System.out.println((pass ? "PASS " : "FAIL ") + key + " expected=" + e + " actual=" + a);
        }
        System.out.println(allPass ? "INTEROP OK" : "INTEROP FAIL");
        if (!allPass) System.exit(1);
    }

    private static byte[] readPub(byte[] unsigned) {
        ByteReader r = new ByteReader(unsigned);
        if (!Arrays.equals(r.bytes(4), MAGIC)) return null;
        int v = r.varint();
        if (v != VERSION) return null;
        return r.bytes(32);
    }

    private static boolean verify(byte[] pub, byte[] unsigned, byte[] signature) {
        try {
            KeyFactory kf = KeyFactory.getInstance("Ed25519");
            EdECPoint point = decodePoint(pub);
            var key = kf.generatePublic(new EdECPublicKeySpec(NamedParameterSpec.ED25519, point));
            Signature verifier = Signature.getInstance("Ed25519");
            verifier.initVerify(key);
            verifier.update(unsigned);
            return verifier.verify(signature);
        } catch (Exception e) {
            return false;
        }
    }

    private static EdECPoint decodePoint(byte[] raw) {
        boolean xOdd = (raw[31] & 0x80) != 0;
        byte[] y = raw.clone();
        y[31] = (byte) (y[31] & 0x7f);
        // little-endian -> big-endian for BigInteger
        byte[] big = new byte[32];
        for (int i = 0; i < 32; i++) big[i] = y[31 - i];
        return new EdECPoint(xOdd, new BigInteger(1, big));
    }

    private static byte[] inflateRaw(byte[] data) throws Exception {
        try (InflaterInputStream in = new InflaterInputStream(new ByteArrayInputStream(data), new Inflater(true))) {
            return in.readAllBytes();
        }
    }

    private static String readRenderOptions(ByteReader r, int version) {
        int flags = r.u8();
        if (flags > (version >= 24 ? 255 : version >= 23 ? 127 : version >= 21 ? 31 : version >= 20 ? 15 : 7)) throw new IllegalArgumentException("invalid render option flags");
        float stretch = (flags & 1) == 0 ? 0 : r.f32();
        float soft = (flags & 2) == 0 ? 0 : r.f32();
        int trail = (flags & 4) == 0 ? 0 : r.u8();
        int sides = (flags & 8) == 0 ? 0 : r.u8();
        String result = flags + ":" + stretch + ":" + soft + ":" + trail + ":" + sides;
        if ((flags & 16) != 0) {
            int style = r.u8();
            if (style > 31) throw new IllegalArgumentException("unknown trail style flags");
            int linger = (style & 1) == 0 ? 0 : r.varint();
            if (linger < 0 || linger > 200) throw new IllegalArgumentException("invalid trail lifetime");
            float tail = (style & 2) == 0 ? 0 : boundedFloat(r, 8);
            float head = (style & 4) == 0 ? 1 : boundedFloat(r, 8);
            String tailColor = (style & 8) == 0 ? "-" : readTrailColor(r);
            String headColor = (style & 16) == 0 ? "-" : readTrailColor(r);
            result += ":" + style + ":" + linger + ":" + tail + ":" + head + ":" + tailColor + ":" + headColor;
        }
        if ((flags & 32) != 0) {
            float[] material = { boundedFloat(r, 16), boundedFloat(r, 32), boundedFloat(r, 1),
                    boundedFloat(r, 1), boundedFloat(r, 8) };
            result += ":" + Arrays.toString(material);
        }
        if ((flags & 64) != 0) {
            String model = r.str();
            if (model.length() > 256 || !model.matches("[a-z0-9_.-]+:[a-z0-9/._-]+")) {
                throw new IllegalArgumentException("invalid model resource identifier");
            }
            result += ":" + model;
        }
        if ((flags & 128) != 0) {
            int geometry = r.u8();
            if (trail == 0 || geometry > 7 || (geometry & 6) == 4) throw new IllegalArgumentException("invalid trail geometry");
            float twist = r.f32();
            if (!Float.isFinite(twist) || Math.abs(twist) > 3600) throw new IllegalArgumentException("invalid trail twist");
            result += ":" + geometry + ":" + twist + ":" + boundedFloat(r, Float.MAX_VALUE);
            if ((geometry & 2) != 0) {
                int size = r.u8();
                if (size < ((geometry & 4) == 0 ? 2 : 3) || size > 16) throw new IllegalArgumentException("invalid trail profile");
                float[] points = new float[size * 2];
                for (int i = 0; i < points.length; i++) points[i] = r.f32();
                result += ":" + Arrays.toString(points);
            }
        }
        return result;
    }

    private static float boundedFloat(ByteReader r, float max) {
        float value = r.f32();
        if (!Float.isFinite(value) || value < 0 || value > max) throw new IllegalArgumentException("invalid render option value");
        return value;
    }

    private static String readTrailColor(ByteReader r) {
        float[] rgba = new float[4];
        for (int i = 0; i < rgba.length; i++) rgba[i] = boundedFloat(r, 1);
        return Arrays.toString(rgba);
    }

    private static void readUV(ByteReader r) {
        r.varint();
        r.u8();
        r.varint(); r.varint();
        r.varint(); r.varint();
        r.varint(); r.varint();
        r.varint(); r.varint();
        r.f32();
        r.varint();
        r.u8();
        int flags = r.u8();
        if ((flags & 1) != 0) r.str();
        if ((flags & 2) != 0) r.str();
        if ((flags & 4) != 0) r.str();
        if ((flags & 8) != 0) r.str();
        if ((flags & 16) != 0) r.str();
        if ((flags & 32) != 0) r.str();
        if ((flags & 64) != 0) r.str();
        if ((flags & 128) != 0) r.str();
    }

    private static int readKfCount(ByteReader r) {
        int n = r.varint();
        for (int i = 0; i < n; i++) { r.varint(); r.f32(); readEasing(r); }
        return n;
    }

    private static int readTrackKf(ByteReader r) {
        int n = r.varint();
        for (int i = 0; i < n; i++) { r.varint(); r.f32(); readEasing(r); }
        return n;
    }

    private static void readEasing(ByteReader r) {
        int tag = r.u8();
        if (tag == 0) r.varint();
        else if (tag == 1) { r.f32(); r.f32(); r.f32(); r.f32(); }
        else if (tag == 2) { /* EASING_NONE：阶跃，无附加数据 */ }
        else throw new IllegalArgumentException("bad easing tag " + tag);
    }

    private static Map<String, String> readKv(Path p) throws IOException {
        Map<String, String> m = new LinkedHashMap<>();
        String lastKey = null;
        for (String line : Files.readAllLines(p, StandardCharsets.UTF_8)) {
            int eq = line.indexOf('=');
            if (eq >= 0) {
                lastKey = line.substring(0, eq);
                m.put(lastKey, line.substring(eq + 1));
            } else if (lastKey != null && !line.isBlank()) {
                // 多行值（如脚本源码里的换行）：并回上一条
                m.put(lastKey, m.get(lastKey) + "\n" + line);
            }
        }
        return m;
    }

    private static void dump(Map<String, String> actual, Map<String, String> expected) {
        // no-op; comparison printed in main
    }

    private static final class ByteReader {
        private final ByteBuffer buf;
        ByteReader(byte[] bytes) { this.buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN); }
        int u8() { return buf.get() & 0xff; }
        int remaining() { return buf.remaining(); }
        byte[] remainingBytes() { return bytes(buf.remaining()); }
        byte[] bytes(int n) {
            if (n < 0 || n > buf.remaining()) throw new IllegalArgumentException("truncated");
            byte[] out = new byte[n];
            buf.get(out);
            return out;
        }
        float f32() { return buf.getFloat(); }
        int varint() {
            long result = 0;
            int shift = 0;
            while (true) {
                int b = u8();
                result |= (long) (b & 0x7f) << shift;
                if ((b & 0x80) == 0) break;
                shift += 7;
                if (shift > 35) throw new IllegalArgumentException("varint overflow");
            }
            if (result > Integer.MAX_VALUE) throw new IllegalArgumentException("varint too large");
            return (int) result;
        }
        String str() {
            int n = varint();
            return new String(bytes(n), StandardCharsets.UTF_8);
        }
    }
}
