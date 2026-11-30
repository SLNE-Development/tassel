// The audio track of a video export: mixed PCM encoded with WebCodecs (AAC for MP4, Opus for WebM and as
// the MP4 fallback) before the pictures, so the muxers can interleave it with them.

export interface EncodedAudio {
  /** Muxer codec names. */
  mp4: 'aac' | 'opus';
  webm: 'A_OPUS';
  name: 'AAC' | 'Opus';
  sampleRate: number;
  numberOfChannels: number;
  chunks: { chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }[];
  /** Why another codec than the format's usual one was used, or null. */
  note: string | null;
}

/** Encodes planar PCM; tries AAC then Opus for MP4, Opus for WebM. Rejects when neither is available. */
export async function encodeAudio(audio: { sampleRate: number; channels: readonly Float32Array[] }, format: 'mp4' | 'webm'): Promise<EncodedAudio> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') throw new Error('This system has no audio encoder (WebCodecs), so the video cannot get its sound');
  const numberOfChannels = audio.channels.length;
  const candidates = format === 'mp4' ? (['mp4a.40.2', 'opus'] as const) : (['opus'] as const);
  for (const codec of candidates) {
    const config: AudioEncoderConfig = { codec, sampleRate: audio.sampleRate, numberOfChannels, bitrate: 160_000 };
    let supported = false;
    try {
      supported = (await AudioEncoder.isConfigSupported(config)).supported === true;
    } catch {
      supported = false;
    }
    if (!supported) continue;
    const chunks: EncodedAudio['chunks'] = [];
    let failure: Error | null = null;
    const encoder = new AudioEncoder({
      output: (chunk, meta) => chunks.push({ chunk, meta }),
      error: (error) => {
        failure ??= new Error(`The audio encoder failed: ${error.message}`);
      },
    });
    encoder.configure(config);
    const length = audio.channels[0]?.length ?? 0;
    const block = 4096;
    for (let start = 0; start < length; start += block) {
      const frames = Math.min(block, length - start);
      const data = new Float32Array(frames * numberOfChannels);
      audio.channels.forEach((channel, c) => data.set(channel.subarray(start, start + frames), c * frames));
      const piece = new AudioData({ format: 'f32-planar', sampleRate: audio.sampleRate, numberOfFrames: frames, numberOfChannels, timestamp: Math.round((start * 1e6) / audio.sampleRate), data });
      encoder.encode(piece);
      piece.close();
      if (failure) break;
    }
    await encoder.flush();
    encoder.close();
    if (failure) throw failure;
    const aac = codec === 'mp4a.40.2';
    return {
      mp4: aac ? 'aac' : 'opus',
      webm: 'A_OPUS',
      name: aac ? 'AAC' : 'Opus',
      sampleRate: audio.sampleRate,
      numberOfChannels,
      chunks,
      note: format === 'mp4' && !aac ? 'This system has no AAC encoder, so the sound of the MP4 file was encoded as Opus; current players read it, some editing programs expect AAC.' : null,
    };
  }
  throw new Error(`No audio encoder for ${format === 'mp4' ? 'AAC or Opus' : 'Opus'} is available on this system. Render without audio (audio: false) or try the other format.`);
}
