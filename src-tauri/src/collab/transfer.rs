// File transfers on extra QUIC streams of a collab connection (the first
// stream carries the session messages). The side that wants a file opens a
// bidirectional stream and sends one request frame:
//   {"type":"fetch","assetId":n}      guest -> host: a manifest entry
//   {"type":"fetchOffer","offerId":n} host -> guest: a file the guest offered
// The other side answers {"type":"file","size":n} followed by exactly `size`
// raw bytes, or {"type":"rejected","reason":"..."}. The receiver checks the
// size and the blake3 hash it already knows before keeping the file.

use std::path::Path;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::wire::{self, MAX_HELLO_BYTES};

const CHUNK: usize = 64 * 1024;
// Bytes between two progress callbacks
pub const PROGRESS_STEP: u64 = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FileRequest {
    #[serde(rename_all = "camelCase")]
    Fetch { asset_id: u64 },
    #[serde(rename_all = "camelCase")]
    FetchOffer { offer_id: u64 },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum FileReply {
    File { size: u64 },
    Rejected { reason: String },
}

fn encode<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

pub async fn read_request<R: AsyncRead + Unpin>(recv: &mut R) -> Result<FileRequest, String> {
    let text = wire::read_frame(recv, MAX_HELLO_BYTES)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "the stream closed before its request".to_string())?;
    serde_json::from_str(&text).map_err(|_| "invalid file request".to_string())
}

pub async fn send_rejection<W: AsyncWrite + Unpin>(send: &mut W, reason: &str) {
    let _ = wire::write_frame(
        send,
        &encode(&FileReply::Rejected {
            reason: reason.to_string(),
        }),
    )
    .await;
}

// Sends `path`, which must still be `size` bytes long
pub async fn send_file<W: AsyncWrite + Unpin>(
    send: &mut W,
    path: &Path,
    size: u64,
) -> Result<(), String> {
    let mut file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(_) => {
            send_rejection(send, "The file is no longer available").await;
            return Err("file not found".to_string());
        }
    };
    let on_disk = file.metadata().await.map(|m| m.len()).unwrap_or(u64::MAX);
    if on_disk != size {
        send_rejection(send, "The file changed since it was shared").await;
        return Err("file changed".to_string());
    }
    wire::write_frame(send, &encode(&FileReply::File { size }))
        .await
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; CHUNK];
    let mut left = size;
    while left > 0 {
        let want = (left as usize).min(CHUNK);
        let n = file
            .read(&mut buf[..want])
            .await
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("the file got shorter while sending".to_string());
        }
        send.write_all(&buf[..n]).await.map_err(|e| e.to_string())?;
        left -= n as u64;
    }
    send.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

// Asks for one file and writes it to `dest` (removed again on any error).
// `on_progress` gets the bytes received so far.
#[allow(clippy::too_many_arguments)]
pub async fn receive_file<R, W>(
    send: &mut W,
    recv: &mut R,
    request: FileRequest,
    size: u64,
    hash: &str,
    dest: &Path,
    mut on_progress: impl FnMut(u64),
) -> Result<(), String>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    wire::write_frame(send, &encode(&request))
        .await
        .map_err(|e| e.to_string())?;
    send.flush().await.map_err(|e| e.to_string())?;
    let reply = wire::read_frame(recv, MAX_HELLO_BYTES)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "the other side closed the stream".to_string())?;
    match serde_json::from_str::<FileReply>(&reply) {
        Ok(FileReply::File { size: announced }) if announced == size => {}
        Ok(FileReply::File { .. }) => return Err("the file has another size".to_string()),
        Ok(FileReply::Rejected { reason }) => return Err(reason),
        Err(_) => return Err("unexpected reply".to_string()),
    }
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| e.to_string())?;
    }
    let result = async {
        let mut file = tokio::fs::File::create(dest)
            .await
            .map_err(|e| e.to_string())?;
        let mut hasher = blake3::Hasher::new();
        let mut buf = vec![0u8; CHUNK];
        let mut received: u64 = 0;
        let mut reported: u64 = 0;
        while received < size {
            let want = ((size - received) as usize).min(CHUNK);
            let n = recv
                .read(&mut buf[..want])
                .await
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("the transfer was cut short".to_string());
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n]).await.map_err(|e| e.to_string())?;
            received += n as u64;
            if received - reported >= PROGRESS_STEP || received == size {
                reported = received;
                on_progress(received);
            }
        }
        file.flush().await.map_err(|e| e.to_string())?;
        file.sync_all().await.map_err(|e| e.to_string())?;
        if hasher.finalize().to_hex().as_str() != hash {
            return Err("the file arrived damaged (hash mismatch)".to_string());
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(dest).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hiro_collab_transfer_{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn requests_round_trip() {
        let fetch = encode(&FileRequest::Fetch { asset_id: 7 });
        assert_eq!(fetch, r#"{"type":"fetch","assetId":7}"#);
        let offer = encode(&FileRequest::FetchOffer { offer_id: 3 });
        assert_eq!(offer, r#"{"type":"fetchOffer","offerId":3}"#);
        assert_eq!(
            serde_json::from_str::<FileRequest>(&offer).unwrap(),
            FileRequest::FetchOffer { offer_id: 3 }
        );
    }

    async fn transfer(
        content: &[u8],
        announced_size: u64,
        hash: &str,
        dir: &Path,
    ) -> (Result<(), String>, Vec<u64>) {
        let src = dir.join("src.bin");
        std::fs::write(&src, content).unwrap();
        let dest = dir.join("out/dest.part");
        let (client, server) = tokio::io::duplex(8 * 1024);
        let (mut c_read, mut c_write) = tokio::io::split(client);
        let (mut s_read, mut s_write) = tokio::io::split(server);
        let src_clone = src.clone();
        let size = announced_size;
        let serve = tokio::spawn(async move {
            let req = read_request(&mut s_read).await.unwrap();
            assert_eq!(req, FileRequest::Fetch { asset_id: 1 });
            let _ = send_file(&mut s_write, &src_clone, size).await;
        });
        let mut progress = Vec::new();
        let result = receive_file(
            &mut c_write,
            &mut c_read,
            FileRequest::Fetch { asset_id: 1 },
            announced_size,
            hash,
            &dest,
            |n| progress.push(n),
        )
        .await;
        serve.await.unwrap();
        (result, progress)
    }

    #[tokio::test]
    async fn sends_and_verifies_a_file() {
        let dir = temp_dir("ok");
        let content: Vec<u8> = (0..600_000u32).map(|i| (i % 251) as u8).collect();
        let hash = blake3::hash(&content).to_hex().to_string();
        let (result, progress) = transfer(&content, content.len() as u64, &hash, &dir).await;
        result.unwrap();
        assert_eq!(std::fs::read(dir.join("out/dest.part")).unwrap(), content);
        assert_eq!(*progress.last().unwrap(), content.len() as u64);
        assert!(progress.len() >= 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn drops_a_damaged_file() {
        let dir = temp_dir("bad_hash");
        let content = b"real content".to_vec();
        let wrong = blake3::hash(b"other").to_hex().to_string();
        let (result, _) = transfer(&content, content.len() as u64, &wrong, &dir).await;
        assert!(result.unwrap_err().contains("hash"));
        assert!(!dir.join("out/dest.part").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn refuses_a_file_that_changed_size() {
        let dir = temp_dir("size");
        let content = b"12345".to_vec();
        let hash = blake3::hash(&content).to_hex().to_string();
        let (result, _) = transfer(&content, 9, &hash, &dir).await;
        assert!(result.unwrap_err().contains("changed"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
