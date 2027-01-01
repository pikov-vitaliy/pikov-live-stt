//! One recorded track: a 16 kHz mono WAV file that always matches the clock.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::windows::fs::FileExt;
use std::path::{Path, PathBuf};

pub const RATE: i64 = 16_000;
/// Timestamps wobble a little between packets; correct only real differences.
pub const TOLERANCE: i64 = RATE / 20;
const HEADER: u64 = 44;

fn put(file: &File, mut bytes: &[u8], mut offset: u64) -> io::Result<()> {
    while !bytes.is_empty() {
        match file.seek_write(bytes, offset)? {
            0 => return Err(io::ErrorKind::WriteZero.into()),
            count => {
                bytes = &bytes[count..];
                offset += count as u64;
            }
        }
    }
    Ok(())
}

pub struct Track {
    path: PathBuf,
    file: Option<File>,
    /// End of the sound that arrived.
    heard: i64,
    /// End of the file. What lies after `heard` is silence written ahead, and
    /// a packet that comes late replaces it.
    written: i64,
}

impl Track {
    pub fn new(path: PathBuf) -> Self {
        Self { path, file: None, heard: 0, written: 0 }
    }

    pub fn heard(&self) -> i64 {
        self.heard
    }

    pub fn started(&self) -> bool {
        self.file.is_some()
    }

    /// Store `samples` whose first sample belongs at `position`. A gap becomes
    /// silence and a repeated part is cut, so tracks from different devices keep
    /// the same timeline for the whole meeting. Differences up to `tolerance` are
    /// left alone: the sound goes on without a click. Nothing is stored from `limit`
    /// on. Returns what was stored.
    pub fn write_at<'a>(
        &mut self,
        position: i64,
        samples: &'a [i16],
        tolerance: i64,
        limit: i64,
    ) -> io::Result<&'a [i16]> {
        let gap = position - self.heard;
        let (start, skip) = match gap {
            _ if gap < -tolerance => (self.heard, (-gap) as usize),
            _ if gap > tolerance || (self.heard == 0 && gap > 0) => (position, 0),
            _ => (self.heard, 0),
        };
        let rest = samples.get(skip..).unwrap_or_default();
        let rest = &rest[..rest.len().min((limit - start).max(0) as usize)];
        if !rest.is_empty() {
            self.fill_to(start)?;
            self.put_samples(start, rest)?;
            self.heard = start + rest.len() as i64;
            self.written = self.written.max(self.heard);
        }
        Ok(rest)
    }

    /// Extend the track with silence up to `position`.
    pub fn fill_to(&mut self, position: i64) -> io::Result<()> {
        let silence = [0i16; RATE as usize];
        while self.written < position {
            let part = (position - self.written).min(RATE);
            self.put_samples(self.written, &silence[..part as usize])?;
            self.written += part;
        }
        Ok(())
    }

    /// Drop everything after `position`.
    pub fn cut_to(&mut self, position: i64) -> io::Result<()> {
        if let Some(file) = &self.file
            && file.metadata()?.len() > HEADER + position as u64 * 2
        {
            // A write that failed halfway has left more than `written` knows.
            file.set_len(HEADER + position as u64 * 2)?;
            self.written = self.written.min(position);
            self.heard = self.heard.min(position);
        }
        Ok(())
    }

    fn put_samples(&mut self, position: i64, samples: &[i16]) -> io::Result<()> {
        let file = match &mut self.file {
            Some(file) => file,
            None => self.file.insert(OpenOptions::new().write(true).create_new(true).open(&self.path)?),
        };
        // The place is always named, so a failed write cannot shift or damage
        // what is already stored: the next block goes to the same place.
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        put(file, &bytes, HEADER + position as u64 * 2)
    }

    /// Make everything written so far readable even if the program is killed.
    pub fn save(&mut self) -> io::Result<()> {
        if let Some(file) = &self.file {
            put(file, &header(self.written as u64 * 2), 0)?;
            file.sync_data()?;
        }
        Ok(())
    }
}

fn header(data: u64) -> [u8; HEADER as usize] {
    let data = u32::try_from(data).unwrap_or(u32::MAX - 36);
    let mut h = [0u8; HEADER as usize];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(data + 36).to_le_bytes());
    h[8..16].copy_from_slice(b"WAVEfmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&1u16.to_le_bytes());
    h[22..24].copy_from_slice(&1u16.to_le_bytes());
    h[24..28].copy_from_slice(&(RATE as u32).to_le_bytes());
    h[28..32].copy_from_slice(&(RATE as u32 * 2).to_le_bytes());
    h[32..34].copy_from_slice(&2u16.to_le_bytes());
    h[34..36].copy_from_slice(&16u16.to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data.to_le_bytes());
    h
}

