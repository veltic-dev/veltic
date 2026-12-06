/* Every fixture in packages/shared/fixtures/host-protocol must deserialize
into the mirrored Rust types and re-serialize to equivalent JSON. The same
files are the control plane's test data, so a failure here is a protocol
disagreement, not a formatting nit. */

use std::path::PathBuf;
use veltic_host_protocol::{EnrollInput, EnrollResult, HostMessage, ServerMessage};

fn fixture(name: &str) -> serde_json::Value {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/shared/fixtures/host-protocol");
    let text = std::fs::read_to_string(dir.join(name))
        .unwrap_or_else(|e| panic!("reading fixture {name}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parsing fixture {name}: {e}"))
}

/* JSON has one number type, so 82 and 82.0 are equivalent even though
serde_json keeps them apart. Compare numbers by value. */
fn normalized(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Number(number) => serde_json::json!(number.as_f64()),
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(normalized).collect())
        }
        serde_json::Value::Object(map) => serde_json::Value::Object(
            map.iter()
                .map(|(key, value)| (key.clone(), normalized(value)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn round_trips<T>(name: &str)
where
    T: serde::Serialize + serde::de::DeserializeOwned,
{
    let original = fixture(name);
    let parsed: T = serde_json::from_value(original.clone())
        .unwrap_or_else(|e| panic!("fixture {name} does not fit the Rust types: {e}"));
    let again = serde_json::to_value(&parsed).expect("re-serializing");
    assert_eq!(
        normalized(&again),
        normalized(&original),
        "fixture {name} changed on round trip"
    );
}

#[test]
fn enroll_fixtures_round_trip() {
    round_trips::<EnrollInput>("enroll-input.json");
    round_trips::<EnrollResult>("enroll-result.json");
}

#[test]
fn host_message_fixtures_round_trip() {
    for name in [
        "host-capabilities.json",
        "host-close.json",
        "host-credit.json",
        "host-hello.json",
        "host-opened.json",
        "host-readings.json",
        "host-refused.json",
        "host-response-error.json",
        "host-response-ok.json",
        "host-state.json",
        "host-workspace.json",
    ] {
        round_trips::<HostMessage>(name);
    }
}

#[test]
fn server_message_fixtures_round_trip() {
    for name in [
        "server-close.json",
        "server-credit.json",
        "server-open.json",
        "server-request-pause.json",
        "server-request-start.json",
        "server-request-stop.json",
        "server-welcome.json",
    ] {
        round_trips::<ServerMessage>(name);
    }
}

#[test]
fn every_fixture_file_is_covered() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../packages/shared/fixtures/host-protocol");
    let covered = [
        "enroll-input.json",
        "enroll-result.json",
        "host-capabilities.json",
        "host-close.json",
        "host-credit.json",
        "host-hello.json",
        "host-opened.json",
        "host-readings.json",
        "host-refused.json",
        "host-response-error.json",
        "host-response-ok.json",
        "host-state.json",
        "host-workspace.json",
        "server-close.json",
        "server-credit.json",
        "server-open.json",
        "server-request-pause.json",
        "server-request-start.json",
        "server-request-stop.json",
        "server-welcome.json",
    ];
    let mut found: Vec<String> = std::fs::read_dir(&dir)
        .expect("fixture dir")
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".json"))
        .collect();
    found.sort();
    let mut expected: Vec<String> = covered.iter().map(|s| s.to_string()).collect();
    expected.sort();
    assert_eq!(
        found, expected,
        "a new fixture needs a round-trip case above"
    );
}
