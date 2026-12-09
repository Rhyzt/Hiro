use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use rubato::{Fft, FixedSync, Indexing, Resampler};
use tauri::ipc::{Channel, InvokeResponseBody};
use rubato::audioadapter_buffers::direct::SequentialSliceOfVecs;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, Packet};
use symphonia::core::units::TimeBase;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::workspace::read_synchsafe_u32;

const MIN_PCM_SAMPLE_RATE: u32 = 8000;
const MAX_PCM_SAMPLE_RATE: u32 = 192000;
const RESAMPLE_CHUNK_FRAMES: usize = 1024;

// Receives the frames of each decoded packet as (sample rate, left, right) planes.
type FrameSink<'a> = dyn FnMut(u32, &[f32], &[f32]) -> Result<(), String> + 'a;

// Longest silence a single corrupt packet may be replaced with. Real packets
// are a few ms to ~100 ms long; anything longer is a bogus duration.
const MAX_CONCEALED_PACKET_SECONDS: u64 = 1;

// Frames of silence that stand in for a packet that failed to decode: its
// duration (in the track's time base) at `sample_rate`, minus the gapless
// trimming the decoder would have applied. 0 when the duration is unknown.
fn concealed_packet_frames(
    dur: u64,
    trim_start: u32,
    trim_end: u32,
    time_base: Option<TimeBase>,
    sample_rate: u32,
) -> usize {
    let Some(tb) = time_base else {
        return 0;
    };
    if tb.denom == 0 || sample_rate == 0 {
        return 0;
    }
    let frames = (dur as u128 * tb.numer as u128 * sample_rate as u128
        + tb.denom as u128 / 2)
        / tb.denom as u128;
    let cap = sample_rate as u128 * MAX_CONCEALED_PACKET_SECONDS as u128;
    let trimmed = frames
        .min(cap)
        .saturating_sub(trim_start as u128 + trim_end as u128);
    trimmed as usize
}

fn packet_concealed_frames(packet: &Packet, time_base: Option<TimeBase>, sample_rate: u32) -> usize {
    concealed_packet_frames(
        packet.dur(),
        packet.trim_start(),
        packet.trim_end(),
        time_base,
        sample_rate,
    )
}

// Accepted source sample rates. The rate comes from the file: an absurd value
// would size the resampler and the concealment buffer from it (multi-GB).
const MIN_SOURCE_SAMPLE_RATE: u32 = 8_000;
const MAX_SOURCE_SAMPLE_RATE: u32 = 384_000;

fn check_sample_rate(rate: u32) -> Result<(), String> {
    if (MIN_SOURCE_SAMPLE_RATE..=MAX_SOURCE_SAMPLE_RATE).contains(&rate) {
        Ok(())
    } else {
        Err(format!("Unsupported audio sample rate: {rate} Hz."))
    }
}

// Decodes an audio file to stereo f32 planes. With `gapless` the encoder delay and
// padding declared by the file are trimmed (what Chromium/FFmpeg do); without it the
// raw decoder output is returned (what StepMania's libmad decoder produces).
pub fn decode_stereo(
    path: &Path,
    gapless: bool,
) -> Result<(Vec<f32>, Vec<f32>, u32), String> {
    let mut left: Vec<f32> = Vec::new();
    let mut right: Vec<f32> = Vec::new();
    let sample_rate = decode_stereo_blocks(path, gapless, &mut |_rate, l, r| {
        // Fallible growth: a song too large for memory is an error, not an abort
        left.try_reserve(l.len())
            .and_then(|_| right.try_reserve(r.len()))
            .map_err(|_| "Not enough memory to decode the audio.".to_string())?;
        left.extend_from_slice(l);
        right.extend_from_slice(r);
        Ok(())
    })?;
    Ok((left, right, sample_rate))
}

// Same decode as `decode_stereo`, but hands every packet's frames to `sink` as it
// goes instead of collecting the whole song. Returns the last reported sample rate.
// An error from `sink` stops the decode and is returned as is.
fn decode_stereo_blocks(
    path: &Path,
    gapless: bool,
    sink: &mut FrameSink,
) -> Result<u32, String> {
    if !path.is_file() {
        return Err(format!(
            "Source audio file not found: {}",
            path.display()
        ));
    }

    let file = File::open(path).map_err(|e| format!("Could not open audio file: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let fmt_opts = FormatOptions {
        enable_gapless: gapless,
        ..Default::default()
    };
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &fmt_opts, &MetadataOptions::default())
        .map_err(|e| format!("Unsupported or unreadable audio format: {e}"))?;

    let mut format = probed.format;
    let track = format
        .default_track()
        .filter(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .or_else(|| {
            format
                .tracks()
                .iter()
                .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        })
        .ok_or_else(|| "No playable audio track found in source file.".to_string())?;

    let track_id = track.id;
    let time_base = track.codec_params.time_base;
    let mut sample_rate = track.codec_params.sample_rate.unwrap_or(44100);
    check_sample_rate(sample_rate)?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("Could not initialize audio decoder: {e}"))?;

    let mut left: Vec<f32> = Vec::new();
    let mut right: Vec<f32> = Vec::new();
    let mut silence: Vec<f32> = Vec::new();
    let mut decoded_any = false;
    let mut concealed_packets = 0usize;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(e) => {
                // Not the end of the file: the rest of the song is lost
                eprintln!(
                    "[hiro] audio decode stopped before the end of {}: {e}",
                    path.display()
                );
                break;
            }
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => {
                // A corrupt packet still lasts its duration: play silence
                // instead, so everything after it keeps its real time
                concealed_packets += 1;
                let frames = packet_concealed_frames(&packet, time_base, sample_rate);
                if frames > 0 {
                    silence.clear();
                    silence.resize(frames, 0.0);
                    sink(sample_rate, &silence, &silence)?;
                }
                continue;
            }
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(e) => return Err(format!("Audio decode error: {e}")),
        };

        let spec = *decoded.spec();
        if spec.rate > 0 {
            check_sample_rate(spec.rate)?;
            sample_rate = spec.rate;
        }
        let channels = spec.channels.count().max(1);

        let buf = sample_buf.get_or_insert_with(|| {
            SampleBuffer::<f32>::new(decoded.capacity() as u64, spec)
        });
        if buf.capacity() < decoded.capacity() * channels {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);

        let interleaved = buf.samples();
        let frames = interleaved.len() / channels;
        left.clear();
        right.clear();
        left.reserve(frames);
        right.reserve(frames);

        if channels == 1 {
            for &s in interleaved {
                left.push(s);
                right.push(s);
            }
        } else {
            for frame in interleaved.chunks_exact(channels) {
                left.push(frame[0]);
                right.push(frame[1]);
            }
        }
        if frames > 0 {
            decoded_any = true;
            sink(sample_rate, &left, &right)?;
        }
    }

    if !decoded_any {
        return Err("Decoded audio stream is empty.".to_string());
    }
    if concealed_packets > 0 {
        eprintln!(
            "[hiro] {concealed_packets} corrupt audio packet(s) replaced with silence in {}",
            path.display()
        );
    }

    Ok(sample_rate)
}

