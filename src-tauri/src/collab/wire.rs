// What travels on a collab connection. Each guest opens one bidirectional
// QUIC stream; every message on it is a UTF-8 JSON text prefixed with its
// byte length (u32, big endian).
//
// Handshake: the guest sends `hello` (protocol version + session secret);
// the host answers with the welcome (sequencer.rs) or `rejected` and a reason.
// Map files travel on further streams of the same connection (transfer.rs).

use std::fmt;

use iroh::EndpointId;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const ALPN: &[u8] = b"hiro/collab/3";
// The welcome carries the snapshot and every batch so far
pub const MAX_WELCOME_BYTES: usize = 256 * 1024 * 1024;
// The hello carries the mapper's profile (avatar included)
pub const MAX_HELLO_BYTES: usize = 32 * 1024;
const INVITE_PREFIX: &str = "HIRO2-";
const SECRET_BYTES: usize = 12;
const ID_BYTES: usize = 32;
// Mirrors of src/core/collab/protocol.ts: keep both sides equal
pub const MAX_PROFILE_NAME_CHARS: usize = 24; // MAX_PROFILE_NAME_CHARS
pub const MAX_AVATAR_BYTES: usize = 24 * 1024; // MAX_AVATAR_BYTES
const AVATAR_PREFIX: &str = "data:image/jpeg;base64,";
const DEFAULT_NAME: &str = "Mapper";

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

// What other mappers see of someone: a name, a small picture and a color
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    // "#rrggbb" (lowercase); None: clients pick one from the uid
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

// "#rrggbb" in lowercase (cleanProfileColor in protocol.ts)
fn clean_color(color: &str) -> Option<String> {
    let hex = color.strip_prefix('#')?;
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| color.to_ascii_lowercase())
}

