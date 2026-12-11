use crate::library::{parse_osu_header, AudioPreviewInfo, RawScanProgress, ScannedLibraryMap};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::ipc::Channel;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(60);
const COL_ATTR_LIST: i64 = 32;
const COL_ATTR_NULLABLE: i64 = 16;
// Node headers store the element count in 24 bits
const MAX_REALM_NODE_SIZE: usize = (1 << 24) - 1;

// ---------------------------------------------------------------------------
// Minimal read-only Realm Core (v20-v24) binary reader
// ---------------------------------------------------------------------------

#[derive(Copy, Clone, Debug)]
struct NodeHeader {
    is_inner: bool,
    has_refs: bool,
    context_flag: bool,
    wscheme: u8,
    width: usize,
    size: usize,
    payload_offset: usize,
}

struct RealmReader<'a> {
    data: &'a [u8],
    top_ref: usize,
    format_version: u8,
}

impl<'a> RealmReader<'a> {
    fn open(data: &'a [u8]) -> Result<Self, String> {
        if data.len() < 24 {
            return Err("client.realm is too small to be a valid Realm database.".to_string());
        }
        if &data[16..20] != b"T-DB" {
            return Err("client.realm missing expected 'T-DB' Realm header.".to_string());
        }
        let slot = (data[23] & 1) as usize;
        let top_ref = u64::from_le_bytes(data[slot * 8..slot * 8 + 8].try_into().unwrap()) as usize;
        let format_version = data[20 + slot];
        Ok(Self {
            data,
            top_ref,
            format_version,
        })
    }

    fn node(&self, offset: usize) -> Result<NodeHeader, String> {
        if offset == 0 || offset.checked_add(8).map_or(true, |end| end > self.data.len()) {
            return Err(format!("Realm node ref out of bounds: {offset}"));
        }
        if &self.data[offset..offset + 4] != b"AAAA" {
            return Err(format!("Invalid Realm node checksum at offset {offset}"));
        }
        let flags = self.data[offset + 4];
        let is_inner = (flags & 0x80) != 0;
        let has_refs = (flags & 0x40) != 0;
        let context_flag = (flags & 0x20) != 0;
        let wscheme = (flags >> 3) & 0x03;
        let w = flags & 0x07;
        let width = if w == 0 { 0 } else { 1usize << (w - 1) };
        let size = ((self.data[offset + 5] as usize) << 16)
            | ((self.data[offset + 6] as usize) << 8)
            | (self.data[offset + 7] as usize);

        Ok(NodeHeader {
            is_inner,
            has_refs,
            context_flag,
            wscheme,
            width,
            size,
            payload_offset: offset + 8,
        })
    }

    fn get_u64(&self, h: NodeHeader, idx: usize) -> Result<u64, String> {
        if idx >= h.size {
            return Err(format!("Realm array index {idx} >= {}", h.size));
        }
        if h.wscheme != 0 {
            return Err(format!("Expected integer array (wscheme 0), got {}", h.wscheme));
        }
        let p = h.payload_offset;
        let val = match h.width {
            0 => 0,
            1 => {
                let byte = *self.data.get(p + (idx >> 3)).ok_or("EOF reading 1-bit int")?;
                ((byte >> (idx & 7)) & 1) as u64
            }
            2 => {
                let byte = *self.data.get(p + (idx >> 2)).ok_or("EOF reading 2-bit int")?;
                ((byte >> ((idx & 3) * 2)) & 3) as u64
            }
            4 => {
                let byte = *self.data.get(p + (idx >> 1)).ok_or("EOF reading 4-bit int")?;
                ((byte >> ((idx & 1) * 4)) & 0x0F) as u64
            }
            8 => *self.data.get(p + idx).ok_or("EOF reading 8-bit int")? as u64,
            16 => {
                let off = p + idx * 2;
                let sl = self.data.get(off..off + 2).ok_or("EOF reading 16-bit int")?;
                u16::from_le_bytes(sl.try_into().unwrap()) as u64
            }
            32 => {
                let off = p + idx * 4;
                let sl = self.data.get(off..off + 4).ok_or("EOF reading 32-bit int")?;
                u32::from_le_bytes(sl.try_into().unwrap()) as u64
            }
            64 => {
                let off = p + idx * 8;
                let sl = self.data.get(off..off + 8).ok_or("EOF reading 64-bit int")?;
                u64::from_le_bytes(sl.try_into().unwrap())
            }
            other => return Err(format!("Unsupported integer width {other}")),
        };
        Ok(val)
    }

    fn get_i64(&self, h: NodeHeader, idx: usize) -> Result<i64, String> {
        if idx >= h.size {
            return Err(format!("Realm array index {idx} >= {}", h.size));
        }
        if h.wscheme != 0 {
            return Err(format!("Expected integer array (wscheme 0), got {}", h.wscheme));
        }
        let p = h.payload_offset;
        let val = match h.width {
            0 => 0,
            1 | 2 | 4 => self.get_u64(h, idx)? as i64,
            8 => (*self.data.get(p + idx).ok_or("EOF reading i8")? as i8) as i64,
            16 => {
                let off = p + idx * 2;
                let sl = self.data.get(off..off + 2).ok_or("EOF reading i16")?;
                i16::from_le_bytes(sl.try_into().unwrap()) as i64
            }
            32 => {
                let off = p + idx * 4;
                let sl = self.data.get(off..off + 4).ok_or("EOF reading i32")?;
                i32::from_le_bytes(sl.try_into().unwrap()) as i64
            }
            64 => {
                let off = p + idx * 8;
                let sl = self.data.get(off..off + 8).ok_or("EOF reading i64")?;
                i64::from_le_bytes(sl.try_into().unwrap())
            }
            other => return Err(format!("Unsupported signed integer width {other}")),
        };
        Ok(val)
    }

    fn get_ref(&self, h: NodeHeader, idx: usize) -> Result<usize, String> {
        let raw = self.get_u64(h, idx)?;
        if (raw & 1) != 0 {
            return Ok(0);
        }
        Ok(raw as usize)
    }

