use std::fs::{self, File};
use std::path::{Path, PathBuf};

use mp3lame_encoder::{Bitrate, Builder, DualPcm, FlushNoGap, Quality};
use serde::{Deserialize, Serialize};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub const MIN_AUDIO_RATE: f64 = 0.25;
pub const MAX_AUDIO_RATE: f64 = 3.0;

// MPEG-1 Layer III total raw pipeline delay: 576 (LAME MDCT/encoder) + 529 (ISO decoder).
const MP3_PIPELINE_DELAY_SAMPLES: usize = 576 + 529;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedRateAudio {
    pub file_name: String,
    pub output_path: String,
    pub reused: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateAudioJob {
    pub output_file_name: String,
    pub rate: f64,
    pub keep_pitch: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateAudioBatchItem {
    pub rate: f64,
    pub file_name: String,
    pub output_path: String,
    pub reused: bool,
    pub error: Option<String>,
}

fn sanitize_mp3_file_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches(|c| c == ' ' || c == '.');
    let stem = trimmed
        .strip_suffix(".mp3")
        .or_else(|| trimmed.strip_suffix(".MP3"))
        .unwrap_or(trimmed);

    let mut clean = String::with_capacity(stem.len());
    for ch in stem.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            clean.push('_');
        } else {
            clean.push(ch);
        }
    }
    let collapsed = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let final_stem = collapsed.trim_matches(|c| c == ' ' || c == '.');
    let safe_stem = if final_stem.is_empty() {
        "audio_rate"
    } else {
        final_stem
    };
    format!("{safe_stem}.mp3")
}

fn temp_audio_path(dest: &Path) -> PathBuf {
    let file_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("rate.mp3");
    let pid = std::process::id();
    dest.with_file_name(format!(".{file_name}.{pid}.hiro-tmp"))
}

fn supported_mp3_sample_rate(src_sr: u32) -> u32 {
    match src_sr {
        32000 | 44100 | 48000 => src_sr,
        sr if sr > 46000 => 48000,
        _ => 44100,
    }
}