pub fn decode_audio_to_stereo_f32(path: &Path) -> Result<(Vec<f32>, Vec<f32>, u32), String> {
    decode_stereo(path, true)
}

// How the decoded audio is aligned with the chart timeline.
// - Chromium: the same trimming Chromium/FFmpeg applies (the Web Audio default).
// - StepMania: the timeline StepMania/Etterna plays MP3s on, so .sm/.ssc charts need
//   no extra offset. Other formats are not MP3-primed and use the Chromium timeline.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum DecodeProfile {
    Chromium,
    StepMania,
}

impl DecodeProfile {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "chromium" => Ok(Self::Chromium),
            "stepmania" => Ok(Self::StepMania),
            other => Err(format!("Unknown audio decode profile: {other}")),
        }
    }
}

fn is_mp3_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("mp3"))
}

// Whole-clip resampling, kept as the reference the streaming resampler
// (PlaneStream) must match exactly. Only the tests use it.
//
// Resamples one plane to `to_rate`, trimming the resampler delay so the audio
// keeps its exact position in time.
#[cfg(test)]
fn resample_plane(plane: Vec<f32>, from_rate: u32, to_rate: u32) -> Result<Vec<f32>, String> {
    let frames = plane.len();
    let planes = [plane];
    let input = SequentialSliceOfVecs::new(&planes, 1, frames)
        .map_err(|e| format!("Could not prepare audio for resampling: {e:?}"))?;
    let mut resampler = Fft::<f32>::new(
        from_rate as usize,
        to_rate as usize,
        RESAMPLE_CHUNK_FRAMES,
        1,
        FixedSync::Both,
    )
    .map_err(|e| format!("Could not initialize the audio resampler: {e:?}"))?;
    let output = resampler
        .process_all(&input, frames, None)
        .map_err(|e| format!("Audio resampling failed: {e:?}"))?;
    // With a single channel the interleaved output already is the plane
    Ok(output.take_data())
}

// Resamples stereo planes to `to_rate`. Channels are independent, so each one
// runs on its own thread (same per-channel result as one 2-channel resampler).
#[cfg(test)]
fn resample_stereo(
    left: Vec<f32>,
    right: Vec<f32>,
    from_rate: u32,
    to_rate: u32,
) -> Result<(Vec<f32>, Vec<f32>), String> {
    if from_rate == to_rate {
        return Ok((left, right));
    }
    let (out_left, out_right) = std::thread::scope(|scope| {
        let right_job = scope.spawn(move || resample_plane(right, from_rate, to_rate));
        let out_left = resample_plane(left, from_rate, to_rate);
        let out_right = right_job
            .join()
            .unwrap_or_else(|_| Err("Audio resampling thread panicked.".to_string()));
        (out_left, out_right)
    });
    Ok((out_left?, out_right?))
}

// ---------------------------------------------------------------------------
// Streaming decode: the song is decoded, resampled and sent in blocks while it
// is still being decoded, so the IPC transfer overlaps the CPU work.
// ---------------------------------------------------------------------------

// Decoded frames are collected into blocks of this size before resampling
const STREAM_INPUT_BLOCK_FRAMES: usize = 32768;
// Frames per message sent to the frontend (~2 s at 48 kHz). Every message over
// 1 KB costs the webview an extra IPC round trip, so blocks are kept large.
const STREAM_OUTPUT_BLOCK_FRAMES: usize = 96000;
// Header of each streamed chunk: frames in the chunk and its sequence number (u32 LE).
const STREAM_CHUNK_HEADER_BYTES: usize = 8;
const STREAM_CANCELLED: &str = "Audio decode cancelled.";

// Streaming counterpart of `resample_plane`: feeding a plane in any number of
// pieces yields exactly the samples `process_all` returns for the whole plane
// (same chunking, same startup-delay trim, same final length).
struct PlaneStream {
    resampler: Fft<f32>,
    chunk_in: usize,
    out_frames_max: usize,
    ratio: f64,
    // Output frames still to drop (the resampler's startup delay)
    to_trim: usize,
    total_in: usize,
    // Output frames produced after the startup trim
    emitted: usize,
    pending: Vec<f32>,
    in_buf: Vec<Vec<f32>>,
    out_buf: Vec<Vec<f32>>,
}

impl PlaneStream {
    fn new(from_rate: u32, to_rate: u32) -> Result<Self, String> {
        let resampler = Fft::<f32>::new(
            from_rate as usize,
            to_rate as usize,
            RESAMPLE_CHUNK_FRAMES,
            1,
            FixedSync::Both,
        )
        .map_err(|e| format!("Could not initialize the audio resampler: {e:?}"))?;
        let chunk_in = resampler.input_frames_next();
        let out_frames_max = resampler.output_frames_max();
        Ok(Self {
            chunk_in,
            out_frames_max,
            ratio: resampler.resample_ratio(),
            to_trim: resampler.output_delay(),
            total_in: 0,
            emitted: 0,
            pending: Vec::new(),
            in_buf: vec![vec![0.0; chunk_in]],
            out_buf: vec![vec![0.0; out_frames_max]],
            resampler,
        })
    }

    // Runs the resampler once on `in_buf` and appends the new output to `out`.
    // Returns the input frames consumed.
    fn run(&mut self, partial_len: Option<usize>, out: &mut Vec<f32>) -> Result<usize, String> {
        let indexing = Indexing {
            input_offset: 0,
            output_offset: 0,
            active_channels_mask: None,
            partial_len,
        };
        let (consumed, produced) = {
            let input = SequentialSliceOfVecs::new(self.in_buf.as_slice(), 1, self.chunk_in)
                .map_err(|e| format!("Could not prepare audio for resampling: {e:?}"))?;
            let mut output =
                SequentialSliceOfVecs::new_mut(self.out_buf.as_mut_slice(), 1, self.out_frames_max)
                    .map_err(|e| format!("Could not prepare audio for resampling: {e:?}"))?;
            self.resampler
                .process_into_buffer(&input, &mut output, Some(&indexing))
                .map_err(|e| format!("Audio resampling failed: {e:?}"))?
        };
        let mut fresh = &self.out_buf[0][..produced];
        if self.to_trim > 0 {
            let skip = self.to_trim.min(fresh.len());
            self.to_trim -= skip;
            fresh = &fresh[skip..];
        }
        out.extend_from_slice(fresh);
        self.emitted += fresh.len();
        Ok(consumed)
    }

