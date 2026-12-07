use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Instant;

use rubato::{Fft, FixedSync, Resampler};
use rubato::audioadapter_buffers::direct::SequentialSliceOfVecs;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::workspace::read_synchsafe_u32;

const MIN_PCM_SAMPLE_RATE: u32 = 8000;
const MAX_PCM_SAMPLE_RATE: u32 = 192000;
const RESAMPLE_CHUNK_FRAMES: usize = 1024;
// Header of the raw PCM payload sent to the frontend: sampleRate, channels, frames (u32 LE).
const PCM_HEADER_BYTES: usize = 12;

// Decodes an audio file to stereo f32 planes. With `gapless` the encoder delay and
// padding declared by the file are trimmed (what Chromium/FFmpeg do); without it the
// raw decoder output is returned (what StepMania's libmad decoder produces).
pub fn decode_stereo(
    path: &Path,
    gapless: bool,
) -> Result<(Vec<f32>, Vec<f32>, u32), String> {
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
    let mut sample_rate = track.codec_params.sample_rate.unwrap_or(44100);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("Could not initialize audio decoder: {e}"))?;

    let mut left: Vec<f32> = Vec::new();
    let mut right: Vec<f32> = Vec::new();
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
            Err(_) => break,
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(e) => return Err(format!("Audio decode error: {e}")),
        };

        let spec = *decoded.spec();
        if spec.rate > 0 {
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
    }

    if left.is_empty() {
        return Err("Decoded audio stream is empty.".to_string());
    }

    Ok((left, right, sample_rate))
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

pub fn decode_for_profile(
    path: &Path,
    profile: DecodeProfile,
) -> Result<(Vec<f32>, Vec<f32>, u32), String> {
    if profile == DecodeProfile::StepMania && is_mp3_path(path) {
        // libmad plays everything the encoder wrote (no gapless trimming) and decodes
        // an "Info"/"VBRI" header frame as a frame of silence; symphonia drops both.
        let (mut left, mut right, sample_rate) = decode_stereo(path, false)?;
        let pad = read_mp3_audio_head(path)
            .map(|head| stepmania_leading_silence_samples(&head))
            .unwrap_or(0) as usize;
        if pad > 0 {
            left.splice(0..0, std::iter::repeat_n(0.0, pad));
            right.splice(0..0, std::iter::repeat_n(0.0, pad));
        }
        return Ok((left, right, sample_rate));
    }
    decode_stereo(path, true)
}

fn is_mp3_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("mp3"))
}

// Resamples one plane to `to_rate`, trimming the resampler delay so the audio
// keeps its exact position in time.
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

fn push_f32_le(out: &mut Vec<u8>, samples: &[f32]) {
    #[cfg(target_endian = "little")]
    {
        // SAFETY: f32 has no padding and any byte pattern is a valid u8; the
        // slice covers exactly the samples' memory. On little-endian targets
        // this is byte-identical to writing each sample's to_le_bytes().
        let bytes = unsafe {
            std::slice::from_raw_parts(samples.as_ptr().cast::<u8>(), std::mem::size_of_val(samples))
        };
        out.extend_from_slice(bytes);
    }
    #[cfg(not(target_endian = "little"))]
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
}

// Raw payload: [sampleRate u32][channels u32 = 2][frames u32] then the left plane and the
// right plane as f32, everything little-endian (the planes start 4-byte aligned).
fn pack_pcm(left: &[f32], right: &[f32], sample_rate: u32) -> Vec<u8> {
    let frames = left.len();
    let mut out = Vec::with_capacity(PCM_HEADER_BYTES + frames * 2 * 4);
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(frames as u32).to_le_bytes());
    push_f32_le(&mut out, left);
    push_f32_le(&mut out, right);
    out
}

fn do_decode_audio_pcm(
    path: &Path,
    target_sample_rate: u32,
    profile: DecodeProfile,
) -> Result<Vec<u8>, String> {
    if !(MIN_PCM_SAMPLE_RATE..=MAX_PCM_SAMPLE_RATE).contains(&target_sample_rate) {
        return Err(format!("Unsupported target sample rate: {target_sample_rate}"));
    }
    let started = Instant::now();
    let (left, right, sample_rate) = decode_for_profile(path, profile)?;
    let decoded_at = Instant::now();
    let (left, right) = resample_stereo(left, right, sample_rate, target_sample_rate)?;
    let resampled_at = Instant::now();
    let packed = pack_pcm(&left, &right, target_sample_rate);
    if cfg!(debug_assertions) {
        // Map-open measurement: the JS trace only sees decode + transfer as one step
        eprintln!(
            "[hiro] rust decode_audio_pcm: decode {} ms ({} Hz), resample {} ms (-> {} Hz), pack {} ms, {} MB",
            decoded_at.duration_since(started).as_millis(),
            sample_rate,
            resampled_at.duration_since(decoded_at).as_millis(),
            target_sample_rate,
            resampled_at.elapsed().as_millis(),
            packed.len() / (1024 * 1024),
        );
    }
    Ok(packed)
}

#[tauri::command]
pub async fn decode_audio_pcm(
    audio_path: String,
    target_sample_rate: u32,
    profile: String,
) -> Result<tauri::ipc::Response, String> {
    let profile = DecodeProfile::parse(&profile)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        do_decode_audio_pcm(Path::new(&audio_path), target_sample_rate, profile)
    })
    .await
    .map_err(|e| format!("Audio decode task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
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
    use super::{pack_pcm, resample_stereo, DecodeProfile};

    #[test]
    fn parses_known_profiles_only() {
        assert_eq!(DecodeProfile::parse("chromium"), Ok(DecodeProfile::Chromium));
        assert_eq!(DecodeProfile::parse("stepmania"), Ok(DecodeProfile::StepMania));
        assert!(DecodeProfile::parse("libmad").is_err());
    }

    #[test]
    fn packs_header_and_planes_little_endian() {
        let bytes = pack_pcm(&[1.0, 2.0], &[3.0, 4.0], 48000);
        assert_eq!(bytes.len(), 12 + 4 * 4);
        assert_eq!(u32::from_le_bytes(bytes[0..4].try_into().unwrap()), 48000);
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 2);
        assert_eq!(f32::from_le_bytes(bytes[12..16].try_into().unwrap()), 1.0);
        assert_eq!(f32::from_le_bytes(bytes[16..20].try_into().unwrap()), 2.0);
        assert_eq!(f32::from_le_bytes(bytes[20..24].try_into().unwrap()), 3.0);
        assert_eq!(f32::from_le_bytes(bytes[24..28].try_into().unwrap()), 4.0);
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
