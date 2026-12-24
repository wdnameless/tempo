use super::{drain_stretcher, echo_cancel::EchoReference, feed_stretcher, new_stretcher};
use rodio::Source;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering::*};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const MS: usize = 24;
const CAPACITY: usize = 4 * 24_000;
const FADE: usize = 6 * MS;
const MAX_INPUT: usize = 30 * 24_000;
const MAX_TARGET_MS: usize = 720;

struct Ring {
    pcm: Box<[AtomicU32]>,
    read: AtomicUsize,
    written: AtomicUsize,
    discard: AtomicUsize,
    sealed: AtomicUsize,
    target: AtomicUsize,
    underruns: AtomicUsize,
    generation: AtomicUsize,
    publishing: Mutex<()>,
    pending: AtomicUsize,
    input: AtomicUsize,
    speed: AtomicU32,
    volume: AtomicU32,
    rms: Arc<AtomicU32>,
    playing: Arc<AtomicBool>,
    reference: Arc<EchoReference>,
}

impl Ring {
    fn depth(&self) -> usize {
        let read = self.read.load(Acquire).max(self.discard.load(Acquire));
        self.written.load(Acquire).saturating_sub(read)
    }

    fn write(&self, mut samples: &[f32], generation: usize) {
        while !samples.is_empty() {
            if self.generation.load(Acquire) != generation {
                return;
            }
            let start = self.written.load(Relaxed);
            let n = samples.len().min(CAPACITY.saturating_sub(self.depth()));
            if n == 0 {
                std::thread::park_timeout(Duration::from_millis(4));
                continue;
            }
            for (i, sample) in samples[..n].iter().enumerate() {
                self.pcm[(start + i) % CAPACITY].store(sample.to_bits(), Relaxed);
            }
            let _guard = self.publishing.lock().unwrap();
            if self.generation.load(Acquire) != generation {
                return;
            }
            self.written.store(start + n, Release);
            samples = &samples[n..];
        }
    }

    fn invalidate(&self) {
        let _guard = self.publishing.lock().unwrap();
        self.discard.store(self.written.load(Acquire), Release);
        self.generation.fetch_add(1, AcqRel);
    }
}

pub(super) struct Render {
    ring: Arc<Ring>,
    generation: usize,
    running: bool,
    last: f32,
    fade: usize,
    energy: f32,
    count: usize,
}

impl Render {
    fn sample(&mut self) -> f32 {
        let r = &self.ring;
        let generation = r.generation.load(Acquire);
        if self.generation != generation {
            self.generation = generation;
            self.running = false;
            self.fade = if self.last == 0.0 { 0 } else { FADE };
            r.read.store(r.discard.load(Acquire), Release);
        }
        if self.fade > 0 {
            self.last *= (self.fade - 1) as f32 / self.fade as f32;
            self.fade -= 1;
            return self.last;
        }
        let pos = r.read.load(Relaxed);
        let depth = r.written.load(Acquire) - pos;
        if depth == 0 {
            if self.running && r.sealed.load(Acquire) < pos {
                r.underruns.fetch_add(1, Relaxed);
                r.target
                    .fetch_update(Relaxed, Relaxed, |n| {
                        Some((n + 40 * MS).min(MAX_TARGET_MS * MS))
                    })
                    .ok();
            }
            self.running = false;
            self.last = 0.0;
            return 0.0;
        }
        if !self.running {
            if depth < r.target.load(Relaxed) && pos >= r.sealed.load(Acquire) {
                return 0.0;
            }
            self.running = true;
            r.playing.store(true, Release);
        }
        let value = f32::from_bits(r.pcm[pos % CAPACITY].load(Relaxed));
        r.read.store(pos + 1, Release);
        self.last =
            value * f32::from_bits(r.volume.load(Relaxed)) * (depth.min(FADE) as f32 / FADE as f32);
        self.last
    }
}