    fn push(&mut self, samples: &[f32], out: &mut Vec<f32>) -> Result<(), String> {
        self.total_in += samples.len();
        self.pending.extend_from_slice(samples);
        let mut consumed_total = 0;
        // Strictly greater, like `process_all`: the last chunk of the clip is
        // always handled by `finish` as a (possibly full) partial chunk
        while self.pending.len() - consumed_total > self.chunk_in {
            let end = consumed_total + self.chunk_in;
            self.in_buf[0].copy_from_slice(&self.pending[consumed_total..end]);
            let consumed = self.run(None, out)?;
            if consumed == 0 {
                return Err("Audio resampling made no progress.".to_string());
            }
            consumed_total += consumed;
        }
        self.pending.drain(..consumed_total);
        Ok(())
    }

    // Flushes the tail of the clip. Everything appended to `out` here that
    // lies past the exact expected length is cut off again.
    fn finish(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
        let before = out.len();
        let remaining = self.pending.len();
        if remaining > 0 {
            self.in_buf[0][..remaining].copy_from_slice(&self.pending);
            self.in_buf[0][remaining..].fill(0.0);
            self.run(Some(remaining), out)?;
            self.pending.clear();
        }
        let expected = (self.ratio * self.total_in as f64).ceil() as usize;
        let mut idle_rounds = 0;
        while self.emitted < expected {
            self.in_buf[0].fill(0.0);
            let produced_before = self.emitted;
            self.run(Some(0), out)?;
            if self.emitted == produced_before {
                idle_rounds += 1;
                if idle_rounds > 16 {
                    return Err("Audio resampling made no progress.".to_string());
                }
            }
        }
        let extra = self.emitted.saturating_sub(expected);
        let cut = extra.min(out.len() - before);
        out.truncate(out.len() - cut);
        self.emitted -= cut;
        Ok(())
    }
}

// Resamples both planes in parallel (each plane is independent)
fn push_planes(
    planes: &mut (PlaneStream, PlaneStream),
    in_l: &[f32],
    in_r: &[f32],
    out_l: &mut Vec<f32>,
    out_r: &mut Vec<f32>,
) -> Result<(), String> {
    let (left, right) = planes;
    std::thread::scope(|scope| {
        let right_job = scope.spawn(move || right.push(in_r, out_r));
        let left_result = left.push(in_l, out_l);
        let right_result = right_job
            .join()
            .unwrap_or_else(|_| Err("Audio resampling thread panicked.".to_string()));
        left_result.and(right_result)
    })
}

fn finish_planes(
    planes: &mut (PlaneStream, PlaneStream),
    out_l: &mut Vec<f32>,
    out_r: &mut Vec<f32>,
) -> Result<(), String> {
    let (left, right) = planes;
    std::thread::scope(|scope| {
        let right_job = scope.spawn(move || right.finish(out_r));
        let left_result = left.finish(out_l);
        let right_result = right_job
            .join()
            .unwrap_or_else(|_| Err("Audio resampling thread panicked.".to_string()));
        left_result.and(right_result)
    })
}

type BlockSink<'a> = dyn FnMut(&[f32], &[f32]) -> Result<(), String> + 'a;

// Decoded frames in, resampled blocks out. The StepMania leading silence is
// fed as input first, exactly as when it was spliced in front of the song.
struct PcmStreamer<'a> {
    target_rate: u32,
    pad_frames: usize,
    input_block: usize,
    output_block: usize,
    // Set on the first block, once the source sample rate is known; the inner
    // `None` means the source already is at the target rate
    planes: Option<Option<(PlaneStream, PlaneStream)>>,
    in_l: Vec<f32>,
    in_r: Vec<f32>,
    out_l: Vec<f32>,
    out_r: Vec<f32>,
    sink: &'a mut BlockSink<'a>,
}

impl<'a> PcmStreamer<'a> {
    fn new(target_rate: u32, pad_frames: usize, sink: &'a mut BlockSink<'a>) -> Self {
        Self {
            target_rate,
            pad_frames,
            input_block: STREAM_INPUT_BLOCK_FRAMES,
            output_block: STREAM_OUTPUT_BLOCK_FRAMES,
            planes: None,
            in_l: Vec::new(),
            in_r: Vec::new(),
            out_l: Vec::new(),
            out_r: Vec::new(),
            sink,
        }
    }

    fn push(&mut self, rate: u32, left: &[f32], right: &[f32]) -> Result<(), String> {
        if self.planes.is_none() {
            self.planes = Some(if rate == self.target_rate {
                None
            } else {
                Some((
                    PlaneStream::new(rate, self.target_rate)?,
                    PlaneStream::new(rate, self.target_rate)?,
                ))
            });
            let pad = self.pad_frames;
            self.in_l.resize(pad, 0.0);
            self.in_r.resize(pad, 0.0);
        }
        self.in_l.extend_from_slice(left);
        self.in_r.extend_from_slice(right);
        if self.in_l.len() >= self.input_block {
            self.process_staged()?;
        }
        Ok(())
    }

    fn process_staged(&mut self) -> Result<(), String> {
        if self.in_l.is_empty() {
            return Ok(());
        }
        let in_l = std::mem::take(&mut self.in_l);
        let in_r = std::mem::take(&mut self.in_r);
        match self.planes.as_mut() {
            Some(Some(planes)) => {
                push_planes(planes, &in_l, &in_r, &mut self.out_l, &mut self.out_r)?;
            }
            _ => {
                self.out_l.extend_from_slice(&in_l);
                self.out_r.extend_from_slice(&in_r);
            }
        }
        // Reuse the allocations for the next block
        self.in_l = in_l;
        self.in_r = in_r;
        self.in_l.clear();
        self.in_r.clear();
        self.flush(false)
    }

    // Sends full blocks (or, at the end, whatever is left)
    fn flush(&mut self, all: bool) -> Result<(), String> {
        if self.out_l.len() != self.out_r.len() {
            return Err("Resampled channels have different lengths.".to_string());
        }
        while self.out_l.len() >= self.output_block {
            (self.sink)(
                &self.out_l[..self.output_block],
                &self.out_r[..self.output_block],
            )?;
            self.out_l.drain(..self.output_block);
            self.out_r.drain(..self.output_block);
        }
        if all && !self.out_l.is_empty() {
            (self.sink)(&self.out_l, &self.out_r)?;
            self.out_l.clear();
            self.out_r.clear();
        }
        Ok(())
    }

