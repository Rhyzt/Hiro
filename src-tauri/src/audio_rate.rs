use std::fs;
use std::path::{Path, PathBuf};

use mp3lame_encoder::{Bitrate, Builder, DualPcm, FlushNoGap, Quality};
use serde::{Deserialize, Serialize};

use crate::audio_decode::decode_audio_to_stereo_f32;

pub const MIN_AUDIO_RATE: f64 = 0.25;
pub const MAX_AUDIO_RATE: f64 = 3.0;

// MPEG-1 Layer III total raw pipeline delay: 576 (LAME MDCT/encoder) + 529 (ISO decoder).
const MP3_PIPELINE_DELAY_SAMPLES: usize = 576 + 529;

// Memory the rates rendered at the same time may use together (on top of the
// decoded source, which all of them share). Long songs render fewer rates in
// parallel instead of exhausting RAM.
const RATE_RENDER_MEMORY_BUDGET_BYTES: u64 = 1536 * 1024 * 1024;

const OUT_OF_MEMORY_ERROR: &str = "Not enough memory to render this rate.";

// Large buffers are reserved fallibly so running out of memory fails one
// rate with an error instead of aborting the whole app.
fn try_vec_with_capacity<T>(len: usize) -> Result<Vec<T>, String> {
    let mut v = Vec::new();
    v.try_reserve_exact(len)
        .map_err(|_| OUT_OF_MEMORY_ERROR.to_string())?;
    Ok(v)
}

fn try_zeroed_f32(len: usize) -> Result<Vec<f32>, String> {
    let mut v = try_vec_with_capacity::<f32>(len)?;
    v.resize(len, 0.0);
    Ok(v)
}

// Mono mix used by WSOLA's waveform correlation. Computed once per source and
// shared by every keep-pitch rate.
fn mix_mono(left: &[f32], right: &[f32]) -> Result<Vec<f32>, String> {
    let mut mono = try_vec_with_capacity::<f32>(left.len())?;
    for i in 0..left.len() {
        mono.push(0.5 * (left[i] + right[i]));
    }
    Ok(mono)
}

// Peak memory (bytes) one rate render needs, besides the shared source and
// mono planes: the processed f32 planes, their i16 copies and the MP3 buffer
// (~1.25 bytes per frame), plus the stretched planes when keep-pitch output
// still has to be resampled.
fn estimate_rate_render_bytes(src_frames: usize, src_sr: u32, rate: f64, keep_pitch: bool) -> u64 {
    let dst_sr = supported_mp3_sample_rate(src_sr);
    let rate = rate.clamp(MIN_AUDIO_RATE, MAX_AUDIO_RATE);
    let stretched = src_frames as f64 / rate;
    let out = stretched * (dst_sr as f64) / (src_sr.max(1) as f64);
    let mut bytes = out * 14.0;
    if keep_pitch && src_sr != dst_sr {
        bytes += stretched * 8.0;
    }
    bytes.ceil() as u64
}