    fn get_blob(&self, offset: usize) -> Result<&'a [u8], String> {
        let h = self.node(offset)?;
        if h.wscheme != 2 {
            return Err(format!("Expected raw blob (wscheme 2), got {}", h.wscheme));
        }
        let end = h
            .payload_offset
            .checked_add(h.size)
            .ok_or("Blob size overflow")?;
        self.data
            .get(h.payload_offset..end)
            .ok_or_else(|| "Blob extends past EOF".to_string())
    }

    fn read_string_at(
        &self,
        col_ref: usize,
        row: usize,
        enum_keys_ref: usize,
    ) -> Result<Option<String>, String> {
        if col_ref == 0 {
            return Ok(None);
        }
        let h = self.node(col_ref)?;

        // ArrayStringShort (nullable or non-nullable): fixed-width slots; last byte stores remaining padding
        if !h.has_refs && h.wscheme == 1 {
            if row >= h.size {
                return Ok(None);
            }
            if h.width == 0 {
                return Ok(if h.context_flag {
                    None
                } else {
                    Some(String::new())
                });
            }
            let start = h.payload_offset + row * h.width;
            let slot = self
                .data
                .get(start..start + h.width)
                .ok_or("ArrayStringShort slot out of bounds")?;
            let rem = slot[h.width - 1] as usize;
            if rem >= h.width {
                return Ok(None);
            }
            let len = h.width - 1 - rem;
            return Ok(Some(String::from_utf8_lossy(&slot[..len]).into_owned()));
        }

        // ArrayBigBlobs (strings > 63 bytes, e.g. SHA-256 hashes):
        // has_refs && context_flag -> each slot `row` is a direct ref to a NUL-terminated ArrayBlob (0 = null)
        if h.has_refs && h.context_flag {
            if row >= h.size {
                return Ok(None);
            }
            let blob_ref = self.get_ref(h, row)?;
            if blob_ref == 0 {
                return Ok(None);
            }
            let blob = self.get_blob(blob_ref)?;
            if blob.is_empty() {
                return Ok(None);
            }
            let bytes = if blob.last() == Some(&0) {
                &blob[..blob.len() - 1]
            } else {
                blob
            };
            return Ok(Some(String::from_utf8_lossy(bytes).into_owned()));
        }

        // ArrayStringLong: [0] = offsets array (wscheme 0), [1] = NUL-terminated blob (wscheme 2)
        if h.has_refs && !h.context_flag && h.size >= 2 {
            let offsets_ref = self.get_ref(h, 0)?;
            let blob_ref = self.get_ref(h, 1)?;
            if offsets_ref == 0 || blob_ref == 0 {
                return Ok(None);
            }
            let offsets_h = self.node(offsets_ref)?;
            if offsets_h.wscheme != 0 || offsets_h.has_refs {
                return Ok(None);
            }
            if row >= offsets_h.size {
                return Ok(None);
            }
            let start = if row == 0 {
                0
            } else {
                self.get_u64(offsets_h, row - 1)? as usize
            };
            let end = self.get_u64(offsets_h, row)? as usize;
            if end <= start {
                return Ok(None);
            }
            let blob = self.get_blob(blob_ref)?;
            let str_end = end - 1;
            if str_end > blob.len() || start > str_end {
                return Ok(None);
            }
            return Ok(Some(
                String::from_utf8_lossy(&blob[start..str_end]).into_owned(),
            ));
        }

        // Interned / enum string column: integer index into Spec.m_enumkeys[spec_idx]
        if !h.has_refs && h.context_flag && h.wscheme == 0 && enum_keys_ref != 0 {
            if row >= h.size {
                return Ok(None);
            }
            let enum_idx = self.get_u64(h, row)? as usize;
            return self.read_string_at(enum_keys_ref, enum_idx, 0);
        }

        Ok(None)
    }

    fn read_all_strings(&self, array_ref: usize) -> Result<Vec<String>, String> {
        if array_ref == 0 {
            return Ok(Vec::new());
        }
        let h = self.node(array_ref)?;
        let count = if h.has_refs && !h.context_flag && h.size >= 2 {
            let offsets_ref = self.get_ref(h, 0)?;
            if offsets_ref == 0 {
                0
            } else {
                self.node(offsets_ref)?.size
            }
        } else {
            h.size
        };
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            out.push(self.read_string_at(array_ref, i, 0)?.unwrap_or_default());
        }
        Ok(out)
    }

    fn read_int_or_nullable_at(
        &self,
        col_ref: usize,
        row: usize,
        cluster_len: usize,
        nullable: bool,
    ) -> Result<Option<i64>, String> {
        if col_ref == 0 {
            return Ok(None);
        }
        let h = self.node(col_ref)?;
        if h.wscheme != 0 {
            return Ok(None);
        }
        if nullable && h.size == cluster_len + 1 {
            let sentinel = self.get_i64(h, 0)?;
            let v = self.get_i64(h, row + 1)?;
            if v == sentinel {
                return Ok(None);
            }
            return Ok(Some(v));
        }
        if row >= h.size {
            return Ok(None);
        }
        Ok(Some(self.get_i64(h, row)?))
    }

    fn read_link_at(&self, col_ref: usize, row: usize) -> Result<Option<i64>, String> {
        if col_ref == 0 {
            return Ok(None);
        }
        let h = self.node(col_ref)?;
        if h.wscheme != 0 || h.has_refs || row >= h.size {
            return Ok(None);
        }
        let raw = self.get_i64(h, row)?;
        if raw <= 0 {
            Ok(None)
        } else {
            Ok(Some(raw - 1))
        }
    }

    fn read_f64_at(&self, col_ref: usize, row: usize) -> Result<Option<f64>, String> {
        if col_ref == 0 {
            return Ok(None);
        }
        let h = self.node(col_ref)?;
        if h.has_refs || row >= h.size {
            return Ok(None);
        }
        if h.wscheme == 1 && h.width == 4 {
            let off = h.payload_offset + row * 4;
            let sl = self.data.get(off..off + 4).ok_or("EOF reading f32")?;
            let v = f32::from_le_bytes(sl.try_into().unwrap()) as f64;
            return Ok(if v.is_finite() { Some(v) } else { None });
        }
        if h.wscheme == 1 && h.width == 8 {
            let off = h.payload_offset + row * 8;
            let sl = self.data.get(off..off + 8).ok_or("EOF reading f64")?;
            let v = f64::from_le_bytes(sl.try_into().unwrap());
            return Ok(if v.is_finite() { Some(v) } else { None });
        }
        Ok(None)
    }

    fn read_timestamp_ms_at(
        &self,
        col_ref: usize,
        row: usize,
        cluster_len: usize,
    ) -> Result<Option<u64>, String> {
        if col_ref == 0 {
            return Ok(None);
        }
        let h = self.node(col_ref)?;
        if !h.has_refs || h.size < 2 {
            return Ok(None);
        }
        let secs_ref = self.get_ref(h, 0)?;
        let nanos_ref = self.get_ref(h, 1)?;
        let Some(secs) = self.read_int_or_nullable_at(secs_ref, row, cluster_len, true)? else {
            return Ok(None);
        };
        if secs < 0 {
            return Ok(None);
        }
        let nanos = if nanos_ref != 0 {
            self.read_int_or_nullable_at(nanos_ref, row, cluster_len, false)?
                .unwrap_or(0)
        } else {
            0
        };
        let ms = (secs as u64)
            .saturating_mul(1000)
            .saturating_add((nanos.max(0) as u64) / 1_000_000);
        Ok(Some(ms))
    }

    fn cluster_col_ref(
        &self,
        cluster_h: NodeHeader,
        col: Option<RealmCol>,
    ) -> Result<usize, String> {
        match col {
            Some(c) if 1 + c.leaf_idx < cluster_h.size => self.get_ref(cluster_h, 1 + c.leaf_idx),
            _ => Ok(0),
        }
    }

    fn read_link_list(&self, list_ref: usize) -> Result<Vec<i64>, String> {
        let mut out = Vec::new();
        if list_ref != 0 {
            self.collect_bptree_i64(list_ref, &mut out, 0)?;
        }
        Ok(out)
    }

    fn collect_bptree_i64(
        &self,
        node_ref: usize,
        out: &mut Vec<i64>,
        depth: usize,
    ) -> Result<(), String> {
        if node_ref == 0 || depth > 16 {
            return Ok(());
        }
        let h = self.node(node_ref)?;
        if !h.is_inner {
            for i in 0..h.size {
                out.push(self.get_i64(h, i)?);
            }
            return Ok(());
        }
        // BPlusTreeInner: slots 0..size-1 are child refs, last slot is offsets
        if h.size <= 1 {
            return Ok(());
        }
        for i in 0..(h.size - 1) {
            let child = self.get_ref(h, i)?;
            if child != 0 {
                self.collect_bptree_i64(child, out, depth + 1)?;
            }
        }
        Ok(())
    }

    fn list_tables(&self) -> Result<HashMap<String, usize>, String> {
        if self.top_ref == 0 {
            return Ok(HashMap::new());
        }
        let group = self.node(self.top_ref)?;
        if !group.has_refs || group.size < 2 {
            return Err("Realm group top array is malformed.".to_string());
        }
        let names_ref = self.get_ref(group, 0)?;
        let tables_ref = self.get_ref(group, 1)?;
        let names = self.read_all_strings(names_ref)?;
        let tables_h = self.node(tables_ref)?;

        let count = names.len().min(tables_h.size);
        let mut map = HashMap::with_capacity(count);
        for i in 0..count {
            let tref = self.get_ref(tables_h, i)?;
            if tref != 0 {
                map.insert(names[i].clone(), tref);
            }
        }
        Ok(map)
    }

    fn open_table(&self, table_ref: usize) -> Result<RealmTable, String> {
        let top = self.node(table_ref)?;
        if !top.has_refs || top.size < 2 {
            return Err("Realm table node is malformed.".to_string());
        }
        let spec_ref = self.get_ref(top, 0)?;

        let cluster_root_ref = if top.size >= 3 {
            let r2 = self.get_ref(top, 2)?;
            if r2 != 0 {
                r2
            } else if top.size >= 4 {
                self.get_ref(top, 3)?
            } else {
                0
            }
        } else {
            self.get_ref(top, 1)?
        };
        if cluster_root_ref != 0 {
            if let Ok(ch) = self.node(cluster_root_ref) {
                let mut desc = Vec::new();
                for i in 0..ch.size.min(6) {
                    let raw = self.get_u64(ch, i).unwrap_or(0);
                    if raw != 0 && (raw & 1) == 0 {
                        if let Ok(nh) = self.node(raw as usize) {
                            let s0 = if nh.size > 0 {
                                self.get_u64(nh, 0).unwrap_or(0)
                            } else {
                                0
                            };
                            let s0_info = if s0 != 0 && (s0 & 1) == 0 {
                                self.node(s0 as usize)
                                    .map(|kh| {
                                        let first = if kh.size > 0 {
                                            self.get_i64(kh, 0).unwrap_or(-1)
                                        } else {
                                            -1
                                        };
                                        let last = if kh.size > 0 {
                                            self.get_i64(kh, kh.size - 1).unwrap_or(-1)
                                        } else {
                                            -1
                                        };
                                        format!("keys(sz={},{}..{})", kh.size, first, last)
                                    })
                                    .unwrap_or_else(|_| format!("0x{s0:x}"))
                            } else {
                                format!("tagged(0x{s0:x},cnt={})", s0 >> 1)
                            };
                            desc.push(format!(
                                "{i}:ref(in={},sz={},s0={s0_info})",
                                nh.is_inner, nh.size
                            ));
                            continue;
                        }
                    }
                    desc.push(format!("{i}:0x{raw:x}"));
                }
            }
        }
        let spec_h = self.node(spec_ref)?;
        if !spec_h.has_refs || spec_h.size < 3 {
            return Err("Realm table spec is malformed.".to_string());
        }

        let types_ref = self.get_ref(spec_h, 0)?;
        let names_ref = self.get_ref(spec_h, 1)?;
        let attr_ref = self.get_ref(spec_h, 2)?;
        let enumkeys_ref = if spec_h.size > 4 {
            self.get_ref(spec_h, 4)?
        } else {
            0
        };
        let keys_ref = if spec_h.size > 5 {
            self.get_ref(spec_h, 5)?
        } else {
            0
        };

        let types_h = self.node(types_ref)?;
        let names = self.read_all_strings(names_ref)?;
        let attr_h = self.node(attr_ref)?;
        let enumkeys_h = if enumkeys_ref != 0 {
            Some(self.node(enumkeys_ref)?)
        } else {
            None
        };
        let keys_h = if keys_ref != 0 {
            Some(self.node(keys_ref)?)
        } else {
            None
        };

        let num_cols = names.len().min(types_h.size).min(attr_h.size);
        let mut raw_types = Vec::with_capacity(num_cols);
        let mut raw_attrs = Vec::with_capacity(num_cols);
        let mut raw_keys = Vec::with_capacity(num_cols);
        let mut raw_enums = Vec::with_capacity(num_cols);

        for i in 0..num_cols {
            raw_types.push(self.get_i64(types_h, i)?);
            raw_attrs.push(self.get_i64(attr_h, i)?);
            let ck = match keys_h {
                Some(kh) if i < kh.size => self.get_u64(kh, i)?,
                _ => 0,
            };
            raw_keys.push(ck);
            let ek = match enumkeys_h {
                Some(eh) if i < eh.size => self.get_ref(eh, i)?,
                _ => 0,
            };
            raw_enums.push(ek);
        }

        // Inspect a sample leaf cluster to verify leaf slot count for ColKey layout detection
        let sample_cluster_cols = self.first_leaf_cluster_col_count(cluster_root_ref)?;
        let leaf_indices = resolve_col_leaf_indices(
            &raw_types,
            &raw_attrs,
            &raw_keys,
            sample_cluster_cols,
        );

        let mut cols = HashMap::with_capacity(num_cols);
        for i in 0..num_cols {
            cols.insert(
                names[i].clone(),
                RealmCol {
                    leaf_idx: leaf_indices[i],
                    attr: raw_attrs[i],
                    enum_keys_ref: raw_enums[i],
                },
            );
        }

        
        Ok(RealmTable {
            cluster_root_ref,
            cols,
        })
    }

    fn is_cluster_node_ref(&self, raw: u64) -> bool {
        if raw == 0 || (raw & 1) != 0 {
            return false;
        }
        let Ok(nh) = self.node(raw as usize) else {
            return false;
        };
        if !nh.has_refs {
            return false;
        }
        if nh.is_inner {
            return true;
        }
        if nh.size == 0 {
            return false;
        }
        let Ok(s0) = self.get_u64(nh, 0) else {
            return false;
        };
        if s0 == 0 || (s0 & 1) != 0 {
            return true;
        }
        self.node(s0 as usize)
            .map(|k| !k.has_refs && k.wscheme == 0)
            .unwrap_or(false)
    }

    // Decodes a Realm v24 ClusterNodeInner:
    //   slot 0 = m_keys ref (or 0 for uniform 256^level key spacing)
    //   slot 1 = tagged level (1 above leaves, 2 above level-1 inner, ...)
    //   slot 2 = tagged total object count in subtree
    //   slots 3.. = child ClusterNode refs
    fn decode_cluster_inner(
        &self,
        inner_h: NodeHeader,
    ) -> Result<(usize, u32, Vec<usize>), String> {
        if inner_h.size >= 4 {
            let raw1 = self.get_u64(inner_h, 1)?;
            let raw2 = self.get_u64(inner_h, 2)?;
            if (raw1 & 1) != 0 && (raw2 & 1) != 0 {
                let level = ((raw1 >> 1) as u32).clamp(1, 6);
                let keys_ref = self.get_ref(inner_h, 0)?;
                let mut children = Vec::with_capacity(inner_h.size - 3);
                for s in 3..inner_h.size {
                    let cr = self.get_ref(inner_h, s)?;
                    if cr != 0 {
                        children.push(cr);
                    }
                }
                return Ok((keys_ref, level, children));
            }
        }

        // Fallback for compact inner nodes without header slots
        let mut children = Vec::with_capacity(inner_h.size);
        let mut keys_ref = 0usize;
        for s in 0..inner_h.size {
            let raw = self.get_u64(inner_h, s)?;
            if self.is_cluster_node_ref(raw) {
                children.push(raw as usize);
            } else if raw != 0 && (raw & 1) == 0 && keys_ref == 0 {
                if let Ok(nh) = self.node(raw as usize) {
                    if !nh.has_refs && nh.wscheme == 0 {
                        keys_ref = raw as usize;
                    }
                }
            }
        }
        Ok((keys_ref, 1, children))
    }

    fn first_leaf_cluster_col_count(&self, root_ref: usize) -> Result<Option<usize>, String> {
        let mut cur = root_ref;
        for _ in 0..16 {
            if cur == 0 {
                return Ok(None);
            }
            let h = self.node(cur)?;
            if !h.is_inner {
                return Ok(Some(h.size.saturating_sub(1)));
            }
            let (_, _, children) = self.decode_cluster_inner(h)?;
            let Some(&first) = children.first() else {
                return Ok(None);
            };
            cur = first;
        }
        Ok(None)
    }

    fn max_local_key_in_subtree(&self, node_ref: usize, depth: usize) -> Result<Option<i64>, String> {
        if node_ref == 0 || depth > 16 {
            return Ok(None);
        }
        let h = self.node(node_ref)?;
        if !h.is_inner {
            let keys = self.leaf_cluster_keys(h, 0)?;
            return Ok(keys.last().copied());
        }
        let (keys_ref, level, children) = self.decode_cluster_inner(h)?;
        let Some(&last_child) = children.last() else {
            return Ok(None);
        };
        let sub_max = self.max_local_key_in_subtree(last_child, depth + 1)?;
        if keys_ref == 0 {
            let stride = 1i64 << (8 * level);
            return Ok(sub_max.map(|m| ((children.len() - 1) as i64) * stride + m));
        }
        let kh = self.node(keys_ref)?;
        if kh.size == 0 {
            return Ok(sub_max);
        }
        let k0 = self.get_u64(kh, 0)? as i64;
        if k0 == 0 && children.len() - 1 < kh.size {
            let off = self.get_u64(kh, children.len() - 1)? as i64;
            Ok(sub_max.map(|m| off + m))
        } else {
            Ok(Some(self.get_u64(kh, kh.size - 1)? as i64))
        }
    }

    fn walk_cluster_node<F>(
        &self,
        node_ref: usize,
        base_offset: i64,
        visit: &mut F,
        depth: usize,
    ) -> Result<(), String>
    where
        F: FnMut(NodeHeader, &[i64]) -> Result<(), String>,
    {
        if node_ref == 0 || depth > 16 {
            return Ok(());
        }
        let h = self.node(node_ref)?;
        if !h.is_inner {
            let keys = self.leaf_cluster_keys(h, base_offset)?;
            if !keys.is_empty() {
                visit(h, &keys)?;
            }
            return Ok(());
        }

        let (keys_ref, level, children) = self.decode_cluster_inner(h)?;
        if children.is_empty() {
            return Ok(());
        }

        let mut child_offsets = vec![base_offset; children.len()];
        if keys_ref == 0 {
            let stride = 1i64 << (8 * level);
            for (c, slot) in child_offsets.iter_mut().enumerate() {
                *slot = base_offset + (c as i64) * stride;
            }
        } else {
            let kh = self.node(keys_ref)?;
            if kh.size > 0 {
                let k0 = self.get_u64(kh, 0)? as i64;
                if k0 == 0 {
                    for c in 0..children.len().min(kh.size) {
                        child_offsets[c] = base_offset + self.get_u64(kh, c)? as i64;
                    }
                } else {
                    let first_max = self
                        .max_local_key_in_subtree(children[0], depth + 1)?
                        .unwrap_or(-1);
                    let add_one = first_max >= 0 && k0 == first_max;
                    for c in 1..children.len() {
                        if c - 1 < kh.size {
                            let prev_bound = self.get_u64(kh, c - 1)? as i64;
                            child_offsets[c] =
                                base_offset + prev_bound + if add_one { 1 } else { 0 };
                        }
                    }
                }
            }
        }

        for (c, &child_ref) in children.iter().enumerate() {
            self.walk_cluster_node(child_ref, child_offsets[c], visit, depth + 1)?;
        }
        Ok(())
    }

    fn for_each_cluster<F>(
        &self,
        table: &RealmTable,
        mut visit: F,
    ) -> Result<(), String>
    where
        F: FnMut(NodeHeader, &[i64]) -> Result<(), String>,
    {
        if table.cluster_root_ref == 0 {
            return Ok(());
        }
        self.walk_cluster_node(table.cluster_root_ref, 0, &mut visit, 0)
    }

    fn leaf_cluster_keys(&self, cluster_h: NodeHeader, base_offset: i64) -> Result<Vec<i64>, String> {
        if cluster_h.size == 0 {
            return Ok(Vec::new());
        }
        let raw0 = self.get_u64(cluster_h, 0)?;
        if (raw0 & 1) != 0 {
            // The count comes straight from the file (which lazer may be
            // writing while we read it): a torn value must not trigger a
            // multi-GB allocation. Realm node sizes are 24-bit, so a larger
            // compact key count can only be corruption.
            let count = (raw0 >> 1) as usize;
            if count > MAX_REALM_NODE_SIZE {
                return Err(format!("Realm cluster key count out of range: {count}"));
            }
            let mut keys = Vec::with_capacity(count.min(4096));
            for i in 0..count {
                keys.push(base_offset + i as i64);
            }
            return Ok(keys);
        }
        if raw0 == 0 {
            return Ok(Vec::new());
        }
        let keys_h = self.node(raw0 as usize)?;
        let mut keys = Vec::with_capacity(keys_h.size);
        for i in 0..keys_h.size {
            keys.push(base_offset + self.get_u64(keys_h, i)? as i64);
        }
        Ok(keys)
    }

}

