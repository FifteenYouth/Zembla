use super::*;
use std::collections::BTreeMap;

/// Counts are held separately from the opt-in diagnostic logs. NULL means unreported.
#[derive(Clone, Copy, Default, Debug, Deserialize)]
pub struct Counters {
    pub prompt_tokens: Option<u32>,
    pub completion_tokens: Option<u32>,
    pub total_tokens: Option<u32>,
    pub cached_tokens: Option<u32>,
    pub decode_ms: Option<u32>,
    pub duration_ms: Option<u32>,
    pub estimated_output: Option<u32>,
}

#[derive(Default, Debug, Serialize, PartialEq, Eq)]
pub struct UsageTotals {
    pub requests: i64,
    pub settled: i64,
    pub speed_estimates: i64,
    pub reported: i64,
    pub tokens: i64,
    pub cached: i64,
    pub cache_input: i64,
    pub cache_samples: i64,
    pub speed_output: i64,
    pub speed_ms: i64,
}

/// Persist a placeholder before dispatch. A crash or cancellation without a
/// provider report stays explicitly unknown, not a free/zero-token request.
pub fn begin_usage(db: &WorkDb, area: Area, id: &str, through: u32, request: &str) -> Result<()> {
    if request.is_empty()
        || request.len() > 128
        || !request
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(Error::InvalidPath("模型请求编号无效。".into()));
    }
    db.with_conn(|conn| {
        query_conversation_row(conn, area, id)?;
        let turn: Option<u32> = conn.query_row(
            "SELECT seq FROM conversation_messages WHERE conversation_id=?1 AND seq<=?2
             AND role='user' AND COALESCE(json_extract(payload,'$.continue_turn'),0)=0 ORDER BY seq DESC LIMIT 1",
            params![id, through], |row|row.get(0)).optional()?;
        let turn = turn.ok_or_else(|| Error::InvalidPath("模型请求没有可归属的对话轮次。".into()))?;
        conn.execute("INSERT INTO conversation_usage(conversation_id,request_id,turn_seq) VALUES (?1,?2,?3) ON CONFLICT DO NOTHING", params![id,request,turn])?;
        Ok(())
    })
}

pub fn finish_usage(db: &WorkDb, id: &str, request: &str, m: Counters) -> Result<UsageReceipt> {
    let total = m
        .total_tokens
        .map(i64::from)
        .or_else(|| Some(i64::from(m.prompt_tokens?) + i64::from(m.completion_tokens?)));
    let cached = m
        .cached_tokens
        .filter(|n| m.prompt_tokens.is_some_and(|p| p > 0 && *n <= p));
    let elapsed = m
        .decode_ms
        .filter(|ms| *ms > 0)
        .or(m.duration_ms)
        .filter(|ms| *ms > 0);
    db.with_conn(|conn| {
        conn.execute("UPDATE conversation_usage SET prompt=?3,completion=?4,total=?5,cached=?6,elapsed_ms=?7,estimated_output=?8,request_timing=?9,finished=1 WHERE conversation_id=?1 AND request_id=?2 AND finished=0",
            params![id, request, m.prompt_tokens, m.completion_tokens, total, cached, elapsed,m.estimated_output,m.decode_ms.unwrap_or(0)==0])?;
        let seq:u32=conn.query_row("SELECT turn_seq FROM conversation_usage WHERE conversation_id=?1 AND request_id=?2",params![id,request],|r|r.get(0))?;
        Ok(UsageReceipt {session:session_totals(conn,id)?, rounds:round_totals(conn,id,seq,seq.saturating_add(1))?})
    })
}

#[derive(Serialize)]
pub struct UsageReceipt {
    pub session: UsageTotals,
    pub rounds: BTreeMap<u32, UsageTotals>,
}

const TOTALS: &str = "COUNT(*), COUNT(total), COALESCE(SUM(total),0), COALESCE(SUM(cached),0),
    COALESCE(SUM(CASE WHEN cached IS NOT NULL THEN prompt END),0),COUNT(cached),
    COALESCE(SUM(CASE WHEN elapsed_ms IS NOT NULL THEN COALESCE(completion,estimated_output) END),0),
    COALESCE(SUM(CASE WHEN COALESCE(completion,estimated_output) IS NOT NULL THEN elapsed_ms END),0),
    COALESCE(SUM(finished),0),COUNT(CASE WHEN (completion IS NULL OR request_timing != 0) AND COALESCE(completion,estimated_output) IS NOT NULL AND elapsed_ms IS NOT NULL THEN 1 END)";
