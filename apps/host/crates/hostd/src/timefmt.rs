//! RFC 3339 timestamps in the exact shape the protocol uses
//! (`2026-10-13T09:30:00.000Z`), without pulling in a date crate. Parsing
//! accepts offsets and any fractional digits, because `expiresAt` comes from
//! the control plane's clock formatting, not ours.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub fn now_rfc3339() -> String {
    format_rfc3339(SystemTime::now())
}

pub fn format_rfc3339(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = since.as_secs() as i64;
    let millis = since.subsec_millis();
    let days = secs.div_euclid(86_400);
    let day_secs = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        day_secs / 3600,
        (day_secs % 3600) / 60,
        day_secs % 60
    )
}

/// Days since 1970-01-01 to a (year, month, day) civil date.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { y + 1 } else { y }, month, day)
}

/// (year, month, day) to days since 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400) as u64;
    let mp = if month > 2 { month - 3 } else { month + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + day as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

pub fn parse_rfc3339(text: &str) -> Option<SystemTime> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    let num = |from: usize, len: usize| -> Option<i64> { text.get(from..from + len)?.parse().ok() };
    let year = num(0, 4)?;
    let month = num(5, 2)? as u32;
    let day = num(8, 2)? as u32;
    if bytes.get(10) != Some(&b'T') && bytes.get(10) != Some(&b't') && bytes.get(10) != Some(&b' ')
    {
        return None;
    }
    let hour = num(11, 2)?;
    let minute = num(14, 2)?;
    let second = num(17, 2)?;
    let mut rest = &text[19.min(text.len())..];
    let mut nanos: u32 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits: String = after_dot
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if digits.is_empty() {
            return None;
        }
        let mut value: u64 = digits.parse().ok()?;
        for _ in digits.len()..9 {
            value *= 10;
        }
        nanos = value.min(999_999_999) as u32;
        rest = &after_dot[digits.len()..];
    }
    let offset_secs: i64 = match rest {
        "Z" | "z" | "" => 0,
        other => {
            let sign: i64 = match other.as_bytes().first() {
                Some(b'+') => 1,
                Some(b'-') => -1,
                _ => return None,
            };
            let cleaned: String = other[1..].chars().filter(|c| *c != ':').collect();
            if cleaned.len() < 4 {
                return None;
            }
            let oh: i64 = cleaned.get(0..2)?.parse().ok()?;
            let om: i64 = cleaned.get(2..4)?.parse().ok()?;
            sign * (oh * 3600 + om * 60)
        }
    };
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let utc_secs = days * 86_400 + hour * 3600 + minute * 60 + second - offset_secs;
    if utc_secs < 0 {
        return None;
    }
    Some(UNIX_EPOCH + Duration::new(utc_secs as u64, nanos))
}

/// True when `expires_at` is a parseable time that has already passed. An
/// unparseable expiry is not treated as expired: the control plane owns the
/// clock, and refusing work over a format quirk would be worse.
/// How far the control plane's clock is ahead of this device's, in
/// milliseconds, from the last `welcome`. Request expiry is judged on the
/// server's clock, so a laptop whose clock drifted still takes fresh work.
static SERVER_SKEW_MS: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

pub fn set_server_time(server_time: &str) {
    if let Some(server) = parse_rfc3339(server_time) {
        let skew = match server.duration_since(SystemTime::now()) {
            Ok(ahead) => ahead.as_millis() as i64,
            Err(behind) => -(behind.duration().as_millis() as i64),
        };
        SERVER_SKEW_MS.store(skew, std::sync::atomic::Ordering::Relaxed);
    }
}

fn server_now() -> SystemTime {
    let skew = SERVER_SKEW_MS.load(std::sync::atomic::Ordering::Relaxed);
    let now = SystemTime::now();
    if skew >= 0 {
        now + Duration::from_millis(skew as u64)
    } else {
        now - Duration::from_millis(skew.unsigned_abs())
    }
}

pub fn is_expired(expires_at: &str) -> bool {
    match parse_rfc3339(expires_at) {
        Some(at) => server_now() > at,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_like_the_fixtures() {
        let at = UNIX_EPOCH + Duration::new(1_760_347_800, 0);
        assert_eq!(format_rfc3339(at), "2025-10-13T09:30:00.000Z");
    }

    #[test]
    fn parses_fixture_and_offset_forms() {
        let zulu = parse_rfc3339("2026-10-13T09:30:00.000Z").expect("zulu");
        let offset = parse_rfc3339("2026-10-13T11:30:00+02:00").expect("offset");
        assert_eq!(zulu, offset);
        assert_eq!(format_rfc3339(zulu), "2026-10-13T09:30:00.000Z");
        assert!(parse_rfc3339("2026-10-13T09:30:00.5Z").is_some());
        assert!(parse_rfc3339("not a time").is_none());
        assert!(parse_rfc3339("2026-13-13T09:30:00Z").is_none());
    }

    #[test]
    fn expiry_compares_against_the_server_clock() {
        assert!(is_expired("2000-01-01T00:00:00.000Z"));
        assert!(!is_expired("2999-01-01T00:00:00.000Z"));
        assert!(!is_expired("garbage"));
        // The server is five minutes ahead: a request it gave a minute is already late here.
        let in_a_minute = format_rfc3339(SystemTime::now() + Duration::from_secs(60));
        assert!(!is_expired(&in_a_minute));
        set_server_time(&format_rfc3339(
            SystemTime::now() + Duration::from_secs(300),
        ));
        assert!(is_expired(&in_a_minute));
        set_server_time(&now_rfc3339());
        assert!(!is_expired(&in_a_minute));
    }
}