#[derive(Copy, Clone, Debug)]
struct RealmCol {
    leaf_idx: usize,
    attr: i64,
    enum_keys_ref: usize,
}

struct RealmTable {
    cluster_root_ref: usize,
    cols: HashMap<String, RealmCol>,
}

// Self-verifying ColKey -> Cluster leaf index resolver across Realm Core v20-v24.
fn resolve_col_leaf_indices(
    types: &[i64],
    attrs: &[i64],
    keys: &[u64],
    sample_cluster_cols: Option<usize>,
) -> Vec<usize> {
    let n = types.len();
    if n == 0 || keys.iter().all(|&k| k == 0) {
        return (0..n).collect();
    }

    #[derive(Copy, Clone)]
    struct Candidate {
        type_shift: u32,
        attr_shift: u32,
        idx_shift: u32,
        idx_mask: u64,
    }

    let candidates = [
        // Realm Core v10-v14 (fmt v20-v24): bits 0..15 = index, bits 16..21 = type, bits 22..29 = attrs
        Candidate {
            type_shift: 16,
            attr_shift: 22,
            idx_shift: 0,
            idx_mask: 0xFFFF,
        },
        // Legacy fallback
        Candidate {
            type_shift: 1,
            attr_shift: 7,
            idx_shift: 15,
            idx_mask: 0xFFFF,
        },
    ];

    let mut best_score: i64 = -1;
    let mut best_indices: Vec<usize> = (0..n).collect();

    for cand in candidates {
        let mut score: i64 = 0;
        let mut indices = Vec::with_capacity(n);
        let mut seen = HashSet::with_capacity(n);
        let mut valid = true;

        for i in 0..n {
            let k = keys[i];
            let t = ((k >> cand.type_shift) & 0x3F) as i64;
            let a = ((k >> cand.attr_shift) & 0xFF) as i64;
            let idx = ((k >> cand.idx_shift) & cand.idx_mask) as usize;

            if t == (types[i] & 0x3F) {
                score += 4;
            }
            if a == (attrs[i] & 0xFF) {
                score += 2;
            }
            if let Some(max_cols) = sample_cluster_cols {
                if idx >= max_cols {
                    valid = false;
                }
            }
            if !seen.insert(idx) {
                valid = false;
            }
            indices.push(idx);
        }

        if !valid {
            continue;
        }
        // Prefer dense 0..N indices over even-only shifted indices
        if let Some(&max_idx) = indices.iter().max() {
            if max_idx < n + 4 {
                score += 3;
            }
        }
        if score > best_score {
            best_score = score;
            best_indices = indices;
        }
    }

    best_indices
}

#[derive(Clone, Debug)]
struct LazerBeatmapSet {
    set_key: String,
    online_id: Option<i32>,
    date_added_ms: u64,
    // (relative filename inside beatmapset, lowercase 64-char sha256 hash)
    files: Vec<(String, String)>,
    beatmap_keys: Vec<i64>,
}

#[derive(Clone, Debug)]
struct LazerFastBeatmap {
    osu_hash: String,
    set_key: String,
    online_id: Option<i32>,
    title: String,
    title_unicode: String,
    artist: String,
    artist_unicode: String,
    mapper: String,
    diff_name: String,
    key_count: u8,
    bpm: f64,
    length_ms: Option<f64>,
    background_file: Option<String>,
    modified_ms: u64,
}

struct LazerIndex {
    lazer_root: PathBuf,
    sets: Vec<LazerBeatmapSet>,
    // lowercase sha256 hash -> index in `sets`
    osu_hash_to_set: HashMap<String, usize>,
    // lowercase sha256 hash -> BackgroundFile from class_BeatmapMetadata
    bg_by_osu_hash: HashMap<String, String>,
    // true when class_Beatmap/Metadata/Difficulty/Ruleset were read directly from client.realm
    fast_scan_ready: bool,
    fast_mania_maps: Vec<LazerFastBeatmap>,
}

struct CachedLazerIndex {
    modified_ms: u64,
    file_len: u64,
    index: Arc<LazerIndex>,
}

static LAZER_INDEX_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedLazerIndex>>> = OnceLock::new();

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Copy, Clone, PartialEq, Eq)]
enum LazerFileStatus {
    Missing,
    Hardlinked,
    Unique,
}

// Metadata-only Win32 probe (FILE_READ_ATTRIBUTES) so Windows Defender does not
// scan file contents while checking existence and hard-link count.
#[cfg(windows)]
fn inspect_lazer_file(path: &Path) -> LazerFileStatus {
    use std::os::windows::ffi::OsStrExt;

    const FILE_READ_ATTRIBUTES: u32 = 0x0080;
    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const FILE_SHARE_DELETE: u32 = 0x0000_0004;
    const OPEN_EXISTING: u32 = 3;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
    const INVALID_HANDLE_VALUE: *mut std::ffi::c_void = (-1isize) as *mut std::ffi::c_void;

    #[repr(C)]
    struct ByHandleFileInformation {
        file_attributes: u32,
        creation_time: [u32; 2],
        last_access_time: [u32; 2],
        last_write_time: [u32; 2],
        volume_serial_number: u32,
        file_size_high: u32,
        file_size_low: u32,
        number_of_links: u32,
        file_index_high: u32,
        file_index_low: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *mut std::ffi::c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: *mut std::ffi::c_void,
        ) -> *mut std::ffi::c_void;
        fn GetFileInformationByHandle(
            h_file: *mut std::ffi::c_void,
            lp_file_information: *mut ByHandleFileInformation,
        ) -> i32;
        fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null_mut(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return LazerFileStatus::Missing;
    }

    let mut info = std::mem::MaybeUninit::<ByHandleFileInformation>::zeroed();
    let ok = unsafe { GetFileInformationByHandle(handle, info.as_mut_ptr()) };
    unsafe {
        CloseHandle(handle);
    }
    if ok == 0 {
        return LazerFileStatus::Unique;
    }
    let info = unsafe { info.assume_init() };
    if info.number_of_links > 1 {
        LazerFileStatus::Hardlinked
    } else {
        LazerFileStatus::Unique
    }
}

#[cfg(unix)]
fn inspect_lazer_file(path: &Path) -> LazerFileStatus {
    use std::os::unix::fs::MetadataExt;
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            if meta.nlink() > 1 {
                LazerFileStatus::Hardlinked
            } else {
                LazerFileStatus::Unique
            }
        }
        _ => LazerFileStatus::Missing,
    }
}

#[cfg(not(any(windows, unix)))]
fn inspect_lazer_file(path: &Path) -> LazerFileStatus {
    if path.is_file() {
        LazerFileStatus::Unique
    } else {
        LazerFileStatus::Missing
    }
}

pub fn find_lazer_root(root: &Path) -> Option<PathBuf> {
    if root.join("client.realm").is_file() && root.join("files").is_dir() {
        return Some(root.to_path_buf());
    }
    if root
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("files"))
        .unwrap_or(false)
    {
        if let Some(parent) = root.parent() {
            if parent.join("client.realm").is_file() {
                return Some(parent.to_path_buf());
            }
        }
    }
    None
}

pub fn lazer_hash_path(lazer_root: &Path, hash: &str) -> PathBuf {
    let lower = hash.to_ascii_lowercase();
    // `get` instead of slicing: a non-ASCII hash must not split a char
    match (lower.get(0..1), lower.get(0..2)) {
        (Some(h0), Some(h01)) => lazer_root.join("files").join(h0).join(h01).join(&lower),
        _ => lazer_root.join("files").join(lower),
    }
}

// Detects whether `map_path` points to a hashed file inside `<lazer_root>/files/<h0>/<h0h1>/<sha256>`.
pub fn lazer_root_and_hash_from_map_path(map_path: &Path) -> Option<(PathBuf, String)> {
    let hash = map_path.file_name()?.to_str()?;
    if !is_sha256_hex(hash) {
        return None;
    }
    let lower = hash.to_ascii_lowercase();
    let p2 = map_path.parent()?;
    if !p2.file_name()?.to_str()?.eq_ignore_ascii_case(&lower[0..2]) {
        return None;
    }
    let p1 = p2.parent()?;
    if !p1.file_name()?.to_str()?.eq_ignore_ascii_case(&lower[0..1]) {
        return None;
    }
    let files_dir = p1.parent()?;
    if !files_dir.file_name()?.to_str()?.eq_ignore_ascii_case("files") {
        return None;
    }
    let lazer_root = files_dir.parent()?;
    if !lazer_root.join("client.realm").is_file() {
        return None;
    }
    Some((lazer_root.to_path_buf(), lower))
}