fn totals(row: &rusqlite::Row<'_>) -> rusqlite::Result<UsageTotals> {
    Ok(UsageTotals {
        requests: row.get(0)?,
        settled: row.get(8)?,
        speed_estimates: row.get(9)?,
        reported: row.get(1)?,
        tokens: row.get(2)?,
        cached: row.get(3)?,
        cache_input: row.get(4)?,
        cache_samples: row.get(5)?,
        speed_output: row.get(6)?,
        speed_ms: row.get(7)?,
    })
}
pub(super) fn session_totals(conn: &rusqlite::Connection, id: &str) -> Result<UsageTotals> {
    Ok(conn.query_row(
        &format!("SELECT {TOTALS} FROM conversation_usage WHERE conversation_id=?1"),
        [id],
        totals,
    )?)
}
pub(super) fn round_totals(
    conn: &rusqlite::Connection,
    id: &str,
    from: u32,
    to: u32,
) -> Result<BTreeMap<u32, UsageTotals>> {
    if from >= to {
        return Ok(BTreeMap::new());
    }
    // A page can start with an assistant reply (or a continuation). Preserve
    // the owning turn even if its original question is on the preceding page.
    let from = conn
        .query_row(
            "SELECT MAX(seq) FROM conversation_messages WHERE conversation_id=?1 AND seq<=?2
         AND role='user' AND COALESCE(json_extract(payload,'$.continue_turn'),0)=0",
            params![id, from],
            |row| row.get::<_, Option<u32>>(0),
        )?
        .unwrap_or(from);
    let mut stmt=conn.prepare(&format!("SELECT {TOTALS},turn_seq FROM conversation_usage WHERE conversation_id=?1 AND turn_seq>=?2 AND turn_seq<?3 GROUP BY turn_seq"))?;
    let rows = stmt.query_map(params![id, from, to], |r| Ok((r.get(10)?, totals(r)?)))?;
    let mut result: BTreeMap<_, _> = rows.collect::<std::result::Result<_, _>>()?;
    // Older rounds have no ledger, which is different from zero usage. Explicit
    // continuations/steering messages do not create a second round or badge.
    let mut anchors = conn.prepare("SELECT seq FROM conversation_messages WHERE conversation_id=?1 AND seq>=?2 AND seq<?3 AND role='user' AND COALESCE(json_extract(payload,'$.continue_turn'),0)=0")?;
    for seq in anchors.query_map(params![id, from, to], |r| r.get::<_, u32>(0))? {
        result.entry(seq?).or_default();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn prefs() -> Preferences {
        serde_json::from_str(
            r#"{"endpoint":"http://localhost:8888","model":"m","effort":"default"}"#,
        )
        .unwrap()
    }
    fn message(text: &str) -> Message {
        serde_json::from_value(serde_json::json!({"role":"user","content":text})).unwrap()
    }
    #[test]
    fn assistant_only_page_keeps_the_correct_turn_and_append_starts_fresh() {
        let dir = tempfile::tempdir().unwrap();
        let db = WorkDb::open(&dir.path().join("project.db")).unwrap();
        let area = Area::Outline;
        let id = create(&db, area, prefs()).unwrap().summary.id;
        let mut reply = message("答案");
        reply.role = Role::Assistant;
        let mut next = message("下一轮");
        // This is derived by SQLite's append handler, not chosen by the caller.
        next.continue_turn = true;
        update(
            &db,
            area,
            &id,
            Update::Append {
                messages: vec![message("第一轮"), reply, next],
            },
        )
        .unwrap();
        begin_usage(&db, area, &id, 0, "first").unwrap();
        finish_usage(
            &db,
            &id,
            "first",
            Counters {
                total_tokens: Some(1_234),
                ..Default::default()
            },
        )
        .unwrap();
        let page = load_older(&db, area, &id, 2, 1).unwrap();
        assert_eq!(page.oldest_seq, 1);
        assert!(matches!(page.messages[0].role, Role::Assistant));
        assert_eq!(page.round_usage.keys().copied().collect::<Vec<_>>(), [0]);
        assert_eq!(page.round_usage[&0].tokens, 1_234);
        let session = load(&db, area, &id).unwrap();
        assert!(!session.messages[2].continue_turn);
        assert_eq!(session.round_usage[&2].requests, 0);
    }

    #[test]
    fn persistent_counts_steering_missing_reports_compaction_retries_and_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let area = Area::Manuscript;
        let id = create(&db, area, prefs()).unwrap().summary.id;
        let other = create(&db, area, prefs()).unwrap().summary.id;
        update(
            &db,
            area,
            &id,
            Update::Append {
                messages: vec![message("轮一")],
            },
        )
        .unwrap();
        begin_usage(&db, area, &id, 0, "a").unwrap();
        let first = Counters {
            prompt_tokens: Some(100),
            completion_tokens: Some(20),
            cached_tokens: Some(80),
            decode_ms: Some(1000),
            ..Default::default()
        };
        finish_usage(&db, &id, "a", first).unwrap();
        begin_usage(&db, area, &id, 0, "a").unwrap();
        finish_usage(&db, &id, "a", first).unwrap();
        update(
            &db,
            area,
            &id,
            Update::ContinueTurn {
                messages: vec![message("追加，不另起轮次")],
            },
        )
        .unwrap();
        begin_usage(&db, area, &id, 1, "b").unwrap();
        finish_usage(
            &db,
            &id,
            "b",
            Counters {
                prompt_tokens: Some(300),
                completion_tokens: Some(30),
                cached_tokens: Some(0),
                duration_ms: Some(2000),
                ..Default::default()
            },
        )
        .unwrap();
        update(
            &db,
            area,
            &id,
            Update::Append {
                messages: vec![message("轮二")],
            },
        )
        .unwrap();
        begin_usage(&db, area, &id, 2, "c").unwrap();
        finish_usage(
            &db,
            &id,
            "c",
            Counters {
                estimated_output: Some(10),
                decode_ms: Some(500),
                ..Default::default()
            },
        )
        .unwrap();
        begin_usage(&db, area, &id, 2, "in-flight-when-app-closed").unwrap();
        assert!(begin_usage(&db, Area::Guide, &id, 0, "wrong-area").is_err());
        drop(db);
        let db = WorkDb::open(&path).unwrap();
        let loaded = load(&db, area, &id).unwrap();
        assert_eq!(
            (
                loaded.usage.tokens,
                loaded.usage.requests,
                loaded.usage.reported,
                loaded.usage.settled
            ),
            (450, 4, 2, 3)
        );
        assert_eq!(
            (
                loaded.usage.cached,
                loaded.usage.cache_input,
                loaded.usage.cache_samples
            ),
            (80, 400, 2)
        );
        assert_eq!(
            (
                loaded.usage.speed_output,
                loaded.usage.speed_ms,
                loaded.usage.speed_estimates
            ),
            (60, 3500, 2)
        );
        assert_eq!(loaded.round_usage[&0].tokens, 450);
        assert!(!loaded.round_usage.contains_key(&1));
        assert_eq!(loaded.round_usage[&2].reported, 0);
        let page = load_older(&db, area, &id, 1, 1).unwrap();
        assert_eq!(page.round_usage[&0].tokens, 450);
        let mid_turn = load_older(&db, area, &id, 2, 1).unwrap();
        assert_eq!(mid_turn.oldest_seq, 1);
        assert!(mid_turn.messages[0].continue_turn);
        assert_eq!(
            mid_turn.round_usage.keys().copied().collect::<Vec<_>>(),
            [0]
        );
        assert_eq!(mid_turn.round_usage[&0].tokens, 450);
        assert!(!loaded.messages[2].continue_turn);
        assert_eq!(
            load(&db, area, &other).unwrap().usage,
            UsageTotals::default()
        );
        manage(&db, area, &id, Manage::Delete).unwrap();
        assert_eq!(
            db.with_conn(|c| Ok(c.query_row(
                "SELECT COUNT(*) FROM conversation_usage",
                [],
                |r| r.get::<_, i64>(0)
            )?))
            .unwrap(),
            0
        );
    }
}
