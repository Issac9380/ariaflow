//! The aria2 child process and its JSON-RPC channel.

use crate::settings::Settings;
use serde::Serialize;
use serde_json::{json, Value};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Methods the frontend may call, without the `aria2.` prefix.
///
/// `shutdown`, `forceShutdown` and `saveSession` are deliberately absent: the
/// frontend must not be able to stop the engine or rewrite its session file.
const ALLOWED_METHODS: &[&str] = &[
    "addUri",
    "addTorrent",
    "addMetalink",
    "remove",
    "forceRemove",
    "pause",
    "pauseAll",
    "unpause",
    "unpauseAll",
    "tellStatus",
    "tellActive",
    "tellWaiting",
    "tellStopped",
    "getUris",
    "getFiles",
    "getPeers",
    "getServers",
    "getGlobalStat",
    "getGlobalOption",
    "changeGlobalOption",
    "getOption",
    "changeOption",
    "purgeDownloadResult",
    "removeDownloadResult",
    "getSessionInfo",
    "getVersion",
];

/// How long one attempt waits for the first RPC answer. A cold start can take
/// far longer than a warm one, because antivirus software scans the new
/// `aria2c.exe` before it is allowed to run.
const READY_TIMEOUT: Duration = Duration::from_secs(30);
/// How long each attempt after the first waits. A retry is not a cold start,
/// and an aria2 that never answers must not keep the app "connecting" for
/// long: three full waits would take a minute and a half.
const RETRY_TIMEOUT: Duration = Duration::from_secs(10);
const READY_INTERVAL: Duration = Duration::from_millis(200);
/// How long one readiness probe may take, so that the wait stays responsive
/// to the deadline and to a cancelled start.
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// How often a wait checks for an exit or a cancellation while a probe is
/// still in flight.
const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// How often a start is retried when aria2 exits before it is ready, or does
/// not answer in time.
const START_ATTEMPTS: usize = 3;
/// Why a start was given up: the app is shutting down.
const CANCELLED: &str = "the start was cancelled";
/// A log larger than this is emptied at start.
const LOG_LIMIT: u64 = 5 * 1024 * 1024;
// aria2 answers `aria2.shutdown` at once and exits about three seconds later,
// once it has saved its session.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(6);
const SHUTDOWN_INTERVAL: Duration = Duration::from_millis(100);
const SHUTDOWN_REQUEST_TIMEOUT: Duration = Duration::from_secs(1);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// What the frontend shows about the engine.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub version: String,
    pub port: u16,
    pub pid: u32,
    pub running: bool,
}

/// True when `method` is `aria2.<name>` with `<name>` on the whitelist.
pub fn is_allowed(method: &str) -> bool {
    method
        .strip_prefix("aria2.")
        .is_some_and(|name| ALLOWED_METHODS.contains(&name))
}

/// True when `path` is the download directory itself or lives inside it.
///
/// Both sides are normalized first, so `..` segments and symlinks cannot be
/// used to step outside, and a sibling such as `Downloads2` is rejected.
pub fn is_path_allowed(path: &Path, download_dir: &Path) -> bool {
    let (Some(path), Some(dir)) = (normalize(path), normalize(download_dir)) else {
        return false;
    };
    let mut rest = path.components();
    for component in dir.components() {
        match rest.next() {
            Some(next) if component_eq(&next, &component) => {}
            _ => return false,
        }
    }
    true
}

/// Offset that keeps only the `limit` most recently stopped downloads.
pub fn stopped_offset(total: u64, limit: u64) -> u64 {
    total.saturating_sub(limit)
}

/// True when `name` can be used as the `out` option of a download: a plain
/// file name. A name with a path in it would make aria2 write outside the
/// download directory; the other characters and a trailing dot or space
/// cannot be used in a Windows file name at all.
pub fn is_file_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        && !name.ends_with(['.', ' '])
}

struct ChildState {
    child: Child,
    exited: bool,
}

/// Why one attempt to start aria2 failed.
struct StartError {
    message: String,
    /// The attempt is worth repeating with a new port and a new secret: aria2
    /// exited by itself, which is what happens when the port is taken, or it
    /// stayed silent past the deadline, which is what a slow first scan does.
    retry: bool,
}

impl StartError {
    fn fatal(message: String) -> Self {
        Self {
            message,
            retry: false,
        }
    }
}

/// How one readiness probe ended.
enum Probe {
    /// aria2 answered.
    Answered(Value),
    /// aria2 exited.
    Exited,
    /// The start was cancelled.
    Cancelled,
    /// Nothing answered.
    Silent,
}

