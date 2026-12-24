use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::Arc;

const REF_RATE: f64 = 24_000.0;
const MIC_RATE: f64 = 16_000.0;
const RATE_STEP: f64 = REF_RATE / MIC_RATE;

const REF_CAP: usize = 1 << 18;
const REF_MASK: usize = REF_CAP - 1;

const TAPS: usize = 256;
const MAX_LAG: usize = 10_000;
const HIST_CAP: usize = 1 << 15;
const HIST_MASK: usize = HIST_CAP - 1;
const BLOCK: usize = 256;
const BLOCK_MASK: usize = BLOCK - 1;
const SEARCH_INTERVAL: usize = 512;
const SEARCH_STEP: usize = 4;
const ALIGN_MARGIN: usize = 32;
const PREFILL: usize = MAX_LAG + BLOCK + TAPS + 64;

const LOCK_RHO: f32 = 0.40;
const CONF_LOW: f32 = 0.50;
const CONF_HIGH: f32 = 0.80;
const MU: f32 = 0.55;
const DOUBLE_TALK_RATIO: f32 = 1.7;

pub(super) struct EchoReference {
    samples: Box<[AtomicU32]>,
    write: AtomicUsize,
}

impl EchoReference {
    pub(super) fn new() -> Self {
        Self {
            samples: (0..REF_CAP)
                .map(|_| AtomicU32::new(0))
                .collect::<Vec<_>>()
                .into_boxed_slice(),
            write: AtomicUsize::new(0),
        }
    }

    #[inline]
    pub(super) fn position(&self) -> usize {
        self.write.load(Ordering::Acquire)
    }

    pub(super) fn push(&self, sample: f32) {
        let sample = if sample.is_finite() { sample } else { 0.0 };
        let pos = self.write.load(Ordering::Relaxed);
        self.samples[pos & REF_MASK].store(sample.to_bits(), Ordering::Relaxed);
        self.write.store(pos.wrapping_add(1), Ordering::Release);
    }

    #[inline]
    fn read_index(&self, idx: i64, latest: usize) -> Option<f32> {
        if idx < 0 {
            return None;
        }
        let idx = idx as usize;
        if idx >= latest || latest - idx > REF_CAP {
            return None;
        }
        let value = f32::from_bits(self.samples[idx & REF_MASK].load(Ordering::Relaxed));
        if value.is_finite() {
            Some(value)
        } else {
            None
        }
    }

    #[inline]
    fn sample_at(&self, pos: f64, latest: usize) -> f32 {
        if latest == 0 || !pos.is_finite() || pos < 0.0 {
            return 0.0;
        }
        let floored = pos.floor();
        let idx = floored as i64;
        let frac = (pos - floored) as f32;
        let a = self.read_index(idx, latest).unwrap_or(0.0);
        let b = self.read_index(idx + 1, latest).unwrap_or(a);
        a + (b - a) * frac
    }
}

#[inline]
fn block_correlation(
    hist: &[f32],
    hist_write: isize,
    mic: &[f32; BLOCK],
    mic_energy: f32,
    lag: usize,
) -> f32 {
    let base = hist_write - BLOCK as isize - lag as isize;
    if base < 0 {
        return 0.0;
    }
    let mut corr = 0.0f32;
    let mut ref_energy = 0.0f32;
    for (j, &sample) in mic.iter().enumerate() {
        let idx = (base + j as isize) as usize;
        let r = hist[idx & HIST_MASK];
        corr += sample * r;
        ref_energy += r * r;
    }
    let denom = ref_energy * mic_energy;
    if denom > 1e-14 {
        (corr * corr) / denom
    } else {
        0.0
    }
}

pub(super) struct EchoCanceller {
    reference: Arc<EchoReference>,
    hist: Box<[f32]>,
    hist_write: usize,
    weights: [f32; TAPS],
    lag: usize,
    aligned: bool,
    initialized: bool,
    echo_confidence: f32,
    mic_block: [f32; BLOCK],
    mic_block_pos: usize,
    samples_since_search: usize,
    converged: bool,
    mic_fast: f32,
    echo_fast: f32,
    mic_slow: f32,
    err_slow: f32,
}