// How many rates render at the same time: as many as fit in the memory budget
// with the most expensive job, between 1 and the available cores.
fn rate_render_parallelism(
    src_frames: usize,
    src_sr: u32,
    jobs: &[&RateAudioJob],
    cores: usize,
) -> usize {
    let limit = cores.max(1).min(jobs.len().max(1));
    let worst = jobs
        .iter()
        .map(|job| estimate_rate_render_bytes(src_frames, src_sr, job.rate, job.keep_pitch))
        .max()
        .unwrap_or(0)
        .max(1);
    ((RATE_RENDER_MEMORY_BUDGET_BYTES / worst) as usize).clamp(1, limit)
}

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
) -> Result<(Vec<f32>, Vec<f32>), String> {
    let src_len = left.len();
    let dst_len = ((src_len as f64) / step).round().max(1.0) as usize;
    let mut out_l = try_vec_with_capacity::<f32>(dst_len)?;
    let mut out_r = try_vec_with_capacity::<f32>(dst_len)?;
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

    Ok((out_l, out_r))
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
// 50% overlap, coarse-to-fine waveform phase correlation). `mono` is
// `mix_mono(left, right)`, shared between rates.
fn stretch_stereo_wsola(
    left: &[f32],
    right: &[f32],
    mono: &[f32],
    sample_rate: u32,
    rate: f64,
) -> Result<(Vec<f32>, Vec<f32>), String> {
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

    let mono = &mono[..src_len];

    let mut out_l = try_zeroed_f32(dst_len)?;
    let mut out_r = try_zeroed_f32(dst_len)?;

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
                    let s = wsola_score(mono, ideal_read_start + d, natural_pos, hop_size, 4);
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
                        let s = wsola_score(mono, ideal_read_start + fd, natural_pos, hop_size, 2);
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

    Ok((out_l, out_r))
}

// Pre-compensates the 1105-sample MPEG-1 Layer III encode+decode delay so decoded
// output aligns at exact 0 ms in Chromium, BASS, and Symphonia.
fn float_to_compensated_i16(samples: &[f32]) -> Result<Vec<i16>, String> {
    let skip = MP3_PIPELINE_DELAY_SAMPLES.min(samples.len());
    let mut out = try_vec_with_capacity::<i16>(samples.len())?;
    for &s in &samples[skip..] {
        out.push((s.clamp(-1.0, 1.0) * 32767.0).round() as i16);
    }
    out.resize(samples.len(), 0);
    Ok(out)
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

    let left_i16 = float_to_compensated_i16(left)?;
    let right_i16 = float_to_compensated_i16(right)?;

    let mut mp3_out: Vec<u8> =
        try_vec_with_capacity(mp3lame_encoder::max_required_buffer_size(left_i16.len()))?;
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

// `mono` is the shared `mix_mono` of the source; keep-pitch renders build it
// themselves when it is not given.
fn render_rate_mp3_from_decoded(
    src_l: &[f32],
    src_r: &[f32],
    mono: Option<&[f32]>,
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
        let own_mono;
        let mono = match mono {
            Some(m) => m,
            None => {
                own_mono = mix_mono(src_l, src_r)?;
                &own_mono
            }
        };
        let (wl, wr) = stretch_stereo_wsola(src_l, src_r, mono, src_sr, rate)?;
        if src_sr != dst_sr {
            let sr_step = (src_sr as f64) / (dst_sr as f64);
            resample_stereo_cubic(&wl, &wr, sr_step)?
        } else {
            (wl, wr)
        }
    } else {
        let effective_step = rate * ((src_sr as f64) / (dst_sr as f64));
        resample_stereo_cubic(src_l, src_r, effective_step)?
    };

    let mp3_bytes = encode_stereo_to_mp3(&proc_l, &proc_r, dst_sr)?;

    let tmp_path = temp_audio_path(&dest_path);
    let write_res = (|| -> Result<(), String> {
        crate::fs_util::write_synced(&tmp_path, &mp3_bytes)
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
        None,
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
    // One mono mix for every keep-pitch rate instead of one per rate
    let mono = if pending_indices.iter().any(|&idx| jobs[idx].keep_pitch) {
        Some(mix_mono(&src_l, &src_r)?)
    } else {
        None
    };
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let pending_jobs: Vec<&RateAudioJob> = pending_indices.iter().map(|&idx| &jobs[idx]).collect();
    let max_threads = rate_render_parallelism(src_l.len(), src_sr, &pending_jobs, cores);

    let chunk_size = (pending_indices.len() + max_threads - 1) / max_threads;
    let mut worker_outputs: Vec<Vec<(usize, RateAudioBatchItem)>> = Vec::new();

    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in pending_indices.chunks(chunk_size) {
            let src_l_ref = &src_l;
            let src_r_ref = &src_r;
            let mono_ref = mono.as_deref();
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for &idx in chunk {
                    let job = &jobs[idx];
                    let item = match render_rate_mp3_from_decoded(
                        src_l_ref,
                        src_r_ref,
                        mono_ref,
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

    // A worker that panicked returned nothing: its rates fail with an error
    // instead of disappearing from the results
    for &idx in &pending_indices {
        if results[idx].is_none() {
            let job = &jobs[idx];
            results[idx] = Some(RateAudioBatchItem {
                rate: job.rate,
                file_name: sanitize_mp3_file_name(&job.output_file_name),
                output_path: String::new(),
                reused: false,
                error: Some("The rate audio could not be rendered.".to_string()),
            });
        }
    }

    Ok(results.into_iter().flatten().collect())
}

#[tauri::command]
pub async fn create_rate_audio_mp3(
    app: tauri::AppHandle,
    source_audio_path: String,
    dest_dir: String,
    output_file_name: String,
    rate: f64,
    keep_pitch: bool,
) -> Result<CreatedRateAudio, String> {
    let gate = crate::path_guard::PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&source_audio_path))?;
        gate.check(Path::new(&dest_dir))?;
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
    app: tauri::AppHandle,
    source_audio_path: String,
    dest_dir: String,
    jobs: Vec<RateAudioJob>,
) -> Result<Vec<RateAudioBatchItem>, String> {
    let gate = crate::path_guard::PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&source_audio_path))?;
        gate.check(Path::new(&dest_dir))?;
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

        let (rl, rr) = resample_stereo_cubic(&sine, &sine, 1.25).unwrap();
        assert_eq!(rl.len(), rr.len());
        assert!((rl.len() as isize - (len as f64 / 1.25).round() as isize).abs() <= 1);

        let mono = mix_mono(&sine, &sine).unwrap();
        let (wl, wr) = stretch_stereo_wsola(&sine, &sine, &mono, sr, 1.25).unwrap();
        assert_eq!(wl.len(), wr.len());
        assert!((wl.len() as isize - (len as f64 / 1.25).round() as isize).abs() <= 1);
    }

    fn job(rate: f64, keep_pitch: bool) -> RateAudioJob {
        RateAudioJob {
            output_file_name: format!("song_{rate}.mp3"),
            rate,
            keep_pitch,
        }
    }

    #[test]
    fn limits_parallel_rates_by_memory_for_long_songs() {
        let sr = 44100u32;
        let ten_minutes = sr as usize * 600;
        let three_minutes = sr as usize * 180;
        let rates: Vec<RateAudioJob> = [1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4]
            .iter()
            .map(|&r| job(r, false))
            .collect();
        let refs: Vec<&RateAudioJob> = rates.iter().collect();

        // Short songs keep using every core
        assert_eq!(rate_render_parallelism(three_minutes, sr, &refs, 8), 8);
        // Long songs are capped by the budget, never below one
        let long = rate_render_parallelism(ten_minutes, sr, &refs, 8);
        assert!((1..8).contains(&long), "got {long}");
        let slow = [job(0.5, true)];
        let slow_refs: Vec<&RateAudioJob> = slow.iter().collect();
        assert_eq!(rate_render_parallelism(sr as usize * 3600, sr, &slow_refs, 8), 1);
        // Never more threads than jobs or cores
        assert_eq!(rate_render_parallelism(sr as usize, sr, &refs[..2], 8), 2);
        assert_eq!(rate_render_parallelism(sr as usize, sr, &refs, 3), 3);
    }

    #[test]
    fn slower_rates_and_keep_pitch_resampling_cost_more_memory() {
        let frames = 44100 * 60;
        let fast = estimate_rate_render_bytes(frames, 44100, 1.5, false);
        let slow = estimate_rate_render_bytes(frames, 44100, 0.75, false);
        assert!(slow > fast);
        // 22.05 kHz sources are resampled after stretching
        let kp_resampled = estimate_rate_render_bytes(frames, 22050, 1.0, true);
        let plain_resampled = estimate_rate_render_bytes(frames, 22050, 1.0, false);
        assert!(kp_resampled > plain_resampled);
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