    fn finish(mut self) -> Result<(), String> {
        self.process_staged()?;
        if let Some(Some(planes)) = self.planes.as_mut() {
            finish_planes(planes, &mut self.out_l, &mut self.out_r)?;
        }
        self.flush(true)
    }
}

fn f32_to_i16(sample: f32) -> i16 {
    (sample * 32768.0).round().clamp(-32768.0, 32767.0) as i16
}

// Streamed chunk: [frames u32][seq u32] then the left and right planes as i16,
// everything little-endian (both planes are 2-byte aligned).
fn pack_chunk_i16(left: &[f32], right: &[f32], seq: u32) -> Vec<u8> {
    let frames = left.len();
    let mut out = Vec::with_capacity(STREAM_CHUNK_HEADER_BYTES + frames * 2 * 2);
    out.extend_from_slice(&(frames as u32).to_le_bytes());
    out.extend_from_slice(&seq.to_le_bytes());
    for &s in left {
        out.extend_from_slice(&f32_to_i16(s).to_le_bytes());
    }
    for &s in right {
        out.extend_from_slice(&f32_to_i16(s).to_le_bytes());
    }
    out
}

static STREAM_CANCEL_FLAGS: OnceLock<Mutex<HashMap<u32, Arc<AtomicBool>>>> = OnceLock::new();

fn stream_cancel_flag(stream_id: u32) -> Arc<AtomicBool> {
    let map = STREAM_CANCEL_FLAGS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(stream_id)
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone()
}

