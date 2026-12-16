//! Pushes a snapshot of aria2 to the frontend once per second.

use crate::engine::stopped_offset;
use crate::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const STATE_EVENT: &str = "aria2://state";

/// Fields the task lists ask for. `files` is left out on purpose: a large
/// torrent would make this payload too heavy to send every second.
const KEYS: &[&str] = &[
    "gid",
    "status",
    "totalLength",
    "completedLength",
    "uploadLength",
    "downloadSpeed",
    "uploadSpeed",
    "connections",
    "numSeeders",
    "seeder",
    "dir",
    "errorCode",
    "errorMessage",
    "addedOn",
    "completedOn",
    "following",
    "belongsTo",
    "infoHash",
    "infoName",
    "numPieces",
    "pieceLength",
    "bittorrent",
];

const WAITING_LIMIT: u64 = 1000;
const STOPPED_LIMIT: u64 = 200;
const INTERVAL: Duration = Duration::from_secs(1);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateSnapshot {
    pub connected: bool,
    pub error: Option<String>,
    pub active: Vec<Value>,
    pub waiting: Vec<Value>,
    pub stopped: Vec<Value>,
    pub stat: Value,
}

impl StateSnapshot {
    fn offline(error: String) -> Self {
        Self {
            connected: false,
            error: Some(error),
            active: Vec::new(),
            waiting: Vec::new(),
            stopped: Vec::new(),
            stat: zero_stat(),
        }
    }
}

/// Polls forever: once immediately, then every second. A failed tick reports
/// the reason and the next one recovers on its own.
pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(INTERVAL);
        loop {
            ticker.tick().await;
            if let Some(snapshot) = tick(&app).await {
                if let Err(err) = app.emit(STATE_EVENT, snapshot) {
                    eprintln!("failed to emit {STATE_EVENT}: {err}");
                }
            }
        }
    });
}

/// `None` while the engine is being stopped on purpose: the last snapshot
/// stays on screen instead of being replaced by an "engine is down" report.
async fn tick(app: &AppHandle) -> Option<StateSnapshot> {
    let state = app.state::<AppState>();
    if state.stopping.load(Ordering::SeqCst) {
        return None;
    }
    let Some(engine) = state.engine.as_ref() else {
        return Some(StateSnapshot::offline(
            state
                .engine_error
                .clone()
                .unwrap_or_else(|| "the download engine is not running".to_string()),
        ));
    };

    // aria2 pages the stopped list from its oldest entry, so the offset needs
    // the current length of that list. `numStopped` is that length;
    // `numStoppedTotal` only ever grows and ignores purged records, so it
    // would leave the offset past the end of the list.
    let stat = match engine.call("aria2.getGlobalStat", vec![]).await {
        Ok(stat) => stat,
        Err(err) => return Some(StateSnapshot::offline(err)),
    };
    let num_stopped = stat
        .get("numStopped")
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    let offset = stopped_offset(num_stopped, STOPPED_LIMIT);

    let keys = json!(KEYS);
    let (active, waiting, stopped) = tokio::join!(
        engine.call("aria2.tellActive", vec![keys.clone()]),
        engine.call(
            "aria2.tellWaiting",
            vec![json!(0), json!(WAITING_LIMIT), keys.clone()],
        ),
        engine.call(
            "aria2.tellStopped",
            vec![json!(offset), json!(STOPPED_LIMIT), keys.clone()],
        ),
    );

    match (active, waiting, stopped) {
        (Ok(active), Ok(waiting), Ok(stopped)) => Some(StateSnapshot {
            connected: true,
            error: None,
            active: into_array(active),
            waiting: into_array(waiting),
            stopped: into_array(stopped),
            stat,
        }),
        (active, waiting, stopped) => {
            let error = [active, waiting, stopped]
                .into_iter()
                .find_map(Result::err)
                .unwrap_or_else(|| "the download engine is not answering".to_string());
            Some(StateSnapshot::offline(error))
        }
    }
}

fn into_array(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        _ => Vec::new(),
    }
}

/// What the frontend sees while the engine is down: a full-shaped stat with
/// zeros, so the speed chart keeps working.
fn zero_stat() -> Value {
    json!({
        "downloadSpeed": "0",
        "uploadSpeed": "0",
        "numActive": "0",
        "numWaiting": "0",
        "numStopped": "0",
        "numStoppedTotal": "0"
    })
}
