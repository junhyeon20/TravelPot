from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from datetime import datetime, timedelta, date

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
UPLOADS_DIR = os.path.join(DATA_DIR, "uploads")
DB_PATH = os.path.join(DATA_DIR, "calendar.db")

# Curated non-violet editorial member colors that sit well on cool-white-slate
MEMBER_COLORS = [
    "#0d7480",  # deep teal
    "#b4532a",  # terracotta
    "#4d6b45",  # moss olive
    "#9a7322",  # warm ochre
    "#33536b",  # slate steel
    "#9c3b3b",  # brick red
    "#265c54",  # spruce
    "#6e543a",  # umber
    "#3d6478",  # fjord blue
    "#5c6b54",  # stone sage
]


def utc_now_iso() -> str:
    return datetime.utcnow().replace(microsecond=0).isoformat() + "Z"


def hash_secret(plain: str) -> str:
    salt = secrets.token_hex(16)
    iterations = 200_000
    dk = hashlib.pbkdf2_hmac("sha256", plain.encode("utf-8"), salt.encode("utf-8"), iterations)
    return f"pbkdf2_sha256${iterations}${salt}${dk.hex()}"


def verify_secret(plain: str, encoded: str) -> bool:
    if not encoded or "$" not in encoded:
        return False
    try:
        algo, iters_s, salt, expected_hex = encoded.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac(
            "sha256",
            plain.encode("utf-8"),
            salt.encode("utf-8"),
            int(iters_s),
        )
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def get_conn() -> sqlite3.Connection:
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db() -> None:
    os.makedirs(UPLOADS_DIR, exist_ok=True)
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS group_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                group_name TEXT NOT NULL DEFAULT '여행팟',
                max_members INTEGER NOT NULL DEFAULT 10,
                require_approval INTEGER NOT NULL DEFAULT 0,
                secret_enabled INTEGER NOT NULL DEFAULT 0,
                secret_question TEXT NOT NULL DEFAULT '',
                secret_answer_hash TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                status TEXT NOT NULL DEFAULT 'active',
                color TEXT NOT NULL DEFAULT '#0d7480',
                invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                invite_code_used TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS invite_codes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT NOT NULL UNIQUE,
                label TEXT NOT NULL DEFAULT '',
                max_uses INTEGER NOT NULL DEFAULT 1,
                uses_count INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT,
                revoked INTEGER NOT NULL DEFAULT 0,
                created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                event_date TEXT NOT NULL,
                end_date TEXT NOT NULL DEFAULT '',
                start_time TEXT NOT NULL DEFAULT '',
                end_time TEXT NOT NULL DEFAULT '',
                location TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT 'meal',
                status TEXT NOT NULL DEFAULT 'confirmed',
                notes TEXT NOT NULL DEFAULT '',
                created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS event_rsvps (
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                status TEXT NOT NULL CHECK (status IN ('going', 'maybe', 'declined')),
                updated_at TEXT NOT NULL,
                PRIMARY KEY (event_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS event_comments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                body TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS availability (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                avail_date TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('free', 'busy')),
                note TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, avail_date)
            );

            CREATE TABLE IF NOT EXISTS photos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT NOT NULL,
                original_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                caption TEXT NOT NULL DEFAULT '',
                taken_date TEXT NOT NULL DEFAULT '',
                event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
                uploaded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS date_polls (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                poll_type TEXT NOT NULL DEFAULT 'date',
                title TEXT NOT NULL,
                notes TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'open',
                event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
                confirmed_event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
                confirmed_option_id INTEGER,
                created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS date_poll_options (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                poll_id INTEGER NOT NULL REFERENCES date_polls(id) ON DELETE CASCADE,
                option_date TEXT NOT NULL DEFAULT '',
                end_date TEXT NOT NULL DEFAULT '',
                label TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                url TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS date_poll_votes (
                option_id INTEGER NOT NULL REFERENCES date_poll_options(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                PRIMARY KEY (option_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS event_expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                amount INTEGER NOT NULL,
                paid_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                split_user_ids TEXT NOT NULL,
                created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS event_settlement_meta (
                event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
                bank_info TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS event_settlement_paid (
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                to_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                paid_at TEXT NOT NULL,
                PRIMARY KEY (event_id, from_user_id, to_user_id)
            );
            """
        )

        # Safe migration for existing DBs: add end_date & mapped location columns to events if missing
        event_cols = [r["name"] for r in conn.execute("PRAGMA table_info(events)").fetchall()]
        if "end_date" not in event_cols:
            conn.execute("ALTER TABLE events ADD COLUMN end_date TEXT NOT NULL DEFAULT ''")
        if "location_address" not in event_cols:
            conn.execute("ALTER TABLE events ADD COLUMN location_address TEXT NOT NULL DEFAULT ''")
        if "location_url" not in event_cols:
            conn.execute("ALTER TABLE events ADD COLUMN location_url TEXT NOT NULL DEFAULT ''")

        # Safe migration for existing DBs: add event_id column to photos if missing
        photo_cols = [r["name"] for r in conn.execute("PRAGMA table_info(photos)").fetchall()]
        if "event_id" not in photo_cols:
            conn.execute("ALTER TABLE photos ADD COLUMN event_id INTEGER REFERENCES events(id) ON DELETE SET NULL")

        # Safe migration for date_polls & date_poll_options (restaurant poll support)
        poll_cols = [r["name"] for r in conn.execute("PRAGMA table_info(date_polls)").fetchall()]
        if "poll_type" not in poll_cols:
            conn.execute("ALTER TABLE date_polls ADD COLUMN poll_type TEXT NOT NULL DEFAULT 'date'")
        if "event_id" not in poll_cols:
            conn.execute("ALTER TABLE date_polls ADD COLUMN event_id INTEGER REFERENCES events(id) ON DELETE SET NULL")
        if "confirmed_option_id" not in poll_cols:
            conn.execute("ALTER TABLE date_polls ADD COLUMN confirmed_option_id INTEGER")

        opt_cols = [r["name"] for r in conn.execute("PRAGMA table_info(date_poll_options)").fetchall()]
        if "note" not in opt_cols:
            conn.execute("ALTER TABLE date_poll_options ADD COLUMN note TEXT NOT NULL DEFAULT ''")
        if "url" not in opt_cols:
            conn.execute("ALTER TABLE date_poll_options ADD COLUMN url TEXT NOT NULL DEFAULT ''")

        smeta_cols = [r["name"] for r in conn.execute("PRAGMA table_info(event_settlement_meta)").fetchall()]
        if "manual_completed" not in smeta_cols:
            conn.execute("ALTER TABLE event_settlement_meta ADD COLUMN manual_completed INTEGER NOT NULL DEFAULT 0")

        # Ensure group settings singleton exists (clean initial state, no sample records)
        row = conn.execute("SELECT id FROM group_settings WHERE id = 1").fetchone()
        if not row:
            conn.execute(
                """
                INSERT INTO group_settings (id, group_name, max_members, require_approval, secret_enabled, secret_question, secret_answer_hash)
                VALUES (1, ?, 10, 0, 0, ?, ?)
                """,
                ("여행팟", "", ""),
            )

        conn.commit()
    finally:
        conn.close()