fn release_stream_cancel_flag(stream_id: u32) {
    if let Some(map) = STREAM_CANCEL_FLAGS.get() {
        map.lock().unwrap_or_else(|e| e.into_inner()).remove(&stream_id);
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcmStreamSummary {
    pub sample_rate: u32,
    pub frames: u32,
    pub chunks: u32,
}

fn do_decode_audio_pcm_stream(
    path: &Path,
    target_sample_rate: u32,
    profile: DecodeProfile,
    cancelled: &AtomicBool,
    on_chunk: &Channel<InvokeResponseBody>,
) -> Result<PcmStreamSummary, String> {
    if !(MIN_PCM_SAMPLE_RATE..=MAX_PCM_SAMPLE_RATE).contains(&target_sample_rate) {
        return Err(format!("Unsupported target sample rate: {target_sample_rate}"));
    }
    let started = Instant::now();
    let stepmania_mp3 = profile == DecodeProfile::StepMania && is_mp3_path(path);
    // libmad plays everything the encoder wrote (no gapless trimming) and decodes an
    // "Info"/"VBRI" header frame as a frame of silence; symphonia drops both.
    let pad_frames = if stepmania_mp3 {
        read_mp3_audio_head(path)
            .map(|head| stepmania_leading_silence_samples(&head))
            .unwrap_or(0) as usize
    } else {
        0
    };

    let mut chunks = 0u32;
    let mut frames = 0usize;
    let mut sink = |left: &[f32], right: &[f32]| -> Result<(), String> {
        if cancelled.load(Ordering::Relaxed) {
            return Err(STREAM_CANCELLED.to_string());
        }
        let bytes = pack_chunk_i16(left, right, chunks);
        on_chunk
            .send(InvokeResponseBody::Raw(bytes))
            .map_err(|e| format!("Could not send decoded audio: {e}"))?;
        chunks += 1;
        frames += left.len();
        Ok(())
    };
    let mut streamer = PcmStreamer::new(target_sample_rate, pad_frames, &mut sink);
    let source_rate = decode_stereo_blocks(path, !stepmania_mp3, &mut |rate, left, right| {
        if cancelled.load(Ordering::Relaxed) {
            return Err(STREAM_CANCELLED.to_string());
        }
        streamer.push(rate, left, right)
    })?;
    streamer.finish()?;

    if cfg!(debug_assertions) {
        // Map-open measurement: decode + resample + send overlap in this call
        eprintln!(
            "[hiro] rust decode_audio_pcm_stream: {} ms total ({} Hz -> {} Hz), {} chunks, {} MB (i16)",
            started.elapsed().as_millis(),
            source_rate,
            target_sample_rate,
            chunks,
            (frames * 4) / (1024 * 1024),
        );
    }
    Ok(PcmStreamSummary {
        sample_rate: target_sample_rate,
        frames: frames as u32,
        chunks,
    })
}

// Decodes a song and streams it to the frontend as i16 stereo chunks while it
// is still decoding. Resolves with the totals once every chunk was sent.
#[tauri::command]
pub async fn decode_audio_pcm_stream(
    audio_path: String,
    target_sample_rate: u32,
    profile: String,
    stream_id: u32,
    on_chunk: Channel<InvokeResponseBody>,
) -> Result<PcmStreamSummary, String> {
    let profile = DecodeProfile::parse(&profile)?;
    let flag = stream_cancel_flag(stream_id);
    let result = tauri::async_runtime::spawn_blocking(move || {
        do_decode_audio_pcm_stream(
            Path::new(&audio_path),
            target_sample_rate,
            profile,
            &flag,
            &on_chunk,
        )
    })
    .await
    .map_err(|e| format!("Audio decode task failed: {e}"));
    release_stream_cancel_flag(stream_id);
    result?
}

// Asks a running `decode_audio_pcm_stream` to stop at its next block
#[tauri::command]
pub fn cancel_audio_decode(stream_id: u32) {
    stream_cancel_flag(stream_id).store(true, Ordering::Relaxed);
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mp3HeaderTag {
    Xing,
    Info,
    Vbri,
}

struct FirstMp3Frame {
    sample_rate: u32,
    samples_per_frame: u32,
    tag: Option<Mp3HeaderTag>,
    // Offset of the Xing/Info tag inside the scanned bytes (unused for VBRI)
    tag_pos: usize,
}

// Finds the first MPEG-1/2 Layer III frame and the metadata tag it carries, if any.
fn find_first_mp3_frame(data: &[u8]) -> Option<FirstMp3Frame> {
    let mut i = 0usize;
    while i + 40 < data.len() {
        if data[i] == 0xFF && (data[i + 1] & 0xE0) == 0xE0 {
            let ver = (data[i + 1] >> 3) & 0x03;
            let layer = (data[i + 1] >> 1) & 0x03;
            let br_idx = (data[i + 2] >> 4) & 0x0F;
            let sr_idx = (data[i + 2] >> 2) & 0x03;

            if ver != 1 && layer == 1 && br_idx != 0 && br_idx != 15 && sr_idx != 3 {
                let sample_rate: u32 = match ver {
                    3 => [44100, 48000, 32000][sr_idx as usize],
                    2 => [22050, 24000, 16000][sr_idx as usize],
                    _ => [11025, 12000, 8000][sr_idx as usize],
                };
                let samples_per_frame: u32 = if ver == 3 { 1152 } else { 576 };
                let mono = ((data[i + 3] >> 6) & 0x03) == 3;
                let side_info: usize = if ver == 3 {
                    if mono { 17 } else { 32 }
                } else if mono {
                    9
                } else {
                    17
                };

                let tag_pos = i + 4 + side_info;
                let tag = if tag_pos + 8 <= data.len()
                    && &data[tag_pos..tag_pos + 4] == b"Xing"
                {
                    Some(Mp3HeaderTag::Xing)
                } else if tag_pos + 8 <= data.len() && &data[tag_pos..tag_pos + 4] == b"Info" {
                    Some(Mp3HeaderTag::Info)
                } else if i + 40 <= data.len() && &data[i + 36..i + 40] == b"VBRI" {
                    Some(Mp3HeaderTag::Vbri)
                } else {
                    None
                };

                return Some(FirstMp3Frame {
                    sample_rate,
                    samples_per_frame,
                    tag,
                    tag_pos,
                });
            }
        }
        i += 1;
    }
    None
}

// Computes how many ms Chromium/FFmpeg trims from the start of an MP3 compared
// to StepMania/Etterna. Chromium always skips the metadata frame and the encoder
// delay + 529-sample decoder delay. StepMania (libmad) also skips a "Xing" (VBR)
// frame, but decodes an "Info" (CBR) or "VBRI" frame as one frame of silence, so
// only those two add a whole frame to the difference. Returns 0 for raw CBR MP3s
// and non-MP3s.
pub fn detect_mp3_priming_from_mpeg_bytes(data: &[u8]) -> i32 {
    let Some(frame) = find_first_mp3_frame(data) else {
        return 0;
    };
    let sample_rate = frame.sample_rate;

    match frame.tag {
        Some(Mp3HeaderTag::Xing) | Some(Mp3HeaderTag::Info) => {
            let tag_pos = frame.tag_pos;
            let is_info = frame.tag == Some(Mp3HeaderTag::Info);
            let mut skipped = if is_info { frame.samples_per_frame } else { 0 };
            let flags = u32::from_be_bytes([
                data[tag_pos + 4],
                data[tag_pos + 5],
                data[tag_pos + 6],
                data[tag_pos + 7],
            ]);
            let mut p = tag_pos + 8;
            if (flags & 0x01) != 0 {
                p += 4;
            }
            if (flags & 0x02) != 0 {
                p += 4;
            }
            if (flags & 0x04) != 0 {
                p += 100;
            }
            if (flags & 0x08) != 0 {
                p += 4;
            }

            if p + 24 <= data.len() {
                let enc = &data[p..p + 4];
                let known_enc = enc == b"LAME"
                    || enc == b"Lavc"
                    || enc == b"Lavf"
                    || enc == b"GOGO";
                let enc_delay = ((data[p + 21] as u32) << 4) | ((data[p + 22] as u32) >> 4);
                let enc_pad = (((data[p + 22] as u32) & 0x0F) << 8) | (data[p + 23] as u32);
                if known_enc || (enc_delay > 0 && enc_delay <= 2880 && enc_pad <= 2880) {
                    // FFmpeg adds 529-sample MP3 decoder priming on top of enc_delay
                    skipped += 529 + enc_delay;
                }
            }

            ((skipped as f64) * 1000.0 / (sample_rate as f64)).round() as i32
        }
        Some(Mp3HeaderTag::Vbri) => {
            ((frame.samples_per_frame as f64) * 1000.0 / (sample_rate as f64)).round() as i32
        }
        None => 0,
    }
}

// Samples of silence StepMania (libmad) plays at the start of an MP3 that symphonia
// does not output: one frame for an "Info" (CBR) or "VBRI" header frame. A "Xing"
// header frame is skipped by both decoders.
pub fn stepmania_leading_silence_samples(data: &[u8]) -> u32 {
    match find_first_mp3_frame(data) {
        Some(FirstMp3Frame {
            tag: Some(Mp3HeaderTag::Info | Mp3HeaderTag::Vbri),
            samples_per_frame,
            ..
        }) => samples_per_frame,
        _ => 0,
    }
}

// Reads the first bytes of the MPEG audio of an MP3, skipping stacked ID3v2 headers
// (which may contain large cover art).
fn read_mp3_audio_head(path: &Path) -> Option<Vec<u8>> {
    if !is_mp3_path(path) {
        return None;
    }
    let mut file = File::open(path).ok()?;

    for _ in 0..8 {
        let mut hdr = [0u8; 10];
        let pos = file.stream_position().ok()?;
        file.read_exact(&mut hdr).ok()?;
        if &hdr[0..3] != b"ID3" {
            let _ = file.seek(SeekFrom::Start(pos));
            break;
        }
        let size = u64::from(read_synchsafe_u32(&hdr[6..10]));
        let footer = if (hdr[5] & 0x10) != 0 { 10 } else { 0 };
        file.seek(SeekFrom::Current((size + footer) as i64)).ok()?;
    }

    let mut buf = vec![0u8; 16384];
    let n = file.read(&mut buf).unwrap_or(0);
    buf.truncate(n);
    Some(buf)
}

fn detect_mp3_priming_ms(path: &Path) -> i32 {
    read_mp3_audio_head(path)
        .map(|head| detect_mp3_priming_from_mpeg_bytes(&head))
        .unwrap_or(0)
}

#[tauri::command]
pub async fn detect_audio_priming_ms(audio_path: String) -> i32 {
    tauri::async_runtime::spawn_blocking(move || detect_mp3_priming_ms(Path::new(&audio_path)))
        .await
        .unwrap_or(0)
}

#[cfg(test)]
mod mp3_priming_tests {
    use super::{detect_mp3_priming_from_mpeg_bytes, stepmania_leading_silence_samples};

    fn make_mpeg1_stereo_frame(sr_idx: u8) -> Vec<u8> {
        let mut buf = vec![0u8; 256];
        buf[0] = 0xFF;
        buf[1] = 0xFB; // MPEG-1, Layer III, no CRC
        buf[2] = 0x90 | (sr_idx << 2); // 128 kbps + sample rate index
        buf[3] = 0x00; // stereo (side_info = 32 -> tag at offset 36)
        buf
    }

    #[test]
    fn detects_info_lame_delay_like_ns18() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Info");
        frame[40..44].copy_from_slice(&0u32.to_be_bytes()); // flags = 0 -> LAME at 44
        frame[44..53].copy_from_slice(b"LAME3.99r");
        // enc_delay = 64 (0x040), enc_pad = 752 (0x2F0)
        frame[44 + 21] = 0x04;
        frame[44 + 22] = 0x02;
        frame[44 + 23] = 0xF0;
        // (1152 + 529 + 64) / 44.1 = 39.57 -> 40 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 40);
    }

    #[test]
    fn detects_standard_lame_xing_576_delay() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Xing");
        frame[40..44].copy_from_slice(&0x0Fu32.to_be_bytes()); // all fields (+112) -> LAME at 156
        frame[156..165].copy_from_slice(b"LAME3.100");
        // enc_delay = 576 (0x240), enc_pad = 1000 (0x3E8)
        frame[156 + 21] = 0x24;
        frame[156 + 22] = 0x03;
        frame[156 + 23] = 0xE8;
        // Xing frame is skipped by StepMania too: (529 + 576) / 44.1 = 25.06 -> 25 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 25);
    }

    #[test]
    fn detects_xing_lame_short_delay_without_header_frame() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Xing");
        frame[40..44].copy_from_slice(&0x0Fu32.to_be_bytes()); // all fields (+112) -> LAME at 156
        frame[156..165].copy_from_slice(b"LAME3.99r");
        // enc_delay = 64 (0x040), enc_pad = 1272 (0x4F8)
        frame[156 + 21] = 0x04;
        frame[156 + 22] = 0x04;
        frame[156 + 23] = 0xF8;
        // (529 + 64) / 44.1 = 13.45 -> 13 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 13);
    }

    #[test]
    fn returns_zero_for_xing_without_encoder_tag() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Xing");
        frame[40..44].copy_from_slice(&0u32.to_be_bytes()); // flags = 0 -> no encoder at 44
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 0);
    }

    #[test]
    fn detects_info_without_encoder_tag_as_one_silent_frame() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"Info");
        frame[40..44].copy_from_slice(&0u32.to_be_bytes()); // flags = 0 -> no encoder at 44
        // 1152 / 44.1 = 26.12 -> 26 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 26);
    }

    #[test]
    fn detects_vbri_as_one_silent_frame() {
        let mut frame = make_mpeg1_stereo_frame(0); // 44100 Hz
        frame[36..40].copy_from_slice(b"VBRI");
        // 1152 / 44.1 = 26.12 -> 26 ms
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 26);
    }

    #[test]
    fn returns_zero_for_raw_cbr_mp3_like_ip5() {
        let mut frame = make_mpeg1_stereo_frame(1); // 48000 Hz
        frame[36..40].copy_from_slice(b"LAME"); // padding string, NOT Xing/Info/VBRI
        assert_eq!(detect_mp3_priming_from_mpeg_bytes(&frame), 0);
    }

    #[test]
    fn stepmania_plays_one_silent_frame_only_for_info_and_vbri() {
        let mut info = make_mpeg1_stereo_frame(0);
        info[36..40].copy_from_slice(b"Info");
        assert_eq!(stepmania_leading_silence_samples(&info), 1152);

        let mut vbri = make_mpeg1_stereo_frame(0);
        vbri[36..40].copy_from_slice(b"VBRI");
        assert_eq!(stepmania_leading_silence_samples(&vbri), 1152);

        let mut xing = make_mpeg1_stereo_frame(0);
        xing[36..40].copy_from_slice(b"Xing");
        assert_eq!(stepmania_leading_silence_samples(&xing), 0);

        assert_eq!(stepmania_leading_silence_samples(&make_mpeg1_stereo_frame(0)), 0);
        assert_eq!(stepmania_leading_silence_samples(&[0u8; 64]), 0);
    }

    #[test]
    fn stepmania_silent_frame_is_576_samples_for_mpeg2() {
        let mut frame = vec![0u8; 256];
        frame[0] = 0xFF;
        frame[1] = 0xF3; // MPEG-2, Layer III, no CRC
        frame[2] = 0x90; // bitrate index 9, 22050 Hz
        frame[3] = 0x00; // stereo (side_info = 17 -> tag at offset 21)
        frame[21..25].copy_from_slice(b"Info");
        assert_eq!(stepmania_leading_silence_samples(&frame), 576);
    }
}

