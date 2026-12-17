//! The aria2 child process and its JSON-RPC channel.

use crate::settings::Settings;
use serde::Serialize;
use serde_json::{json, Value};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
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

const READY_TIMEOUT: Duration = Duration::from_secs(10);
const READY_INTERVAL: Duration = Duration::from_millis(200);
/// How often a start is retried when aria2 exits before it is ready.
const START_ATTEMPTS: usize = 3;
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
    /// aria2 exited by itself, which is what happens when the port is taken.
    /// Another attempt gets a new port and a new secret.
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
    pub fn start(settings: &Settings, data_dir: &Path) -> Result<Engine, String> {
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
        let exe = aria2c_path()?;
        let client = build_client()?;

        let mut last = String::new();
        for _ in 0..START_ATTEMPTS {
            match Engine::spawn(&exe, &client, settings, &session, &log) {
                Ok(engine) => return Ok(engine),
                Err(error) if error.retry => last = error.message,
                Err(error) => return Err(error.message),
            }
        }
        Err(last)
    }

    /// One attempt: a new port and secret, then wait for the first answer.
    fn spawn(
        exe: &Path,
        client: &reqwest::Client,
        settings: &Settings,
        session: &Path,
        log: &Path,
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
        engine.wait_until_ready(log)?;
        Ok(engine)
    }

    /// Forwards one JSON-RPC call. The RPC secret is added here and never
    /// leaves this process; the caller is responsible for the whitelist.
    pub async fn call(&self, method: &str, params: Vec<Value>) -> Result<Value, String> {
        post(&self.client, &self.url, &self.secret, method, params).await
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

    /// Waits for the first RPC answer and records the version. `Err` means the
    /// child is gone; the engine is dropped on the way out.
    fn wait_until_ready(&mut self, log: &Path) -> Result<(), StartError> {
        let deadline = Instant::now() + READY_TIMEOUT;
        loop {
            let answer = tauri::async_runtime::block_on(post(
                &self.client,
                &self.url,
                &self.secret,
                "aria2.getVersion",
                vec![],
            ));
            if let Ok(value) = answer {
                self.version = value
                    .get("version")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                return Ok(());
            }
            if self.lock_child().poll() {
                return Err(StartError {
                    message: format!(
                        "aria2 exited before it was ready; see {}",
                        log.display()
                    ),
                    retry: true,
                });
            }
            if Instant::now() >= deadline {
                self.kill();
                return Err(StartError::fatal(format!(
                    "aria2 did not answer within {} seconds; see {}",
                    READY_TIMEOUT.as_secs(),
                    log.display()
                )));
            }
            std::thread::sleep(READY_INTERVAL);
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
) -> Result<Value, String> {
    let mut all = Vec::with_capacity(params.len() + 1);
    all.push(Value::String(format!("token:{secret}")));
    all.extend(params);
    let body = json!({ "jsonrpc": "2.0", "id": "af", "method": method, "params": all });
    let response = client
        .post(url)
        .json(&body)
        .send()
        .await
        .map_err(|err| err.to_string())?;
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
}
