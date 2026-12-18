//! ORT/Chrome trace import. Only complete, timed events are sent to the renderer.

use std::{fmt, fs, path::Path};

use serde::de::{IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use serde_json::{Number, Value};

#[derive(Debug, Serialize)]
pub struct ProfileTrace {
    pub events: Vec<TraceEvent>,
    pub ignored: usize,
}

#[derive(Debug, Serialize)]
pub struct TraceEvent {
    /// Index in the source event array, including ignored entries.
    pub id: usize,
    pub name: String,
    pub cat: String,
    pub pid: Option<TraceId>,
    pub tid: Option<TraceId>,
    /// Start and duration in microseconds.
    pub ts: Number,
    pub dur: Number,
    args: TraceArgs,
}

/// Keep validated JSON for args to avoid building a nested value tree. RawValue is emitted as an
/// object in the IPC payload; the renderer still receives structured fields.
#[derive(Debug, Serialize)]
#[serde(untagged)]
enum TraceArgs {
    Object(Box<RawValue>),
    Empty {},
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum TraceId {
    Numeric(Number),
    Text(String),
}

impl TraceId {
    fn from_value(value: Value) -> Option<Self> {
        match value {
            Value::Number(number) => Some(Self::Numeric(number)),
            Value::String(text) => Some(Self::Text(text)),
            _ => None,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ProfileError {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Utf8(#[from] std::str::Utf8Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("expected an array of trace events or an object with a traceEvents array")]
    InvalidTrace,
    #[error("the trace has no complete timed events")]
    NoTimedEvents,
}

impl ProfileTrace {
    pub fn from_path(path: impl AsRef<Path>) -> Result<Self, ProfileError> {
        // Slice parsing avoids the per-byte reader overhead for local files.
        Self::parse(&fs::read(path)?)
    }

    fn parse(bytes: &[u8]) -> Result<Self, ProfileError> {
        let json = std::str::from_utf8(bytes)?;
        let json = json.strip_prefix('\u{feff}').unwrap_or(json);
        #[derive(Deserialize)]
        struct ChromeTrace {
            #[serde(rename = "traceEvents")]
            events: ProfileTrace,
        }
        let parsed = match json
            .trim_start_matches([' ', '\t', '\r', '\n'])
            .as_bytes()
            .first()
        {
            Some(b'[') => serde_json::from_str(json),
            Some(b'{') => serde_json::from_str::<ChromeTrace>(json).map(|trace| trace.events),
            _ => {
                serde_json::from_str::<IgnoredAny>(json)?;
                return Err(ProfileError::InvalidTrace);
            }
        };
        let trace = match parsed {
            Ok(trace) => trace,
            Err(error) if error.is_data() => {
                // A shape mismatch can stop deserialization before a later syntax error.
                serde_json::from_str::<IgnoredAny>(json)?;
                return Err(ProfileError::InvalidTrace);
            }
            Err(error) => return Err(error.into()),
        };
        if trace.events.is_empty() {
            return Err(ProfileError::NoTimedEvents);
        }
        Ok(trace)
    }
}

impl<'de> Deserialize<'de> for ProfileTrace {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EventList;

        impl<'de> Visitor<'de> for EventList {
            type Value = ProfileTrace;
            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an array of trace events")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<ProfileTrace, A::Error> {
                let mut events = Vec::new();
                let mut ignored = 0;
                while let Some(ParsedEvent(item)) = seq.next_element()? {
                    if let Some(mut event) = item {
                        event.id = events.len() + ignored;
                        events.push(event);
                    } else {
                        ignored += 1;
                    }
                }
                Ok(ProfileTrace { events, ignored })
            }
        }
        deserializer.deserialize_seq(EventList)
    }
}

/// Parse the fields we need without allocating a generic JSON object for each event.
struct ParsedEvent(Option<TraceEvent>);

impl<'de> Deserialize<'de> for ParsedEvent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(field_identifier, rename_all = "lowercase")]
        enum Field {
            Ph,
            Name,
            Cat,
            Pid,
            Tid,
            Ts,
            Dur,
            Args,
            #[serde(other)]
            Other,
        }

        struct Event;
        impl<'de> Visitor<'de> for Event {
            type Value = ParsedEvent;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a trace event")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<ParsedEvent, A::Error> {
                let mut complete = false;
                let mut name = Value::Null;
                let mut cat = Value::Null;
                let mut pid = None;
                let mut tid = None;
                let mut ts = Value::Null;
                let mut dur = Value::Null;
                let mut args = TraceArgs::Empty {};
                while let Some(field) = map.next_key()? {
                    match field {
                        Field::Ph => complete = map.next_value::<Value>()? == "X",
                        Field::Name => name = map.next_value()?,
                        Field::Cat => cat = map.next_value()?,
                        Field::Pid => pid = TraceId::from_value(map.next_value()?),
                        Field::Tid => tid = TraceId::from_value(map.next_value()?),
                        Field::Ts => ts = map.next_value()?,
                        Field::Dur => dur = map.next_value()?,
                        Field::Args => {
                            let raw: Box<RawValue> = map.next_value()?;
                            args = if raw.get().starts_with('{') {
                                TraceArgs::Object(raw)
                            } else {
                                TraceArgs::Empty {}
                            };
                        }
                        Field::Other => map.next_value::<IgnoredAny>().map(|_| ())?,
                    }
                }
                if let (true, Value::String(name), Value::Number(ts), Value::Number(dur)) =
                    (complete, name, ts, dur)
                {
                    let start = ts.as_f64().unwrap_or(f64::NAN);
                    let duration = dur.as_f64().unwrap_or(f64::NAN);
                    if duration >= 0.0 && (start + duration).is_finite() {
                        return Ok(ParsedEvent(Some(TraceEvent {
                            id: 0, // Assigned by the event array visitor.
                            name,
                            cat: match cat {
                                Value::String(cat) => cat,
                                _ => String::new(),
                            },
                            pid,
                            tid,
                            ts,
                            dur,
                            args,
                        })));
                    }
                }
                Ok(ParsedEvent(None))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<ParsedEvent, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(ParsedEvent(None))
            }

            fn visit_unit<E>(self) -> Result<ParsedEvent, E> {
                Ok(ParsedEvent(None))
            }

            fn visit_bool<E>(self, _: bool) -> Result<ParsedEvent, E> {
                Ok(ParsedEvent(None))
            }

            fn visit_i64<E>(self, _: i64) -> Result<ParsedEvent, E> {
                Ok(ParsedEvent(None))
            }

            fn visit_u64<E>(self, _: u64) -> Result<ParsedEvent, E> {
                Ok(ParsedEvent(None))
            }

            fn visit_f64<E>(self, _: f64) -> Result<ParsedEvent, E> {
                Ok(ParsedEvent(None))
            }

            fn visit_str<E>(self, _: &str) -> Result<ParsedEvent, E> {
                Ok(ParsedEvent(None))
            }
        }
        deserializer.deserialize_any(Event)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parses_ort_and_bom_prefixed_chrome_traces() {
        let events = r#"[
            {"name":"thread_name","ph":"M","args":{"name":"Main"}},
            {"name":"model_run","ph":"X","cat":"Session","pid":7,"tid":"worker",
             "ts":10.25,"dur":5,"args":{"nested":[{"value":true}]},"tts":100},
            {"name":"negative","ph":"X","ts":3,"dur":-1},
            {"name":"untimed","ph":"X","ts":"3","dur":2},
            [1, null],
            {"name":"overflow","ph":"X","ts":1e308,"dur":1e308},
            {"name":"instant","ph":"X","cat":null,"pid":false,"ts":-5,"dur":0,"args":[1]}
        ]"#;
        let chrome =
            format!("\u{feff}\n{{\"metadata\":{{\"source\":\"test\"}},\"traceEvents\":{events}}}");
        let expected = json!({
            "events": [
                {"id": 1, "name": "model_run", "cat": "Session", "pid": 7, "tid": "worker",
                 "ts": 10.25, "dur": 5, "args": {"nested": [{"value": true}]}},
                {"id": 6, "name": "instant", "cat": "", "pid": null, "tid": null,
                 "ts": -5, "dur": 0, "args": {}}
            ],
            "ignored": 5
        });
        for input in [events, &chrome] {
            let trace = ProfileTrace::parse(input.as_bytes()).unwrap();
            let ipc = serde_json::to_string(&trace).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&ipc).unwrap(), expected);
        }
    }

    #[test]
    fn distinguishes_json_shape_and_timing_errors() {
        for input in ["", "[{}", "[] true", r#"{"traceEvents":false,"bad"}"#] {
            assert!(matches!(
                ProfileTrace::parse(input.as_bytes()),
                Err(ProfileError::Json(_))
            ));
        }
        for input in ["null", "{}", r#"{"traceEvents":{}}"#] {
            assert!(matches!(
                ProfileTrace::parse(input.as_bytes()),
                Err(ProfileError::InvalidTrace)
            ));
        }
        assert!(matches!(
            ProfileTrace::parse(br#"{"traceEvents":[{"ph":"M"}]}"#),
            Err(ProfileError::NoTimedEvents)
        ));
    }
}