#[cfg(test)]
mod pcm_tests {
    use super::{check_sample_rate, resample_stereo, DecodeProfile};

    #[test]
    fn rejects_absurd_sample_rates() {
        assert!(check_sample_rate(44_100).is_ok());
        assert!(check_sample_rate(8_000).is_ok());
        assert!(check_sample_rate(384_000).is_ok());
        assert!(check_sample_rate(0).is_err());
        assert!(check_sample_rate(7_999).is_err());
        assert!(check_sample_rate(u32::MAX).is_err());
    }

    #[test]
    fn parses_known_profiles_only() {
        assert_eq!(DecodeProfile::parse("chromium"), Ok(DecodeProfile::Chromium));
        assert_eq!(DecodeProfile::parse("stepmania"), Ok(DecodeProfile::StepMania));
        assert!(DecodeProfile::parse("libmad").is_err());
    }

    #[test]
    fn resampling_keeps_length_and_time_position() {
        let from = 44100u32;
        let to = 48000u32;
        let frames = from as usize * 2; // 2 s
        let mut left = vec![0.0f32; frames];
        let mut right = vec![0.0f32; frames];
        // Windowed 1 kHz burst centered at exactly 0.5 s
        let center = (from / 2) as isize;
        for d in -200isize..=200 {
            let u = (d + 200) as f32 / 400.0;
            let env = 0.5 - 0.5 * (2.0 * std::f32::consts::PI * u).cos();
            let v = env * (2.0 * std::f32::consts::PI * 1000.0 * d as f32 / from as f32).cos();
            left[(center + d) as usize] = v;
            right[(center + d) as usize] = v;
        }

        let (out_l, out_r) = resample_stereo(left, right, from, to).unwrap();
        assert_eq!(out_l.len(), out_r.len());
        let expected_len = (frames as f64 * to as f64 / from as f64).round() as isize;
        assert!((out_l.len() as isize - expected_len).abs() <= 1);

        let energy_center_ms = |x: &[f32]| {
            let (mut w, mut e) = (0.0f64, 0.0f64);
            for (i, &s) in x.iter().enumerate() {
                let p = (s as f64) * (s as f64);
                w += i as f64 * p;
                e += p;
            }
            w / e * 1000.0 / to as f64
        };
        let ms = energy_center_ms(&out_l);
        assert!((ms - 500.0).abs() < 0.1, "burst moved to {ms:.3} ms");
        assert!((energy_center_ms(&out_r) - ms).abs() < 1e-6);
    }

