//! Per-Session roster metadata. It lives with the owning conversation, so deleting
//! the conversation deletes its roster too. It is not part of model preferences.
use crate::{Error, Result, db::WorkDb};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Roster {
    area: String,
    session: String,
    nodes: Vec<Value>,
}
const AREAS: [&str; 7] = [
    "manuscript",
    "outline",
    "entry",
    "material",
    "guide",
    "board",
    "preference",
];

pub fn manage(db: &WorkDb, input: Option<Roster>) -> Result<String> {
    db.with_conn(|conn| {
        if let Some(row) = input {
            let text = serde_json::to_string(&row.nodes)?;
            if !AREAS.contains(&row.area.as_str()) || row.session.len() > 128
                || row.nodes.len() > 64 || text.len() > 512 * 1024
                || row.nodes.iter().any(|n| !n.is_object()) {
                return Err(Error::InvalidPath("子 Agent 记录无效或过多。".into()));
            }
            let mode = if row.area == "manuscript" { "harness".to_owned() } else { format!("harness_{}",row.area) };
            if conn.execute("UPDATE conversations SET harness_settings=json_set(harness_settings,'$.papyrus',json(?3)) WHERE id=?1 AND (mode=?2 OR (?2='harness_entry' AND mode='harness_material')) AND harness_settings IS NOT NULL",
                params![row.session,mode,text])? != 1 {
                return Err(Error::InvalidPath("找不到所属会话。".into()));
            }
            return Ok("[]".into());
        }
        let mut q = conn.prepare("SELECT id,mode,json_extract(harness_settings,'$.papyrus') FROM conversations WHERE json_type(harness_settings,'$.papyrus')='array' ORDER BY updated_at DESC,id")?;
        let rows = q.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (session, mode, json) = row?;
            let area = if mode == "harness" { "manuscript" } else { mode.strip_prefix("harness_").unwrap_or("") };
            if AREAS.contains(&area) {
                out.push(Roster { session, area:area.into(), nodes:serde_json::from_str(&json)? });
            }
        }
        Ok(serde_json::to_string(&out)?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::conversations::{self, Area, Effort, Manage, Preferences, Update};
    use serde_json::json;

    fn settings() -> Preferences {
        Preferences {
            endpoint: "https://example.com".into(),
            provider_id: None,
            model: "one".into(),
            effort: Effort::Default,
            native_effort: true,
        }
    }
    fn row(id: &str, value: Value) -> Roster {
        Roster {
            area: "outline".into(),
            session: id.into(),
            nodes: vec![value],
        }
    }
    #[test]
    fn papyrus_survives_reopen_and_route_changes_and_is_deleted_with_its_owner() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let id = conversations::create(&db, Area::Outline, settings())
            .unwrap()
            .summary
            .id;
        let other = conversations::create(&db, Area::Entry, settings())
            .unwrap()
            .summary
            .id;
        assert!(manage(&db, Some(row(&other, json!({"name":"forbidden"})))).is_err());
        manage(
            &db,
            Some(row(&id, json!({"name":"伏笔核对","parent":null}))),
        )
        .unwrap();
        conversations::update(
            &db,
            Area::Outline,
            &id,
            Update::Options {
                model: "two".into(),
                effort: Effort::High,
                provider: None,
            },
        )
        .unwrap();
        drop(db);
        let db = WorkDb::open(&path).unwrap();
        let results: Vec<Roster> = serde_json::from_str(&manage(&db, None).unwrap()).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].session, id);
        assert_eq!(results[0].nodes[0]["name"], "伏笔核对");
        let prefs = conversations::load(&db, Area::Outline, &id)
            .unwrap()
            .preferences;
        assert_eq!(prefs.model, "two");
        assert!(
            !serde_json::to_value(prefs)
                .unwrap()
                .as_object()
                .unwrap()
                .contains_key("papyrus")
        );
        conversations::manage(&db, Area::Outline, &id, Manage::Delete).unwrap();
        assert!(manage(&db, Some(row(&id, json!({"name":"resurrect"})))).is_err());
        assert_eq!(manage(&db, None).unwrap(), "[]");
    }
    #[test]
    fn papyrus_bounds_records_and_isolates_works() {
        let db = WorkDb::open_in_memory().unwrap();
        let id = conversations::create(&db, Area::Outline, settings())
            .unwrap()
            .summary
            .id;
        let other = WorkDb::open_in_memory().unwrap();
        assert!(manage(&other, Some(row(&id, json!({})))).is_err());
        let mut bad = row(&id, json!({}));
        bad.nodes.resize(65, json!({}));
        assert!(manage(&db, Some(bad)).is_err());
        assert_eq!(manage(&db, None).unwrap(), "[]");
    }

    #[test]
    fn options_update_handles_null_harness_settings() {
        let db = WorkDb::open_in_memory().unwrap();
        let id = conversations::create(&db, Area::Outline, settings())
            .unwrap()
            .summary
            .id;
        db.with_conn(|conn| {
            Ok(conn.execute(
                "UPDATE conversations SET harness_settings = NULL WHERE id = ?1",
                params![id],
            )?)
        })
        .unwrap();
        assert!(
            conversations::update(
                &db,
                Area::Outline,
                &id,
                Update::Options {
                    model: "recovered".into(),
                    effort: Effort::High,
                    provider: None,
                },
            )
            .is_err()
        );
        let patched: String = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT json_patch(COALESCE(harness_settings, '{}'), ?2) FROM conversations WHERE id = ?1",
                    params![id, r#"{"model":"recovered"}"#],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&patched).unwrap()["model"],
            "recovered"
        );
    }
}
