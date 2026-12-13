// Etterna MinaCalc v527 (MSD) through the minacalc-rs crate. The C++
// calculator is not thread-safe (`Calc` is neither Send nor Sync), so one
// dedicated thread owns the only instance and the async command sends it jobs.

use std::collections::HashMap;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::thread;

use minacalc_rs::{Calc, CalcMode, Note, SkillsetScores};
use serde::{Deserialize, Serialize};

// MinaCalc's MSD table covers 0.7x–2.0x; Hiro refuses rates outside it
const MIN_RATE: f32 = 0.7;
const MAX_RATE: f32 = 2.0;
const RATE_EPSILON: f32 = 1e-4;
const MAX_ROWS: usize = 500_000;
const MAX_RATES: usize = 32;
// Blocks of one "difficulty over time" request
const MAX_BLOCKS: usize = 5_000;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MinaCalcRow {
    // Column bitmask (bit 0 = leftmost column)
    notes: u32,
    // Row time in seconds at 1.0x
    time: f32,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinaCalcScores {
    rate: f32,
    overall: f32,
    stream: f32,
    jumpstream: f32,
    handstream: f32,
    stamina: f32,
    jackspeed: f32,
    chordjack: f32,
    technical: f32,
}

impl MinaCalcScores {
    fn new(rate: f32, s: SkillsetScores) -> Self {
        MinaCalcScores {
            rate,
            overall: s.overall,
            stream: s.stream,
            jumpstream: s.jumpstream,
            handstream: s.handstream,
            stamina: s.stamina,
            jackspeed: s.jackspeed,
            chordjack: s.chordjack,
            technical: s.technical,
        }
    }
}

// Requests of one caller (a Showcase element) share a channel; a newer
// generation on it (a newer request, or cancel_minacalc) makes the older
// ones stale: skipped if still queued, stopped between blocks if running
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MinaCalcCancel {
    channel: String,
    generation: u64,
}

// Newest generation seen on each channel
static LATEST: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
// Past this many channels the list starts over (an old request then just
// runs to its end)
const MAX_CANCEL_CHANNELS: usize = 1024;
const SUPERSEDED: &str = "Superseded by a newer MinaCalc request.";

fn latest_generations() -> MutexGuard<'static, HashMap<String, u64>> {
    LATEST
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn note_generation(channel: &str, generation: u64) {
    let mut latest = latest_generations();
    if latest.len() >= MAX_CANCEL_CHANNELS && !latest.contains_key(channel) {
        latest.clear();
    }
    let seen = latest.entry(channel.to_string()).or_insert(0);
    *seen = (*seen).max(generation);
}

fn is_stale(cancel: &Option<MinaCalcCancel>) -> bool {
    cancel.as_ref().is_some_and(|c| {
        latest_generations()
            .get(&c.channel)
            .is_some_and(|&newest| newest > c.generation)
    })
}

enum Job {
    // One chart at several rates
    Rates {
        rows: Vec<Note>,
        rates: Vec<f32>,
        keys: u32,
        cancel: Option<MinaCalcCancel>,
        reply: Sender<Result<Vec<SkillsetScores>, String>>,
    },
    // Many short excerpts at one rate (None: MinaCalc could not rate it)
    Blocks {
        blocks: Vec<Vec<Note>>,
        rate: f32,
        keys: u32,
        cancel: Option<MinaCalcCancel>,
        reply: Sender<Result<Vec<Option<SkillsetScores>>, String>>,
    },
}

const CALC_UNAVAILABLE: &str = "Could not start the MinaCalc calculator.";

// MSD of each excerpt on its own. MinaCalc scales short files down (to 10%
// at worst) so they cannot be farmed; an excerpt is short by design, so that
// scaling is off here and back on afterwards (also when stopped). None:
// `stale` said to stop before the last block.
fn rate_blocks(
    calc: &mut Calc,
    blocks: &[Vec<Note>],
    rate: f32,
    keys: u32,
    stale: &dyn Fn() -> bool,
) -> Option<Vec<Option<SkillsetScores>>> {
    calc.set_grind_scaling_enabled(false);
    let mut scores = Vec::with_capacity(blocks.len());
    let mut stopped = false;
    for rows in blocks {
        if stale() {
            stopped = true;
            break;
        }
        // MinaCalc rates nothing with a single row
        scores.push(if rows.len() < 2 {
            None
        } else {
            calc.calc_rates(rows, &[rate], keys, CalcMode::Msd)
                .ok()
                .and_then(|s| s.into_iter().next())
        });
    }
    calc.set_grind_scaling_enabled(true);
    if stopped { None } else { Some(scores) }
}

static SENDER: OnceLock<Option<Sender<Job>>> = OnceLock::new();

fn sender() -> Option<&'static Sender<Job>> {
    SENDER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel::<Job>();
            match thread::Builder::new()
                .name("minacalc".into())
                .spawn(move || {
                    // Created lazily on the owning thread and reused for every job
                    let mut calc: Option<Calc> = None;
                    for job in rx {
                        if calc.is_none() {
                            calc = Calc::new().ok();
                        }
                        match job {
                            Job::Rates {
                                rows,
                                rates,
                                keys,
                                cancel,
                                reply,
                            } => {
                                let result = if is_stale(&cancel) {
                                    Err(SUPERSEDED.to_string())
                                } else {
                                    match calc.as_ref() {
                                        Some(c) => c
                                            .calc_rates(&rows, &rates, keys, CalcMode::Msd)
                                            .map_err(|e| e.to_string()),
                                        None => Err(CALC_UNAVAILABLE.to_string()),
                                    }
                                };
                                let _ = reply.send(result);
                            }
                            Job::Blocks {
                                blocks,
                                rate,
                                keys,
                                cancel,
                                reply,
                            } => {
                                let result = match calc.as_mut() {
                                    Some(c) => {
                                        rate_blocks(c, &blocks, rate, keys, &|| is_stale(&cancel))
                                            .ok_or_else(|| SUPERSEDED.to_string())
                                    }
                                    None => Err(CALC_UNAVAILABLE.to_string()),
                                };
                                let _ = reply.send(result);
                            }
                        }
                    }
                }) {
                Ok(_) => Some(tx),
                Err(e) => {
                    eprintln!("[minacalc] could not start the calculator thread: {e}");
                    None
                }
            }
        })
        .as_ref()
}