    #[test]
    fn same_rate_is_a_no_op() {
        let (l, r) = resample_stereo(vec![0.5, -0.5], vec![0.25, -0.25], 48000, 48000).unwrap();
        assert_eq!(l, vec![0.5, -0.5]);
        assert_eq!(r, vec![0.25, -0.25]);
    }
}

#[cfg(test)]
mod stream_tests {
    use super::{
        f32_to_i16, pack_chunk_i16, resample_stereo, PcmStreamer, STREAM_CHUNK_HEADER_BYTES,
    };

    // Deterministic pseudo-noise so every test run sees the same signal
    fn signal(len: usize, seed: u32) -> Vec<f32> {
        let mut state = seed.wrapping_mul(2654435761).wrapping_add(12345);
        (0..len)
            .map(|i| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                let noise = (state >> 8) as f32 / 8388608.0 - 1.0;
                0.6 * (i as f32 * 0.05).sin() + 0.3 * noise
            })
            .collect()
    }

    // Runs the streamer over `left`/`right` fed in uneven pieces and returns
    // the concatenated output blocks plus how many blocks were emitted
    fn stream(
        left: &[f32],
        right: &[f32],
        from: u32,
        to: u32,
        pad: usize,
        feed: usize,
        input_block: usize,
        output_block: usize,
    ) -> (Vec<f32>, Vec<f32>, usize) {
        let mut out_l: Vec<f32> = Vec::new();
        let mut out_r: Vec<f32> = Vec::new();
        let mut blocks = 0usize;
        let mut sink = |l: &[f32], r: &[f32]| -> Result<(), String> {
            assert_eq!(l.len(), r.len());
            out_l.extend_from_slice(l);
            out_r.extend_from_slice(r);
            blocks += 1;
            Ok(())
        };
        let mut streamer = PcmStreamer::new(to, pad, &mut sink);
        streamer.input_block = input_block;
        streamer.output_block = output_block;
        let mut at = 0;
        while at < left.len() {
            let end = (at + feed).min(left.len());
            streamer.push(from, &left[at..end], &right[at..end]).unwrap();
            at = end;
        }
        streamer.finish().unwrap();
        (out_l, out_r, blocks)
    }

    #[test]
    fn streamed_resample_equals_process_all_for_any_length_and_feed_size() {
        // Around chunk boundaries, tiny clips and longer odd lengths
        let lengths = [1, 7, 500, 882, 960, 1000, 1024, 1025, 2048, 4410, 5000, 44100, 100_003];
        for &len in &lengths {
            let left = signal(len, 1);
            let right = signal(len, 2);
            let (want_l, want_r) =
                resample_stereo(left.clone(), right.clone(), 44100, 48000).unwrap();
            for &(feed, input_block, output_block) in
                &[(1152, 32768, 96000), (777, 3000, 2500), (50_000, 1, 1)]
            {
                let (got_l, got_r, _) =
                    stream(&left, &right, 44100, 48000, 0, feed, input_block, output_block);
                assert_eq!(got_l.len(), want_l.len(), "len {len} feed {feed}");
                assert_eq!(got_l, want_l, "left, len {len} feed {feed}");
                assert_eq!(got_r, want_r, "right, len {len} feed {feed}");
            }
        }
    }

    #[test]
    fn leading_silence_behaves_like_spliced_in_input() {
        let pad = 1105;
        let left = signal(20_000, 3);
        let right = signal(20_000, 4);
        let mut padded_l = vec![0.0f32; pad];
        let mut padded_r = vec![0.0f32; pad];
        padded_l.extend_from_slice(&left);
        padded_r.extend_from_slice(&right);
        let (want_l, want_r) = resample_stereo(padded_l, padded_r, 44100, 48000).unwrap();
        let (got_l, got_r, _) = stream(&left, &right, 44100, 48000, pad, 1152, 3000, 2500);
        assert_eq!(got_l, want_l);
        assert_eq!(got_r, want_r);
    }

    #[test]
    fn same_rate_streams_the_input_unchanged_in_blocks() {
        let left = signal(10_000, 5);
        let right = signal(10_000, 6);
        let (got_l, got_r, blocks) = stream(&left, &right, 48000, 48000, 0, 1152, 3000, 2500);
        assert_eq!(got_l, left);
        assert_eq!(got_r, right);
        assert_eq!(blocks, 4); // 2500 + 2500 + 2500 + 2500
    }

    #[test]
    fn quantizes_to_i16_with_clipping() {
        assert_eq!(f32_to_i16(0.0), 0);
        assert_eq!(f32_to_i16(1.0), 32767);
        assert_eq!(f32_to_i16(-1.0), -32768);
        assert_eq!(f32_to_i16(2.5), 32767);
        assert_eq!(f32_to_i16(-2.5), -32768);
        assert_eq!(f32_to_i16(0.5), 16384);
        assert_eq!(f32_to_i16(f32::NAN), 0);
    }

    #[test]
    fn packs_chunk_header_and_planes_little_endian() {
        let bytes = pack_chunk_i16(&[0.5, -1.0], &[1.0, 0.0], 7);
        assert_eq!(bytes.len(), STREAM_CHUNK_HEADER_BYTES + 2 * 2 * 2);
        assert_eq!(u32::from_le_bytes(bytes[0..4].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 7);
        let sample = |i: usize| i16::from_le_bytes(bytes[8 + i * 2..10 + i * 2].try_into().unwrap());
        assert_eq!([sample(0), sample(1), sample(2), sample(3)], [16384, -32768, 32767, 0]);
    }
}