struct LazerMetaRow {
    title: String,
    title_unicode: String,
    artist: String,
    artist_unicode: String,
    mapper: String,
    background_file: Option<String>,
}

struct LazerBeatmapRow {
    hash: String,
    diff_name: String,
    key_count: u8,
    bpm: f64,
    length_ms: Option<f64>,
    meta_key: Option<i64>,
}

// Reads mania beatmap metadata directly from Realm tables so library scanning
// needs zero .osu disk reads. Returns Ok(None) if the schema lacks expected tables.
fn load_fast_mania_beatmaps(
    reader: &RealmReader<'_>,
    tables: &HashMap<String, usize>,
    sets: &[LazerBeatmapSet],
    osu_hash_to_set: &mut HashMap<String, usize>,
    bg_by_osu_hash: &mut HashMap<String, String>,
) -> Result<Option<Vec<LazerFastBeatmap>>, String> {
    let (
        Some(&ruleset_tref),
        Some(&bm_tref),
        Some(&meta_tref),
        Some(&diff_tref),
        Some(&user_tref),
    ) = (
        tables.get("class_Ruleset"),
        tables.get("class_Beatmap"),
        tables.get("class_BeatmapMetadata"),
        tables.get("class_BeatmapDifficulty"),
        tables.get("class_RealmUser"),
    )
    else {
        return Ok(None);
    };

    // 1. class_Ruleset: locate ObjKey(s) belonging to osu!mania
    let ruleset_table = reader.open_table(ruleset_tref)?;
    let col_rs_short = ruleset_table.cols.get("ShortName").copied();
    let col_rs_id = ruleset_table.cols.get("OnlineID").copied();
    let col_rs_name = ruleset_table.cols.get("Name").copied();
    if col_rs_short.is_none() && col_rs_id.is_none() {
        return Ok(None);
    }

    let mut mania_ruleset_keys: HashSet<i64> = HashSet::new();
    reader.for_each_cluster(&ruleset_table, |cluster_h, keys| {
        let short_ref = reader.cluster_col_ref(cluster_h, col_rs_short)?;
        let id_ref = reader.cluster_col_ref(cluster_h, col_rs_id)?;
        let name_ref = reader.cluster_col_ref(cluster_h, col_rs_name)?;
        let id_nullable = col_rs_id
            .map(|c| (c.attr & COL_ATTR_NULLABLE) != 0)
            .unwrap_or(false);

        for (row, &obj_key) in keys.iter().enumerate() {
            let short_is_mania = col_rs_short
                .and_then(|c| reader.read_string_at(short_ref, row, c.enum_keys_ref).ok().flatten())
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("mania"));
            let id_is_mania = col_rs_id
                .and_then(|_| {
                    reader
                        .read_int_or_nullable_at(id_ref, row, keys.len(), id_nullable)
                        .ok()
                        .flatten()
                })
                .is_some_and(|id| id == 3);
            let name_is_mania = col_rs_name
                .and_then(|c| reader.read_string_at(name_ref, row, c.enum_keys_ref).ok().flatten())
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("osu!mania"));

            if short_is_mania || id_is_mania || name_is_mania {
                mania_ruleset_keys.insert(obj_key);
            }
        }
        Ok(())
    })?;

    // 2. class_RealmUser: ObjKey -> Username
    let user_table = reader.open_table(user_tref)?;
    let col_username = user_table.cols.get("Username").copied();
    let mut usernames: HashMap<i64, String> = HashMap::new();
    if let Some(c_user) = col_username {
        reader.for_each_cluster(&user_table, |cluster_h, keys| {
            let col_ref = reader.cluster_col_ref(cluster_h, Some(c_user))?;
            for (row, &obj_key) in keys.iter().enumerate() {
                if let Some(name) = reader.read_string_at(col_ref, row, c_user.enum_keys_ref)? {
                    let clean = name.trim();
                    if !clean.is_empty() {
                        usernames.insert(obj_key, clean.to_string());
                    }
                }
            }
            Ok(())
        })?;
    }

    // 3. class_BeatmapDifficulty: ObjKey -> keyCount (CircleSize)
    let diff_table = reader.open_table(diff_tref)?;
    let Some(col_cs) = diff_table.cols.get("CircleSize").copied() else {
        return Ok(None);
    };
    let mut diff_key_counts: HashMap<i64, u8> = HashMap::new();
    reader.for_each_cluster(&diff_table, |cluster_h, keys| {
        let cs_ref = reader.cluster_col_ref(cluster_h, Some(col_cs))?;
        for (row, &obj_key) in keys.iter().enumerate() {
            if let Some(cs) = reader.read_f64_at(cs_ref, row)? {
                let rounded = cs.round();
                if (1.0..=18.0).contains(&rounded) {
                    diff_key_counts.insert(obj_key, rounded as u8);
                }
            }
        }
        Ok(())
    })?;

    // 4. class_BeatmapMetadata: ObjKey -> Title/Artist/Author/BackgroundFile
    let meta_table = reader.open_table(meta_tref)?;
    let col_title = meta_table.cols.get("Title").copied();
    let col_title_u = meta_table.cols.get("TitleUnicode").copied();
    let col_artist = meta_table.cols.get("Artist").copied();
    let col_artist_u = meta_table.cols.get("ArtistUnicode").copied();
    let col_author = meta_table.cols.get("Author").copied();
    let col_bg = meta_table.cols.get("BackgroundFile").copied();

    let mut metas: HashMap<i64, LazerMetaRow> = HashMap::new();
    reader.for_each_cluster(&meta_table, |cluster_h, keys| {
        let title_ref = reader.cluster_col_ref(cluster_h, col_title)?;
        let title_u_ref = reader.cluster_col_ref(cluster_h, col_title_u)?;
        let artist_ref = reader.cluster_col_ref(cluster_h, col_artist)?;
        let artist_u_ref = reader.cluster_col_ref(cluster_h, col_artist_u)?;
        let author_ref = reader.cluster_col_ref(cluster_h, col_author)?;
        let bg_ref = reader.cluster_col_ref(cluster_h, col_bg)?;

        for (row, &obj_key) in keys.iter().enumerate() {
            let mut title = col_title
                .and_then(|c| reader.read_string_at(title_ref, row, c.enum_keys_ref).ok().flatten())
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let title_unicode = col_title_u
                .and_then(|c| {
                    reader
                        .read_string_at(title_u_ref, row, c.enum_keys_ref)
                        .ok()
                        .flatten()
                })
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            if title.is_empty() && !title_unicode.is_empty() {
                title = title_unicode.clone();
            }

            let mut artist = col_artist
                .and_then(|c| {
                    reader
                        .read_string_at(artist_ref, row, c.enum_keys_ref)
                        .ok()
                        .flatten()
                })
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let artist_unicode = col_artist_u
                .and_then(|c| {
                    reader
                        .read_string_at(artist_u_ref, row, c.enum_keys_ref)
                        .ok()
                        .flatten()
                })
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            if artist.is_empty() && !artist_unicode.is_empty() {
                artist = artist_unicode.clone();
            }

            let mapper = reader
                .read_link_at(author_ref, row)?
                .and_then(|uk| usernames.get(&uk).cloned())
                .unwrap_or_default();

            let background_file = col_bg
                .and_then(|c| reader.read_string_at(bg_ref, row, c.enum_keys_ref).ok().flatten())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            metas.insert(
                obj_key,
                LazerMetaRow {
                    title,
                    title_unicode,
                    artist,
                    artist_unicode,
                    mapper,
                    background_file,
                },
            );
        }
        Ok(())
    })?;

    // 5. class_Beatmap: filter in memory to mania beatmaps only
    let bm_table = reader.open_table(bm_tref)?;
    let (Some(col_bm_rs), Some(col_bm_diff), Some(col_bm_meta), Some(col_bm_hash)) = (
        bm_table.cols.get("Ruleset").copied(),
        bm_table.cols.get("Difficulty").copied(),
        bm_table.cols.get("Metadata").copied(),
        bm_table.cols.get("Hash").copied(),
    ) else {
        return Ok(None);
    };
    let col_bm_dname = bm_table.cols.get("DifficultyName").copied();
    let col_bm_bpm = bm_table.cols.get("BPM").copied();
    // Beatmap length in ms
    let col_bm_length = bm_table.cols.get("Length").copied();

    let mut mania_by_key: HashMap<i64, LazerBeatmapRow> = HashMap::new();
    reader.for_each_cluster(&bm_table, |cluster_h, keys| {
        let rs_ref = reader.cluster_col_ref(cluster_h, Some(col_bm_rs))?;
        let diff_ref = reader.cluster_col_ref(cluster_h, Some(col_bm_diff))?;
        let meta_ref = reader.cluster_col_ref(cluster_h, Some(col_bm_meta))?;
        let hash_ref = reader.cluster_col_ref(cluster_h, Some(col_bm_hash))?;
        let dname_ref = reader.cluster_col_ref(cluster_h, col_bm_dname)?;
        let bpm_ref = reader.cluster_col_ref(cluster_h, col_bm_bpm)?;
        let length_ref = reader.cluster_col_ref(cluster_h, col_bm_length)?;

        for (row, &obj_key) in keys.iter().enumerate() {
            let Some(rs_key) = reader.read_link_at(rs_ref, row)? else {
                continue;
            };
            if !mania_ruleset_keys.contains(&rs_key) {
                continue;
            }
            let Some(raw_hash) =
                reader.read_string_at(hash_ref, row, col_bm_hash.enum_keys_ref)?
            else {
                continue;
            };
            let hash = raw_hash.trim().to_ascii_lowercase();
            if !is_sha256_hex(&hash) {
                continue;
            }
            let Some(diff_key) = reader.read_link_at(diff_ref, row)? else {
                continue;
            };
            let Some(&key_count) = diff_key_counts.get(&diff_key) else {
                continue;
            };
            let meta_key = reader.read_link_at(meta_ref, row)?;
            let diff_name = col_bm_dname
                .and_then(|c| reader.read_string_at(dname_ref, row, c.enum_keys_ref).ok().flatten())
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let bpm = reader
                .read_f64_at(bpm_ref, row)?
                .filter(|&b| b.is_finite() && b > 0.0)
                .map(|b| (b * 10.0).round() / 10.0)
                .unwrap_or(0.0);
            let length_ms = reader
                .read_f64_at(length_ref, row)?
                .filter(|&ms| ms.is_finite() && ms > 0.0);

            mania_by_key.insert(
                obj_key,
                LazerBeatmapRow {
                    hash,
                    diff_name,
                    key_count,
                    bpm,
                    length_ms,
                    meta_key,
                },
            );
        }
        Ok(())
    })?;

    // 6. Join non-deleted BeatmapSets with their mania Beatmaps
    let mut fast_maps = Vec::with_capacity(mania_by_key.len());
    for (set_idx, set) in sets.iter().enumerate() {
        for &bm_key in &set.beatmap_keys {
            let Some(bm) = mania_by_key.get(&bm_key) else {
                continue;
            };
            osu_hash_to_set.entry(bm.hash.clone()).or_insert(set_idx);

            let meta = bm.meta_key.and_then(|mk| metas.get(&mk));
            let title = meta
                .map(|m| m.title.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Untitled".to_string());
            let title_unicode = meta.map(|m| m.title_unicode.clone()).unwrap_or_default();
            let artist = meta.map(|m| m.artist.clone()).unwrap_or_default();
            let artist_unicode = meta.map(|m| m.artist_unicode.clone()).unwrap_or_default();
            let mapper = meta.map(|m| m.mapper.clone()).unwrap_or_default();
            let background_file = meta.and_then(|m| m.background_file.clone());
            if let Some(bg) = &background_file {
                bg_by_osu_hash.entry(bm.hash.clone()).or_insert_with(|| bg.clone());
            }

            let diff_name = if bm.diff_name.is_empty() {
                format!("{}K", bm.key_count)
            } else {
                bm.diff_name.clone()
            };

            fast_maps.push(LazerFastBeatmap {
                osu_hash: bm.hash.clone(),
                set_key: set.set_key.clone(),
                online_id: set.online_id,
                title,
                title_unicode,
                artist,
                artist_unicode,
                mapper,
                diff_name,
                key_count: bm.key_count,
                bpm: bm.bpm,
                length_ms: bm.length_ms,
                background_file,
                modified_ms: set.date_added_ms,
            });
        }
    }

    Ok(Some(fast_maps))
}