fn validate_request(rows: &[MinaCalcRow], key_count: u32, rates: &[f32]) -> Result<(), String> {
    if !matches!(key_count, 4 | 6 | 7) {
        return Err("Etterna MinaCalc only supports 4K, 6K and 7K charts.".to_string());
    }
    if rows.is_empty() {
        return Err("The chart has no notes to rate.".to_string());
    }
    if rows.len() > MAX_ROWS {
        return Err("The chart has too many note rows to rate.".to_string());
    }
    if rates.is_empty() || rates.len() > MAX_RATES {
        return Err("Invalid list of rates.".to_string());
    }
    if rates
        .iter()
        .any(|r| !r.is_finite() || *r < MIN_RATE - RATE_EPSILON || *r > MAX_RATE + RATE_EPSILON)
    {
        return Err("Etterna MinaCalc only rates 0.70x–2.00x.".to_string());
    }
    let columns = (1u32 << key_count) - 1;
    let mut prev = 0.0f32;
    for (i, row) in rows.iter().enumerate() {
        if !row.time.is_finite() || row.time < 0.0 {
            return Err("Note times must be finite and not negative.".to_string());
        }
        if i > 0 && row.time < prev {
            return Err("Note rows must be in time order.".to_string());
        }
        if row.notes == 0 || row.notes & !columns != 0 {
            return Err("A note row is empty or uses a column beyond the key count.".to_string());
        }
        prev = row.time;
    }
    Ok(())
}

fn validate_blocks(blocks: &[Vec<MinaCalcRow>], key_count: u32, rate: f32) -> Result<(), String> {
    if blocks.len() > MAX_BLOCKS || blocks.iter().map(Vec::len).sum::<usize>() > MAX_ROWS {
        return Err("The chart is too long to rate in blocks.".to_string());
    }
    for rows in blocks.iter().filter(|rows| !rows.is_empty()) {
        validate_request(rows, key_count, &[rate])?;
    }
    Ok(())
}

fn to_notes(rows: &[MinaCalcRow]) -> Vec<Note> {
    rows.iter()
        .map(|r| Note {
            notes: r.notes,
            row_time: r.time,
        })
        .collect()
}

