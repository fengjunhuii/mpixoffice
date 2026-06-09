"""SQLite persistence layer with migration framework."""

import logging
import os
import re
from datetime import datetime
from pathlib import Path

import aiosqlite

logger = logging.getLogger(__name__)

# Parser stores event types with "agent" prefix (e.g. "agentToolStart").
# Frontend replay/timeline expects short names (e.g. "tool_start").
_DB_TO_FRONTEND_EVENT_TYPE = {
    "agentToolStart": "tool_start",
    "agentToolDone": "tool_done",
    "agentMessage": "message",
    "agentPermission": "permission",
    "agentSubagentStart": "subagent_start",
    "agentSubagentEnd": "subagent_end",
}


class DatabaseManager:
    """Async SQLite manager with versioned migration support."""

    def __init__(self, db_path: str, migrations_dir: str, db_config: dict | None = None):
        self._db_path = db_path
        self._migrations_dir = migrations_dir
        self._db_config = db_config or {}
        self._db: aiosqlite.Connection | None = None

    @property
    def db(self) -> aiosqlite.Connection:
        if self._db is None:
            raise RuntimeError("Database not initialized. Call initialize() first.")
        return self._db

    async def initialize(self) -> None:
        """Create data directory, open database, and run pending migrations."""
        os.makedirs(os.path.dirname(self._db_path), exist_ok=True)
        self._db = await aiosqlite.connect(self._db_path)
        self._db.row_factory = aiosqlite.Row
        if self._db_config.get("wal_mode", True):
            await self._db.execute("PRAGMA journal_mode=WAL")
        await self._run_migrations()
        logger.info("Database initialized: %s", self._db_path)

    async def close(self) -> None:
        """Close the database connection."""
        if self._db:
            await self._db.close()
            self._db = None
            logger.info("Database closed")

    async def _run_migrations(self) -> None:
        """Read and execute unexecuted .sql migrations in version order."""
        migrations_path = Path(self._migrations_dir)
        if not migrations_path.exists():
            logger.warning("Migrations directory not found: %s", self._migrations_dir)
            return

        applied = await self._get_applied_versions()
        sql_files = sorted(migrations_path.glob("*.sql"))

        for sql_file in sql_files:
            version = self._extract_version(sql_file.name)
            if version is None:
                logger.warning("Skipping migration with invalid name: %s", sql_file.name)
                continue
            if version in applied:
                continue

            await self._execute_migration(sql_file, version)

    async def _get_applied_versions(self) -> set[int]:
        """Get set of already-applied migration versions from schema_version table."""
        await self._db.execute("""
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL,
                description TEXT
            )
        """)
        cursor = await self._db.execute("SELECT version FROM schema_version")
        rows = await cursor.fetchall()
        return {row["version"] for row in rows}

    async def _execute_migration(self, sql_file: Path, version: int) -> None:
        """Execute a single migration file within a transaction."""
        sql_content = sql_file.read_text(encoding="utf-8")
        description = sql_file.stem
        try:
            await self._db.execute("BEGIN")
            statements = [s.strip() for s in sql_content.split(";") if s.strip()]
            for stmt in statements:
                await self._db.execute(stmt)
            now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            await self._db.execute(
                "INSERT INTO schema_version (version, applied_at, description) VALUES (?, ?, ?)",
                (version, now, description),
            )
            await self._db.commit()
            logger.info("Migration %s applied (version %d)", sql_file.name, version)
        except Exception as e:
            await self._db.rollback()
            logger.error("Migration %s failed: %s", sql_file.name, e)
            raise

    @staticmethod
    def _extract_version(filename: str) -> int | None:
        """Extract version number from migration filename like '001_init.sql'."""
        match = re.match(r"^(\d+)", filename)
        return int(match.group(1)) if match else None

    async def insert_event(
        self,
        session_id: str,
        agent_id: str,
        event_type: str,
        tool_name: str | None = None,
        tool_input: str | None = None,
        text: str | None = None,
        model: str | None = None,
        owner: str | None = None,
        timestamp: str | None = None,
    ) -> None:
        """Insert an agent event record."""
        created_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        await self.db.execute(
            """INSERT INTO agent_events
               (session_id, agent_id, event_type, tool_name, tool_input, text, model, owner, timestamp, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (session_id, agent_id, event_type, tool_name, tool_input, text, model, owner, timestamp, created_at),
        )
        await self.db.commit()

    # --- Session lifecycle ---

    async def create_session(self, session_id: str, owner: str | None = None) -> None:
        """Insert a new session record."""
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        await self.db.execute(
            "INSERT OR IGNORE INTO sessions (session_id, start_time, owner) VALUES (?, ?, ?)",
            (session_id, now, owner),
        )
        await self.db.commit()
        logger.info("Session created: %s", session_id)

    async def close_session(self, session_id: str) -> None:
        """Close a session by setting end_time and updating total_events."""
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        await self.db.execute(
            """UPDATE sessions SET end_time = ?,
               total_events = (SELECT COUNT(*) FROM agent_events WHERE session_id = ?)
               WHERE session_id = ? AND end_time IS NULL""",
            (now, session_id, session_id),
        )
        await self.db.commit()

    async def close_all_active_sessions(self) -> None:
        """Close all sessions with end_time IS NULL."""
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        cursor = await self.db.execute(
            """UPDATE sessions SET end_time = ?,
               total_events = (SELECT COUNT(*) FROM agent_events ae WHERE ae.session_id = sessions.session_id)
               WHERE end_time IS NULL""",
            (now,),
        )
        await self.db.commit()
        count = cursor.rowcount
        if count:
            logger.info("Closed %d active sessions", count)

    async def close_orphaned_sessions(self) -> int:
        """Auto-close orphaned sessions (end_time IS NULL) on startup."""
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        cursor = await self.db.execute(
            """UPDATE sessions SET end_time = ?,
               total_events = (SELECT COUNT(*) FROM agent_events ae WHERE ae.session_id = sessions.session_id)
               WHERE end_time IS NULL""",
            (now,),
        )
        await self.db.commit()
        return cursor.rowcount

    async def update_session_agent_count(self, session_id: str, agent_count: int) -> None:
        """Update the agent_count for a session."""
        await self.db.execute(
            "UPDATE sessions SET agent_count = ? WHERE session_id = ?",
            (agent_count, session_id),
        )
        await self.db.commit()

    async def get_active_sessions(self) -> list[dict]:
        """Get all sessions with end_time IS NULL."""
        cursor = await self.db.execute(
            "SELECT session_id, start_time, agent_count FROM sessions WHERE end_time IS NULL",
        )
        rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def get_sessions_by_date(self, date_str: str) -> list[dict]:
        """Get sessions for a specific date (YYYY-MM-DD), ordered by start_time DESC.

        Includes both sessions from the sessions table and event-derived sessions
        whose session_id does not have a corresponding sessions row.
        """
        cursor = await self.db.execute(
            """SELECT s.session_id, s.start_time, s.end_time, s.agent_count,
                      s.total_events, s.owner
               FROM sessions s
               WHERE DATE(s.start_time) = ?
               ORDER BY (CASE WHEN s.end_time IS NULL THEN 0 ELSE 1 END), s.start_time DESC""",
            (date_str,),
        )
        rows = await cursor.fetchall()
        result = [dict(row) for row in rows]

        # Also include event-derived sessions not in sessions table
        cursor2 = await self.db.execute(
            """SELECT ae.session_id,
                      MIN(ae.timestamp) as start_time,
                      MAX(ae.timestamp) as end_time,
                      COUNT(DISTINCT ae.agent_id) as agent_count,
                      COUNT(*) as total_events
               FROM agent_events ae
               WHERE DATE(ae.timestamp) = ?
                 AND ae.session_id NOT IN (SELECT session_id FROM sessions)
               GROUP BY ae.session_id
               ORDER BY start_time DESC""",
            (date_str,),
        )
        event_sessions = await cursor2.fetchall()
        for es in event_sessions:
            d = dict(es)
            d["end_time"] = None  # Event-derived sessions have no end_time tracking
            d["owner"] = None
            result.append(d)
        return result

    async def get_sessions_all(self) -> list[dict]:
        """Get all sessions ordered by start_time DESC.

        Includes both sessions from the sessions table and event-derived sessions.
        """
        cursor = await self.db.execute(
            """SELECT s.session_id, s.start_time, s.end_time, s.agent_count,
                      s.total_events, s.owner
               FROM sessions s
               ORDER BY (CASE WHEN s.end_time IS NULL THEN 0 ELSE 1 END), s.start_time DESC""",
        )
        rows = await cursor.fetchall()
        result = [dict(row) for row in rows]

        cursor2 = await self.db.execute(
            """SELECT ae.session_id,
                      MIN(ae.timestamp) as start_time,
                      MAX(ae.timestamp) as end_time,
                      COUNT(DISTINCT ae.agent_id) as agent_count,
                      COUNT(*) as total_events
               FROM agent_events ae
               WHERE ae.session_id NOT IN (SELECT session_id FROM sessions)
               GROUP BY ae.session_id
               ORDER BY start_time DESC""",
        )
        event_sessions = await cursor2.fetchall()
        for es in event_sessions:
            d = dict(es)
            d["end_time"] = None
            d["owner"] = None
            result.append(d)
        return result

    async def get_session_detail(self, session_id: str) -> dict | None:
        """Get single session detail including distinct agent list.

        Falls back to event-derived session if session_id is not in sessions table.
        """
        cursor = await self.db.execute(
            """SELECT session_id, start_time, end_time, agent_count,
                      total_events, owner
               FROM sessions WHERE session_id = ?""",
            (session_id,),
        )
        row = await cursor.fetchone()
        if row:
            result = dict(row)
        else:
            # Try event-derived session
            cursor = await self.db.execute(
                """SELECT ? as session_id,
                          MIN(timestamp) as start_time,
                          NULL as end_time,
                          COUNT(DISTINCT agent_id) as agent_count,
                          COUNT(*) as total_events,
                          NULL as owner
                   FROM agent_events WHERE session_id = ?""",
                (session_id, session_id),
            )
            row = await cursor.fetchone()
            if not row or row["total_events"] == 0:
                return None
            result = dict(row)

        cursor2 = await self.db.execute(
            "SELECT DISTINCT agent_id FROM agent_events WHERE session_id = ?",
            (session_id,),
        )
        agent_rows = await cursor2.fetchall()
        result["agent_list"] = [r["agent_id"] for r in agent_rows]
        return result

    async def get_events_by_session(self, session_id: str) -> list[dict]:
        """Get agent events for a session ordered by timestamp ASC.

        Event types are mapped to frontend-expected names (e.g. tool_start).
        """
        cursor = await self.db.execute(
            """SELECT id, session_id, agent_id, event_type, tool_name,
                      tool_input, text, model, owner, timestamp, created_at
               FROM agent_events
               WHERE session_id = ?
               ORDER BY timestamp ASC""",
            (session_id,),
        )
        rows = await cursor.fetchall()
        results = []
        for row in rows:
            d = dict(row)
            d["event_type"] = _DB_TO_FRONTEND_EVENT_TYPE.get(d["event_type"], d["event_type"])
            results.append(d)
        return results

    async def get_session_stats(
        self, session_id: str, agent_id: str | None = None
    ) -> dict | None:
        """Compute tool usage stats and session metrics.

        Returns dict with: tool_usage, total_events, session_duration_ms.
        Returns None if session not found.
        """
        session = await self.get_session_detail(session_id)
        if not session:
            return None

        params: list = [session_id]
        if agent_id:
            params.append(agent_id)

        cursor = await self.db.execute(
            f"""SELECT tool_name, COUNT(*) as count
                FROM agent_events
                WHERE session_id = ? AND event_type = 'agentToolStart' AND tool_name IS NOT NULL
                {'AND agent_id = ?' if agent_id else ''}
                GROUP BY tool_name
                ORDER BY count DESC""",
            params,
        )
        tool_rows = await cursor.fetchall()

        tool_usage = []
        for tr in tool_rows:
            tool_name = tr["tool_name"]
            count = tr["count"]

            duration_params: list = [session_id, tool_name]
            if agent_id:
                duration_params.append(agent_id)

            dur_cursor = await self.db.execute(
                f"""SELECT ts.timestamp as start_ts, td.timestamp as done_ts
                    FROM agent_events ts
                    LEFT JOIN agent_events td
                      ON td.session_id = ts.session_id
                      AND td.agent_id = ts.agent_id
                      AND td.event_type = 'agentToolDone'
                      AND td.tool_name = ts.tool_name
                      AND td.timestamp > ts.timestamp
                    WHERE ts.session_id = ?
                      AND ts.event_type = 'agentToolStart'
                      AND ts.tool_name = ?
                      {'AND ts.agent_id = ?' if agent_id else ''}
                    ORDER BY td.timestamp ASC""",
                duration_params,
            )
            dur_rows = await dur_cursor.fetchall()

            durations_ms = []
            for dr in dur_rows:
                if dr["done_ts"]:
                    try:
                        start_dt = datetime.fromisoformat(dr["start_ts"])
                        end_dt = datetime.fromisoformat(dr["done_ts"])
                        durations_ms.append((end_dt - start_dt).total_seconds() * 1000)
                    except (ValueError, TypeError):
                        pass

            total_dur = sum(durations_ms)
            avg_dur = total_dur / len(durations_ms) if durations_ms else 0
            tool_usage.append({
                "tool_name": tool_name,
                "count": count,
                "total_duration_ms": round(total_dur, 1),
                "avg_duration_ms": round(avg_dur, 1),
            })

        total_events_params: list = [session_id]
        if agent_id:
            total_events_params.append(agent_id)
        cursor2 = await self.db.execute(
            f"SELECT COUNT(*) as cnt FROM agent_events WHERE session_id = ? "
            f"{'AND agent_id = ?' if agent_id else ''}",
            total_events_params,
        )
        total_row = await cursor2.fetchone()
        total_events = total_row["cnt"] if total_row else 0

        session_duration_ms = 0.0
        if session["start_time"] and session["end_time"]:
            try:
                start_dt = datetime.fromisoformat(session["start_time"])
                end_dt = datetime.fromisoformat(session["end_time"])
                session_duration_ms = (end_dt - start_dt).total_seconds() * 1000
            except (ValueError, TypeError):
                pass

        # --- Performance metrics ---
        base_where = f"WHERE session_id = ? {'AND agent_id = ?' if agent_id else ''}"
        base_params = list(params)

        # Total tool calls
        tool_count_params = list(base_params)
        cur_tc = await self.db.execute(
            f"SELECT COUNT(*) as cnt FROM agent_events {base_where} AND event_type = 'agentToolStart'",
            tool_count_params,
        )
        tool_call_row = await cur_tc.fetchone()
        tool_call_count = tool_call_row["cnt"] if tool_call_row else 0

        # Average tool response time
        avg_response_ms = 0.0
        all_durations = []
        for tu in tool_usage:
            for _ in range(tu["count"]):
                all_durations.append(tu["avg_duration_ms"])
        if all_durations:
            avg_response_ms = round(sum(tu["total_duration_ms"] for tu in tool_usage) /
                                    sum(tu["count"] for tu in tool_usage), 1)

        # Permission request count
        perm_params = list(base_params)
        cur_perm = await self.db.execute(
            f"SELECT COUNT(*) as cnt FROM agent_events {base_where} AND event_type = 'agentPermission'",
            perm_params,
        )
        perm_row = await cur_perm.fetchone()
        permission_request_count = perm_row["cnt"] if perm_row else 0

        # Average permission wait time (permission → permission_approved/rejected)
        avg_perm_wait_ms = 0.0
        if permission_request_count > 0:
            pw_params: list = [session_id]
            agent_filter = ""
            if agent_id:
                pw_params.append(agent_id)
                agent_filter = " AND p.agent_id = ?"

            pw_cursor = await self.db.execute(
                f"""SELECT p.timestamp as perm_ts, r.timestamp as result_ts
                    FROM agent_events p
                    JOIN agent_events r
                      ON r.session_id = p.session_id
                      AND r.agent_id = p.agent_id
                      AND r.event_type IN ('permission_approved', 'permission_rejected', 'agentPermission')
                      AND r.timestamp > p.timestamp
                    WHERE p.session_id = ?
                      AND p.event_type = 'agentPermission'
                      {agent_filter}
                    ORDER BY r.timestamp ASC""",
                pw_params,
            )
            pw_rows = await pw_cursor.fetchall()
            wait_times = []
            for pw in pw_rows:
                if pw["result_ts"]:
                    try:
                        wait_times.append(
                            (datetime.fromisoformat(pw["result_ts"]) -
                             datetime.fromisoformat(pw["perm_ts"])).total_seconds() * 1000
                        )
                    except (ValueError, TypeError):
                        pass
            if wait_times:
                avg_perm_wait_ms = round(sum(wait_times) / len(wait_times), 1)

        # Distinct agent count
        agent_count_params = list(base_params)
        cur_agents = await self.db.execute(
            f"SELECT COUNT(DISTINCT agent_id) as cnt FROM agent_events {base_where}",
            agent_count_params,
        )
        agent_count_row = await cur_agents.fetchone()
        distinct_agent_count = agent_count_row["cnt"] if agent_count_row else 0

        # Agent utilization: non-idle time / session duration
        # Approximate by counting tool-related events vs total events
        working_events_params = list(base_params)
        cur_working = await self.db.execute(
            f"""SELECT COUNT(*) as cnt FROM agent_events {base_where}
                AND event_type IN ('agentToolStart', 'agentToolDone', 'agentPermission',
                                   'permission_approved', 'permission_rejected')""",
            working_events_params,
        )
        working_row = await cur_working.fetchone()
        working_events = working_row["cnt"] if working_row else 0
        agent_utilization = round(working_events / total_events * 100, 1) if total_events > 0 else 0

        # Message count for token estimation
        msg_params = list(base_params)
        cur_msg = await self.db.execute(
            f"SELECT COUNT(*) as cnt FROM agent_events {base_where} AND event_type = 'agentMessage'",
            msg_params,
        )
        msg_row = await cur_msg.fetchone()
        message_count = msg_row["cnt"] if msg_row else 0

        return {
            "tool_usage": tool_usage,
            "total_events": total_events,
            "session_duration_ms": round(session_duration_ms, 1),
            "performance": {
                "tool_call_count": tool_call_count,
                "avg_response_ms": avg_response_ms,
                "permission_request_count": permission_request_count,
                "avg_permission_wait_ms": avg_perm_wait_ms,
                "agent_utilization_pct": agent_utilization,
                "message_count": message_count,
                "distinct_agent_count": distinct_agent_count,
            },
        }