impl EchoCanceller {
    pub(super) fn new(reference: Arc<EchoReference>) -> Self {
        Self {
            reference,
            hist: vec![0.0; HIST_CAP].into_boxed_slice(),
            hist_write: 0,
            weights: [0.0; TAPS],
            lag: 0,
            aligned: false,
            initialized: false,
            echo_confidence: 0.0,
            mic_block: [0.0; BLOCK],
            mic_block_pos: 0,
            samples_since_search: 0,
            converged: false,
            mic_fast: 0.0,
            echo_fast: 0.0,
            mic_slow: 0.0,
            err_slow: 0.0,
        }
    }

    #[inline]
    fn push_hist(&mut self, value: f32) {
        self.hist[self.hist_write & HIST_MASK] = value;
        self.hist_write = self.hist_write.wrapping_add(1);
    }

    fn initialize_history(&mut self, p0: f64, latest: usize) {
        let start = p0 - PREFILL as f64 * RATE_STEP;
        for j in 0..PREFILL {
            let pos = start + j as f64 * RATE_STEP;
            let value = self.reference.sample_at(pos, latest);
            self.push_hist(value);
        }
        self.initialized = true;
    }

    fn set_lag(&mut self, new_lag: usize) {
        let old_lag = self.lag;
        if new_lag == old_lag {
            return;
        }
        let delta = new_lag as isize - old_lag as isize;
        if delta.unsigned_abs() >= TAPS / 2 {
            self.weights.fill(0.0);
            self.converged = false;
            self.mic_fast = 0.0;
            self.echo_fast = 0.0;
            self.mic_slow = 0.0;
            self.err_slow = 0.0;
        } else if delta > 0 {
            let d = delta as usize;
            self.weights.as_mut_slice().copy_within(d..TAPS, 0);
            self.weights[TAPS - d..].fill(0.0);
        } else {
            let d = (-delta) as usize;
            self.weights.as_mut_slice().copy_within(0..TAPS - d, d);
            self.weights[..d].fill(0.0);
        }
        self.lag = new_lag;
    }

    fn search_delay(&mut self) {
        let mut mic = [0.0f32; BLOCK];
        let pos = self.mic_block_pos;
        let mut mic_energy = 0.0f32;
        for (j, sample) in mic.iter_mut().enumerate() {
            let value = self.mic_block[(pos + j) & BLOCK_MASK];
            *sample = value;
            mic_energy += value * value;
        }
        if mic_energy < 1e-12 {
            self.echo_confidence = 0.0;
            return;
        }
        let hist_write = self.hist_write as isize;
        let mut best_lag = 0usize;
        let mut best_score = 0.0f32;
        let mut lag = 0usize;
        while lag <= MAX_LAG {
            let score = block_correlation(&self.hist, hist_write, &mic, mic_energy, lag);
            if score > best_score {
                best_score = score;
                best_lag = lag;
            }
            lag += SEARCH_STEP;
        }
        let lo = best_lag.saturating_sub(SEARCH_STEP);
        let hi = (best_lag + SEARCH_STEP).min(MAX_LAG);
        for lag in lo..=hi {
            let score = block_correlation(&self.hist, hist_write, &mic, mic_energy, lag);
            if score > best_score {
                best_score = score;
                best_lag = lag;
            }
        }
        let best_rho = best_score.max(0.0).sqrt();
        let keep_lag = (self.lag + ALIGN_MARGIN).min(MAX_LAG);
        let keep_score = block_correlation(&self.hist, hist_write, &mic, mic_energy, keep_lag);
        if !self.aligned {
            if best_rho > LOCK_RHO {
                let target = best_lag.saturating_sub(ALIGN_MARGIN);
                self.set_lag(target);
                self.aligned = true;
            }
        } else if best_rho > LOCK_RHO && keep_score < best_score * 0.88 {
            let target = best_lag.saturating_sub(ALIGN_MARGIN);
            if target != self.lag {
                self.set_lag(target);
            }
        }
        self.echo_confidence = if self.aligned { best_rho } else { 0.0 };
    }

    #[inline]
    fn adaptation_scale(&self) -> f32 {
        if !self.aligned {
            return 0.0;
        }
        let mut scale = if self.echo_confidence >= CONF_HIGH {
            1.0
        } else if self.echo_confidence <= CONF_LOW {
            0.0
        } else {
            (self.echo_confidence - CONF_LOW) / (CONF_HIGH - CONF_LOW)
        };
        if self.converged && self.mic_fast > DOUBLE_TALK_RATIO * self.echo_fast + 1e-5 {
            scale = 0.0;
        }
        scale
    }

