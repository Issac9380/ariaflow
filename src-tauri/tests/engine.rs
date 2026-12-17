//! End-to-end check of the engine: a local HTTP server, a real `aria2c`, a
//! real download, then a clean shutdown.

use ariaflow_lib::engine::Engine;
use ariaflow_lib::settings::Settings;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

const BODY: &[u8; 64] = &[b'a'; 64];

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ariaflow-engine-test-{tag}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

/// Serves the same 64 bytes on every request, on a random loopback port.
fn spawn_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind the test server");
    let port = listener.local_addr().expect("read the test port").port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { break };
            std::thread::spawn(move || serve(stream));
        }
    });
    port
}

fn serve(mut stream: TcpStream) {
    let mut buffer = [0u8; 4096];
    let mut read = 0;
    while read < buffer.len() {
        match stream.read(&mut buffer[read..]) {
            Ok(0) => break,
            Ok(count) => {
                read += count;
                if buffer[..read].windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let head_only = buffer[..read].starts_with(b"HEAD");
    let mut response = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
        BODY.len()
    )
    .into_bytes();
    if !head_only {
        response.extend_from_slice(BODY);
    }
    let _ = stream.write_all(&response);
    let _ = stream.flush();
}

#[test]
fn downloads_a_small_file_then_shuts_down() {
    let port = spawn_server();
    let data_dir = temp_dir("data");
    let download_dir = temp_dir("downloads");
    let settings = Settings {
        download_dir: download_dir.to_string_lossy().into_owned(),
        ..Settings::default()
    };

    // `Engine::start` blocks on the Tauri runtime, so it must run outside any
    // async context; the awaited part follows below.
    let engine = Engine::start(&settings, &data_dir, &AtomicBool::new(false))
        .expect("start the engine");

    tauri::async_runtime::block_on(async {
        let url = format!("http://127.0.0.1:{port}/file.bin");
        let gid = engine
            .call("aria2.addUri", vec![json!([url])])
            .await
            .expect("addUri")
            .as_str()
            .expect("addUri returns a gid")
            .to_string();

        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let status = engine
                .call("aria2.tellStatus", vec![json!(gid)])
                .await
                .expect("tellStatus");
            if status.get("status").and_then(Value::as_str) == Some("complete") {
                assert_eq!(
                    status.get("completedLength").and_then(Value::as_str),
                    Some("64")
                );
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the download did not finish in time: {status}"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        engine.shutdown().await;
    });

    assert!(!engine.info().running, "aria2 should have exited");
    let file = download_dir.join("file.bin");
    let bytes =
        std::fs::read(&file).unwrap_or_else(|err| panic!("read {}: {err}", file.display()));
    assert_eq!(bytes.len(), 64);
}
