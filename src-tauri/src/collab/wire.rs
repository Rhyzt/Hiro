// What travels on a collab connection. Each guest opens one bidirectional
// QUIC stream; every message on it is a UTF-8 JSON text prefixed with its
// byte length (u32, big endian).
//
// Handshake: the guest sends `hello` (protocol version + session secret);
// the host answers with the welcome (sequencer.rs) or `rejected` and a reason.
// Map files travel on further streams of the same connection (transfer.rs).

use std::fmt;
use std::str::FromStr;

use iroh_tickets::endpoint::EndpointTicket;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const ALPN: &[u8] = b"hiro/collab/2";
// The welcome carries the snapshot and every batch so far
pub const MAX_WELCOME_BYTES: usize = 256 * 1024 * 1024;
pub const MAX_HELLO_BYTES: usize = 4096;
const INVITE_PREFIX: &str = "HIRO1";
const SECRET_BYTES: usize = 16;

#[derive(Debug)]
pub enum WireError {
    Io(std::io::Error),
    TooLarge(usize),
    NotUtf8,
}

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WireError::Io(e) => write!(f, "{e}"),
            WireError::TooLarge(n) => write!(f, "message too large ({n} bytes)"),
            WireError::NotUtf8 => write!(f, "message is not UTF-8"),
        }
    }
}

impl From<std::io::Error> for WireError {
    fn from(e: std::io::Error) -> Self {
        WireError::Io(e)
    }
}

// Reads one message; None when the other side finished the stream cleanly
pub async fn read_frame<R: AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<String>, WireError> {
    let mut len = [0u8; 4];
    if reader.read(&mut len[..1]).await? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut len[1..]).await?;
    let size = u32::from_be_bytes(len) as usize;
    if size > max_bytes {
        return Err(WireError::TooLarge(size));
    }
    let mut buf = vec![0u8; size];
    reader.read_exact(&mut buf).await?;
    String::from_utf8(buf)
        .map(Some)
        .map_err(|_| WireError::NotUtf8)
}

pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    text: &str,
) -> Result<(), WireError> {
    let size = u32::try_from(text.len()).map_err(|_| WireError::TooLarge(text.len()))?;
    let mut frame = Vec::with_capacity(4 + text.len());
    frame.extend_from_slice(&size.to_be_bytes());
    frame.extend_from_slice(text.as_bytes());
    writer.write_all(&frame).await?;
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Hello {
    #[serde(rename = "type")]
    pub kind: String,
    pub protocol: u32,
    pub secret: String,
}

pub fn hello_message(protocol: u32, secret: &str) -> String {
    serde_json::to_string(&Hello {
        kind: "hello".to_string(),
        protocol,
        secret: secret.to_string(),
    })
    .unwrap_or_default()
}

pub fn parse_hello(text: &str) -> Option<Hello> {
    serde_json::from_str::<Hello>(text)
        .ok()
        .filter(|h| h.kind == "hello")
}

#[derive(Serialize, Deserialize)]
struct Rejected {
    #[serde(rename = "type")]
    kind: String,
    reason: String,
}

pub fn rejected_message(reason: &str) -> String {
    serde_json::to_string(&Rejected {
        kind: "rejected".to_string(),
        reason: reason.to_string(),
    })
    .unwrap_or_default()
}

// The host's answer to `hello`: Ok for a welcome, Err(reason) otherwise
pub fn check_host_reply(text: &str) -> Result<(), String> {
    #[derive(Deserialize)]
    struct Kind {
        #[serde(rename = "type")]
        kind: String,
        reason: Option<String>,
    }
    match serde_json::from_str::<Kind>(text) {
        Ok(k) if k.kind == "welcome" => Ok(()),
        Ok(k) if k.kind == "rejected" => Err(k
            .reason
            .unwrap_or_else(|| "The host refused to join".to_string())),
        _ => Err("The host sent an unexpected reply".to_string()),
    }
}

pub fn new_secret() -> Result<String, String> {
    let mut bytes = [0u8; SECRET_BYTES];
    getrandom::fill(&mut bytes).map_err(|e| format!("No randomness available: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

// Compares in constant time so the secret cannot be guessed byte by byte
pub fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// "HIRO1.<secret>.<iroh endpoint ticket>" (the ticket is base32, no dots)
pub fn encode_invite(secret: &str, ticket: &EndpointTicket) -> String {
    format!("{INVITE_PREFIX}.{secret}.{ticket}")
}

pub fn parse_invite(text: &str) -> Result<(String, EndpointTicket), String> {
    let invalid = || "This is not a valid Hiro collab invite".to_string();
    let mut parts = text.trim().splitn(3, '.');
    let (Some(prefix), Some(secret), Some(ticket)) = (parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid());
    };
    if prefix != INVITE_PREFIX
        || secret.len() != SECRET_BYTES * 2
        || !secret.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(invalid());
    }
    let ticket = EndpointTicket::from_str(ticket).map_err(|_| invalid())?;
    Ok((secret.to_ascii_lowercase(), ticket))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn frames_round_trip_and_end_cleanly() {
        let (mut a, mut b) = tokio::io::duplex(1024);
        write_frame(&mut a, "hello").await.unwrap();
        write_frame(&mut a, r#"{"x":"é"}"#).await.unwrap();
        drop(a);
        assert_eq!(
            read_frame(&mut b, 100).await.unwrap().as_deref(),
            Some("hello")
        );
        assert_eq!(
            read_frame(&mut b, 100).await.unwrap().as_deref(),
            Some(r#"{"x":"é"}"#)
        );
        assert!(read_frame(&mut b, 100).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn refuses_frames_above_the_limit() {
        let (mut a, mut b) = tokio::io::duplex(1024);
        write_frame(&mut a, "0123456789").await.unwrap();
        assert!(matches!(
            read_frame(&mut b, 5).await,
            Err(WireError::TooLarge(10))
        ));
    }

    #[test]
    fn handshake_messages_parse() {
        let hello = parse_hello(&hello_message(1, "abc")).unwrap();
        assert_eq!(hello.protocol, 1);
        assert_eq!(hello.secret, "abc");
        assert!(parse_hello(r#"{"type":"submit","protocol":1,"secret":""}"#).is_none());
        assert_eq!(
            check_host_reply(r#"{"type":"welcome","welcome":{}}"#),
            Ok(())
        );
        assert_eq!(
            check_host_reply(&rejected_message("full")),
            Err("full".to_string())
        );
        assert!(check_host_reply("nope").is_err());
    }

    #[test]
    fn secrets_are_random_hex_and_compare_exactly() {
        let a = new_secret().unwrap();
        let b = new_secret().unwrap();
        assert_eq!(a.len(), SECRET_BYTES * 2);
        assert_ne!(a, b);
        assert!(same_secret(&a, &a.clone()));
        assert!(!same_secret(&a, &b));
        assert!(!same_secret("ab", "abc"));
    }

    #[test]
    fn invites_round_trip() {
        let key = iroh::PublicKey::from_str(
            "ae58ff8833241ac82d6ff7611046ed67b5072d142c588d0063e942d9a75502b6",
        )
        .unwrap();
        let addr = iroh::EndpointAddr::from_parts(
            key,
            [iroh::TransportAddr::Ip("127.0.0.1:1234".parse().unwrap())],
        );
        let ticket = EndpointTicket::new(addr);
        let secret = new_secret().unwrap();
        let invite = encode_invite(&secret, &ticket);
        let (parsed_secret, parsed_ticket) = parse_invite(&format!("  {invite}\n")).unwrap();
        assert_eq!(parsed_secret, secret);
        assert_eq!(parsed_ticket, ticket);
    }

    #[test]
    fn rejects_malformed_invites() {
        for bad in [
            "",
            "HIRO1",
            "HIRO1.zz.x",
            "HIRO2.00000000000000000000000000000000.x",
        ] {
            assert!(parse_invite(bad).is_err(), "accepted {bad}");
        }
        assert!(parse_invite("HIRO1.00000000000000000000000000000000.notaticket").is_err());
    }
}