// Reads a whole file with a fallible allocation: client.realm can be hundreds
// of MB to GB, and a failed infallible allocation aborts the process. Not a
// memory map on purpose: on Windows a mapped view would stop osu!lazer from
// shrinking its own database (compaction) while Hiro holds it.
fn read_file_fallible(path: &Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut file =
        File::open(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let len = file
        .metadata()
        .map(|m| m.len())
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let len = usize::try_from(len)
        .map_err(|_| format!("{} is too large to read.", path.display()))?;
    let mut data: Vec<u8> = Vec::new();
    data.try_reserve_exact(len).map_err(|_| {
        format!(
            "Not enough memory to read {} ({} MB).",
            path.display(),
            len / (1024 * 1024)
        )
    })?;
    file.read_to_end(&mut data)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    Ok(data)
}

fn load_lazer_index_fresh(lazer_root: &Path) -> Result<LazerIndex, String> {
    let parse_started = Instant::now();
    let realm_path = lazer_root.join("client.realm");
    let data = read_file_fallible(&realm_path)?;
    let reader = RealmReader::open(&data)?;
    let tables = reader.list_tables()?;

    let file_tref = *tables
        .get("class_File")
        .ok_or_else(|| "client.realm is missing class_File table.".to_string())?;
    let usage_tref = *tables
        .get("class_RealmNamedFileUsage")
        .ok_or_else(|| "client.realm is missing class_RealmNamedFileUsage table.".to_string())?;
    let set_tref = *tables
        .get("class_BeatmapSet")
        .ok_or_else(|| "client.realm is missing class_BeatmapSet table.".to_string())?;

    // 1. class_File: ObjKey -> SHA-256 Hash
    let file_table = reader.open_table(file_tref)?;
    let col_file_hash = *file_table
        .cols
        .get("Hash")
        .ok_or_else(|| "class_File is missing Hash column.".to_string())?;
    let mut file_hashes: HashMap<i64, String> = HashMap::new();
    reader.for_each_cluster(&file_table, |cluster_h, keys| {
        let col_ref = reader.cluster_col_ref(cluster_h, Some(col_file_hash))?;
        for (row, &obj_key) in keys.iter().enumerate() {
            if let Some(hash) =
                reader.read_string_at(col_ref, row, col_file_hash.enum_keys_ref)?
            {
                let clean = hash.trim().to_ascii_lowercase();
                // Only real SHA-256 names: anything else (e.g. "..\x") would
                // escape `files/` when the set is cloned from these hashes
                if is_sha256_hex(&clean) {
                    file_hashes.insert(obj_key, clean);
                }
            }
        }
        Ok(())
    })?;

    // 2. class_RealmNamedFileUsage: ObjKey -> (Filename, SHA-256 Hash)
    let usage_table = reader.open_table(usage_tref)?;
    let col_usage_name = *usage_table
        .cols
        .get("Filename")
        .ok_or_else(|| "class_RealmNamedFileUsage is missing Filename column.".to_string())?;
    let col_usage_file = *usage_table
        .cols
        .get("File")
        .ok_or_else(|| "class_RealmNamedFileUsage is missing File column.".to_string())?;
    let mut usages: HashMap<i64, (String, String)> = HashMap::new();
    reader.for_each_cluster(&usage_table, |cluster_h, keys| {
        let name_ref = reader.cluster_col_ref(cluster_h, Some(col_usage_name))?;
        let file_ref = reader.cluster_col_ref(cluster_h, Some(col_usage_file))?;
        for (row, &obj_key) in keys.iter().enumerate() {
            let Some(filename) =
                reader.read_string_at(name_ref, row, col_usage_name.enum_keys_ref)?
            else {
                continue;
            };
            let Some(file_obj_key) = reader.read_link_at(file_ref, row)? else {
                continue;
            };
            if let Some(hash) = file_hashes.get(&file_obj_key) {
                usages.insert(obj_key, (filename, hash.clone()));
            }
        }
        Ok(())
    })?;

    // 3. class_BeatmapSet: collect active sets, their file lists, and Beatmaps links
    let set_table = reader.open_table(set_tref)?;
    let col_files = *set_table
        .cols
        .get("Files")
        .ok_or_else(|| "class_BeatmapSet is missing Files column.".to_string())?;
    let col_beatmaps = set_table.cols.get("Beatmaps").copied();
    let col_delete = set_table.cols.get("DeletePending").copied();
    let col_online_id = set_table.cols.get("OnlineID").copied();
    let col_hash = set_table.cols.get("Hash").copied();
    let col_date_added = set_table.cols.get("DateAdded").copied();

    let mut sets: Vec<LazerBeatmapSet> = Vec::new();
    let mut osu_hash_to_set: HashMap<String, usize> = HashMap::new();
    let mut skipped_deleted = 0usize;

    reader.for_each_cluster(&set_table, |cluster_h, keys| {
        let files_col_ref = reader.cluster_col_ref(cluster_h, Some(col_files))?;
        let bm_col_ref = reader.cluster_col_ref(cluster_h, col_beatmaps)?;
        let del_col_ref = reader.cluster_col_ref(cluster_h, col_delete)?;
        let online_col_ref = reader.cluster_col_ref(cluster_h, col_online_id)?;
        let hash_col_ref = reader.cluster_col_ref(cluster_h, col_hash)?;
        let date_col_ref = reader.cluster_col_ref(cluster_h, col_date_added)?;

        let files_h = if files_col_ref != 0 {
            Some(reader.node(files_col_ref)?)
        } else {
            None
        };
        let bm_h = if bm_col_ref != 0 {
            Some(reader.node(bm_col_ref)?)
        } else {
            None
        };

        for (row, &obj_key) in keys.iter().enumerate() {
            if let Some(c_del) = col_delete {
                let del_nullable = (c_del.attr & COL_ATTR_NULLABLE) != 0;
                if let Some(v) =
                    reader.read_int_or_nullable_at(del_col_ref, row, keys.len(), del_nullable)?
                {
                    if v != 0 {
                        skipped_deleted += 1;
                        continue;
                    }
                }
            }

            let list_ref = match files_h {
                Some(fh) if row < fh.size && (col_files.attr & COL_ATTR_LIST) != 0 => {
                    reader.get_ref(fh, row)?
                }
                _ => 0,
            };
            if list_ref == 0 {
                continue;
            }
            let usage_keys = reader.read_link_list(list_ref)?;
            if usage_keys.is_empty() {
                continue;
            }

            let mut files = Vec::with_capacity(usage_keys.len());
            for uk in usage_keys {
                if let Some(pair) = usages.get(&uk) {
                    files.push(pair.clone());
                }
            }
            if files.is_empty() {
                continue;
            }

            let beatmap_keys = match (col_beatmaps, bm_h) {
                (Some(cb), Some(bh)) if row < bh.size && (cb.attr & COL_ATTR_LIST) != 0 => {
                    let bm_list_ref = reader.get_ref(bh, row)?;
                    if bm_list_ref != 0 {
                        reader.read_link_list(bm_list_ref)?
                    } else {
                        Vec::new()
                    }
                }
                _ => Vec::new(),
            };

            let online_id = match col_online_id {
                Some(c_id) => {
                    let nullable = (c_id.attr & COL_ATTR_NULLABLE) != 0;
                    reader
                        .read_int_or_nullable_at(online_col_ref, row, keys.len(), nullable)?
                        .filter(|&id| id > 0)
                        .map(|id| id as i32)
                }
                None => None,
            };

            let date_added_ms = reader
                .read_timestamp_ms_at(date_col_ref, row, keys.len())?
                .unwrap_or(0);

            let set_hash = match col_hash {
                Some(c_h) => reader
                    .read_string_at(hash_col_ref, row, c_h.enum_keys_ref)?
                    .unwrap_or_default(),
                None => String::new(),
            };
            let set_key = if !set_hash.is_empty() {
                format!("lazer-{set_hash}")
            } else {
                format!("lazer-set-{obj_key}")
            };

            let set_idx = sets.len();
            for (fname, fhash) in &files {
                if fname.to_ascii_lowercase().ends_with(".osu") {
                    osu_hash_to_set.entry(fhash.clone()).or_insert(set_idx);
                }
            }
            sets.push(LazerBeatmapSet {
                set_key,
                online_id,
                date_added_ms,
                files,
                beatmap_keys,
            });
        }
        Ok(())
    })?;

    let mut bg_by_osu_hash: HashMap<String, String> = HashMap::new();
    let fast_opt = match load_fast_mania_beatmaps(
        &reader,
        &tables,
        &sets,
        &mut osu_hash_to_set,
        &mut bg_by_osu_hash,
    ) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("[hiro] osu!lazer fast metadata fallback: {err}");
            None
        }
    };
    let (fast_scan_ready, fast_mania_maps) = match fast_opt {
        Some(list) => (true, list),
        None => (false, Vec::new()),
    };

    eprintln!(
        "[hiro] osu!lazer client.realm (fmt v{}) parsed in {} ms: {} sets (skipped_deleted={}), {} files, {} usages, fast_scan={} (mania={})",
        reader.format_version,
        parse_started.elapsed().as_millis(),
        sets.len(),
        skipped_deleted,
        file_hashes.len(),
        usages.len(),
        fast_scan_ready,
        fast_mania_maps.len(),
    );

    Ok(LazerIndex {
        lazer_root: lazer_root.to_path_buf(),
        sets,
        osu_hash_to_set,
        bg_by_osu_hash,
        fast_scan_ready,
        fast_mania_maps,
    })
}

fn get_lazer_index(lazer_root: &Path) -> Result<Arc<LazerIndex>, String> {
    let realm_path = lazer_root.join("client.realm");
    let meta = fs::metadata(&realm_path)
        .map_err(|e| format!("Could not inspect {}: {e}", realm_path.display()))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let file_len = meta.len();

    let cache = LAZER_INDEX_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&realm_path) {
            if hit.modified_ms == modified_ms && hit.file_len == file_len {
                return Ok(Arc::clone(&hit.index));
            }
        }
    }

    let fresh = Arc::new(load_lazer_index_fresh(lazer_root)?);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            realm_path,
            CachedLazerIndex {
                modified_ms,
                file_len,
                index: Arc::clone(&fresh),
            },
        );
    }
    Ok(fresh)
}

fn normalize_rel_key(raw: &str) -> String {
    raw.trim()
        .trim_matches('"')
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_ascii_lowercase()
}