    #[cfg(test)]
    fn process(&mut self, mic: &mut [f32]) {
        self.process_at(mic, self.reference.position());
    }

    pub(super) fn process_at(&mut self, mic: &mut [f32], latest: usize) {
        if mic.is_empty() {
            return;
        }
        if latest == 0 {
            return;
        }
        let n = mic.len();
        let p0 = latest as f64 - n as f64 * RATE_STEP;
        if !self.initialized {
            self.initialize_history(p0, latest);
        }
        for (i, out) in mic.iter_mut().enumerate() {
            let pos = p0 + i as f64 * RATE_STEP;
            let ref_now = self.reference.sample_at(pos, latest);
            self.push_hist(ref_now);

            let mic_sample = if out.is_finite() { *out } else { 0.0 };
            self.mic_block[self.mic_block_pos] = mic_sample;
            self.mic_block_pos = (self.mic_block_pos + 1) & BLOCK_MASK;

            let base = self.hist_write - 1 - self.lag;
            let mut echo_est = 0.0f32;
            let mut norm = 0.0f32;
            for k in 0..TAPS {
                let r = self.hist[base.wrapping_sub(k) & HIST_MASK];
                echo_est += self.weights[k] * r;
                norm += r * r;
            }
            let error = mic_sample - echo_est;

            let mic_pow = mic_sample * mic_sample;
            let echo_pow = echo_est * echo_est;
            let err_pow = error * error;
            self.mic_fast += 0.25 * (mic_pow - self.mic_fast);
            self.echo_fast += 0.25 * (echo_pow - self.echo_fast);
            self.mic_slow += 0.01 * (mic_pow - self.mic_slow);
            self.err_slow += 0.01 * (err_pow - self.err_slow);

            if !self.converged
                && self.echo_confidence > 0.70
                && self.mic_slow > 1e-7
                && self.err_slow < 0.2 * self.mic_slow
            {
                self.converged = true;
            }

            let scale = self.adaptation_scale();
            if scale > 0.0 {
                let step = MU * scale * error / (norm + 1e-8);
                if step.is_finite() {
                    for k in 0..TAPS {
                        let r = self.hist[base.wrapping_sub(k) & HIST_MASK];
                        let updated = self.weights[k] + step * r;
                        self.weights[k] = if updated.is_finite() {
                            updated.clamp(-4.0, 4.0)
                        } else {
                            0.0
                        };
                    }
                }
            }

            self.samples_since_search += 1;
            if self.samples_since_search >= SEARCH_INTERVAL {
                self.samples_since_search = 0;
                self.search_delay();
            }

            *out = error;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIC_HZ: usize = 16_000;

    struct Rng(u64);

    impl Rng {
        fn new(seed: u64) -> Self {
            Self(seed)
        }

        fn next_f32(&mut self) -> f32 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let value = (self.0 >> 33) as u32;
            (value as f32 / 2_147_483_647.0) * 2.0 - 1.0
        }
    }

    fn interpolate(samples: &[f32], pos: f64) -> f32 {
        if pos < 0.0 {
            return 0.0;
        }
        let floored = pos.floor();
        let idx = floored as usize;
        if idx >= samples.len() {
            return 0.0;
        }
        let frac = (pos - floored) as f32;
        let a = samples[idx];
        let b = if idx + 1 < samples.len() {
            samples[idx + 1]
        } else {
            a
        };
        a + (b - a) * frac
    }

    fn rms(samples: &[f32]) -> f32 {
        if samples.is_empty() {
            return 0.0;
        }
        let sum: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
        (sum / samples.len() as f64).sqrt() as f32
    }

    fn correlation(a: &[f32], b: &[f32]) -> f32 {
        let mut ab = 0.0f64;
        let mut aa = 0.0f64;
        let mut bb = 0.0f64;
        for (&x, &y) in a.iter().zip(b.iter()) {
            ab += f64::from(x) * f64::from(y);
            aa += f64::from(x) * f64::from(x);
            bb += f64::from(y) * f64::from(y);
        }
        let denom = (aa * bb).sqrt();
        if denom > 1e-12 {
            (ab / denom) as f32
        } else {
            0.0
        }
    }

    fn run_stream(
        reference: &Arc<EchoReference>,
        canceller: &mut EchoCanceller,
        mic: &[f32],
        ref24: &[f32],
        block: usize,
    ) -> Vec<f32> {
        let mut out = mic.to_vec();
        let mut pushed = 0usize;
        let mut start_n = 0usize;
        for chunk in out.chunks_mut(block) {
            let end_n = start_n + chunk.len();
            let target = (end_n as f64 * RATE_STEP).ceil() as usize;
            while pushed < target && pushed < ref24.len() {
                reference.push(ref24[pushed]);
                pushed += 1;
            }
            canceller.process(chunk);
            start_n = end_n;
        }
        out
    }

    #[test]
    fn reduces_delayed_echo() {
        let total = MIC_HZ * 3 / 2;
        let delay = 1_280usize;
        let mut rng = Rng::new(0x5eed_1234);
        let ref_len = (total as f64 * RATE_STEP).ceil() as usize + 8;
        let ref24: Vec<f32> = (0..ref_len).map(|_| 0.35 * rng.next_f32()).collect();
        let mut mic = vec![0.0f32; total];
        for (n, sample) in mic.iter_mut().enumerate() {
            let echo_pos = (n as f64 - delay as f64) * RATE_STEP;
            *sample = 0.45 * interpolate(&ref24, echo_pos);
        }

        let reference = Arc::new(EchoReference::new());
        let mut canceller = EchoCanceller::new(reference.clone());
        let out = run_stream(&reference, &mut canceller, &mic, &ref24, 320);

        let warm = MIC_HZ * 4 / 5;
        let in_rms = rms(&mic[warm..]);
        let out_rms = rms(&out[warm..]);
        assert!(in_rms > 0.03, "echo test signal too quiet: {in_rms}");
        assert!(
            out_rms < in_rms * 0.20,
            "delayed echo not reduced: input rms={in_rms}, output rms={out_rms}"
        );
    }

    #[test]
    fn preserves_near_end_during_double_talk() {
        let echo_phase = MIC_HZ * 6 / 5;
        let talk_phase = MIC_HZ * 3 / 5;
        let total = echo_phase + talk_phase;
        let delay = 960usize;
        let mut rng = Rng::new(0x0bad_c0de);
        let ref_len = (total as f64 * RATE_STEP).ceil() as usize + 8;
        let ref24: Vec<f32> = (0..ref_len).map(|_| 0.30 * rng.next_f32()).collect();
        let mut near = vec![0.0f32; total];
        let mut mic = vec![0.0f32; total];
        for (n, sample) in mic.iter_mut().enumerate() {
            let echo_pos = (n as f64 - delay as f64) * RATE_STEP;
            let echo = 0.30 * interpolate(&ref24, echo_pos);
            if n >= echo_phase {
                near[n] = 0.30 * rng.next_f32();
            }
            *sample = echo + near[n];
        }

        let reference = Arc::new(EchoReference::new());
        let mut canceller = EchoCanceller::new(reference.clone());
        let out = run_stream(&reference, &mut canceller, &mic, &ref24, 320);

        let tail_start = total - MIC_HZ * 2 / 5;
        let near_tail = &near[tail_start..];
        let out_tail = &out[tail_start..];
        let near_rms = rms(near_tail);
        let out_rms = rms(out_tail);
        let corr = correlation(near_tail, out_tail);
        assert!(near_rms > 0.1, "near-end signal too quiet: {near_rms}");
        assert!(
            corr > 0.75,
            "near-end not preserved during double-talk: corr={corr}, near rms={near_rms}, out rms={out_rms}"
        );
        assert!(
            out_rms > near_rms * 0.55,
            "near-end suppressed during double-talk: near rms={near_rms}, out rms={out_rms}"
        );
    }

    #[test]
    fn silence_stays_silent() {
        let reference = Arc::new(EchoReference::new());
        let mut canceller = EchoCanceller::new(reference.clone());
        let mut rng = Rng::new(0x1357_9bdf);
        let mut block = vec![0.0f32; 320];
        for _ in 0..48 {
            for _ in 0..480 {
                reference.push(0.0);
            }
            block.fill(0.0);
            canceller.process(&mut block);
            assert!(block.iter().all(|s| s.is_finite() && s.abs() < 1e-9));
        }
        for _ in 0..48 {
            let mut ref_samples = [0.0f32; 480];
            for sample in &mut ref_samples {
                *sample = 0.25 * rng.next_f32();
            }
            for &sample in &ref_samples {
                reference.push(sample);
            }
            block.fill(0.0);
            canceller.process(&mut block);
            assert!(block.iter().all(|s| s.is_finite() && s.abs() < 1e-9));
        }
    }
}