/// Rewrite the header of a recording that was cut off. Returns its length in
/// seconds; audio written after the last save is kept too.
pub fn repair(path: &Path) -> io::Result<f64> {
    let mut file = OpenOptions::new().write(true).open(path)?;
    let size = file.metadata()?.len();
    let data = size.saturating_sub(HEADER) / 2 * 2;
    file.write_all(&header(data))?;
    if size != HEADER + data {
        file.set_len(HEADER + data)?;
    }
    file.sync_data()?;
    Ok(data as f64 / 2.0 / RATE as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(path: &Path) -> Vec<i16> {
        let bytes = std::fs::read(path).unwrap();
        bytes[44..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("live-stt-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("t.wav")
    }

    #[test]
    fn a_late_start_and_a_gap_become_silence() {
        let path = temp("gap");
        let mut track = Track::new(path.clone());
        track.write_at(100, &[5; 160], TOLERANCE, i64::MAX).unwrap();
        track.write_at(5000, &[7; 10], TOLERANCE, i64::MAX).unwrap();
        track.save().unwrap();
        let samples = read(&path);
        assert_eq!(samples.len(), 5010);
        assert_eq!((samples[99], samples[100], samples[259], samples[260]), (0, 5, 5, 0));
        assert_eq!((samples[4999], samples[5000]), (0, 7));
    }

    #[test]
    fn what_a_failed_write_has_left_is_cut_off() {
        let path = temp("half");
        let mut track = Track::new(path.clone());
        track.write_at(0, &[5; 100], TOLERANCE, i64::MAX).unwrap();
        std::io::Write::write_all(&mut OpenOptions::new().append(true).open(&path).unwrap(), &[1; 33]).unwrap();
        track.cut_to(100).unwrap();
        track.save().unwrap();
        assert_eq!(read(&path), [5; 100]);
    }

    #[test]
    fn jitter_is_kept_and_an_overlap_is_cut() {
        let path = temp("overlap");
        let mut track = Track::new(path.clone());
        track.write_at(0, &[1; 2000], TOLERANCE, i64::MAX).unwrap();
        track.write_at(1995, &[2; 100], TOLERANCE, i64::MAX).unwrap();
        assert_eq!(track.heard(), 2100);
        track.write_at(1000, &[3; 1200], TOLERANCE, i64::MAX).unwrap();
        assert_eq!(track.heard(), 2200);
        track.write_at(0, &[4; 50], TOLERANCE, i64::MAX).unwrap();
        track.save().unwrap();
        assert_eq!(read(&path).len(), 2200);
        assert_eq!(read(&path)[2150], 3);
    }

    #[test]
    fn a_late_packet_replaces_only_the_silence_written_ahead() {
        let path = temp("late");
        let mut track = Track::new(path.clone());
        track.write_at(0, &[1; 1600], TOLERANCE, i64::MAX).unwrap();
        track.fill_to(16_000).unwrap();
        assert_eq!(track.write_at(1600, &[2; 1600], TOLERANCE, i64::MAX).unwrap().len(), 1600);
        assert_eq!(track.write_at(0, &[9; 3200], TOLERANCE, i64::MAX).unwrap().len(), 0);
        track.cut_to(8000).unwrap();
        track.save().unwrap();
        let samples = read(&path);
        assert_eq!(samples.len(), 8000);
        assert!(samples[..1600].iter().all(|s| *s == 1) && samples[1600..3200].iter().all(|s| *s == 2));
        assert!(samples[3200..].iter().all(|s| *s == 0));
    }

    #[test]
    fn a_track_without_sound_leaves_no_file_until_filled() {
        let path = temp("lazy");
        let mut track = Track::new(path.clone());
        track.save().unwrap();
        assert!(!path.exists());
        track.fill_to(RATE * 2 + 5).unwrap();
        track.save().unwrap();
        assert_eq!(read(&path).len() as i64, RATE * 2 + 5);
    }

    #[test]
    fn an_interrupted_file_is_repaired_with_all_its_audio() {
        let path = temp("repair");
        let mut track = Track::new(path.clone());
        track.write_at(0, &[9; 16_000], TOLERANCE, i64::MAX).unwrap();
        track.save().unwrap();
        track.write_at(16_000, &[9; 8_000], TOLERANCE, i64::MAX).unwrap();
        drop(track);
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&[1]).unwrap();
        drop(file);
        assert_eq!(repair(&path).unwrap(), 1.5);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes.len(), 44 + 48_000);
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 48_000);
    }
}