fn resolve_file_in_set(lazer_root: &Path, set: &LazerBeatmapSet, wanted: &str) -> Option<PathBuf> {
    let key = normalize_rel_key(wanted);
    if key.is_empty() {
        return None;
    }
    for (fname, fhash) in &set.files {
        if normalize_rel_key(fname) == key {
            let p = lazer_hash_path(lazer_root, fhash);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    // Fallback by basename when a chart omits a subfolder prefix
    let base = key.rsplit('/').next().unwrap_or(&key);
    for (fname, fhash) in &set.files {
        let fnorm = normalize_rel_key(fname);
        if fnorm.rsplit('/').next().unwrap_or(&fnorm) == base {
            let p = lazer_hash_path(lazer_root, fhash);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Scanner & media resolution
// ---------------------------------------------------------------------------

pub fn scan_from_lazer_realm(
    root: &Path,
    skip_hardlinked: bool,
    on_progress: &Channel<RawScanProgress>,
) -> Result<Vec<ScannedLibraryMap>, String> {
    let started = Instant::now();
    let lazer_root = find_lazer_root(root).ok_or_else(|| {
        "Could not find client.realm and files/ inside the selected osu!lazer folder.".to_string()
    })?;
    let index = get_lazer_index(&lazer_root).map_err(|e| {
        eprintln!("[hiro] osu!lazer error: {e}");
        e
    })?;

    let total_sets = index.sets.len();

    // Fast path: metadata already read directly from client.realm (zero .osu file reads)
    if index.fast_scan_ready {
        let candidates = &index.fast_mania_maps;
        if candidates.is_empty() {
            let _ = on_progress.send(RawScanProgress {
                folders_scanned: total_sets,
                files_checked: 0,
                mania_found: 0,
            });
            return Ok(Vec::new());
        }

        let next_idx = AtomicUsize::new(0);
        let files_checked = AtomicUsize::new(0);
        let found_count = AtomicUsize::new(0);
        let skipped_hardlinks = AtomicUsize::new(0);
        let skipped_missing = AtomicUsize::new(0);
        let last_emit = Mutex::new(Instant::now());
        let num_threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(2, 8)
            .min(candidates.len());

        let maps = std::thread::scope(|s| {
            let mut handles = Vec::with_capacity(num_threads);
            for _ in 0..num_threads {
                handles.push(s.spawn(|| {
                    let mut local = Vec::new();
                    loop {
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= candidates.len() {
                            break;
                        }
                        let item = &candidates[idx];
                        let disk_path = lazer_hash_path(&lazer_root, &item.osu_hash);
                        match inspect_lazer_file(&disk_path) {
                            LazerFileStatus::Missing => {
                                skipped_missing.fetch_add(1, Ordering::Relaxed);
                            }
                            LazerFileStatus::Hardlinked if skip_hardlinked => {
                                skipped_hardlinks.fetch_add(1, Ordering::Relaxed);
                            }
                            LazerFileStatus::Hardlinked | LazerFileStatus::Unique => {
                                local.push(ScannedLibraryMap {
                                    map_path: disk_path.to_string_lossy().to_string(),
                                    folder_name: item.set_key.clone(),
                                    pack_name: None,
                                    chart_index: None,
                                    beatmapset_id: item.online_id,
                                    title: item.title.clone(),
                                    title_unicode: item.title_unicode.clone(),
                                    subtitle: String::new(),
                                    artist: item.artist.clone(),
                                    artist_unicode: item.artist_unicode.clone(),
                                    mapper: item.mapper.clone(),
                                    diff_name: item.diff_name.clone(),
                                    key_count: item.key_count,
                                    min_bpm: item.bpm,
                                    max_bpm: item.bpm,
                                    length_ms: item.length_ms,
                                    background_file: item.background_file.clone(),
                                    modified_ms: item.modified_ms,
                                });
                                found_count.fetch_add(1, Ordering::Relaxed);
                            }
                        }

                        let checked = files_checked.fetch_add(1, Ordering::Relaxed) + 1;
                        if let Ok(mut guard) = last_emit.try_lock() {
                            if guard.elapsed() >= PROGRESS_INTERVAL {
                                *guard = Instant::now();
                                let _ = on_progress.send(RawScanProgress {
                                    folders_scanned: total_sets,
                                    files_checked: checked,
                                    mania_found: found_count.load(Ordering::Relaxed),
                                });
                            }
                        }
                    }
                    local
                }));
            }
            let mut merged = Vec::with_capacity(candidates.len());
            for h in handles {
                if let Ok(part) = h.join() {
                    merged.extend(part);
                }
            }
            merged
        });

        let _ = on_progress.send(RawScanProgress {
            folders_scanned: total_sets,
            files_checked: candidates.len(),
            mania_found: maps.len(),
        });

        eprintln!(
            "[hiro] osu!lazer fast scan loaded {} mania charts across {} sets in {} ms (skipped {} stable hard links, {} missing)",
            maps.len(),
            total_sets,
            started.elapsed().as_millis(),
            skipped_hardlinks.load(Ordering::Relaxed),
            skipped_missing.load(Ordering::Relaxed),
        );

        return Ok(maps);
    }

    // Fallback path: parse .osu headers in parallel when Beatmap tables are absent
    struct OsuJob {
        set_key: String,
        online_id: Option<i32>,
        file_name: String,
        disk_path: PathBuf,
    }

    let mut jobs = Vec::new();
    for set in &index.sets {
        for (fname, fhash) in &set.files {
            if fname.to_ascii_lowercase().ends_with(".osu") {
                jobs.push(OsuJob {
                    set_key: set.set_key.clone(),
                    online_id: set.online_id,
                    file_name: fname.clone(),
                    disk_path: lazer_hash_path(&lazer_root, fhash),
                });
            }
        }
    }
    if jobs.is_empty() {
        let _ = on_progress.send(RawScanProgress {
            folders_scanned: total_sets,
            files_checked: 0,
            mania_found: 0,
        });
        return Ok(Vec::new());
    }

    let next_idx = AtomicUsize::new(0);
    let files_checked = AtomicUsize::new(0);
    let found_count = AtomicUsize::new(0);
    let skipped_hardlinks = AtomicUsize::new(0);
    let last_emit = Mutex::new(Instant::now());
    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(jobs.len());

    let maps = std::thread::scope(|s| {
        let mut handles = Vec::with_capacity(num_threads);
        for _ in 0..num_threads {
            handles.push(s.spawn(|| {
                let mut local = Vec::new();
                loop {
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= jobs.len() {
                        break;
                    }
                    let job = &jobs[idx];
                    if skip_hardlinked
                        && inspect_lazer_file(&job.disk_path) == LazerFileStatus::Hardlinked
                    {
                        skipped_hardlinks.fetch_add(1, Ordering::Relaxed);
                    } else if let Some(mut scanned) = parse_osu_header(&job.disk_path, &job.set_key)
                    {
                        if scanned.beatmapset_id.is_none() {
                            scanned.beatmapset_id = job.online_id;
                        }
                        if scanned.diff_name.is_empty() {
                            scanned.diff_name = Path::new(&job.file_name)
                                .file_stem()
                                .map(|st| st.to_string_lossy().to_string())
                                .unwrap_or_else(|| format!("{}K", scanned.key_count));
                        }
                        local.push(ScannedLibraryMap::from(scanned));
                        found_count.fetch_add(1, Ordering::Relaxed);
                    }
                    let checked = files_checked.fetch_add(1, Ordering::Relaxed) + 1;
                    if let Ok(mut guard) = last_emit.try_lock() {
                        if guard.elapsed() >= PROGRESS_INTERVAL {
                            *guard = Instant::now();
                            let _ = on_progress.send(RawScanProgress {
                                folders_scanned: total_sets,
                                files_checked: checked,
                                mania_found: found_count.load(Ordering::Relaxed),
                            });
                        }
                    }
                }
                local
            }));
        }
        let mut merged = Vec::new();
        for h in handles {
            if let Ok(part) = h.join() {
                merged.extend(part);
            }
        }
        merged
    });

    let _ = on_progress.send(RawScanProgress {
        folders_scanned: total_sets,
        files_checked: jobs.len(),
        mania_found: maps.len(),
    });

    eprintln!(
        "[hiro] osu!lazer fallback scan found {} mania charts across {} sets in {} ms (skipped {} stable hard links)",
        maps.len(),
        total_sets,
        started.elapsed().as_millis(),
        skipped_hardlinks.load(Ordering::Relaxed),
    );

    Ok(maps)
}

fn read_osu_media_tags(osu_path: &Path) -> (Option<String>, Option<String>, Option<String>, i64) {
    let Ok(file) = File::open(osu_path) else {
        return (None, None, None, -1);
    };
    let mut reader = BufReader::with_capacity(4096, file);
    let mut buf = Vec::with_capacity(256);
    let mut section = "";
    let mut audio_file: Option<String> = None;
    let mut bg_file: Option<String> = None;
    let mut video_file: Option<String> = None;
    let mut preview_time_ms: i64 = -1;

    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).unwrap_or(0) == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buf);
        let line = raw.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = match line {
                "[General]" => "General",
                "[Events]" => "Events",
                "[TimingPoints]" | "[HitObjects]" => break,
                _ => "",
            };
            continue;
        }
        if section == "General" {
            if let Some((k, v)) = line.split_once(':') {
                let val = v.trim();
                match k.trim() {
                    "AudioFilename" if !val.is_empty() => audio_file = Some(val.to_string()),
                    "PreviewTime" => {
                        if let Ok(p) = val.parse::<f64>() {
                            if p.is_finite() {
                                preview_time_ms = p.round() as i64;
                            }
                        }
                    }
                    _ => {}
                }
            }
        } else if section == "Events" {
            let mut parts = line.splitn(4, ',');
            let p0 = parts.next().map(str::trim);
            let p1 = parts.next().map(str::trim);
            let p2 = parts.next().map(str::trim);
            if bg_file.is_none() && matches!(p0, Some("0") | Some("Background")) && p1 == Some("0") {
                if let Some(raw_bg) = p2 {
                    let cleaned = raw_bg.trim_matches('"').trim();
                    if !cleaned.is_empty() {
                        bg_file = Some(cleaned.to_string());
                    }
                }
            } else if video_file.is_none() && matches!(p0, Some("1") | Some("Video")) {
                if let Some(raw_vid) = p2 {
                    let cleaned = raw_vid.trim_matches('"').trim();
                    if !cleaned.is_empty() {
                        video_file = Some(cleaned.to_string());
                    }
                }
            }
        }
    }

    (audio_file, bg_file, video_file, preview_time_ms)
}

pub fn resolve_lazer_background(map_path: &Path) -> Option<String> {
    let (lazer_root, hash) = lazer_root_and_hash_from_map_path(map_path)?;
    let index = get_lazer_index(&lazer_root).ok()?;
    let &set_idx = index.osu_hash_to_set.get(&hash)?;
    let set = index.sets.get(set_idx)?;
    if let Some(bg_name) = index.bg_by_osu_hash.get(&hash) {
        if let Some(bg_path) = resolve_file_in_set(&index.lazer_root, set, bg_name) {
            return Some(bg_path.to_string_lossy().to_string());
        }
    }
    let (_, bg_name, _, _) = read_osu_media_tags(map_path);
    let bg_path = resolve_file_in_set(&index.lazer_root, set, &bg_name?)?;
    Some(bg_path.to_string_lossy().to_string())
}

pub fn resolve_lazer_audio_preview(map_path: &Path) -> Option<AudioPreviewInfo> {
    let (lazer_root, hash) = lazer_root_and_hash_from_map_path(map_path)?;
    let index = get_lazer_index(&lazer_root).ok()?;
    let &set_idx = index.osu_hash_to_set.get(&hash)?;
    let set = index.sets.get(set_idx)?;
    let (audio_name, _, _, preview_time_ms) = read_osu_media_tags(map_path);
    let audio_path = resolve_file_in_set(&index.lazer_root, set, &audio_name?)?;
    Some(AudioPreviewInfo {
        audio_path: audio_path.to_string_lossy().to_string(),
        preview_time_ms,
    })
}

// ---------------------------------------------------------------------------
// Tauri commands: media resolution & safe BeatmapSet cloning to Workspace
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LazerSiblingOsu {
    pub map_path: String,
    pub file_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LazerMapMedia {
    pub audio_path: Option<String>,
    pub background_path: Option<String>,
    pub video_path: Option<String>,
    pub file_map: HashMap<String, String>,
    pub sibling_osu_files: Vec<LazerSiblingOsu>,
}

fn do_resolve_lazer_map_media(map_path: &Path) -> Result<LazerMapMedia, String> {
    let (lazer_root, hash) = lazer_root_and_hash_from_map_path(map_path)
        .ok_or_else(|| "Path is not an osu!lazer beatmap file.".to_string())?;
    let index = get_lazer_index(&lazer_root)?;
    let &set_idx = index
        .osu_hash_to_set
        .get(&hash)
        .ok_or_else(|| "Beatmapset was not found in client.realm.".to_string())?;
    let set = &index.sets[set_idx];
    let (audio_name, bg_name, video_name, _) = read_osu_media_tags(map_path);
    let audio_path = audio_name
        .as_deref()
        .and_then(|n| resolve_file_in_set(&index.lazer_root, set, n))
        .map(|p| p.to_string_lossy().to_string());
    let background_path = bg_name
        .as_deref()
        .and_then(|n| resolve_file_in_set(&index.lazer_root, set, n))
        .map(|p| p.to_string_lossy().to_string());

    let mut file_map = HashMap::with_capacity(set.files.len());
    let mut sibling_osu_files = Vec::new();
    let video_path = video_name
        .as_deref()
        .and_then(|n| resolve_file_in_set(&index.lazer_root, set, n))
        .map(|p| p.to_string_lossy().to_string());
    for (fname, fhash) in &set.files {
        let disk_path = lazer_hash_path(&index.lazer_root, fhash);
        if !disk_path.is_file() {
            continue;
        }
        let disk_str = disk_path.to_string_lossy().to_string();
        file_map.insert(normalize_rel_key(fname), disk_str.clone());
        if fname.to_ascii_lowercase().ends_with(".osu") {
            sibling_osu_files.push(LazerSiblingOsu {
                map_path: disk_str,
                file_name: fname.clone(),
            });
        }
    }

    Ok(LazerMapMedia {
        audio_path,
        background_path,
        file_map,
        sibling_osu_files,
        video_path,
    })
}

#[tauri::command]
pub async fn resolve_lazer_map_media(map_path: String) -> Result<LazerMapMedia, String> {
    tauri::async_runtime::spawn_blocking(move || do_resolve_lazer_map_media(Path::new(&map_path)))
        .await
        .map_err(|e| format!("Resolve osu!lazer media task failed: {e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClonedLazerBeatmapSet {
    pub folder_name: String,
    pub folder_path: String,
    pub opened_map_path: String,
    pub osu_paths: Vec<String>,
}

fn sanitize_folder_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "Imported Map".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn sanitize_rel_segments(raw: &str) -> Option<Vec<String>> {
    if raw.contains('\0') {
        return None;
    }
    let norm = raw.replace('\\', "/");
    if norm.starts_with('/') {
        return None;
    }
    let mut out = Vec::new();
    for seg in norm.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return None;
        }
        out.push(seg.to_string());
    }
    Some(out)
}

fn unique_dest_folder(root: &Path, base_name: &str) -> Result<(String, PathBuf), String> {
    let mut candidate_name = base_name.to_string();
    let mut candidate_path = root.join(&candidate_name);
    let mut suffix = 2u32;
    while candidate_path.exists() {
        candidate_name = format!("{base_name} ({suffix})");
        candidate_path = root.join(&candidate_name);
        suffix = suffix.saturating_add(1);
        if suffix > 10_000 {
            return Err("Could not allocate a unique destination folder.".to_string());
        }
    }
    Ok((candidate_name, candidate_path))
}

fn do_clone_lazer_beatmapset(
    lazer_map_path: &Path,
    target_library_root: &Path,
) -> Result<ClonedLazerBeatmapSet, String> {
    let (lazer_root, target_hash) = lazer_root_and_hash_from_map_path(lazer_map_path)
        .ok_or_else(|| "Selected map is not inside an osu!lazer library.".to_string())?;
    let index = get_lazer_index(&lazer_root)?;
    let &set_idx = index
        .osu_hash_to_set
        .get(&target_hash)
        .ok_or_else(|| "Beatmapset was not found in client.realm.".to_string())?;
    let set = &index.sets[set_idx];

    let header = parse_osu_header(lazer_map_path, &set.set_key);
    let raw_folder = match header {
        Some(h) if !h.artist.is_empty() && !h.title.is_empty() => {
            format!("{} - {}", h.artist, h.title)
        }
        Some(h) if !h.title.is_empty() => h.title,
        _ => set.set_key.clone(),
    };
    let base_folder = sanitize_folder_name(&raw_folder);

    fs::create_dir_all(target_library_root)
        .map_err(|e| format!("Could not prepare target library folder: {e}"))?;
    let (folder_name, dest_dir) = unique_dest_folder(target_library_root, &base_folder)?;
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Could not create beatmapset folder: {e}"))?;

    let copy_res = (|| -> Result<ClonedLazerBeatmapSet, String> {
        let mut osu_paths = Vec::new();
        let mut opened_map_path: Option<String> = None;

        for (rel_name, fhash) in &set.files {
            let Some(segments) = sanitize_rel_segments(rel_name) else {
                continue;
            };
            if segments.is_empty() {
                continue;
            }
            let src = lazer_hash_path(&index.lazer_root, fhash);
            if !src.is_file() {
                continue;
            }
            let mut dst = dest_dir.clone();
            for seg in &segments {
                dst.push(seg);
            }
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create subfolder: {e}"))?;
            }
            fs::copy(&src, &dst)
                .map_err(|e| format!("Could not copy {rel_name}: {e}"))?;

            if rel_name.to_ascii_lowercase().ends_with(".osu") {
                let dst_str = dst.to_string_lossy().to_string();
                if fhash == &target_hash && opened_map_path.is_none() {
                    opened_map_path = Some(dst_str.clone());
                }
                osu_paths.push(dst_str);
            }
        }

        let opened = opened_map_path
            .or_else(|| osu_paths.first().cloned())
            .ok_or_else(|| "No .osu files were found in this osu!lazer beatmapset.".to_string())?;

        Ok(ClonedLazerBeatmapSet {
            folder_name: folder_name.clone(),
            folder_path: dest_dir.to_string_lossy().to_string(),
            opened_map_path: opened,
            osu_paths,
        })
    })();

    if let Err(err) = copy_res {
        let _ = fs::remove_dir_all(&dest_dir);
        return Err(err);
    }

    copy_res
}

#[tauri::command]
pub async fn clone_lazer_beatmapset(
    app: tauri::AppHandle,
    lazer_map_path: String,
    target_library_root: String,
) -> Result<ClonedLazerBeatmapSet, String> {
    let gate = crate::path_guard::PathGate::from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        gate.check(Path::new(&lazer_map_path))?;
        gate.check(Path::new(&target_library_root))?;
        do_clone_lazer_beatmapset(Path::new(&lazer_map_path), Path::new(&target_library_root))
    })
    .await
    .map_err(|e| format!("Clone osu!lazer beatmapset task failed: {e}"))?
}