// Trims the name to one line of at most MAX_PROFILE_NAME_CHARS (a default
// when empty), drops an avatar that is not a small JPEG data URL and a
// color that is not "#rrggbb". Same rules as sanitizeProfile in protocol.ts.
pub fn clean_profile(profile: Profile) -> Profile {
    let name: String = profile
        .name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_PROFILE_NAME_CHARS)
        .collect::<String>()
        .trim()
        .to_string();
    let avatar = profile.avatar.filter(|a| {
        a.len() <= MAX_AVATAR_BYTES
            && a.starts_with(AVATAR_PREFIX)
            && a[AVATAR_PREFIX.len()..]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    });
    Profile {
        name: if name.is_empty() {
            DEFAULT_NAME.to_string()
        } else {
            name
        },
        avatar,
        color: profile.color.as_deref().and_then(clean_color),
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Hello {
    #[serde(rename = "type")]
    pub kind: String,
    pub protocol: u32,
    pub secret: String,
    #[serde(default)]
    pub profile: Profile,
    // The guest's run of Hiro (identity::instance_id): the host tells a
    // reconnect from another Hiro with a copy of the same identity
    #[serde(default)]
    pub instance: String,
    // The guest's Hiro version (semver), so a refusal for another collab
    // protocol can say who has to update. Empty from older Hiros.
    #[serde(default, rename = "appVersion")]
    pub app_version: String,
}

// Longest instance id and app version a host keeps
pub const MAX_INSTANCE_CHARS: usize = 64;
pub const MAX_APP_VERSION_CHARS: usize = 32;

// This build's version (Cargo.toml, the same as tauri.conf.json)
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn hello_message(
    protocol: u32,
    app_version: &str,
    secret: &str,
    instance: &str,
    profile: &Profile,
) -> String {
    serde_json::to_string(&Hello {
        kind: "hello".to_string(),
        protocol,
        secret: secret.to_string(),
        profile: profile.clone(),
        instance: instance.to_string(),
        app_version: app_version.to_string(),
    })
    .unwrap_or_default()
}

// A semver version as the UI shows it (formatDisplayVersion in
// src/core/appVersion.ts): 1.1.0 -> "1.1", 1.0.5 -> "1.05"
pub fn display_version(semver: &str) -> String {
    let text = semver.trim();
    let mut parts = text.splitn(3, '.');
    let (Some(major), Some(minor), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
        return text.to_string();
    };
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let (patch, suffix) = rest.split_at(digits);
    let numeric = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !numeric(major) || !numeric(minor) || !numeric(patch) {
        return text.to_string();
    }
    let tail = if patch.parse::<u64>().ok() == Some(0) { "" } else { patch };
    format!("{major}.{minor}{tail}{suffix}")
}

// (major, minor, patch) of a semver version (None: not one)
pub fn semver_triple(version: &str) -> Option<(u64, u64, u64)> {
    let mut parts = version.trim().splitn(3, '.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let rest = parts.next()?;
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let patch = rest[..digits].parse().ok()?;
    Some((major, minor, patch))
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    code: Option<String>,
}

// Refusal codes: what a guest may react to besides showing the reason
// Someone with the guest's uid is still connected (usually its own Hiro
// that crashed, until the host notices): trying again soon works
pub const CODE_SAME_ID_IN_SESSION: &str = "sameIdInSession";

// Why the host refused a guest
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub reason: String,
    pub code: Option<String>,
}

pub fn rejected_message(reason: &str, code: Option<&str>) -> String {
    serde_json::to_string(&Rejected {
        kind: "rejected".to_string(),
        reason: reason.to_string(),
        code: code.map(str::to_string),
    })
    .unwrap_or_default()
}

// Sent before the welcome when the host has to let the guest in first
pub fn pending_message() -> String {
    r#"{"type":"pending"}"#.to_string()
}

#[derive(Debug, PartialEq, Eq)]
pub enum HostReply {
    Welcome,
    // Waiting for the host: the welcome (or a rejection) comes later
    Pending,
}

// The host's answer to `hello`: a welcome, a wait, or why it refused
pub fn check_host_reply(text: &str) -> Result<HostReply, Refusal> {
    #[derive(Deserialize)]
    struct Kind {
        #[serde(rename = "type")]
        kind: String,
        reason: Option<String>,
        code: Option<String>,
    }
    match serde_json::from_str::<Kind>(text) {
        Ok(k) if k.kind == "welcome" => Ok(HostReply::Welcome),
        Ok(k) if k.kind == "pending" => Ok(HostReply::Pending),
        Ok(k) if k.kind == "rejected" => Err(Refusal {
            reason: k
                .reason
                .unwrap_or_else(|| "The host refused to join".to_string()),
            code: k.code,
        }),
        _ => Err(Refusal {
            reason: "The host sent an unexpected reply".to_string(),
            code: None,
        }),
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

const BASE58_ALPHABET: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

fn base58_encode(bytes: &[u8]) -> String {
    let zeros = bytes.iter().take_while(|&&b| b == 0).count();
    // Base 58 digits, least significant first
    let mut digits: Vec<u8> = Vec::with_capacity(bytes.len() * 138 / 100 + 1);
    for &byte in &bytes[zeros..] {
        let mut carry = byte as u32;
        for d in digits.iter_mut() {
            carry += (*d as u32) << 8;
            *d = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    let mut out = String::with_capacity(zeros + digits.len());
    out.extend(std::iter::repeat_n('1', zeros));
    out.extend(digits.iter().rev().map(|&d| BASE58_ALPHABET[d as usize] as char));
    out
}

fn base58_decode(text: &str) -> Option<Vec<u8>> {
    let zeros = text.bytes().take_while(|&b| b == b'1').count();
    // Bytes, least significant first
    let mut bytes: Vec<u8> = Vec::with_capacity(text.len());
    for c in text.bytes().skip(zeros) {
        let mut carry = BASE58_ALPHABET.iter().position(|&a| a == c)? as u32;
        for b in bytes.iter_mut() {
            carry += (*b as u32) * 58;
            *b = (carry & 0xff) as u8;
            carry >>= 8;
        }
        while carry > 0 {
            bytes.push((carry & 0xff) as u8);
            carry >>= 8;
        }
    }
    let mut out = vec![0u8; zeros];
    out.extend(bytes.iter().rev());
    Some(out)
}

fn hex_to_bytes(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
        .collect()
}

// "HIRO2-<base58(host endpoint id + secret)>". The host's address is found
// through n0's address lookup (the endpoints publish it), so only its id
// travels in the invite.
pub fn encode_invite(secret: &str, host: EndpointId) -> String {
    let mut bytes = host.as_bytes().to_vec();
    bytes.extend(hex_to_bytes(secret).unwrap_or_default());
    format!("{INVITE_PREFIX}{}", base58_encode(&bytes))
}

pub fn parse_invite(text: &str) -> Result<(String, EndpointId), String> {
    let invalid = || "This is not a valid Hiro collab invite".to_string();
    let body = text.trim().strip_prefix(INVITE_PREFIX).ok_or_else(invalid)?;
    let bytes = base58_decode(body).ok_or_else(invalid)?;
    if bytes.len() != ID_BYTES + SECRET_BYTES {
        return Err(invalid());
    }
    let id_bytes: [u8; ID_BYTES] = bytes[..ID_BYTES].try_into().map_err(|_| invalid())?;
    let host = EndpointId::from_bytes(&id_bytes).map_err(|_| invalid())?;
    let secret = bytes[ID_BYTES..].iter().map(|b| format!("{b:02x}")).collect();
    Ok((secret, host))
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
        let profile = Profile {
            name: "Andre".to_string(),
            avatar: None,
            color: Some("#12ab9f".to_string()),
        };
        let hello = parse_hello(&hello_message(1, "1.1.0", "abc", "run-1", &profile)).unwrap();
        assert_eq!(hello.protocol, 1);
        assert_eq!(hello.app_version, "1.1.0");
        assert_eq!(hello.secret, "abc");
        assert_eq!(hello.profile, profile);
        assert_eq!(hello.instance, "run-1");
        // An older hello without a profile or version still parses
        let bare = parse_hello(r#"{"type":"hello","protocol":3,"secret":"x"}"#).unwrap();
        assert_eq!(bare.profile, Profile::default());
        assert_eq!(bare.app_version, "");
        assert!(parse_hello(r#"{"type":"submit","protocol":1,"secret":""}"#).is_none());
        assert_eq!(
            check_host_reply(r#"{"type":"welcome","welcome":{}}"#),
            Ok(HostReply::Welcome)
        );
        assert_eq!(check_host_reply(&pending_message()), Ok(HostReply::Pending));
        assert_eq!(
            check_host_reply(&rejected_message("full", None)),
            Err(Refusal {
                reason: "full".to_string(),
                code: None
            })
        );
        assert_eq!(
            check_host_reply(&rejected_message("again", Some(CODE_SAME_ID_IN_SESSION))),
            Err(Refusal {
                reason: "again".to_string(),
                code: Some(CODE_SAME_ID_IN_SESSION.to_string())
            })
        );
        assert!(check_host_reply("nope").is_err());
    }

    #[test]
    fn versions_show_as_the_ui_does() {
        assert_eq!(display_version("1.1.0"), "1.1");
        assert_eq!(display_version("1.0.5"), "1.05");
        assert_eq!(display_version("1.2.3"), "1.23");
        assert_eq!(display_version("1.1.0-beta.1"), "1.1-beta.1");
        assert_eq!(display_version("dev"), "dev");
        assert_eq!(semver_triple("1.10.2"), Some((1, 10, 2)));
        assert_eq!(semver_triple("1.1.0-beta.1"), Some((1, 1, 0)));
        assert_eq!(semver_triple(""), None);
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

    fn host_id() -> EndpointId {
        use std::str::FromStr;
        EndpointId::from_str("ae58ff8833241ac82d6ff7611046ed67b5072d142c588d0063e942d9a75502b6")
            .unwrap()
    }

    #[test]
    fn invites_round_trip_and_stay_short() {
        let secret = new_secret().unwrap();
        let invite = encode_invite(&secret, host_id());
        assert!(invite.starts_with("HIRO2-"));
        assert!(invite.len() <= 70, "invite too long: {invite}");
        let (parsed_secret, parsed_host) = parse_invite(&format!("  {invite}\n")).unwrap();
        assert_eq!(parsed_secret, secret);
        assert_eq!(parsed_host, host_id());
    }

    #[test]
    fn base58_round_trips_leading_zeros() {
        for bytes in [vec![], vec![0], vec![0, 0, 1, 255], vec![255; 44]] {
            assert_eq!(base58_decode(&base58_encode(&bytes)).unwrap(), bytes);
        }
        assert_eq!(base58_encode(b"hello"), "Cn8eVZg");
        assert!(base58_decode("0OIl").is_none());
    }

    #[test]
    fn rejects_malformed_invites() {
        let short = format!("HIRO2-{}", base58_encode(&[1u8; 20]));
        for bad in ["", "HIRO2-", "HIRO2-0OIl", "HIRO1.abc.def", short.as_str()] {
            assert!(parse_invite(bad).is_err(), "accepted {bad}");
        }
    }

    #[test]
    fn profiles_are_cleaned() {
        let long = "x".repeat(40);
        let cleaned = clean_profile(Profile {
            name: format!("  An\u{7}dre \n {long}"),
            avatar: Some("data:image/jpeg;base64,AAAA".to_string()),
            color: Some("#AABBCC".to_string()),
        });
        assert_eq!(cleaned.name.chars().count(), MAX_PROFILE_NAME_CHARS);
        assert!(cleaned.name.starts_with("An dre x"));
        assert!(cleaned.avatar.is_some());
        assert_eq!(cleaned.color.as_deref(), Some("#aabbcc"));
        let fallback = clean_profile(Profile {
            name: "   ".to_string(),
            avatar: Some("javascript:alert(1)".to_string()),
            color: Some("red".to_string()),
        });
        assert_eq!(fallback.name, "Mapper");
        assert!(fallback.avatar.is_none());
        assert!(fallback.color.is_none());
        for bad in ["#abc", "#abcdeg", "abcdef0", "#abcdef0"] {
            assert!(clean_color(bad).is_none(), "accepted {bad}");
        }
        let huge = format!("data:image/jpeg;base64,{}", "A".repeat(MAX_AVATAR_BYTES));
        assert!(
            clean_profile(Profile {
                name: "a".to_string(),
                avatar: Some(huge),
                color: None,
            })
            .avatar
            .is_none()
        );
    }
}
