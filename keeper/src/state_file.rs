//! The keeper's local state, kept in one JSON file so a restart does not send an intent to the
//! venue twice: per (account, nonce), what was sent, the venue's order id and what was reported.
//! The paper venue's accounts are kept in the same file, written in the same save.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use df_elysium_core::Address;
use serde::{Deserialize, Serialize};

use crate::venue::paper::PaperState;

/// Where an intent stands on the venue side.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Stage {
    /// About to be sent, or sent with no answer: look it up before sending again.
    Sending,
    /// The venue answered; `pending` holds what to report.
    Sent,
}

/// A result to report with `reportResult`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToReport {
    pub result: u8,
    pub oid: u64,
    pub filled_sz: u64,
    pub avg_px: u64,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentRecord {
    /// The PropAccount, lowercase hex.
    pub account: String,
    /// Its HyperCore account, lowercase hex.
    pub core: String,
    pub nonce: u64,
    pub kind: u8,
    pub asset: u32,
    /// Client order id sent with the order, hex.
    pub cloid: String,
    pub stage: Stage,
    /// The venue's order id, once known.
    pub oid: u64,
    /// The next result to report, if any.
    pub pending: Option<ToReport>,
    /// The last result reported on chain; 0 when none.
    pub reported: u8,
    /// Size filled when it was last reported.
    pub reported_filled: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct StateFile {
    #[serde(skip)]
    path: PathBuf,
    /// Keyed by `account:nonce`.
    pub intents: BTreeMap<String, IntentRecord>,
    #[serde(default)]
    pub paper: Option<PaperState>,
}

pub fn intent_key(account: Address, nonce: u64) -> String {
    format!("{}:{nonce}", account.to_hex().to_ascii_lowercase())
}

impl StateFile {
    /// Reads the file, or starts empty when it does not exist.
    pub fn load(path: &Path) -> Result<StateFile> {
        let mut state = match std::fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).with_context(|| format!("reading {}", path.display()))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => StateFile::default(),
            Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
        };
        state.path = path.to_path_buf();
        Ok(state)
    }

    /// Writes the whole file: to a temporary file next to it, then renamed over it.
    pub fn save(&self) -> Result<()> {
        let text = serde_json::to_string_pretty(self)?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, text).with_context(|| format!("writing {}", tmp.display()))?;
        std::fs::rename(&tmp, &self.path).with_context(|| format!("renaming to {}", self.path.display()))?;
        Ok(())
    }

    pub fn get(&self, account: Address, nonce: u64) -> Option<&IntentRecord> {
        self.intents.get(&intent_key(account, nonce))
    }

    pub fn put(&mut self, record: IntentRecord) {
        let key = format!("{}:{}", record.account, record.nonce);
        self.intents.insert(key, record);
    }

    /// Records of `account` that still need work: resting, or with a result not yet reported.
    pub fn open_records(&self, account: Address) -> Vec<IntentRecord> {
        let prefix = format!("{}:", account.to_hex().to_ascii_lowercase());
        self.intents
            .iter()
            .filter(|(key, record)| key.starts_with(&prefix) && !crate::chain::is_final(record.reported))
            .map(|(_, record)| record.clone())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads() {
        let dir = std::env::temp_dir().join(format!("prop-keeper-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("state.json");
        let _ = std::fs::remove_file(&path);
        let mut state = StateFile::load(&path).unwrap_or_default();
        state.path = path.clone();
        let account: Address = "0x00000000000000000000000000000000000000Ab".parse().unwrap_or_default();
        state.put(IntentRecord {
            account: account.to_hex().to_ascii_lowercase(),
            core: "0x00".to_owned(),
            nonce: 4,
            kind: 1,
            asset: 0,
            cloid: "0x01".to_owned(),
            stage: Stage::Sent,
            oid: 9,
            pending: Some(ToReport { result: 1, oid: 9, filled_sz: 0, avg_px: 0, note: String::new() }),
            reported: 0,
            reported_filled: 0,
        });
        assert!(state.save().is_ok());
        let back = StateFile::load(&path).unwrap_or_default();
        assert_eq!(back.get(account, 4).map(|record| record.oid), Some(9));
        assert_eq!(back.open_records(account).len(), 1);
        let _ = std::fs::remove_file(&path);
    }
}