/// Completes once `done` reports true, checking every [`POLL_INTERVAL`].
async fn wait_until(mut done: impl FnMut() -> bool) {
    while !done() {
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

impl ChildState {
    /// Polls the OS once; true when the child is gone.
    fn poll(&mut self) -> bool {
        if !self.exited {
            if let Ok(Some(_)) = self.child.try_wait() {
                self.exited = true;
            }
        }
        self.exited
    }
}

pub struct Engine {
    client: reqwest::Client,
    url: String,
    secret: String,
    version: String,
    port: u16,
    child: Mutex<ChildState>,
    /// Held for its side effect: closing the job ends aria2c.
    #[cfg(windows)]
    _job: Option<job::Job>,
}

impl Engine {
    /// Starts `aria2c` on a free loopback port and waits until it answers RPC.
    ///
    /// `data_dir` holds the session file and the log; it is created when missing.
    /// `cancel` is checked before every attempt and while waiting; the caller
    /// sets it when the app is shutting down.
    pub fn start(
        settings: &Settings,
        data_dir: &Path,
        cancel: &AtomicBool,
    ) -> Result<Engine, String> {
        std::fs::create_dir_all(data_dir)
            .map_err(|err| format!("failed to create {}: {err}", data_dir.display()))?;
        let session = data_dir.join("session.txt");
        if !session.exists() {
            // aria2 refuses to start when --input-file points at nothing.
            std::fs::write(&session, "")
                .map_err(|err| format!("failed to create {}: {err}", session.display()))?;
        }
        let log = data_dir.join("aria2.log");
        truncate_large_log(&log);
        start_with(&aria2c_path()?, settings, &session, &log, cancel)
    }

    /// One attempt: a new port and secret, then wait for the first answer,
    /// for at most `timeout`.
    fn spawn(
        exe: &Path,
        client: &reqwest::Client,
        settings: &Settings,
        session: &Path,
        log: &Path,
        cancel: &AtomicBool,
        timeout: Duration,
    ) -> Result<Engine, StartError> {
        let port = free_port().map_err(StartError::fatal)?;
        let secret = uuid::Uuid::new_v4().simple().to_string();
        let url = format!("http://127.0.0.1:{port}/jsonrpc");

        let mut command = Command::new(exe);
        command
            .arg("--enable-rpc")
            .arg("--rpc-listen-all=false")
            .arg(format!("--rpc-listen-port={port}"))
            .arg(format!("--rpc-secret={secret}"))
            .arg("--rpc-max-request-size=32M")
            .arg(format!("--input-file={}", session.display()))
            .arg(format!("--save-session={}", session.display()))
            // Completed and removed downloads stay out of the session file. aria2
            // would add them again on the next start and download files the user
            // has since deleted. AriaFlow keeps those records itself, in
            // src/lib/records.ts.
            .arg("--save-session-interval=30")
            .arg("--seed-time=0")
            .arg(format!(
                "--max-concurrent-downloads={}",
                settings.max_concurrent
            ))
            .arg(format!(
                "--max-connection-per-server={}",
                settings.max_connections
            ))
            .arg("--split=16")
            .arg("--continue")
            .arg(format!("--log={}", log.display()))
            // The default level writes every request, including URLs that
            // carry a password. Notices, warnings and errors are enough.
            .arg("--log-level=notice")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if !settings.download_dir.is_empty() {
            command.arg(format!("--dir={}", settings.download_dir));
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW: aria2 must not flash a console window.
            command.creation_flags(0x0800_0000);
        }

        let child = command
            .spawn()
            .map_err(|err| StartError::fatal(format!("failed to start {}: {err}", exe.display())))?;
        #[cfg(windows)]
        let job = job::Job::attach(&child);
        let mut engine = Engine {
            client: client.clone(),
            url,
            secret,
            version: String::new(),
            port,
            child: Mutex::new(ChildState {
                child,
                exited: false,
            }),
            #[cfg(windows)]
            _job: job,
        };
        engine.wait_until_ready_for(log, cancel, timeout)?;
        Ok(engine)
    }

    /// Forwards one JSON-RPC call. The RPC secret is added here and never
    /// leaves this process; the caller is responsible for the whitelist.
    pub async fn call(&self, method: &str, params: Vec<Value>) -> Result<Value, String> {
        self.call_with_timeout(method, params, None).await
    }

    /// The same call with a deadline of its own.
    pub async fn call_with_timeout(
        &self,
        method: &str,
        params: Vec<Value>,
        timeout: Option<Duration>,
    ) -> Result<Value, String> {
        post(&self.client, &self.url, &self.secret, method, params, timeout).await
    }

    /// Whether the child is alive and answers the call the poller makes
    /// first, within a short time. A restart asks this before it ends a
    /// running engine: the offline screen can come from one failed poll
    /// while aria2 is fine.
    pub async fn is_healthy(&self) -> bool {
        self.info().running
            && self
                .call_with_timeout("aria2.getGlobalStat", vec![], Some(PROBE_TIMEOUT))
                .await
                .is_ok()
    }

    pub fn info(&self) -> EngineInfo {
        let mut guard = self.lock_child();
        let exited = guard.poll();
        EngineInfo {
            version: self.version.clone(),
            port: self.port,
            pid: guard.child.id(),
            running: !exited,
        }
    }

    /// Asks aria2 to save its session and quit, then kills it after 6 seconds.
    ///
    /// aria2 answers the request and exits a few seconds later, so the
    /// response is not waited for.
    pub async fn shutdown(&self) {
        let _ = tokio::time::timeout(
            SHUTDOWN_REQUEST_TIMEOUT,
            self.call("aria2.shutdown", vec![]),
        )
        .await;
        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        loop {
            if self.lock_child().poll() {
                return;
            }
            if Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(SHUTDOWN_INTERVAL).await;
        }
        self.kill();
    }

    /// Waits for the first RPC answer and records the version, for at most
    /// `timeout`. `Err` means the child is gone; the engine is dropped on the
    /// way out.
    fn wait_until_ready_for(
        &mut self,
        log: &Path,
        cancel: &AtomicBool,
        timeout: Duration,
    ) -> Result<(), StartError> {
        let deadline = Instant::now() + timeout;
        loop {
            match tauri::async_runtime::block_on(self.probe(cancel)) {
                Probe::Answered(value) => {
                    self.version = value
                        .get("version")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    return Ok(());
                }
                Probe::Exited => {
                    return Err(StartError {
                        message: format!(
                            "aria2 exited before it was ready; see {}",
                            log.display()
                        ),
                        retry: true,
                    });
                }
                Probe::Cancelled => {
                    self.kill();
                    return Err(StartError::fatal(CANCELLED.to_string()));
                }
                Probe::Silent => {}
            }
            if Instant::now() >= deadline {
                self.kill();
                return Err(StartError {
                    message: format!(
                        "aria2 did not answer within {} seconds; see {}",
                        timeout.as_secs(),
                        log.display()
                    ),
                    retry: true,
                });
            }
            std::thread::sleep(READY_INTERVAL);
        }
    }

    /// One readiness probe, abandoned as soon as aria2 exits or the start is
    /// cancelled. A probe against a port nothing listens on can hang until its
    /// deadline on a machine whose VPN filters loopback, and neither a failed
    /// start nor a quit should wait for that.
    async fn probe(&self, cancel: &AtomicBool) -> Probe {
        let answer = post(
            &self.client,
            &self.url,
            &self.secret,
            "aria2.getVersion",
            vec![],
            Some(PROBE_TIMEOUT),
        );
        tokio::select! {
            answer = answer => match answer {
                Ok(value) => Probe::Answered(value),
                Err(_) => Probe::Silent,
            },
            _ = wait_until(|| self.lock_child().poll()) => Probe::Exited,
            _ = wait_until(|| cancel.load(Ordering::SeqCst)) => Probe::Cancelled,
        }
    }

    fn kill(&self) {
        let mut guard = self.lock_child();
        if !guard.exited {
            let _ = guard.child.kill();
            let _ = guard.child.wait();
            guard.exited = true;
        }
    }

    fn lock_child(&self) -> MutexGuard<'_, ChildState> {
        self.child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The attempts of [`Engine::start`], with the executable and the files given.
fn start_with(
    exe: &Path,
    settings: &Settings,
    session: &Path,
    log: &Path,
    cancel: &AtomicBool,
) -> Result<Engine, String> {
    let client = build_client()?;
    let mut last = String::new();
    for attempt in 0..START_ATTEMPTS {
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED.to_string());
        }
        match Engine::spawn(
            exe,
            &client,
            settings,
            session,
            log,
            cancel,
            attempt_timeout(attempt),
        ) {
            Ok(engine) => return Ok(engine),
            Err(error) if error.retry => last = error.message,
            Err(error) => return Err(error.message),
        }
    }
    Err(format!("{last} (after {START_ATTEMPTS} attempts)"))
}

/// How long attempt number `attempt`, counted from 0, waits for the first
/// answer: the full wait once, a shorter one for every retry.
fn attempt_timeout(attempt: usize) -> Duration {
    if attempt == 0 {
        READY_TIMEOUT
    } else {
        RETRY_TIMEOUT
    }
}

impl Drop for Engine {
    /// Never leave an orphaned `aria2c.exe` behind.
    fn drop(&mut self) {
        let state = self
            .child
            .get_mut()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !state.exited {
            let _ = state.child.kill();
            let _ = state.child.wait();
        }
    }
}

/// Windows job object. The system ends every process in the job when the last
/// handle to it is closed, and that happens however AriaFlow goes away: normal
/// exit, crash, or the updater's `std::process::exit`. Without it an
/// `aria2c.exe` could stay behind in the background and the next start would
/// run a second engine on the same session file.
#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct Job(HANDLE);

    // SAFETY: the handle belongs to this value alone and is only passed to the
    // job object functions, which accept a job handle from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        /// Puts `child` into a new kill-on-close job. `None` when Windows
        /// refuses: the job is a safety net, so the engine starts without it.
        pub fn attach(child: &Child) -> Option<Job> {
            // SAFETY: plain Win32 calls. The info struct is fully initialized
            // and passed with its own size, and the child's process handle
            // stays open for as long as the `Child` lives.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let configured = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&info).cast(),
                    u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
                        .ok()?,
                ) != 0;
                if !configured || AssignProcessToJobObject(job, child.as_raw_handle()) == 0 {
                    CloseHandle(job);
                    return None;
                }
                Some(Job(job))
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle is closed once, here, and never used again.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        #[test]
        fn closing_the_job_ends_the_child() {
            // `ping` keeps the shell alive for about 20 seconds unless it is
            // killed.
            let mut child = Command::new("cmd.exe")
                .args(["/c", "ping", "-n", "20", "127.0.0.1"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(0x0800_0000)
                .spawn()
                .expect("spawn cmd.exe");
            let job = Job::attach(&child).expect("attach to a job");

            drop(job);

            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                assert!(Instant::now() < deadline, "the child outlived its job");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

async fn post(
    client: &reqwest::Client,
    url: &str,
    secret: &str,
    method: &str,
    params: Vec<Value>,
    timeout: Option<Duration>,
) -> Result<Value, String> {
    let mut all = Vec::with_capacity(params.len() + 1);
    all.push(Value::String(format!("token:{secret}")));
    all.extend(params);
    let body = json!({ "jsonrpc": "2.0", "id": "af", "method": method, "params": all });
    let mut request = client.post(url).json(&body);
    if let Some(timeout) = timeout {
        request = request.timeout(timeout);
    }
    let response = request.send().await.map_err(|err| err.to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|err| err.to_string())?;
    let value: Value = serde_json::from_str(&text).map_err(|err| {
        format!("aria2 answered HTTP {status} with a body that is not JSON ({err})")
    })?;
    if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("aria2 reported an error");
        return Err(message.to_string());
    }
    value
        .get("result")
        .cloned()
        .ok_or_else(|| format!("aria2 answered without a result: {text}"))
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        // The engine always listens on loopback. A system proxy must never be
        // asked to reach it, or a VPN that turns one on would cut the app off
        // from its own engine.
        .no_proxy()
        .build()
        .map_err(|err| format!("failed to create the HTTP client: {err}"))
}

fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|err| format!("failed to reserve a loopback port: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("failed to read the reserved port: {err}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Empties the log when it has grown past [`LOG_LIMIT`], so that months of
/// use cannot fill the disk. A small log is left as it is.
fn truncate_large_log(log: &Path) {
    let too_large = std::fs::metadata(log)
        .map(|meta| meta.len() > LOG_LIMIT)
        .unwrap_or(false);
    if too_large {
        let _ = std::fs::File::create(log);
    }
}

/// The sidecar next to the running executable, else the build tree copy.
fn aria2c_path() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        for name in ["aria2c.exe", "aria2c-x86_64-pc-windows-msvc.exe"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    let fallback = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join("aria2c-x86_64-pc-windows-msvc.exe");
    if fallback.is_file() {
        Ok(fallback)
    } else {
        Err(format!("aria2c was not found at {}", fallback.display()))
    }
}

/// Resolves symlinks and `..` when the path exists, and the same segments
/// lexically when it does not.
fn normalize(path: &Path) -> Option<PathBuf> {
    if let Ok(real) = std::fs::canonicalize(path) {
        return Some(strip_verbatim(real));
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(path)
    };
    Some(lexical_normalize(&absolute))
}

/// `canonicalize` returns `\\?\C:\...`; drop the prefix so both sides of the
/// comparison look the same.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().into_owned();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path,
    }
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn component_eq(left: &Component<'_>, right: &Component<'_>) -> bool {
    let (left, right) = (
        left.as_os_str().to_string_lossy(),
        right.as_os_str().to_string_lossy(),
    );
    if cfg!(windows) {
        left.eq_ignore_ascii_case(&right)
    } else {
        left == right
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ariaflow-engine-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn whitelist_allows_and_rejects() {
        assert!(is_allowed("aria2.addUri"));
        assert!(is_allowed("aria2.tellStatus"));
        assert!(is_allowed("aria2.getVersion"));
        assert!(!is_allowed("aria2.shutdown"));
        assert!(!is_allowed("aria2.forceShutdown"));
        assert!(!is_allowed("aria2.saveSession"));
        assert!(!is_allowed("addUri"));
        assert!(!is_allowed("aria2."));
        assert!(!is_allowed(""));
    }

    #[test]
    fn path_allowed_inside_and_outside() {
        let root = temp_dir("paths");
        let downloads = root.join("Downloads");
        let sibling = root.join("Downloads2");
        let other = root.join("other");
        for dir in [&downloads, &sibling, &other] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("file.txt"), b"x").unwrap();
        }

        assert!(is_path_allowed(&downloads.join("file.txt"), &downloads));
        assert!(is_path_allowed(&downloads, &downloads));
        assert!(!is_path_allowed(&other.join("file.txt"), &downloads));
        assert!(!is_path_allowed(&sibling.join("file.txt"), &downloads));
        assert!(!is_path_allowed(
            &downloads.join("..").join("other").join("file.txt"),
            &downloads
        ));
    }

    #[test]
    fn stopped_offset() {
        assert_eq!(super::stopped_offset(50, 200), 0);
        assert_eq!(super::stopped_offset(200, 200), 0);
        assert_eq!(super::stopped_offset(250, 200), 50);
    }

    #[test]
    fn file_name_rejects_paths_and_reserved_characters() {
        for name in ["report.pdf", "下载 (1).zip", ".hidden", "a.b.c", "file-name_v2"] {
            assert!(is_file_name(name), "{name}");
        }
        for name in [
            "..\\..\\..\\Users\\me\\Desktop\\report.exe",
            "../report.exe",
            "C:report.exe",
            "folder/report.exe",
            "..",
            ".",
            "",
            "a:b",
            "a*b",
            "a?b",
            "a\"b",
            "a<b",
            "a>b",
            "a|b",
            "name.",
            "name ",
            "a\u{0}b",
        ] {
            assert!(!is_file_name(name), "{name:?}");
        }
    }

    #[test]
    fn large_log_is_emptied_and_small_log_is_kept() {
        let dir = temp_dir("log");
        let log = dir.join("aria2.log");

        // A missing log is not an error.
        truncate_large_log(&log);
        assert!(!log.exists());

        std::fs::write(&log, b"small").unwrap();
        truncate_large_log(&log);
        assert_eq!(std::fs::read(&log).unwrap(), b"small");

        std::fs::write(&log, vec![b'x'; LOG_LIMIT as usize + 1]).unwrap();
        truncate_large_log(&log);
        assert_eq!(std::fs::metadata(&log).unwrap().len(), 0);
    }

    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// A process that stays alive for about 30 seconds.
    fn long_lived_child() -> Child {
        let mut command = Command::new("cmd.exe");
        command
            .args(["/c", "ping", "-n", "30", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        command.spawn().expect("spawn cmd.exe")
    }

    /// An engine that probes `port`, with a child that is still running.
    fn engine_probing(port: u16) -> Engine {
        let child = long_lived_child();
        #[cfg(windows)]
        let job = job::Job::attach(&child);
        Engine {
            client: build_client().unwrap(),
            url: format!("http://127.0.0.1:{port}/jsonrpc"),
            secret: "secret".to_string(),
            version: String::new(),
            port,
            child: Mutex::new(ChildState {
                child,
                exited: false,
            }),
            #[cfg(windows)]
            _job: job,
        }
    }

    /// Answers every request the way aria2 answers `getVersion`.
    fn aria2_that_answers() -> (u16, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let body = r#"{"jsonrpc":"2.0","id":"af","result":{"version":"1.37.0"}}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (port, handle)
    }

    #[test]
    fn ready_when_aria2_answers() {
        let (port, _server) = aria2_that_answers();
        let mut engine = engine_probing(port);

        engine
            .wait_until_ready_for(
                Path::new("aria2.log"),
                &AtomicBool::new(false),
                Duration::from_secs(10),
            )
            .map_err(|error| error.message)
            .expect("aria2 answered");

        assert_eq!(engine.version, "1.37.0");
        assert!(engine.info().running);
    }

    #[test]
    fn a_silent_aria2_is_killed_and_the_attempt_can_be_repeated() {
        // Nothing listens on a free port, so every probe is refused.
        let port = free_port().unwrap();
        let mut engine = engine_probing(port);

        let error = engine
            .wait_until_ready_for(
                Path::new("aria2.log"),
                &AtomicBool::new(false),
                Duration::from_millis(600),
            )
            .err()
            .expect("a silent aria2 is not ready");

        assert!(error.retry, "{}", error.message);
        assert!(
            error.message.starts_with("aria2 did not answer within"),
            "{}",
            error.message
        );
        assert!(!engine.info().running, "aria2 is still running");
    }

    #[test]
    fn only_the_first_attempt_waits_for_a_cold_start() {
        assert_eq!(attempt_timeout(0), READY_TIMEOUT);
        for attempt in 1..START_ATTEMPTS {
            assert_eq!(attempt_timeout(attempt), RETRY_TIMEOUT);
        }
        // An aria2 that never answers must not keep the app "connecting"
        // for longer than this.
        let total: Duration = (0..START_ATTEMPTS).map(attempt_timeout).sum();
        assert!(total <= Duration::from_secs(50), "{total:?}");
    }

    #[test]
    fn cancelling_stops_the_wait_and_kills_aria2() {
        let port = free_port().unwrap();
        let mut engine = engine_probing(port);

        let error = engine
            .wait_until_ready_for(
                Path::new("aria2.log"),
                &AtomicBool::new(true),
                Duration::from_secs(30),
            )
            .err()
            .expect("a cancelled wait returns an error");

        assert!(!error.retry);
        assert_eq!(error.message, CANCELLED);
        assert!(!engine.info().running, "aria2 is still running");
    }

    #[test]
    fn start_gives_up_after_three_attempts_when_aria2_exits() {
        let dir = temp_dir("start");
        let session = dir.join("session.txt");
        let log = dir.join("aria2.log");

        // whoami rejects the unknown options and exits at once.
        let started = Instant::now();
        let error = start_with(
            Path::new("whoami.exe"),
            &Settings::default(),
            &session,
            &log,
            &AtomicBool::new(false),
        )
        .err()
        .expect("aria2 that exits is an error");

        assert!(error.contains("exited before it was ready"), "{error}");
        // The exit must be noticed without waiting for a probe to time out:
        // three attempts that each cost a probe deadline take six seconds on
        // a machine where a refused connection is slow.
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn a_cancelled_start_does_not_spawn_aria2() {
        let dir = temp_dir("cancel");
        let session = dir.join("session.txt");
        let log = dir.join("aria2.log");

        let error = start_with(
            Path::new("whoami.exe"),
            &Settings::default(),
            &session,
            &log,
            &AtomicBool::new(true),
        )
        .err()
        .expect("a cancelled start returns an error");

        assert_eq!(error, CANCELLED);
    }

    #[test]
    fn the_loopback_client_ignores_a_proxy() {
        let (port, _server) = aria2_that_answers();
        let keys = [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
        ];
        let saved: Vec<_> = keys
            .iter()
            .map(|key| (*key, std::env::var_os(key)))
            .collect();
        // A proxy that refuses everything. reqwest reads these when it is
        // allowed to use a proxy; the loopback client must not.
        for (key, _) in &saved {
            std::env::set_var(key, "http://127.0.0.1:1");
        }
        let client = build_client().unwrap();
        let answer = tauri::async_runtime::block_on(post(
            &client,
            &format!("http://127.0.0.1:{port}/jsonrpc"),
            "secret",
            "aria2.getVersion",
            vec![],
            None,
        ));
        for (key, value) in saved {
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }

        assert_eq!(answer.unwrap()["version"], "1.37.0");
    }
}