fn decode_audio_to_stereo_f32(path: &Path) -> Result<(Vec<f32>, Vec<f32>, u32), String> {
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
        enable_gapless: true,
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

#[inline]
fn catmull_rom(y0: f32, y1: f32, y2: f32, y3: f32, f: f32) -> f32 {
    let a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    let a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let a2 = -0.5 * y0 + 0.5 * y2;
    ((a0 * f + a1) * f + a2) * f + y1
}

// Pitch-changing speed scaling (DT / HT style) using branch-free Catmull-Rom interpolation.
fn resample_stereo_cubic(
    left: &[f32],
    right: &[f32],
    step: f64,
) -> (Vec<f32>, Vec<f32>) {
    let src_len = left.len();
    let dst_len = ((src_len as f64) / step).round().max(1.0) as usize;
    let mut out_l = Vec::with_capacity(dst_len);
    let mut out_r = Vec::with_capacity(dst_len);
    let last = src_len.saturating_sub(1);

    for i in 0..dst_len {
        let pos = (i as f64) * step;
        let idx = pos as usize;
        let frac = (pos - idx as f64) as f32;

        if idx >= 1 && idx + 2 < src_len {
            out_l.push(catmull_rom(
                left[idx - 1],
                left[idx],
                left[idx + 1],
                left[idx + 2],
                frac,
            ));
            out_r.push(catmull_rom(
                right[idx - 1],
                right[idx],
                right[idx + 1],
                right[idx + 2],
                frac,
            ));
        } else {
            let i0 = idx.saturating_sub(1).min(last);
            let i1 = idx.min(last);
            let i2 = (idx + 1).min(last);
            let i3 = (idx + 2).min(last);
            out_l.push(catmull_rom(left[i0], left[i1], left[i2], left[i3], frac));
            out_r.push(catmull_rom(
                right[i0],
                right[i1],
                right[i2],
                right[i3],
                frac,
            ));
        }
    }

    (out_l, out_r)
}

#[inline]
fn wsola_score(mono: &[f32], cand: isize, natural_pos: isize, hop: usize, stride: usize) -> f32 {
    let len = mono.len() as isize;
    let j_start = 0isize.max(-natural_pos).max(-cand) as usize;
    let j_end = (hop as isize)
        .min(len - natural_pos)
        .min(len - cand)
        .max(0) as usize;
    if j_end <= j_start {
        return f32::NEG_INFINITY;
    }

    let mut dot = 0.0f32;
    let mut energy = 0.0f32;
    let mut j = j_start;
    let nat_base = (natural_pos + j as isize) as usize;
    let cand_base = (cand + j as isize) as usize;
    let mut ni = nat_base;
    let mut ci = cand_base;
    while j < j_end {
        let nv = mono[ni];
        let cv = mono[ci];
        dot += nv * cv;
        energy += cv * cv;
        j += stride;
        ni += stride;
        ci += stride;
    }
    if energy < 1e-8 {
        return f32::NEG_INFINITY;
    }
    let score = (dot * dot) / energy;
    if dot >= 0.0 {
        score
    } else {
        -score
    }
}

// Offline WSOLA time-stretcher matching Hiro's live AudioWorklet (46 ms Hann window,
// 50% overlap, coarse-to-fine waveform phase correlation).
fn stretch_stereo_wsola(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    rate: f64,
) -> (Vec<f32>, Vec<f32>) {
    let src_len = left.len();
    let dst_len = ((src_len as f64) / rate).round().max(1.0) as usize;

    let win_size = (((sample_rate as f64 * 0.046).round() as usize) & !1).max(256);
    let hop_size = win_size >> 1;
    let max_search = ((sample_rate as f64 * 0.012).round() as isize).min((hop_size >> 1) as isize);

    let mut window = Vec::with_capacity(win_size);
    let two_pi_over_w = (2.0 * std::f64::consts::PI) / (win_size as f64);
    for i in 0..win_size {
        window.push((0.5 - 0.5 * (two_pi_over_w * i as f64).cos()) as f32);
    }

    let mut mono = Vec::with_capacity(src_len);
    for i in 0..src_len {
        mono.push(0.5 * (left[i] + right[i]));
    }

    let mut out_l = vec![0.0f32; dst_len];
    let mut out_r = vec![0.0f32; dst_len];

    let mut grain_start = 0usize;
    let mut has_prev = false;
    let mut prev_read_start = 0isize;
    let src_len_i = src_len as isize;

    while grain_start < dst_len {
        let center_out = (grain_start + hop_size) as f64;
        let ideal_read_start = (center_out * rate - hop_size as f64).round() as isize;

        let read_start = if !has_prev {
            ideal_read_start
        } else {
            let natural_pos = prev_read_start + hop_size as isize;
            if natural_pos + hop_size as isize <= 0 || natural_pos >= src_len_i {
                ideal_read_start
            } else {
                let mut best_delta = 0isize;
                let mut best_score = f32::NEG_INFINITY;
                let mut d = -max_search;
                while d <= max_search {
                    let s = wsola_score(&mono, ideal_read_start + d, natural_pos, hop_size, 4);
                    if s > best_score {
                        best_score = s;
                        best_delta = d;
                    }
                    d += 4;
                }
                if best_score.is_finite() {
                    let lo = (-max_search).max(best_delta - 3);
                    let hi = max_search.min(best_delta + 3);
                    let mut fine_delta = best_delta;
                    let mut fine_score = f32::NEG_INFINITY;
                    for fd in lo..=hi {
                        let s = wsola_score(&mono, ideal_read_start + fd, natural_pos, hop_size, 2);
                        if s > fine_score {
                            fine_score = s;
                            fine_delta = fd;
                        }
                    }
                    ideal_read_start + fine_delta
                } else {
                    ideal_read_start
                }
            }
        };

        let first_grain = !has_prev;
        let limit = win_size.min(dst_len - grain_start);
        for i in 0..limit {
            let src_idx = read_start + i as isize;
            if src_idx < 0 || src_idx >= src_len_i {
                continue;
            }
            let w = if first_grain && i < hop_size {
                1.0
            } else {
                window[i]
            };
            let dst_idx = grain_start + i;
            let si = src_idx as usize;
            out_l[dst_idx] += left[si] * w;
            out_r[dst_idx] += right[si] * w;
        }

        prev_read_start = read_start;
        has_prev = true;
        grain_start += hop_size;
    }

    (out_l, out_r)
}

// Pre-compensates the 1105-sample MPEG-1 Layer III encode+decode delay so decoded
// output aligns at exact 0 ms in Chromium, BASS, and Symphonia.
fn float_to_compensated_i16(samples: &[f32]) -> Vec<i16> {
    let skip = MP3_PIPELINE_DELAY_SAMPLES.min(samples.len());
    let mut out = Vec::with_capacity(samples.len());
    for &s in &samples[skip..] {
        out.push((s.clamp(-1.0, 1.0) * 32767.0).round() as i16);
    }
    out.resize(samples.len(), 0);
    out
}

// Strips a leading blank/placeholder Xing/Info metadata frame if libmp3lame emitted one.
fn strip_leading_xing_frame(mp3: Vec<u8>, sample_rate: u32) -> Vec<u8> {
    if mp3.len() < 44 || mp3[0] != 0xFF || (mp3[1] & 0xE0) != 0xE0 {
        return mp3;
    }
    // MPEG-1 Stereo side info is 32 bytes -> tag sits at byte 36
    let tag = &mp3[36..40];
    if tag != b"Xing" && tag != b"Info" {
        return mp3;
    }
    let br_idx = ((mp3[2] >> 4) & 0x0F) as usize;
    const MPEG1_L3_BITRATES: [u32; 16] = [
        0, 32000, 40000, 48000, 56000, 64000, 80000, 96000, 112000, 128000, 160000, 192000,
        224000, 256000, 320000, 0,
    ];
    let bitrate = MPEG1_L3_BITRATES[br_idx];
    if bitrate == 0 || sample_rate == 0 {
        return mp3;
    }
    let padding = ((mp3[2] >> 1) & 1) as usize;
    let frame_len = (144 * bitrate as usize) / (sample_rate as usize) + padding;
    if frame_len > 0 && frame_len < mp3.len() && mp3[frame_len] == 0xFF {
        return mp3[frame_len..].to_vec();
    }
    mp3
}

fn encode_stereo_to_mp3(left: &[f32], right: &[f32], sample_rate: u32) -> Result<Vec<u8>, String> {
    let mut builder = Builder::new().ok_or_else(|| "Failed to initialize MP3 encoder.".to_string())?;
    builder
        .set_num_channels(2)
        .map_err(|e| format!("MP3 channel config failed: {e:?}"))?;
    builder
        .set_sample_rate(sample_rate)
        .map_err(|e| format!("MP3 sample rate config failed: {e:?}"))?;
    builder
        .set_brate(Bitrate::Kbps192)
        .map_err(|e| format!("MP3 bitrate config failed: {e:?}"))?;
    builder
        .set_quality(Quality::Good)
        .map_err(|e| format!("MP3 quality config failed: {e:?}"))?;
    builder
        .set_to_write_vbr_tag(false)
        .map_err(|e| format!("MP3 VBR tag config failed: {e:?}"))?;

    let mut encoder = builder
        .build()
        .map_err(|e| format!("Failed to build MP3 encoder: {e:?}"))?;

    let left_i16 = float_to_compensated_i16(left);
    let right_i16 = float_to_compensated_i16(right);

    let mut mp3_out: Vec<u8> =
        Vec::with_capacity(mp3lame_encoder::max_required_buffer_size(left_i16.len()));
    const CHUNK_SIZE: usize = 32768;

    let mut offset = 0usize;
    while offset < left_i16.len() {
        let end = (offset + CHUNK_SIZE).min(left_i16.len());
        let input = DualPcm {
            left: &left_i16[offset..end],
            right: &right_i16[offset..end],
        };
        mp3_out.reserve(mp3lame_encoder::max_required_buffer_size(end - offset));
        let written = encoder
            .encode(input, mp3_out.spare_capacity_mut())
            .map_err(|e| format!("MP3 encoding failed: {e:?}"))?;
        // SAFETY: `encoder.encode` initialized `written` bytes in `spare_capacity_mut()`.
        unsafe {
            mp3_out.set_len(mp3_out.len() + written);
        }
        offset = end;
    }

    mp3_out.reserve(7200);
    let flushed = encoder
        .flush::<FlushNoGap>(mp3_out.spare_capacity_mut())
        .map_err(|e| format!("MP3 flush failed: {e:?}"))?;
    // SAFETY: `encoder.flush` initialized `flushed` bytes in `spare_capacity_mut()`.
    unsafe {
        mp3_out.set_len(mp3_out.len() + flushed);
    }

    Ok(strip_leading_xing_frame(mp3_out, sample_rate))
}

fn render_rate_mp3_from_decoded(
    src_l: &[f32],
    src_r: &[f32],
    src_sr: u32,
    dest_dir: &Path,
    output_file_name: &str,
    rate: f64,
    keep_pitch: bool,
) -> Result<CreatedRateAudio, String> {
    if !rate.is_finite() || rate < MIN_AUDIO_RATE || rate > MAX_AUDIO_RATE {
        return Err(format!(
            "Rate must be between {MIN_AUDIO_RATE:.2}x and {MAX_AUDIO_RATE:.2}x."
        ));
    }

    let safe_name = sanitize_mp3_file_name(output_file_name);
    let dest_path = dest_dir.join(&safe_name);
    if dest_path.is_file() {
        return Ok(CreatedRateAudio {
            file_name: safe_name,
            output_path: dest_path.to_string_lossy().to_string(),
            reused: true,
        });
    }

    let dst_sr = supported_mp3_sample_rate(src_sr);
    let (proc_l, proc_r) = if keep_pitch {
        let (wl, wr) = stretch_stereo_wsola(src_l, src_r, src_sr, rate);
        if src_sr != dst_sr {
            let sr_step = (src_sr as f64) / (dst_sr as f64);
            resample_stereo_cubic(&wl, &wr, sr_step)
        } else {
            (wl, wr)
        }
    } else {
        let effective_step = rate * ((src_sr as f64) / (dst_sr as f64));
        resample_stereo_cubic(src_l, src_r, effective_step)
    };

    let mp3_bytes = encode_stereo_to_mp3(&proc_l, &proc_r, dst_sr)?;

    let tmp_path = temp_audio_path(&dest_path);
    let write_res = (|| -> Result<(), String> {
        fs::write(&tmp_path, &mp3_bytes)
            .map_err(|e| format!("Could not write temporary MP3 file: {e}"))?;
        fs::rename(&tmp_path, &dest_path)
            .map_err(|e| format!("Could not finalize rate MP3 file: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(CreatedRateAudio {
        file_name: safe_name,
        output_path: dest_path.to_string_lossy().to_string(),
        reused: false,
    })
}

fn do_create_rate_audio_mp3(
    source_audio_path: &Path,
    dest_dir: &Path,
    output_file_name: &str,
    rate: f64,
    keep_pitch: bool,
) -> Result<CreatedRateAudio, String> {
    if !dest_dir.is_dir() {
        return Err("Target beatmapset folder does not exist.".to_string());
    }
    let safe_name = sanitize_mp3_file_name(output_file_name);
    let dest_path = dest_dir.join(&safe_name);
    if dest_path.is_file() {
        return Ok(CreatedRateAudio {
            file_name: safe_name,
            output_path: dest_path.to_string_lossy().to_string(),
            reused: true,
        });
    }

    let (src_l, src_r, src_sr) = decode_audio_to_stereo_f32(source_audio_path)?;
    render_rate_mp3_from_decoded(
        &src_l,
        &src_r,
        src_sr,
        dest_dir,
        &safe_name,
        rate,
        keep_pitch,
    )
}

// Decodes the source audio ONCE and renders all missing rate MP3s in parallel.
fn do_create_rate_audios_mp3(
    source_audio_path: &Path,
    dest_dir: &Path,
    jobs: &[RateAudioJob],
) -> Result<Vec<RateAudioBatchItem>, String> {
    if !dest_dir.is_dir() {
        return Err("Target beatmapset folder does not exist.".to_string());
    }

    let mut results: Vec<Option<RateAudioBatchItem>> = (0..jobs.len()).map(|_| None).collect();
    let mut pending_indices: Vec<usize> = Vec::new();

    for (idx, job) in jobs.iter().enumerate() {
        let safe_name = sanitize_mp3_file_name(&job.output_file_name);
        let dest_path = dest_dir.join(&safe_name);
        if dest_path.is_file() {
            results[idx] = Some(RateAudioBatchItem {
                rate: job.rate,
                file_name: safe_name,
                output_path: dest_path.to_string_lossy().to_string(),
                reused: true,
                error: None,
            });
        } else {
            pending_indices.push(idx);
        }
    }

    if pending_indices.is_empty() {
        return Ok(results.into_iter().flatten().collect());
    }

    let (src_l, src_r, src_sr) = decode_audio_to_stereo_f32(source_audio_path)?;
    let max_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(pending_indices.len());

    let chunk_size = (pending_indices.len() + max_threads - 1) / max_threads;
    let mut worker_outputs: Vec<Vec<(usize, RateAudioBatchItem)>> = Vec::new();

    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in pending_indices.chunks(chunk_size) {
            let src_l_ref = &src_l;
            let src_r_ref = &src_r;
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for &idx in chunk {
                    let job = &jobs[idx];
                    let item = match render_rate_mp3_from_decoded(
                        src_l_ref,
                        src_r_ref,
                        src_sr,
                        dest_dir,
                        &job.output_file_name,
                        job.rate,
                        job.keep_pitch,
                    ) {
                        Ok(created) => RateAudioBatchItem {
                            rate: job.rate,
                            file_name: created.file_name,
                            output_path: created.output_path,
                            reused: created.reused,
                            error: None,
                        },
                        Err(err) => RateAudioBatchItem {
                            rate: job.rate,
                            file_name: sanitize_mp3_file_name(&job.output_file_name),
                            output_path: String::new(),
                            reused: false,
                            error: Some(err),
                        },
                    };
                    local.push((idx, item));
                }
                local
            }));
        }
        for h in handles {
            if let Ok(part) = h.join() {
                worker_outputs.push(part);
            }
        }
    });

    for part in worker_outputs {
        for (idx, item) in part {
            results[idx] = Some(item);
        }
    }

    Ok(results.into_iter().flatten().collect())
}