// MSD skillsets of the chart at each requested rate (0.7x–2.0x)
#[tauri::command]
pub async fn compute_minacalc(
    rows: Vec<MinaCalcRow>,
    key_count: u32,
    rates: Vec<f32>,
    cancel: Option<MinaCalcCancel>,
) -> Result<Vec<MinaCalcScores>, String> {
    validate_request(&rows, key_count, &rates)?;
    let tx = sender().ok_or("The MinaCalc calculator is unavailable.")?;
    if let Some(c) = &cancel {
        note_generation(&c.channel, c.generation);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    let job = Job::Rates {
        rows: to_notes(&rows),
        rates: rates.clone(),
        keys: key_count,
        cancel,
        reply: reply_tx,
    };
    tx.send(job)
        .map_err(|_| "The MinaCalc calculator stopped.".to_string())?;
    let scores = tauri::async_runtime::spawn_blocking(move || reply_rx.recv())
        .await
        .map_err(|e| format!("MinaCalc task failed: {e}"))?
        .map_err(|_| "The MinaCalc calculator stopped.".to_string())??;
    Ok(rates
        .iter()
        .zip(scores)
        .map(|(rate, s)| MinaCalcScores::new(*rate, s))
        .collect())
}

// MSD skillsets of each block of a chart at one rate, for "difficulty over
// time". Row times are relative to their block; None = nothing to rate.
#[tauri::command]
pub async fn compute_minacalc_blocks(
    blocks: Vec<Vec<MinaCalcRow>>,
    key_count: u32,
    rate: f32,
    cancel: Option<MinaCalcCancel>,
) -> Result<Vec<Option<MinaCalcScores>>, String> {
    validate_blocks(&blocks, key_count, rate)?;
    let tx = sender().ok_or("The MinaCalc calculator is unavailable.")?;
    if let Some(c) = &cancel {
        note_generation(&c.channel, c.generation);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    let job = Job::Blocks {
        blocks: blocks.iter().map(|rows| to_notes(rows)).collect(),
        rate,
        keys: key_count,
        cancel,
        reply: reply_tx,
    };
    tx.send(job)
        .map_err(|_| "The MinaCalc calculator stopped.".to_string())?;
    let scores = tauri::async_runtime::spawn_blocking(move || reply_rx.recv())
        .await
        .map_err(|e| format!("MinaCalc task failed: {e}"))?
        .map_err(|_| "The MinaCalc calculator stopped.".to_string())??;
    Ok(scores
        .into_iter()
        .map(|s| s.map(|s| MinaCalcScores::new(rate, s)))
        .collect())
}

// The queued and running requests of `channel` older than `generation`
// stop (they reject with SUPERSEDED)
#[tauri::command]
pub fn cancel_minacalc(channel: String, generation: u64) {
    note_generation(&channel, generation);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(notes: u32, time: f32) -> MinaCalcRow {
        MinaCalcRow { notes, time }
    }

    #[test]
    fn validates_keymodes_rates_and_rows() {
        let rows = [row(0b0001, 0.0), row(0b0010, 0.15)];
        assert!(validate_request(&rows, 4, &[1.0]).is_ok());
        assert!(validate_request(&rows, 5, &[1.0]).is_err());
        assert!(validate_request(&rows, 4, &[0.69]).is_err());
        assert!(validate_request(&rows, 4, &[2.01]).is_err());
        assert!(validate_request(&rows, 4, &[0.7, 2.0]).is_ok());
        assert!(validate_request(&rows, 4, &[]).is_err());
        assert!(validate_request(&[], 4, &[1.0]).is_err());
        assert!(validate_request(&[row(0b10000, 0.0)], 4, &[1.0]).is_err());
        assert!(validate_request(&[row(0, 0.0)], 4, &[1.0]).is_err());
        assert!(validate_request(&[row(1, 0.5), row(2, 0.1)], 4, &[1.0]).is_err());
        assert!(validate_request(&[row(1, -0.1)], 4, &[1.0]).is_err());
    }

    #[test]
    fn rates_a_stream_and_scales_with_rate() {
        // 4K 1/4 stream at 180 BPM for 60 seconds
        let rows: Vec<MinaCalcRow> = (0..720)
            .map(|i| row(1 << (i % 4), i as f32 * (60.0 / 180.0 / 4.0)))
            .collect();
        let rates = vec![1.0f32, 1.5];
        validate_request(&rows, 4, &rates).unwrap();
        let notes: Vec<Note> = rows
            .iter()
            .map(|r| Note {
                notes: r.notes,
                row_time: r.time,
            })
            .collect();
        let calc = Calc::new().unwrap();
        let scores = calc.calc_rates(&notes, &rates, 4, CalcMode::Msd).unwrap();
        assert!(scores[0].overall > 5.0);
        assert!(scores[1].overall > scores[0].overall);
    }

    // 4K 1/4 stream of `secs` seconds at `bpm`, in a mixed order without
    // jacks (a plain 1234 roll is rated apart by MinaCalc's roll detection)
    fn stream(bpm: f32, secs: f32) -> Vec<MinaCalcRow> {
        let step = 60.0 / bpm / 4.0;
        let mut seed = 12345u32;
        let mut lane = 0u32;
        (0..(secs / step) as usize)
            .map(|i| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
                lane = (lane + 1 + (seed >> 16) % 3) % 4;
                row(1 << lane, i as f32 * step)
            })
            .collect()
    }

    #[test]
    fn validates_blocks() {
        let ok = vec![stream(180.0, 4.0), vec![]];
        assert!(validate_blocks(&ok, 4, 1.0).is_ok());
        assert!(validate_blocks(&ok, 5, 1.0).is_err());
        assert!(validate_blocks(&ok, 4, 2.5).is_err());
        let many: Vec<Vec<MinaCalcRow>> = vec![vec![]; MAX_BLOCKS + 1];
        assert!(validate_blocks(&many, 4, 1.0).is_err());
    }

    #[test]
    fn rates_short_blocks_without_the_short_file_penalty() {
        let mut calc = Calc::new().unwrap();
        let full = to_notes(&stream(180.0, 120.0));
        let whole = |c: &Calc| {
            c.calc_rates(&full, &[1.0], 4, CalcMode::Msd).unwrap()[0].overall
        };
        let before = whole(&calc);
        let blocks = vec![
            to_notes(&stream(180.0, 4.0)),
            to_notes(&stream(240.0, 4.0)),
            to_notes(&stream(180.0, 0.05)),
            vec![],
        ];
        let scores = rate_blocks(&mut calc, &blocks, 1.0, 4, &|| false).unwrap();
        let slow = scores[0].unwrap().overall;
        let fast = scores[1].unwrap().overall;
        println!("whole {before:.2} slow block {slow:.2} fast block {fast:.2}");
        // The same stream rates close to the whole map, not to a tenth of it
        assert!(slow > before * 0.75 && slow < before * 1.25);
        assert!(fast > slow);
        assert!(scores[2].is_none() && scores[3].is_none());
        // The normal rating is untouched afterwards
        assert_eq!(whole(&calc), before);
    }

    #[test]
    fn rates_a_long_chart_in_blocks() {
        // 10 minutes in 4 s blocks
        let mut calc = Calc::new().unwrap();
        let blocks: Vec<Vec<Note>> = (0..150).map(|_| to_notes(&stream(200.0, 4.0))).collect();
        let start = std::time::Instant::now();
        let scores = rate_blocks(&mut calc, &blocks, 1.0, 4, &|| false).unwrap();
        println!("150 blocks in {:?}", start.elapsed());
        assert!(scores.iter().all(|s| s.is_some()));
    }

    #[test]
    fn newer_generations_make_older_requests_stale() {
        let channel = "test-stale".to_string();
        let at = |generation| Some(MinaCalcCancel { channel: channel.clone(), generation });
        note_generation(&channel, 2);
        assert!(is_stale(&at(1)));
        assert!(!is_stale(&at(2)));
        assert!(!is_stale(&None));
        // A cancel (or a request) seen late never moves it back
        note_generation(&channel, 1);
        assert!(!is_stale(&at(2)));
        cancel_minacalc(channel.clone(), 3);
        assert!(is_stale(&at(2)));
    }

    #[test]
    fn stops_between_blocks_and_restores_the_scaling() {
        let mut calc = Calc::new().unwrap();
        let full = to_notes(&stream(180.0, 60.0));
        let whole = |c: &Calc| c.calc_rates(&full, &[1.0], 4, CalcMode::Msd).unwrap()[0].overall;
        let before = whole(&calc);
        let blocks: Vec<Vec<Note>> = (0..10).map(|_| to_notes(&stream(200.0, 4.0))).collect();
        let checks = std::cell::Cell::new(0);
        let stale = || {
            checks.set(checks.get() + 1);
            checks.get() > 3
        };
        assert!(rate_blocks(&mut calc, &blocks, 1.0, 4, &stale).is_none());
        assert_eq!(checks.get(), 4);
        // Grind scaling is back on: the normal rating is untouched
        assert_eq!(whole(&calc), before);
    }
}
