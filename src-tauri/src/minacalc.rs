// Etterna MinaCalc v527 (MSD) through the minacalc-rs crate. The C++
// calculator is not thread-safe (`Calc` is neither Send nor Sync), so one
// dedicated thread owns the only instance and the async command sends it jobs.

use std::sync::OnceLock;
use std::sync::mpsc::{self, Sender};
use std::thread;

use minacalc_rs::{Calc, CalcMode, Note, SkillsetScores};
use serde::{Deserialize, Serialize};

// MinaCalc's MSD table covers 0.7x–2.0x; Hiro refuses rates outside it
const MIN_RATE: f32 = 0.7;
const MAX_RATE: f32 = 2.0;
const RATE_EPSILON: f32 = 1e-4;
const MAX_ROWS: usize = 500_000;
const MAX_RATES: usize = 32;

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

struct Job {
    rows: Vec<Note>,
    rates: Vec<f32>,
    keys: u32,
    reply: Sender<Result<Vec<SkillsetScores>, String>>,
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
                        let result = match calc.as_ref() {
                            Some(c) => c
                                .calc_rates(&job.rows, &job.rates, job.keys, CalcMode::Msd)
                                .map_err(|e| e.to_string()),
                            None => Err("Could not start the MinaCalc calculator.".to_string()),
                        };
                        let _ = job.reply.send(result);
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

// MSD skillsets of the chart at each requested rate (0.7x–2.0x)
#[tauri::command]
pub async fn compute_minacalc(
    rows: Vec<MinaCalcRow>,
    key_count: u32,
    rates: Vec<f32>,
) -> Result<Vec<MinaCalcScores>, String> {
    validate_request(&rows, key_count, &rates)?;
    let tx = sender().ok_or("The MinaCalc calculator is unavailable.")?;
    let (reply_tx, reply_rx) = mpsc::channel();
    let job = Job {
        rows: rows
            .iter()
            .map(|r| Note {
                notes: r.notes,
                row_time: r.time,
            })
            .collect(),
        rates: rates.clone(),
        keys: key_count,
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
}