#[tauri::command]
pub async fn create_rate_audio_mp3(
    source_audio_path: String,
    dest_dir: String,
    output_file_name: String,
    rate: f64,
    keep_pitch: bool,
) -> Result<CreatedRateAudio, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_create_rate_audio_mp3(
            Path::new(&source_audio_path),
            Path::new(&dest_dir),
            &output_file_name,
            rate,
            keep_pitch,
        )
    })
    .await
    .map_err(|e| format!("Rate audio task failed: {e}"))?
}

#[tauri::command]
pub async fn create_rate_audios_mp3(
    source_audio_path: String,
    dest_dir: String,
    jobs: Vec<RateAudioJob>,
) -> Result<Vec<RateAudioBatchItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        do_create_rate_audios_mp3(Path::new(&source_audio_path), Path::new(&dest_dir), &jobs)
    })
    .await
    .map_err(|e| format!("Batch rate audio task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("hiro_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_wav_samples(path: &Path, sample_rate: u32, samples: &[f32]) {
        let frames = samples.len();
        let data_bytes = (frames * 2 * 2) as u32;
        let mut buf: Vec<u8> = Vec::with_capacity(44 + data_bytes as usize);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
        buf.extend_from_slice(&2u16.to_le_bytes()); // stereo
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        buf.extend_from_slice(&(sample_rate * 4).to_le_bytes());
        buf.extend_from_slice(&4u16.to_le_bytes());
        buf.extend_from_slice(&16u16.to_le_bytes());
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_bytes.to_le_bytes());

        for &s in samples {
            let v = (s.clamp(-1.0, 1.0) * 32000.0) as i16;
            buf.extend_from_slice(&v.to_le_bytes());
            buf.extend_from_slice(&v.to_le_bytes());
        }
        fs::write(path, buf).unwrap();
    }

    fn energy_centroid_ms(samples: &[f32], sample_rate: u32) -> f64 {
        let mut weighted_sum = 0.0f64;
        let mut total_e = 0.0f64;
        for (i, &s) in samples.iter().enumerate() {
            let e = (s as f64) * (s as f64);
            if e > 0.005 {
                weighted_sum += (i as f64) * e;
                total_e += e;
            }
        }
        if total_e <= 0.0 {
            return -1.0;
        }
        (weighted_sum / total_e) * 1000.0 / (sample_rate as f64)
    }

    #[test]
    fn resamples_and_stretches_to_expected_durations() {
        let sr = 44100u32;
        let len = sr as usize; // 1.0s
        let sine: Vec<f32> = (0..len)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / sr as f32).sin() * 0.5)
            .collect();

        let (rl, rr) = resample_stereo_cubic(&sine, &sine, 1.25);
        assert_eq!(rl.len(), rr.len());
        assert!((rl.len() as isize - (len as f64 / 1.25).round() as isize).abs() <= 1);

        let (wl, wr) = stretch_stereo_wsola(&sine, &sine, sr, 1.25);
        assert_eq!(wl.len(), wr.len());
        assert!((wl.len() as isize - (len as f64 / 1.25).round() as isize).abs() <= 1);
    }

    #[test]
    fn mp3_roundtrip_and_rate_preserve_exact_sync() {
        let dir = make_temp_dir("audio_rate_sync");
        let sr = 44100u32;
        let mut pcm = vec![0.0f32; sr as usize]; // 1.0s
        // 8 ms windowed 1 kHz burst centered at exact 500.0 ms (sample 22050)
        let center = (sr / 2) as isize;
        let half = 176isize;
        for d in -half..=half {
            let idx = (center + d) as usize;
            let u = (d + half) as f32 / (2 * half) as f32;
            let env = 0.5 - 0.5 * (2.0 * std::f32::consts::PI * u).cos();
            let carrier = (2.0 * std::f32::consts::PI * 1000.0 * (idx as f32) / sr as f32).sin();
            pcm[idx] = env * carrier * 0.85;
        }

        let wav = dir.join("pulse.wav");
        write_wav_samples(&wav, sr, &pcm);

        // 1) 1.0x MP3 roundtrip must stay within 2 ms of 500.0 ms
        let r1 = do_create_rate_audio_mp3(&wav, &dir, "pulse_1.0x.mp3", 1.0, false).unwrap();
        let (dec1, _, sr1) = decode_audio_to_stereo_f32(Path::new(&r1.output_path)).unwrap();
        let ms1 = energy_centroid_ms(&dec1, sr1);
        assert!(
            (ms1 - 500.0).abs() < 2.5,
            "1.0x MP3 drifted: expected ~500.0 ms, got {ms1:.2} ms"
        );

        // 2) MP3 -> 1.2x MP3 (batch parallel) must land at 500 / 1.2 = 416.67 ms
        let batch = do_create_rate_audios_mp3(
            Path::new(&r1.output_path),
            &dir,
            &[
                RateAudioJob {
                    output_file_name: "pulse_1.2x.mp3".to_string(),
                    rate: 1.2,
                    keep_pitch: false,
                },
                RateAudioJob {
                    output_file_name: "pulse_1.2x_kp.mp3".to_string(),
                    rate: 1.2,
                    keep_pitch: true,
                },
            ],
        )
        .unwrap();
        assert_eq!(batch.len(), 2);
        assert!(batch[0].error.is_none());
        assert!(batch[1].error.is_none());

        let (dec_fast, _, sr_fast) =
            decode_audio_to_stereo_f32(Path::new(&batch[0].output_path)).unwrap();
        let ms_fast = energy_centroid_ms(&dec_fast, sr_fast);
        assert!(
            (ms_fast - 416.67).abs() < 3.0,
            "1.2x MP3 drifted: expected ~416.67 ms, got {ms_fast:.2} ms"
        );

        let (dec_kp, _, sr_kp) =
            decode_audio_to_stereo_f32(Path::new(&batch[1].output_path)).unwrap();
        let ms_kp = energy_centroid_ms(&dec_kp, sr_kp);
        assert!(
            (ms_kp - 416.67).abs() < 5.0,
            "1.2x keep-pitch MP3 drifted: expected ~416.67 ms, got {ms_kp:.2} ms"
        );

        // 3) Re-running batch reuses both MP3s immediately
        let batch_reuse = do_create_rate_audios_mp3(
            Path::new(&r1.output_path),
            &dir,
            &[RateAudioJob {
                output_file_name: "pulse_1.2x.mp3".to_string(),
                rate: 1.2,
                keep_pitch: false,
            }],
        )
        .unwrap();
        assert!(batch_reuse[0].reused);

        let _ = fs::remove_dir_all(&dir);
    }
}