// ---------------------------------------------------------------------------
// Unit tests (synthetic Realm binary + full scan/media/clone verification)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_path_tolerates_non_ascii_hashes() {
        let root = Path::new("lazer");
        assert_eq!(
            lazer_hash_path(root, "ABcd"),
            root.join("files").join("a").join("ab").join("abcd")
        );
        // A first char that is multi-byte must not panic
        let _ = lazer_hash_path(root, "éabc");
        let _ = lazer_hash_path(root, "é");
    }

    struct RealmBuilder {
        buf: Vec<u8>,
    }

    impl RealmBuilder {
        fn new() -> Self {
            Self { buf: vec![0u8; 24] }
        }

        fn align8(&mut self) {
            while self.buf.len() % 8 != 0 {
                self.buf.push(0);
            }
        }

        fn write_node(
            &mut self,
            has_refs: bool,
            wscheme: u8,
            w_code: u8,
            size: usize,
            payload: &[u8],
        ) -> usize {
            self.align8();
            let pos = self.buf.len();
            self.buf.extend_from_slice(b"AAAA");
            let flags = (if has_refs { 0x40 } else { 0 }) | ((wscheme & 3) << 3) | (w_code & 7);
            self.buf.push(flags);
            self.buf.push(((size >> 16) & 0xFF) as u8);
            self.buf.push(((size >> 8) & 0xFF) as u8);
            self.buf.push((size & 0xFF) as u8);
            self.buf.extend_from_slice(payload);
            self.align8();
            pos
        }

        fn write_i64_array(&mut self, vals: &[i64], has_refs: bool) -> usize {
            let mut payload = Vec::with_capacity(vals.len() * 8);
            for &v in vals {
                payload.extend_from_slice(&v.to_le_bytes());
            }
            // w_code 7 -> width = 64 bits
            self.write_node(has_refs, 0, 7, vals.len(), &payload)
        }

        fn write_f32_array(&mut self, vals: &[f32]) -> usize {
            let mut payload = Vec::with_capacity(vals.len() * 4);
            for &v in vals {
                payload.extend_from_slice(&v.to_le_bytes());
            }
            // wscheme 1 (multiply), w_code 3 -> width = 4 bytes
            self.write_node(false, 1, 3, vals.len(), &payload)
        }

        fn write_f64_array(&mut self, vals: &[f64]) -> usize {
            let mut payload = Vec::with_capacity(vals.len() * 8);
            for &v in vals {
                payload.extend_from_slice(&v.to_le_bytes());
            }
            // wscheme 1 (multiply), w_code 4 -> width = 8 bytes
            self.write_node(false, 1, 4, vals.len(), &payload)
        }

        fn write_timestamp_array(&mut self, secs: &[i64], nanos: &[i64]) -> usize {
            let secs_ref = self.write_i64_array(secs, false);
            let nanos_ref = self.write_i64_array(nanos, false);
            self.write_i64_array(&[secs_ref as i64, nanos_ref as i64], true)
        }

        fn write_string_long(&mut self, strings: &[&str]) -> usize {
            let mut blob = Vec::new();
            let mut offsets = Vec::with_capacity(strings.len());
            for s in strings {
                blob.extend_from_slice(s.as_bytes());
                blob.push(0);
                offsets.push(blob.len() as i64);
            }
            let off_ref = self.write_i64_array(&offsets, false);
            let blob_ref = self.write_node(false, 2, 0, blob.len(), &blob);
            self.write_i64_array(&[off_ref as i64, blob_ref as i64], true)
        }

        fn write_table(
            &mut self,
            col_names: &[&str],
            col_types: &[i64],
            col_attrs: &[i64],
            row_count: usize,
            col_refs: &[usize],
        ) -> usize {
            let types_ref = self.write_i64_array(col_types, false);
            let names_ref = self.write_string_long(col_names);
            let attrs_ref = self.write_i64_array(col_attrs, false);
            let col_keys: Vec<i64> = (0..col_names.len())
                .map(|i| {
                    ((col_attrs[i] & 0xFF) << 22)
                        | ((col_types[i] & 0x3F) << 16)
                        | (i as i64 & 0xFFFF)
                })
                .collect();
            let keys_ref = self.write_i64_array(&col_keys, false);
            let spec_ref = self.write_i64_array(
                &[
                    types_ref as i64,
                    names_ref as i64,
                    attrs_ref as i64,
                    0,
                    0,
                    keys_ref as i64,
                ],
                true,
            );

            let mut cluster_slots = Vec::with_capacity(1 + col_refs.len());
            cluster_slots.push(((row_count as i64) << 1) | 1);
            for &r in col_refs {
                cluster_slots.push(r as i64);
            }
            let cluster_ref = self.write_i64_array(&cluster_slots, true);
            self.write_i64_array(&[spec_ref as i64, 0, cluster_ref as i64], true)
        }

        fn finish(mut self, top_ref: usize) -> Vec<u8> {
            self.buf[0..8].copy_from_slice(&(top_ref as u64).to_le_bytes());
            self.buf[16..20].copy_from_slice(b"T-DB");
            self.buf[20] = 24;
            self.buf[21] = 24;
            self.buf[23] = 0;
            self.buf
        }
    }

    #[test]
    fn scans_resolves_and_clones_synthetic_lazer_library() {
        let tmp = std::env::temp_dir().join("hiro_lazer_realm_test");
        let _ = fs::remove_dir_all(&tmp);
        let lazer_root = tmp.join("osu");
        let workspace_root = tmp.join("workspace");

        let osu_hash = "a".repeat(64);
        let audio_hash = "b".repeat(64);
        let bg_hash = "c".repeat(64);

        let osu_disk = lazer_hash_path(&lazer_root, &osu_hash);
        let audio_disk = lazer_hash_path(&lazer_root, &audio_hash);
        let bg_disk = lazer_hash_path(&lazer_root, &bg_hash);
        fs::create_dir_all(osu_disk.parent().unwrap()).unwrap();
        fs::create_dir_all(audio_disk.parent().unwrap()).unwrap();
        fs::create_dir_all(bg_disk.parent().unwrap()).unwrap();

        fs::write(
            &osu_disk,
            "osu file format v14\n[General]\nAudioFilename: song.mp3\nPreviewTime: 12345\nMode: 3\n[Metadata]\nTitle: Lazer Track\nArtist: Synth\nCreator: Mapper\nVersion: 4K MX\n[Difficulty]\nCircleSize:4\n[Events]\n0,0,\"bg.jpg\",0,0\n[TimingPoints]\n0,300,4,1,0,100,1,0\n[HitObjects]\n64,192,1000,1,0,0:0:0:0:\n",
        )
        .unwrap();
        fs::write(&audio_disk, b"fake-mp3").unwrap();
        fs::write(&bg_disk, b"fake-jpg").unwrap();

        let mut rb = RealmBuilder::new();
        let file_hashes_ref = rb.write_string_long(&[&osu_hash, &audio_hash, &bg_hash]);
        let t_file = rb.write_table(&["Hash"], &[2], &[0], 3, &[file_hashes_ref]);

        let usage_names_ref = rb.write_string_long(&["chart.osu", "song.mp3", "bg.jpg"]);
        let usage_links_ref = rb.write_i64_array(&[1, 2, 3], false);
        let t_usage = rb.write_table(
            &["Filename", "File"],
            &[2, 12],
            &[0, COL_ATTR_NULLABLE],
            3,
            &[usage_names_ref, usage_links_ref],
        );

        let set0_list = rb.write_i64_array(&[0, 1, 2], false);
        let set_files_col = rb.write_i64_array(&[set0_list as i64], true);
        let set_del_col = rb.write_i64_array(&[0], false);
        let set_online_col = rb.write_i64_array(&[4242], false);
        let set_hash_col = rb.write_string_long(&["setdeadbeef"]);
        let t_set = rb.write_table(
            &["Files", "DeletePending", "OnlineID", "Hash"],
            &[12, 1, 0, 2],
            &[COL_ATTR_LIST, 0, 0, 0],
            1,
            &[set_files_col, set_del_col, set_online_col, set_hash_col],
        );

        let table_names = rb.write_string_long(&[
            "class_File",
            "class_RealmNamedFileUsage",
            "class_BeatmapSet",
        ]);
        let table_refs = rb.write_i64_array(&[t_file as i64, t_usage as i64, t_set as i64], true);
        let top_ref = rb.write_i64_array(&[table_names as i64, table_refs as i64], true);
        let realm_bytes = rb.finish(top_ref);
        fs::write(lazer_root.join("client.realm"), realm_bytes).unwrap();

        let ch = Channel::new(|_| Ok(()));
        let scanned = scan_from_lazer_realm(&lazer_root, true, &ch).unwrap();
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0].title, "Lazer Track");
        assert_eq!(scanned[0].key_count, 4);
        assert_eq!(scanned[0].min_bpm, 200.0);
        assert_eq!(scanned[0].beatmapset_id, Some(4242));

        let bg = resolve_lazer_background(&osu_disk).unwrap();
        assert_eq!(PathBuf::from(bg), bg_disk);

        let prev = resolve_lazer_audio_preview(&osu_disk).unwrap();
        assert_eq!(PathBuf::from(prev.audio_path), audio_disk);
        assert_eq!(prev.preview_time_ms, 12345);

        let cloned = do_clone_lazer_beatmapset(&osu_disk, &workspace_root).unwrap();
        assert_eq!(cloned.osu_paths.len(), 1);
        assert!(Path::new(&cloned.opened_map_path).is_file());
        assert!(Path::new(&cloned.folder_path).join("song.mp3").is_file());
        assert!(Path::new(&cloned.folder_path).join("bg.jpg").is_file());

        // Hard-linking the .osu file simulates an osu!stable import -> skipped when enabled
        let stable_link = tmp.join("stable_link.osu");
        fs::hard_link(&osu_disk, &stable_link).unwrap();
        assert!(scan_from_lazer_realm(&lazer_root, true, &ch).unwrap().is_empty());
        assert_eq!(scan_from_lazer_realm(&lazer_root, false, &ch).unwrap().len(), 1);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn fast_scans_mania_maps_directly_from_realm_without_reading_osu_files() {
        let tmp = std::env::temp_dir().join("hiro_lazer_realm_fast_test");
        let _ = fs::remove_dir_all(&tmp);
        let lazer_root = tmp.join("osu");

        let mania_hash = "1".repeat(64);
        let std_hash = "2".repeat(64);
        let deleted_hash = "3".repeat(64);
        let bg_hash = "4".repeat(64);

        // Write non-.osu dummy bytes to prove the fast scanner never parses .osu files
        for h in [&mania_hash, &std_hash, &deleted_hash, &bg_hash] {
            let p = lazer_hash_path(&lazer_root, h);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, b"unparsed-dummy").unwrap();
        }

        let mut rb = RealmBuilder::new();

        // class_File: 0=mania, 1=std, 2=deleted, 3=bg
        let fh_ref = rb.write_string_long(&[&mania_hash, &std_hash, &deleted_hash, &bg_hash]);
        let t_file = rb.write_table(&["Hash"], &[2], &[0], 4, &[fh_ref]);

        // class_RealmNamedFileUsage: 0..3
        let u_names = rb.write_string_long(&["m.osu", "s.osu", "d.osu", "cover.png"]);
        let u_links = rb.write_i64_array(&[1, 2, 3, 4], false);
        let t_usage = rb.write_table(
            &["Filename", "File"],
            &[2, 12],
            &[0, COL_ATTR_NULLABLE],
            4,
            &[u_names, u_links],
        );

        // class_Ruleset: 0=osu (OnlineID 0), 1=mania (OnlineID 3)
        let rs_short = rb.write_string_long(&["osu", "mania"]);
        let rs_oid = rb.write_i64_array(&[0, 3], false);
        let t_ruleset = rb.write_table(&["ShortName", "OnlineID"], &[2, 0], &[0, 0], 2, &[rs_short, rs_oid]);

        // class_RealmUser: 0=Rhyzt
        let u_user = rb.write_string_long(&["Rhyzt"]);
        let t_user = rb.write_table(&["Username"], &[2], &[0], 1, &[u_user]);

        // class_BeatmapDifficulty: 0=7K, 1=4K (std), 2=4K (deleted)
        let d_cs = rb.write_f32_array(&[7.0, 4.0, 4.0]);
        let t_diff = rb.write_table(&["CircleSize"], &[9], &[0], 3, &[d_cs]);

        // class_BeatmapMetadata: 0=Fast Track
        let m_title = rb.write_string_long(&["Fast Track"]);
        let m_title_u = rb.write_string_long(&["高速トラック"]);
        let m_artist = rb.write_string_long(&["Synth"]);
        let m_artist_u = rb.write_string_long(&["シンセ"]);
        let m_author = rb.write_i64_array(&[1], false); // ObjKey 0 -> 1
        let m_bg = rb.write_string_long(&["cover.png"]);
        let t_meta = rb.write_table(
            &["Title", "TitleUnicode", "Artist", "ArtistUnicode", "Author", "BackgroundFile"],
            &[2, 2, 2, 2, 12, 2],
            &[0, 0, 0, 0, COL_ATTR_NULLABLE, COL_ATTR_NULLABLE],
            1,
            &[m_title, m_title_u, m_artist, m_artist_u, m_author, m_bg],
        );

        // class_Beatmap: 0=mania 7K, 1=std 4K, 2=mania deleted
        let bm_dname = rb.write_string_long(&["7K Overjoy", "Normal", "Deleted Diff"]);
        let bm_rs = rb.write_i64_array(&[2, 1, 2], false); // ObjKey 1 (mania) -> 2, ObjKey 0 (osu) -> 1
        let bm_diff = rb.write_i64_array(&[1, 2, 3], false);
        let bm_meta = rb.write_i64_array(&[1, 1, 1], false);
        let bm_hash = rb.write_string_long(&[&mania_hash, &std_hash, &deleted_hash]);
        let bm_bpm = rb.write_f64_array(&[192.46, 150.0, 180.0]);
        let t_bm = rb.write_table(
            &["DifficultyName", "Ruleset", "Difficulty", "Metadata", "Hash", "BPM"],
            &[2, 12, 12, 12, 2, 10],
            &[0, COL_ATTR_NULLABLE, COL_ATTR_NULLABLE, COL_ATTR_NULLABLE, 0, 0],
            3,
            &[bm_dname, bm_rs, bm_diff, bm_meta, bm_hash, bm_bpm],
        );

        // class_BeatmapSet: set 0 (active, has mania + std), set 1 (DeletePending = 1)
        let s0_files = rb.write_i64_array(&[0, 1, 3], false);
        let s1_files = rb.write_i64_array(&[2], false);
        let s_files = rb.write_i64_array(&[s0_files as i64, s1_files as i64], true);
        let s0_bms = rb.write_i64_array(&[0, 1], false);
        let s1_bms = rb.write_i64_array(&[2], false);
        let s_bms = rb.write_i64_array(&[s0_bms as i64, s1_bms as i64], true);
        let s_del = rb.write_i64_array(&[0, 1], false);
        let s_oid = rb.write_i64_array(&[9001, 9002], false);
        let s_hash = rb.write_string_long(&["setactive", "setdeleted"]);
        let s_date = rb.write_timestamp_array(&[1_700_000_000, 1_700_000_100], &[500_000_000, 0]);
        let t_set = rb.write_table(
            &["Files", "Beatmaps", "DeletePending", "OnlineID", "Hash", "DateAdded"],
            &[12, 12, 1, 0, 2, 8],
            &[COL_ATTR_LIST, COL_ATTR_LIST, 0, 0, 0, 0],
            2,
            &[s_files, s_bms, s_del, s_oid, s_hash, s_date],
        );

        let table_names = rb.write_string_long(&[
            "class_File",
            "class_RealmNamedFileUsage",
            "class_BeatmapSet",
            "class_Ruleset",
            "class_RealmUser",
            "class_BeatmapDifficulty",
            "class_BeatmapMetadata",
            "class_Beatmap",
        ]);
        let table_refs = rb.write_i64_array(
            &[
                t_file as i64,
                t_usage as i64,
                t_set as i64,
                t_ruleset as i64,
                t_user as i64,
                t_diff as i64,
                t_meta as i64,
                t_bm as i64,
            ],
            true,
        );
        let top_ref = rb.write_i64_array(&[table_names as i64, table_refs as i64], true);
        fs::write(lazer_root.join("client.realm"), rb.finish(top_ref)).unwrap();

        let ch = Channel::new(|_| Ok(()));
        let scanned = scan_from_lazer_realm(&lazer_root, true, &ch).unwrap();
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0].title, "Fast Track");
        assert_eq!(scanned[0].title_unicode, "高速トラック");
        assert_eq!(scanned[0].artist, "Synth");
        assert_eq!(scanned[0].mapper, "Rhyzt");
        assert_eq!(scanned[0].diff_name, "7K Overjoy");
        assert_eq!(scanned[0].key_count, 7);
        assert_eq!(scanned[0].min_bpm, 192.5);
        assert_eq!(scanned[0].max_bpm, 192.5);
        assert_eq!(scanned[0].beatmapset_id, Some(9001));
        assert_eq!(scanned[0].background_file.as_deref(), Some("cover.png"));
        assert_eq!(scanned[0].modified_ms, 1_700_000_000_500);

        // Background resolves straight from in-memory Realm metadata
        let mania_disk = lazer_hash_path(&lazer_root, &mania_hash);
        let bg_disk = lazer_hash_path(&lazer_root, &bg_hash);
        assert_eq!(PathBuf::from(resolve_lazer_background(&mania_disk).unwrap()), bg_disk);

        // Hard-link filter works in fast path too
        let stable_link = tmp.join("stable_fast.osu");
        fs::hard_link(&mania_disk, &stable_link).unwrap();
        assert!(scan_from_lazer_realm(&lazer_root, true, &ch).unwrap().is_empty());
        assert_eq!(scan_from_lazer_realm(&lazer_root, false, &ch).unwrap().len(), 1);

        let _ = fs::remove_dir_all(&tmp);
    }
}