#[cfg(test)]
mod conceal_tests {
    use super::{concealed_packet_frames, decode_stereo};
    use mp3lame_encoder::{Bitrate, Builder, DualPcm, FlushNoGap, Quality};
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};
    use symphonia::core::units::TimeBase;

    #[test]
    fn conceals_a_packet_with_its_duration() {
        let tb = Some(TimeBase::new(1, 48000));
        assert_eq!(concealed_packet_frames(1152, 0, 0, tb, 48000), 1152);
        // Duration in a different time base than the output rate
        let tb44 = Some(TimeBase::new(1, 44100));
        assert_eq!(concealed_packet_frames(1152, 0, 0, tb44, 48000), 1254);
    }

    #[test]
    fn concealment_honours_gapless_trimming() {
        let tb = Some(TimeBase::new(1, 48000));
        assert_eq!(concealed_packet_frames(1152, 576, 0, tb, 48000), 576);
        assert_eq!(concealed_packet_frames(1152, 576, 100, tb, 48000), 476);
        assert_eq!(concealed_packet_frames(1152, 1000, 1000, tb, 48000), 0);
    }

    #[test]
    fn concealment_needs_a_known_and_sane_duration() {
        assert_eq!(concealed_packet_frames(1152, 0, 0, None, 48000), 0);
        let tb = Some(TimeBase::new(1, 48000));
        assert_eq!(concealed_packet_frames(u64::MAX / 4, 0, 0, tb, 48000), 48000);
        assert_eq!(concealed_packet_frames(1152, 0, 0, tb, 0), 0);
    }

    fn encode_mp3(left: &[i16], right: &[i16], sample_rate: u32) -> Vec<u8> {
        let mut builder = Builder::new().unwrap();
        builder.set_num_channels(2).unwrap();
        builder.set_sample_rate(sample_rate).unwrap();
        builder.set_brate(Bitrate::Kbps192).unwrap();
        builder.set_quality(Quality::Good).unwrap();
        builder.set_to_write_vbr_tag(false).unwrap();
        let mut encoder = builder.build().unwrap();
        let mut out: Vec<u8> = Vec::new();
        out.reserve(mp3lame_encoder::max_required_buffer_size(left.len()));
        let written = encoder
            .encode(DualPcm { left, right }, out.spare_capacity_mut())
            .unwrap();
        // SAFETY: `encode` initialized `written` bytes of the spare capacity.
        unsafe { out.set_len(out.len() + written) };
        out.reserve(7200);
        let flushed = encoder.flush::<FlushNoGap>(out.spare_capacity_mut()).unwrap();
        // SAFETY: `flush` initialized `flushed` bytes of the spare capacity.
        unsafe { out.set_len(out.len() + flushed) };
        out
    }

    // Length in bytes of the MPEG-1 Layer III frame whose header starts at `pos`
    fn mpeg1_l3_frame_len(data: &[u8], pos: usize) -> Option<usize> {
        let h = data.get(pos..pos + 4)?;
        if h[0] != 0xFF || (h[1] & 0xFE) != 0xFA {
            return None;
        }
        const BITRATES: [usize; 16] = [
            0, 32000, 40000, 48000, 56000, 64000, 80000, 96000, 112000, 128000, 160000,
            192000, 224000, 256000, 320000, 0,
        ];
        const RATES: [usize; 4] = [44100, 48000, 32000, 0];
        let bitrate = BITRATES[(h[2] >> 4) as usize];
        let rate = RATES[((h[2] >> 2) & 3) as usize];
        if bitrate == 0 || rate == 0 {
            return None;
        }
        Some(144 * bitrate / rate + ((h[2] >> 1) & 1) as usize)
    }

    // Byte offsets of every frame header, starting at the first header that is
    // followed by another valid one
    fn frame_offsets(data: &[u8]) -> Vec<usize> {
        let start = (0..data.len())
            .find(|&p| {
                mpeg1_l3_frame_len(data, p)
                    .is_some_and(|len| mpeg1_l3_frame_len(data, p + len).is_some())
            })
            .expect("no MP3 frames");
        let mut offsets = Vec::new();
        let mut pos = start;
        while let Some(len) = mpeg1_l3_frame_len(data, pos) {
            offsets.push(pos);
            pos += len;
        }
        offsets
    }

    // Makes a frame undecodable: big_values of granule 0 / channel 0 set above
    // its legal maximum (288), which the decoder rejects as a decode error
    fn corrupt_frame(data: &mut [u8], header_pos: usize) {
        let has_crc = data[header_pos + 1] & 1 == 0;
        let side = header_pos + 4 + if has_crc { 2 } else { 0 };
        // MPEG-1 stereo side info: 9 + 3 + 8 bits, then part2_3_length (12),
        // then big_values (9) starting at bit 32
        data[side + 4] = 0xFF;
        data[side + 5] |= 0x80;
    }

    fn longest_zero_run(samples: &[f32]) -> usize {
        let mut best = 0;
        let mut run = 0;
        for &s in samples {
            if s == 0.0 {
                run += 1;
                best = best.max(run);
            } else {
                run = 0;
            }
        }
        best
    }

    fn temp_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("hiro_conceal_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_corrupt_mp3_frame_keeps_the_rest_of_the_song_in_place() {
        let rate = 48000u32;
        let frames = rate as usize * 2;
        let tone: Vec<i16> = (0..frames)
            .map(|i| {
                let t = i as f64 / rate as f64;
                ((2.0 * std::f64::consts::PI * 440.0 * t).sin() * 16000.0) as i16
            })
            .collect();
        let clean = encode_mp3(&tone, &tone, rate);
        let offsets = frame_offsets(&clean);
        assert!(offsets.len() > 60, "too few frames: {}", offsets.len());
        let mut broken = clean.clone();
        corrupt_frame(&mut broken, offsets[20]);

        let dir = temp_dir();
        let clean_path = dir.join("clean.mp3");
        let broken_path = dir.join("broken.mp3");
        fs::write(&clean_path, &clean).unwrap();
        fs::write(&broken_path, &broken).unwrap();

        for gapless in [true, false] {
            let (want_l, _, want_rate) = decode_stereo(&clean_path, gapless).unwrap();
            let (got_l, got_r, got_rate) = decode_stereo(&broken_path, gapless).unwrap();
            assert_eq!(got_rate, want_rate);
            // Same length: the corrupt frame became silence instead of vanishing
            assert_eq!(got_l.len(), want_l.len(), "gapless={gapless}");
            assert_eq!(got_r.len(), want_l.len(), "gapless={gapless}");
            assert!(longest_zero_run(&got_l) >= 1152, "gapless={gapless}");
            assert!(longest_zero_run(&want_l) < 100, "gapless={gapless}");
            // Well after the damage the decoders agree sample for sample
            let from = 30 * 1152;
            let to = 50 * 1152;
            let max_diff = want_l[from..to]
                .iter()
                .zip(&got_l[from..to])
                .map(|(a, b)| (a - b).abs())
                .fold(0.0f32, f32::max);
            assert!(max_diff < 1e-3, "gapless={gapless}, max diff {max_diff}");
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