impl Iterator for Render {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let sample = self.sample();
        self.ring.reference.push(sample);
        self.energy += sample * sample;
        self.count += 1;
        if self.count == 240 {
            self.ring
                .rms
                .store((self.energy / 240.0).sqrt().to_bits(), Relaxed);
            self.count = 0;
            self.energy = 0.0;
        }
        Some(sample)
    }
}

impl Source for Render {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        1
    }
    fn sample_rate(&self) -> u32 {
        24_000
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

enum Input {
    Audio(Vec<i16>, Instant),
    End,
    Flush(&'static str, usize),
    Stop,
}

pub(super) struct Stream {
    ring: Arc<Ring>,
    tx: mpsc::Sender<(usize, Input)>,
    worker: Option<std::thread::JoinHandle<()>>,
}

fn rate_for_target(requested: f32, depth: usize, target: usize, current: f32) -> f32 {
    if requested <= 1.0 {
        return requested;
    }
    let cushion = target.max(180 * MS) as f32;
    let reserve = (depth as f32 / cushion).clamp(0.0, 1.0);
    let desired = 1.0 + (requested - 1.0) * reserve;
    desired.clamp(current - 0.05, current + 0.05)
}

#[cfg(test)]
fn rate(requested: f32, depth: usize, current: f32) -> f32 {
    rate_for_target(requested, depth, 180 * MS, current)
}

fn run(r: Arc<Ring>, rx: mpsc::Receiver<(usize, Input)>) {
    let mut stretch = new_stretcher(1.0);
    let mut scratch = Vec::new();
    let mut out = Vec::new();
    let mut previous: Option<Instant> = None;
    let mut stretching = false;
    let mut started = Instant::now();
    let mut max_gap = 0;
    let mut received = 0;
    let mut generated = 0;
    let mut generation = 0;
    for (id, input) in rx {
        if matches!(input, Input::Stop) {
            break;
        }
        if let Input::Audio(samples, _) = &input {
            r.input.fetch_sub(samples.len(), Relaxed);
        }
        if id != r.generation.load(Acquire) {
            r.pending.fetch_sub(1, Release);
            continue;
        }
        if generation != id {
            generation = id;
            stretch.reset();
            stretching = false;
        }
        out.clear();
        match input {
            Input::Audio(samples, at) => {
                if let Some(last) = previous {
                    let gap = at.duration_since(last).as_millis();
                    max_gap = max_gap.max(gap);
                    // Proactively adapt jitter cushion when WebSocket chunks arrive
                    // with >220 ms gaps (observed 430-600 ms on Gemini Live) so 1.2x
                    // playback does not exhaust the ring buffer mid-sentence.
                    if gap > 220 {
                        let desired_ms = (gap as usize + 120).min(MAX_TARGET_MS);
                        r.target
                            .fetch_update(Relaxed, Relaxed, |cur| {
                                Some(cur.max(desired_ms * MS))
                            })
                            .ok();
                    }
                } else {
                    started = at;
                }
                previous = Some(at);
                let requested = f32::from_bits(r.speed.load(Relaxed));
                let target_depth = r.target.load(Relaxed);
                let tempo = if received == 0
                    || r.depth() < target_depth && !r.playing.load(Relaxed)
                {
                    requested
                } else {
                    rate_for_target(requested, r.depth(), target_depth, stretch.tempo())
                };
                received += samples.len();
                stretching |= tempo != 1.0;
                if stretching {
                    stretch.set_tempo(tempo);
                    feed_stretcher(&mut stretch, &mut scratch, &samples, &mut out);
                } else {
                    out.extend(samples.iter().map(|&s| f32::from(s) / 32768.0));
                }
                generated += out.len();
                r.write(&out, id);
            }
            Input::End | Input::Flush(..) => {
                let (reason, discarded) = match input {
                    Input::Flush(reason, depth) => (reason, depth),
                    _ => {
                        if stretching {
                            drain_stretcher(&mut stretch, &mut scratch, &mut out);
                            stretching = false;
                            generated += out.len();
                            r.write(&out, id);
                        }
                        r.sealed.store(r.written.load(Acquire), Release);
                        ("turn_complete", 0)
                    }
                };
                let gaps = r.underruns.swap(0, Relaxed);
                if received > 0 || reason != "turn_complete" {
                    if !cfg!(test) {
                        crate::live::flight_log::info(
                            "voice",
                            "playback",
                            serde_json::json!({
                                "reason":reason, "inputMs":received/MS, "outputMs":generated/MS,
                                "arrivalSpanMs":previous.map(|end|end.duration_since(started).as_millis()),
                                "maxGapMs":max_gap, "queuedMs":r.depth()/MS, "discardedMs":discarded/MS,
                                "underruns":gaps, "bufferMs":r.target.load(Relaxed)/MS,
                                "effectiveRate":received as f32 / generated.max(1) as f32
                            }),
                        );
                    }
                    if gaps == 0 {
                        r.target
                            .fetch_update(Relaxed, Relaxed, |n| {
                                Some(n.saturating_sub(10 * MS).max(150 * MS))
                            })
                            .ok();
                    }
                }
                previous = None;
                received = 0;
                generated = 0;
                max_gap = 0;
            }
            Input::Stop => break,
        }
        r.pending.fetch_sub(1, Release);
    }
}

impl Stream {
    pub(super) fn new(
        volume: f32,
        speed: f32,
        playing: Arc<AtomicBool>,
        rms: Arc<AtomicU32>,
        reference: Arc<EchoReference>,
    ) -> std::io::Result<(Self, Render)> {
        let ring = Arc::new(Ring {
            pcm: (0..CAPACITY).map(|_| AtomicU32::new(0)).collect(),
            read: 0.into(),
            written: 0.into(),
            discard: 0.into(),
            sealed: 0.into(),
            target: (180 * MS).into(),
            underruns: 0.into(),
            generation: 0.into(),
            publishing: Mutex::new(()),
            pending: 0.into(),
            input: 0.into(),
            speed: speed.to_bits().into(),
            volume: volume.to_bits().into(),
            rms,
            playing,
            reference,
        });
        let (tx, rx) = mpsc::channel();
        let shared = ring.clone();
        let worker = std::thread::Builder::new()
            .name("live-stretch".into())
            .spawn(move || run(shared, rx))?;
        let source = Render {
            ring: ring.clone(),
            generation: 0,
            running: false,
            last: 0.0,
            fade: 0,
            energy: 0.0,
            count: 0,
        };
        Ok((
            Self {
                ring,
                tx,
                worker: Some(worker),
            },
            source,
        ))
    }
    fn send(&self, input: Input) {
        self.ring.pending.fetch_add(1, Relaxed);
        if self
            .tx
            .send((self.ring.generation.load(Acquire), input))
            .is_err()
        {
            self.ring.pending.fetch_sub(1, Release);
        }
    }
    pub(super) fn push(&self, samples: Vec<i16>) {
        if self.ring.input.load(Relaxed) + samples.len() > MAX_INPUT {
            self.flush("input_overflow");
            return;
        }
        self.ring.input.fetch_add(samples.len(), Relaxed);
        self.send(Input::Audio(samples, Instant::now()));
    }
    pub(super) fn end(&self) {
        self.send(Input::End);
    }
    pub(super) fn active(&self) -> bool {
        self.ring.pending.load(Acquire) > 0 || self.ring.depth() > 0
    }
    pub(super) fn flush(&self, reason: &'static str) {
        let depth = self.ring.depth();
        self.ring.invalidate();
        self.send(Input::Flush(reason, depth));
    }
    pub(super) fn set_speed(&self, v: f32) {
        self.ring.speed.store(v.to_bits(), Relaxed);
    }
    pub(super) fn set_volume(&self, v: f32) {
        self.ring.volume.store(v.to_bits(), Relaxed);
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.ring.invalidate();
        let _ = self.tx.send((0, Input::Stop));
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> (Stream, Render) {
        Stream::new(
            1.0,
            1.0,
            Arc::new(false.into()),
            Arc::new(0.into()),
            Arc::new(EchoReference::new()),
        )
        .unwrap()
    }

    #[test]
    fn short_turn_drains_and_a_late_packet_rebuffers() {
        let (stream, mut output) = pair();
        let ring = &stream.ring;
        ring.write(&[0.5; 100 * MS], 0);
        assert!(output.by_ref().take(50 * MS).all(|s| s == 0.0));
        ring.write(&[0.5; 100 * MS], 0);
        assert_eq!(output.next(), Some(0.5));
        assert_eq!(output.by_ref().take(200 * MS).last(), Some(0.0));
        assert_eq!(ring.underruns.load(Relaxed), 1);
        assert_eq!(ring.target.load(Relaxed), 220 * MS);
        ring.write(&[0.25; 20 * MS], 0);
        assert_eq!(output.next(), Some(0.0));
        ring.sealed.store(ring.written.load(Acquire), Release);
        assert_eq!(output.next(), Some(0.25));
        assert_eq!(output.by_ref().take(20 * MS).last(), Some(0.0));
        assert_eq!(ring.underruns.load(Relaxed), 1);
    }

    #[test]
    fn interrupt_fades_then_never_replays_previous_turn() {
        let (stream, mut output) = pair();
        stream.ring.write(&[0.5; 200 * MS], 0);
        assert_eq!(output.next(), Some(0.5));
        stream.ring.invalidate();
        stream.ring.write(&[0.9; 200 * MS], 0);
        stream.ring.write(&[-0.5; 200 * MS], 1);
        let mut last = 0.5;
        for value in output.by_ref().take(FADE) {
            assert!(value < last && value >= 0.0 && last - value < 0.01);
            last = value;
        }
        assert_eq!(last, 0.0);
        assert_eq!(output.next(), Some(-0.5));
    }

    #[test]
    fn ten_minutes_of_jitter_preserve_frame_count_and_no_false_interruptions() {
        let (stream, mut output) = pair();
        let ring = &stream.ring;
        let blocks = 600 * 50;
        for i in 0..blocks {
            if i % 5 == 0 {
                ring.write(&[0.4; 100 * MS], 0);
            }
            if i == blocks - 1 {
                ring.sealed.store(ring.written.load(Acquire), Release);
            }
            for _ in 0..20 * MS {
                output.next();
            }
        }
        while stream.active() {
            output.next();
        }
        assert_eq!(ring.read.load(Acquire), 600 * 24_000);
        assert_eq!(ring.underruns.load(Relaxed), 0);
        let mut tempo = 1.5;
        for _ in 0..12 {
            tempo = rate(1.5, 0, tempo);
        }
        assert_eq!(tempo, 1.0);
        assert_eq!(rate(1.5, 200 * MS, 1.5), 1.5);
        assert_eq!(rate(0.7, 0, 1.2), 0.7);
    }

    #[test]
    fn adaptive_jitter_target_scales_above_300ms_and_rate_governor_respects_target() {
        let (stream, mut output) = pair();
        let ring = &stream.ring;
        // Repeated underruns must grow the jitter cushion beyond the old 300ms cap up to 720ms.
        for _ in 0..16 {
            let need = ring.target.load(Relaxed);
            ring.write(&vec![0.25; need + 10 * MS], 0);
            for _ in 0..(need + 11 * MS) {
                output.next();
            }
        }
        assert!(ring.target.load(Relaxed) > 400 * MS);
        assert!(ring.target.load(Relaxed) <= MAX_TARGET_MS * MS);
        // When target cushion is 600ms and depth is only 200ms, 1.2x speed slows down to preserve cushion.
        let slowed = rate_for_target(1.2, 200 * MS, 600 * MS, 1.2);
        assert!(slowed < 1.2, "expected rate governor to slow below 1.2, got {slowed}");
    }
}
