from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import sys
from datetime import datetime, timedelta
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, unquote, urlparse
from urllib.request import Request, urlopen

from db import (
    BASE_DIR,
    MEMBER_COLORS,
    UPLOADS_DIR,
    get_conn,
    hash_secret,
    init_db,
    utc_now_iso,
    verify_secret,
)

PUBLIC_DIR = os.path.join(BASE_DIR, "public")
SESSION_COOKIE = "moim_session"
SESSION_DAYS = 14
MAX_PHOTO_BYTES = 25 * 1024 * 1024  # 25 MB per photo

ALLOWED_IMAGE_MIMES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def detect_image_mime(raw: bytes, fallback_mime: str = "") -> str | None:
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None

USERNAME_RE = re.compile(r"^[a-z0-9_.-]{3,24}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def load_place_api_creds() -> dict:
    kakao_key = os.environ.get("KAKAO_REST_API_KEY", "").strip()
    naver_id = os.environ.get("NAVER_CLIENT_ID", "").strip()
    naver_sec = os.environ.get("NAVER_CLIENT_SECRET", "").strip()
    cfg_path = os.path.join(BASE_DIR, "data", "place_api.json")
    if os.path.isfile(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            kakao_key = kakao_key or str(cfg.get("kakao_rest_api_key", "")).strip()
            naver_id = naver_id or str(cfg.get("naver_client_id", "")).strip()
            naver_sec = naver_sec or str(cfg.get("naver_client_secret", "")).strip()
        except Exception:
            pass
    return {
        "kakao_key": kakao_key,
        "naver_id": naver_id,
        "naver_sec": naver_sec,
    }


def strip_html_tags(text: str) -> str:
    return (
        re.sub(r"<[^>]+>", "", str(text or ""))
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
        .strip()
    )


def save_kakao_api_key(rest_api_key: str):
    cfg_dir = os.path.join(BASE_DIR, "data")
    os.makedirs(cfg_dir, exist_ok=True)
    cfg_path = os.path.join(cfg_dir, "place_api.json")
    existing = {}
    if os.path.isfile(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                existing = json.load(f) or {}
        except Exception:
            existing = {}
    existing["kakao_rest_api_key"] = rest_api_key.strip()
    with open(cfg_path, "w", encoding="utf-8") as f:
        json.dump(existing, f, ensure_ascii=False, indent=2)


def _kakao_keyword_request(query: str, rest_api_key: str, size: int = 15, category_group_code: str = "") -> list[dict]:
    api_url = f"https://dapi.kakao.com/v2/local/search/keyword.json?query={quote(query)}&size={size}"
    if category_group_code:
        api_url += f"&category_group_code={quote(category_group_code)}"
    req = Request(
        api_url,
        headers={
            "Authorization": f"KakaoAK {rest_api_key.strip()}",
        },
    )
    with urlopen(req, timeout=5) as resp:
        raw_body = json.loads(resp.read().decode("utf-8"))
    return raw_body.get("documents", []) or []


def query_kakao_local(query: str, rest_api_key: str, size: int = 8) -> list[dict]:
    docs = _kakao_keyword_request(query, rest_api_key, size=15)

    # Also try food/cafe category or branch-suffix-trimmed query if few food/cafe matches came back
    food_groups = {"FD6", "CE7", "AT4", "AD5", "CT1"}
    has_food = any(str(d.get("category_group_code", "")) in food_groups for d in docs)
    trimmed = re.sub(r"(직영점|본점|역점|점)$", "", query).strip()
    if not has_food and trimmed and trimmed != query and len(trimmed) >= 2:
        try:
            extra = _kakao_keyword_request(trimmed, rest_api_key, size=10, category_group_code="FD6")
            docs = extra + docs
        except Exception:
            pass

    seen_ids = set()
    parsed = []
    for idx, doc in enumerate(docs):
        pid = str(doc.get("id", "")).strip() or str(doc.get("place_url", "")).strip()
        if pid and pid in seen_ids:
            continue
        if pid:
            seen_ids.add(pid)
        title = str(doc.get("place_name", "")).strip()
        if not title:
            continue
        road_addr = str(doc.get("road_address_name", "")).strip()
        addr = str(doc.get("address_name", "")).strip()
        cat_code = str(doc.get("category_group_code", "")).strip()
        place_url = str(doc.get("place_url", "")).strip()
        if place_url.startswith("http://"):
            place_url = "https://" + place_url[len("http://"):]
        if not place_url:
            place_url = f"https://map.kakao.com/link/search/{quote(title)}"
        # Prefer restaurants/cafes/attractions over unrelated facilities when ranking
        priority = 0 if cat_code in ("FD6", "CE7") else (1 if cat_code in ("AT4", "AD5", "CT1", "SW8") else 2)
        parsed.append(
            (
                priority,
                idx,
                {
                    "title": title,
                    "category": str(doc.get("category_name", "")).strip(),
                    "address": addr,
                    "road_address": road_addr,
                    "map_url": place_url,
                },
            )
        )

    parsed.sort(key=lambda x: (x[0], x[1]))
    return [item for _, _, item in parsed[:size]]


def query_naver_local(query: str, cid: str, csec: str, display: int = 5) -> list[dict]:
    api_url = f"https://openapi.naver.com/v1/search/local.json?query={quote(query)}&display={display}&sort=random"
    req = Request(
        api_url,
        headers={
            "X-Naver-Client-Id": cid,
            "X-Naver-Client-Secret": csec,
        },
    )
    with urlopen(req, timeout=5) as resp:
        raw_body = json.loads(resp.read().decode("utf-8"))
    items = []
    for it in raw_body.get("items", []):
        title = strip_html_tags(it.get("title", ""))
        if not title:
            continue
        road_addr = strip_html_tags(it.get("roadAddress", ""))
        addr = strip_html_tags(it.get("address", ""))
        best_addr = road_addr or addr
        addr_tokens = best_addr.split()
        search_term = f"{title} {' '.join(addr_tokens[:4])}".strip() if addr_tokens else title
        items.append(
            {
                "title": title,
                "category": strip_html_tags(it.get("category", "")),
                "address": addr,
                "road_address": road_addr,
                "map_url": f"https://map.naver.com/p/search/{quote(search_term)}",
            }
        )
    return items


def parse_iso(ts: str | None):
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", ""))
    except Exception:
        return None


def compute_event_settlement_status(
    expenses: list[dict],
    paid_pairs: set[tuple[int, int]],
    manual_completed: bool = False,
) -> dict:
    if not expenses:
        return {
            "status": "completed" if manual_completed else "none",
            "paid_count": 0,
            "total_transfers": 0,
            "completed": bool(manual_completed),
            "manual_completed": bool(manual_completed),
        }

    paid_map: dict[int, int] = {}
    owed_map: dict[int, int] = {}
    for ex in expenses:
        amt = max(0, int(ex.get("amount") or 0))
        payer_id = int(ex["paid_by"])
        splits = [int(x) for x in (ex.get("split_user_ids") or [])] or [payer_id]
        paid_map[payer_id] = paid_map.get(payer_id, 0) + amt
        base = amt // len(splits)
        rem = amt - base * len(splits)
        for uid in splits:
            add = base + (1 if rem > 0 else 0)
            if rem > 0:
                rem -= 1
            owed_map[uid] = owed_map.get(uid, 0) + add

    all_uids = set(paid_map.keys()) | set(owed_map.keys())
    debtors = []
    creditors = []
    for uid in all_uids:
        net = paid_map.get(uid, 0) - owed_map.get(uid, 0)
        if net < 0:
            debtors.append([uid, -net])
        elif net > 0:
            creditors.append([uid, net])

    debtors.sort(key=lambda x: (-x[1], x[0]))
    creditors.sort(key=lambda x: (-x[1], x[0]))

    transfers = []
    i = 0
    j = 0
    while i < len(debtors) and j < len(creditors):
        move = min(debtors[i][1], creditors[j][1])
        if move > 0:
            transfers.append((debtors[i][0], creditors[j][0]))
        debtors[i][1] -= move
        creditors[j][1] -= move
        if debtors[i][1] == 0:
            i += 1
        if creditors[j][1] == 0:
            j += 1

    paid_count = sum(1 for pair in transfers if pair in paid_pairs)
    completed = bool(manual_completed)
    return {
        "status": "completed" if completed else "pending",
        "paid_count": paid_count,
        "total_transfers": len(transfers),
        "completed": completed,
        "manual_completed": bool(manual_completed),
    }


def generate_invite_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    part = "".join(secrets.choice(alphabet) for _ in range(4))
    part2 = "".join(secrets.choice(alphabet) for _ in range(4))
    return f"MOIM-{part}-{part2}"


class CalendarHandler(BaseHTTPRequestHandler):
    server_version = "MoimCalendar/1.0"

    def log_message(self, format, *args):
        # Concise server logging
        sys.stderr.write(f"[{datetime.now().strftime('%H:%M:%S')}] {self.address_string()} - {format % args}\n")

    # ------------------------------------------------------------------ helpers
    def send_json(self, status: int, payload: dict, extra_headers: list[tuple[str, str]] | None = None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length <= 0 or length > 256_000:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def get_session_token(self) -> str | None:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return None
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw_cookie)
        except Exception:
            return None
        morsel = jar.get(SESSION_COOKIE)
        return morsel.value if morsel else None

    def get_current_user(self, conn) -> dict | None:
        token = self.get_session_token()
        if not token:
            return None
        row = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.role, u.status, u.color, s.expires_at
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        if not row:
            return None
        exp = parse_iso(row["expires_at"])
        if exp and exp < datetime.utcnow():
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            conn.commit()
            return None
        if row["status"] != "active":
            return None
        return {
            "id": row["id"],
            "username": row["username"],
            "display_name": row["display_name"],
            "role": row["role"],
            "status": row["status"],
            "color": row["color"],
        }

    def require_auth(self, conn) -> dict | None:
        user = self.get_current_user(conn)
        if not user:
            self.send_json(401, {"error": "로그인이 필요합니다."})
            return None
        return user

    def require_host(self, conn) -> dict | None:
        user = self.require_auth(conn)
        if not user:
            return None
        if user["role"] != "host":
            self.send_json(403, {"error": "방장 권한이 필요합니다."})
            return None
        return user

    def make_session_cookie(self, token: str) -> str:
        max_age = SESSION_DAYS * 86400
        return f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}"

    def clear_session_cookie(self) -> str:
        return f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"

    # ------------------------------------------------------------------ routing
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path.startswith("/api/"):
            self.handle_api_get(path, qs)
            return
        self.serve_static(path)

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/photos/upload":
            self.handle_photo_upload(parse_qs(parsed.query))
            return
        if parsed.path.startswith("/api/"):
            self.handle_api_post(parsed.path)
            return
        self.send_json(404, {"error": "Not found"})

    def do_PUT(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.handle_api_put(parsed.path)
            return
        self.send_json(404, {"error": "Not found"})

    def do_DELETE(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.handle_api_delete(parsed.path)
            return
        self.send_json(404, {"error": "Not found"})

    # ------------------------------------------------------------------ static
    def serve_static(self, req_path: str):
        clean_path = req_path.split("?", 1)[0]
        if clean_path == "/" or clean_path == "":
            rel = "index.html"
        else:
            rel = clean_path.lstrip("/")

        # Prevent directory traversal
        full_path = os.path.abspath(os.path.join(PUBLIC_DIR, rel))
        if not full_path.startswith(os.path.abspath(PUBLIC_DIR)):
            self.send_error(403, "Forbidden")
            return

        if os.path.isdir(full_path):
            full_path = os.path.join(full_path, "index.html")

        if not os.path.isfile(full_path):
            self.send_error(404, "File not found")
            return

        ctype, _ = mimetypes.guess_type(full_path)
        if full_path.endswith(".mjs") or full_path.endswith(".js"):
            ctype = "application/javascript; charset=utf-8"
        elif full_path.endswith(".css"):
            ctype = "text/css; charset=utf-8"
        elif full_path.endswith(".html"):
            ctype = "text/html; charset=utf-8"
        elif full_path.endswith(".svg"):
            ctype = "image/svg+xml"
        elif not ctype:
            ctype = "application/octet-stream"

        with open(full_path, "rb") as f:
            data = f.read()

        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # ------------------------------------------------------------------ GET API
    def handle_api_get(self, path: str, qs: dict):
        conn = get_conn()
        try:
            if path == "/api/bootstrap":
                settings = conn.execute("SELECT * FROM group_settings WHERE id = 1").fetchone()
                active_cnt = conn.execute("SELECT COUNT(*) AS c FROM users WHERE status = 'active'").fetchone()["c"]
                pending_cnt = conn.execute("SELECT COUNT(*) AS c FROM users WHERE status = 'pending'").fetchone()["c"]
                total_users = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
                user = self.get_current_user(conn)
                self.send_json(
                    200,
                    {
                        "needs_setup": total_users == 0,
                        "group": {
                            "group_name": settings["group_name"],
                            "max_members": settings["max_members"],
                            "active_members": active_cnt,
                            "pending_members": pending_cnt if (user and user["role"] == "host") else 0,
                            "require_approval": bool(settings["require_approval"]),
                            "secret_enabled": bool(settings["secret_enabled"]),
                            "secret_question": settings["secret_question"] if settings["secret_enabled"] else "",
                        },
                        "user": user,
                    },
                )
                return

            if path == "/api/places/search":
                user = self.require_auth(conn)
                if not user:
                    return
                q = (qs.get("q") or [""])[0].strip()
                creds = load_place_api_creds()
                has_kakao = bool(creds["kakao_key"])
                has_naver = bool(creds["naver_id"] and creds["naver_sec"])
                if not has_kakao and not has_naver:
                    self.send_json(200, {"configured": False, "items": []})
                    return
                if not q:
                    self.send_json(200, {"configured": True, "items": []})
                    return
                try:
                    if has_kakao:
                        items = query_kakao_local(q, creds["kakao_key"], size=6)
                    else:
                        items = query_naver_local(q, creds["naver_id"], creds["naver_sec"], display=5)
                    self.send_json(200, {"configured": True, "items": items})
                except Exception:
                    self.send_json(200, {"configured": True, "items": [], "error": "가게 검색 응답을 불러오지 못했습니다."})
                return

            if path == "/api/members":
                user = self.require_auth(conn)
                if not user:
                    return
                rows = conn.execute(
                    """
                    SELECT u.id, u.username, u.display_name, u.role, u.status, u.color, u.created_at,
                           inv.display_name AS invited_by_name
                    FROM users u
                    LEFT JOIN users inv ON inv.id = u.invited_by
                    WHERE u.status = 'active'
                    ORDER BY CASE WHEN u.role = 'host' THEN 0 ELSE 1 END, u.id ASC
                    """
                ).fetchall()
                self.send_json(200, {"members": [dict(r) for r in rows]})
                return

            if path == "/api/events":
                user = self.require_auth(conn)
                if not user:
                    return
                month = (qs.get("month") or [""])[0].strip()
                if month and re.match(r"^\d{4}-\d{2}$", month):
                    y_int, m_int = map(int, month.split("-"))
                    month_start = f"{y_int:04d}-{m_int:02d}-01"
                    next_m = datetime(y_int + (1 if m_int == 12 else 0), 1 if m_int == 12 else m_int + 1, 1)
                    month_end = (next_m - timedelta(days=1)).strftime("%Y-%m-%d")
                    rows = conn.execute(
                        """
                        SELECT e.*, u.display_name AS creator_name, u.color AS creator_color
                        FROM events e
                        JOIN users u ON u.id = e.created_by
                        WHERE e.event_date <= ?
                          AND (CASE WHEN e.end_date != '' THEN e.end_date ELSE e.event_date END) >= ?
                        ORDER BY e.event_date ASC, e.start_time ASC, e.id ASC
                        """,
                        (month_end, month_start),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT e.*, u.display_name AS creator_name, u.color AS creator_color
                        FROM events e
                        JOIN users u ON u.id = e.created_by
                        ORDER BY e.event_date ASC, e.start_time ASC, e.id ASC
                        """
                    ).fetchall()

                events = [dict(r) for r in rows]
                event_ids = [e["id"] for e in events]

                rsvps_by_event: dict[int, list] = {eid: [] for eid in event_ids}
                comments_count: dict[int, int] = {eid: 0 for eid in event_ids}
                photos_count: dict[int, int] = {eid: 0 for eid in event_ids}

                if event_ids:
                    placeholders = ",".join("?" * len(event_ids))
                    rsvp_rows = conn.execute(
                        f"""
                        SELECT r.event_id, r.user_id, r.status, u.display_name, u.color
                        FROM event_rsvps r
                        JOIN users u ON u.id = r.user_id
                        WHERE r.event_id IN ({placeholders}) AND u.status = 'active'
                        ORDER BY r.updated_at ASC
                        """,
                        event_ids,
                    ).fetchall()
                    for r in rsvp_rows:
                        rsvps_by_event[r["event_id"]].append(dict(r))

                    c_rows = conn.execute(
                        f"""
                        SELECT event_id, COUNT(*) AS cnt
                        FROM event_comments
                        WHERE event_id IN ({placeholders})
                        GROUP BY event_id
                        """,
                        event_ids,
                    ).fetchall()
                    for c in c_rows:
                        comments_count[c["event_id"]] = c["cnt"]

                    p_rows = conn.execute(
                        f"""
                        SELECT event_id, COUNT(*) AS cnt
                        FROM photos
                        WHERE event_id IN ({placeholders})
                        GROUP BY event_id
                        """,
                        event_ids,
                    ).fetchall()
                    for p in p_rows:
                        photos_count[p["event_id"]] = p["cnt"]

                    exp_by_event = {}
                    e_rows = conn.execute(
                        f"""
                        SELECT event_id, amount, paid_by, split_user_ids
                        FROM event_expenses
                        WHERE event_id IN ({placeholders})
                        ORDER BY id ASC
                        """,
                        event_ids,
                    ).fetchall()
                    for er in e_rows:
                        try:
                            sids = [int(x) for x in json.loads(er["split_user_ids"])]
                        except Exception:
                            sids = []
                        exp_by_event.setdefault(er["event_id"], []).append(
                            {"amount": er["amount"], "paid_by": er["paid_by"], "split_user_ids": sids}
                        )

                    paid_by_event = {}
                    sp_rows = conn.execute(
                        f"""
                        SELECT event_id, from_user_id, to_user_id
                        FROM event_settlement_paid
                        WHERE event_id IN ({placeholders})
                        """,
                        event_ids,
                    ).fetchall()
                    for spr in sp_rows:
                        paid_by_event.setdefault(spr["event_id"], set()).add((spr["from_user_id"], spr["to_user_id"]))

                    manual_done_by_event = {}
                    sm_rows = conn.execute(
                        f"SELECT event_id, manual_completed FROM event_settlement_meta WHERE event_id IN ({placeholders})",
                        event_ids,
                    ).fetchall()
                    for smr in sm_rows:
                        manual_done_by_event[smr["event_id"]] = bool(smr["manual_completed"])
                else:
                    exp_by_event = {}
                    paid_by_event = {}
                    manual_done_by_event = {}

                for ev in events:
                    rlist = rsvps_by_event.get(ev["id"], [])
                    ev["rsvps"] = rlist
                    ev["my_rsvp"] = next((r["status"] for r in rlist if r["user_id"] == user["id"]), None)
                    ev["comment_count"] = comments_count.get(ev["id"], 0)
                    ev["photo_count"] = photos_count.get(ev["id"], 0)
                    ev_exps = exp_by_event.get(ev["id"], [])
                    ev["expense_count"] = len(ev_exps)
                    ev["expense_total"] = sum(int(x["amount"]) for x in ev_exps)
                    st_info = compute_event_settlement_status(
                        ev_exps,
                        paid_by_event.get(ev["id"], set()),
                        manual_done_by_event.get(ev["id"], False),
                    )
                    ev["settlement_status"] = st_info["status"]
                    ev["settlement_paid_count"] = st_info["paid_count"]
                    ev["settlement_total_transfers"] = st_info["total_transfers"]
                    ev["is_completed"] = st_info["completed"]
                    ev["manual_completed"] = st_info["manual_completed"]

                self.send_json(200, {"events": events})
                return

            m_comments = re.match(r"^/api/events/(\d+)/comments$", path)
            if m_comments:
                user = self.require_auth(conn)
                if not user:
                    return
                eid = int(m_comments.group(1))
                rows = conn.execute(
                    """
                    SELECT c.id, c.event_id, c.user_id, c.body, c.created_at,
                           u.display_name, u.color
                    FROM event_comments c
                    JOIN users u ON u.id = c.user_id
                    WHERE c.event_id = ?
                    ORDER BY c.id ASC
                    """,
                    (eid,),
                ).fetchall()
                self.send_json(200, {"comments": [dict(r) for r in rows]})
                return

            if path == "/api/availability":
                user = self.require_auth(conn)
                if not user:
                    return
                month = (qs.get("month") or [""])[0].strip()
                if month and re.match(r"^\d{4}-\d{2}$", month):
                    rows = conn.execute(
                        """
                        SELECT a.user_id, a.avail_date, a.status, a.note, u.display_name, u.color
                        FROM availability a
                        JOIN users u ON u.id = a.user_id
                        WHERE a.avail_date LIKE ? AND u.status = 'active'
                        ORDER BY a.avail_date ASC, u.id ASC
                        """,
                        (f"{month}-%",),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT a.user_id, a.avail_date, a.status, a.note, u.display_name, u.color
                        FROM availability a
                        JOIN users u ON u.id = a.user_id
                        WHERE u.status = 'active'
                        ORDER BY a.avail_date ASC, u.id ASC
                        """
                    ).fetchall()
                self.send_json(200, {"availability": [dict(r) for r in rows]})
                return

            if path == "/api/photos":
                user = self.require_auth(conn)
                if not user:
                    return
                event_filter = (qs.get("event_id") or [""])[0].strip()
                base_sql = """
                    SELECT p.id, p.original_name, p.mime_type, p.size_bytes, p.caption,
                           p.taken_date, p.event_id, p.uploaded_by, p.created_at,
                           u.display_name AS uploader_name, u.color AS uploader_color,
                           e.title AS event_title, e.event_date AS event_date
                    FROM photos p
                    JOIN users u ON u.id = p.uploaded_by
                    LEFT JOIN events e ON e.id = p.event_id
                """
                if event_filter == "none":
                    rows = conn.execute(base_sql + " WHERE p.event_id IS NULL ORDER BY p.id DESC").fetchall()
                elif event_filter.isdigit():
                    rows = conn.execute(
                        base_sql + " WHERE p.event_id = ? ORDER BY p.id DESC",
                        (int(event_filter),),
                    ).fetchall()
                else:
                    rows = conn.execute(base_sql + " ORDER BY p.id DESC").fetchall()

                photos = []
                for r in rows:
                    item = dict(r)
                    item["url"] = f"/api/photos/{r['id']}/file"
                    item["download_url"] = f"/api/photos/{r['id']}/download"
                    photos.append(item)

                # Build event folders list with photo counts & latest cover
                folder_rows = conn.execute(
                    """
                    SELECT e.id, e.title, e.event_date, e.end_date, e.category,
                           COUNT(p.id) AS photo_count,
                           MAX(p.id) AS cover_photo_id
                    FROM events e
                    LEFT JOIN photos p ON p.event_id = e.id
                    GROUP BY e.id
                    ORDER BY e.event_date DESC, e.id DESC
                    """
                ).fetchall()
                folders = []
                for f in folder_rows:
                    folders.append(
                        {
                            "id": f["id"],
                            "title": f["title"],
                            "event_date": f["event_date"],
                            "end_date": f["end_date"],
                            "category": f["category"],
                            "photo_count": f["photo_count"],
                            "cover_url": f"/api/photos/{f['cover_photo_id']}/file" if f["cover_photo_id"] else "",
                        }
                    )

                unassigned_row = conn.execute(
                    "SELECT COUNT(*) AS cnt, MAX(id) AS cover_id FROM photos WHERE event_id IS NULL"
                ).fetchone()
                unassigned = {
                    "photo_count": unassigned_row["cnt"],
                    "cover_url": f"/api/photos/{unassigned_row['cover_id']}/file" if unassigned_row["cover_id"] else "",
                }

                self.send_json(200, {"photos": photos, "folders": folders, "unassigned": unassigned})
                return

            if path == "/api/polls":
                user = self.require_auth(conn)
                if not user:
                    return
                poll_rows = conn.execute(
                    """
                    SELECT p.*, u.display_name AS creator_name, u.color AS creator_color,
                           e.title AS event_title, e.event_date AS event_date
                    FROM date_polls p
                    JOIN users u ON u.id = p.created_by
                    LEFT JOIN events e ON e.id = p.event_id
                    ORDER BY CASE WHEN p.status = 'open' THEN 0 ELSE 1 END, p.id DESC
                    """
                ).fetchall()
                polls = [dict(r) for r in poll_rows]
                poll_ids = [p["id"] for p in polls]

                opts_by_poll: dict[int, list] = {pid: [] for pid in poll_ids}
                if poll_ids:
                    ph = ",".join("?" * len(poll_ids))
                    opt_rows = conn.execute(
                        f"SELECT * FROM date_poll_options WHERE poll_id IN ({ph}) ORDER BY CASE WHEN option_date != '' THEN option_date ELSE '9999' END ASC, id ASC",
                        poll_ids,
                    ).fetchall()
                    opt_ids = [o["id"] for o in opt_rows]
                    votes_by_opt: dict[int, list] = {oid: [] for oid in opt_ids}

                    if opt_ids:
                        oph = ",".join("?" * len(opt_ids))
                        v_rows = conn.execute(
                            f"""
                            SELECT v.option_id, v.user_id, u.display_name, u.color
                            FROM date_poll_votes v
                            JOIN users u ON u.id = v.user_id
                            WHERE v.option_id IN ({oph}) AND u.status = 'active'
                            ORDER BY v.created_at ASC
                            """,
                            opt_ids,
                        ).fetchall()
                        for v in v_rows:
                            votes_by_opt[v["option_id"]].append(dict(v))

                    for o in opt_rows:
                        od = dict(o)
                        vlist = votes_by_opt.get(o["id"], [])
                        od["voters"] = vlist
                        od["vote_count"] = len(vlist)
                        od["my_voted"] = any(v["user_id"] == user["id"] for v in vlist)
                        opts_by_poll[o["poll_id"]].append(od)

                for p in polls:
                    olist = opts_by_poll.get(p["id"], [])
                    p["options"] = olist
                    unique_voters = {v["user_id"] for o in olist for v in o["voters"]}
                    p["voter_count"] = len(unique_voters)
                    max_votes = max((o["vote_count"] for o in olist), default=0)
                    for o in olist:
                        o["is_top"] = max_votes > 0 and o["vote_count"] == max_votes

                self.send_json(200, {"polls": polls})
                return

            if path == "/api/expenses":
                user = self.require_auth(conn)
                if not user:
                    return
                raw_eid = (qs.get("event_id") or [""])[0].strip()
                if raw_eid:
                    try:
                        eid = int(raw_eid)
                    except ValueError:
                        self.send_json(400, {"error": "잘못된 약속 ID입니다."})
                        return
                    rows = conn.execute(
                        """
                        SELECT ex.*, p.display_name AS payer_name, p.color AS payer_color,
                               c.display_name AS creator_name
                        FROM event_expenses ex
                        JOIN users p ON p.id = ex.paid_by
                        JOIN users c ON c.id = ex.created_by
                        WHERE ex.event_id = ?
                        ORDER BY ex.id ASC
                        """,
                        (eid,),
                    ).fetchall()
                    expenses = []
                    for r in rows:
                        d = dict(r)
                        try:
                            d["split_user_ids"] = [int(x) for x in json.loads(d["split_user_ids"])]
                        except Exception:
                            d["split_user_ids"] = []
                        expenses.append(d)
                    meta = conn.execute(
                        "SELECT bank_info, manual_completed FROM event_settlement_meta WHERE event_id = ?",
                        (eid,),
                    ).fetchone()
                    paid_rows = conn.execute(
                        "SELECT from_user_id, to_user_id FROM event_settlement_paid WHERE event_id = ?",
                        (eid,),
                    ).fetchall()
                    self.send_json(
                        200,
                        {
                            "event_id": eid,
                            "expenses": expenses,
                            "bank_info": meta["bank_info"] if meta else "",
                            "manual_completed": bool(meta["manual_completed"]) if meta else False,
                            "paid_transfers": [[r["from_user_id"], r["to_user_id"]] for r in paid_rows],
                        },
                    )
                    return

                rows = conn.execute(
                    """
                    SELECT e.id AS event_id, e.title, e.event_date,
                           COUNT(ex.id) AS expense_count,
                           COALESCE(SUM(ex.amount), 0) AS total_amount
                    FROM events e
                    LEFT JOIN event_expenses ex ON ex.event_id = e.id
                    GROUP BY e.id
                    ORDER BY e.event_date DESC, e.id DESC
                    """
                ).fetchall()
                self.send_json(200, {"summaries": [dict(r) for r in rows]})
                return

            m_photo_file = re.match(r"^/api/photos/(\d+)/(file|download)$", path)
            if m_photo_file:
                user = self.require_auth(conn)
                if not user:
                    return
                pid = int(m_photo_file.group(1))
                mode = m_photo_file.group(2)
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (pid,)).fetchone()
                if not row:
                    self.send_json(404, {"error": "사진을 찾을 수 없습니다."})
                    return
                full_path = os.path.abspath(os.path.join(UPLOADS_DIR, row["filename"]))
                if not full_path.startswith(os.path.abspath(UPLOADS_DIR)) or not os.path.isfile(full_path):
                    self.send_json(404, {"error": "사진 파일이 존재하지 않습니다."})
                    return
                with open(full_path, "rb") as f:
                    raw = f.read()
                self.send_response(200)
                self.send_header("Content-Type", row["mime_type"])
                self.send_header("Content-Length", str(len(raw)))
                if mode == "download":
                    safe_name = row["original_name"].replace('"', "").replace("\r", "").replace("\n", "") or f"photo_{pid}.jpg"
                    encoded_name = quote(safe_name)
                    self.send_header("Content-Disposition", f"attachment; filename=\"photo_{pid}{os.path.splitext(row['filename'])[1]}\"; filename*=UTF-8''{encoded_name}")
                    self.send_header("Cache-Control", "no-store")
                else:
                    self.send_header("Cache-Control", "private, max-age=86400")
                self.end_headers()
                self.wfile.write(raw)
                return

            if path == "/api/admin/overview":
                user = self.require_host(conn)
                if not user:
                    return
                settings = conn.execute("SELECT * FROM group_settings WHERE id = 1").fetchone()
                invites = conn.execute(
                    """
                    SELECT i.*, u.display_name AS creator_name
                    FROM invite_codes i
                    JOIN users u ON u.id = i.created_by
                    ORDER BY i.id DESC
                    """
                ).fetchall()
                members = conn.execute(
                    """
                    SELECT u.id, u.username, u.display_name, u.role, u.status, u.color,
                           u.invite_code_used, u.created_at, inv.display_name AS invited_by_name
                    FROM users u
                    LEFT JOIN users inv ON inv.id = u.invited_by
                    WHERE u.status IN ('active', 'pending')
                    ORDER BY CASE WHEN u.status = 'pending' THEN 0 ELSE 1 END,
                             CASE WHEN u.role = 'host' THEN 0 ELSE 1 END,
                             u.id ASC
                    """
                ).fetchall()
                creds = load_place_api_creds()
                kkey = creds["kakao_key"]
                configured = bool(kkey or (creds["naver_id"] and creds["naver_sec"]))
                masked = (kkey[:4] + "****") if len(kkey) > 4 else ("****" if configured else "")
                self.send_json(
                    200,
                    {
                        "settings": {
                            "group_name": settings["group_name"],
                            "max_members": settings["max_members"],
                            "require_approval": bool(settings["require_approval"]),
                            "secret_enabled": bool(settings["secret_enabled"]),
                            "secret_question": settings["secret_question"],
                        },
                        "place_api": {
                            "configured": configured,
                            "key_preview": masked,
                        },
                        "invites": [dict(r) for r in invites],
                        "members": [dict(r) for r in members],
                    },
                )
                return

            self.send_json(404, {"error": "API endpoint not found"})
        finally:
            conn.close()

    # ------------------------------------------------------------------ POST API
    def handle_api_post(self, path: str):
        data = self.read_json()
        if data is None:
            self.send_json(400, {"error": "잘못된 JSON 요청입니다."})
            return

        conn = get_conn()
        try:
            if path == "/api/auth/setup":
                total_users = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
                if total_users > 0:
                    self.send_json(403, {"error": "이미 방장 계정이 개설되어 있습니다. 로그인하거나 초대 코드로 가입해 주세요."})
                    return

                display_name = str(data.get("display_name", "")).strip()
                username = str(data.get("username", "")).strip().lower()
                password = str(data.get("password", ""))
                first_code = str(data.get("invite_code", "")).strip().upper()

                errors = {}
                if not display_name or len(display_name) > 20:
                    errors["display_name"] = "캘린더에 표시할 이름(별명)을 1~20자로 입력해 주세요."
                if not USERNAME_RE.match(username):
                    errors["username"] = "아이디는 영문 소문자·숫자·밑줄(_) 3~24자로 입력해 주세요."
                if len(password) < 4:
                    errors["password"] = "비밀번호는 4자 이상으로 설정해 주세요."
                if first_code and not re.match(r"^[A-Z0-9-]{4,24}$", first_code):
                    errors["invite_code"] = "초대 코드는 영문 대문자·숫자·하이픈 4~24자로 입력해 주세요."
                if errors:
                    self.send_json(400, {"error": "입력 항목을 확인해 주세요.", "fields": errors})
                    return

                now = utc_now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO users (username, display_name, password_hash, role, status, color, invite_code_used, created_at)
                    VALUES (?, ?, ?, 'host', 'active', ?, 'FOUNDER', ?)
                    """,
                    (username, display_name, hash_secret(password), MEMBER_COLORS[0], now),
                )
                host_id = cur.lastrowid

                if first_code:
                    conn.execute(
                        """
                        INSERT INTO invite_codes (code, label, max_uses, uses_count, expires_at, revoked, created_by, created_at)
                        VALUES (?, ?, 9, 0, NULL, 0, ?, ?)
                        """,
                        (first_code, "첫 친구 초대 코드", host_id, now),
                    )

                token = secrets.token_urlsafe(32)
                exp = (datetime.utcnow() + timedelta(days=SESSION_DAYS)).replace(microsecond=0).isoformat() + "Z"
                conn.execute(
                    "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                    (token, host_id, exp, now),
                )
                conn.commit()
                self.send_json(
                    201,
                    {
                        "user": {
                            "id": host_id,
                            "username": username,
                            "display_name": display_name,
                            "role": "host",
                            "status": "active",
                            "color": MEMBER_COLORS[0],
                        }
                    },
                    extra_headers=[("Set-Cookie", self.make_session_cookie(token))],
                )
                return

            if path == "/api/auth/login":
                username = str(data.get("username", "")).strip().lower()
                password = str(data.get("password", ""))
                if not username or not password:
                    self.send_json(400, {"error": "아이디와 비밀번호를 모두 입력해 주세요."})
                    return

                row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
                if not row or not verify_secret(password, row["password_hash"]):
                    self.send_json(401, {"error": "아이디 또는 비밀번호가 맞지 않습니다."})
                    return
                if row["status"] == "pending":
                    self.send_json(403, {"error": "방장의 가입 승인을 기다리고 있어요. 승인 후 로그인할 수 있습니다."})
                    return
                if row["status"] != "active":
                    self.send_json(403, {"error": "현재 접근할 수 없는 계정입니다."})
                    return

                token = secrets.token_urlsafe(32)
                now = utc_now_iso()
                exp = (datetime.utcnow() + timedelta(days=SESSION_DAYS)).replace(microsecond=0).isoformat() + "Z"
                conn.execute(
                    "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                    (token, row["id"], exp, now),
                )
                conn.commit()
                self.send_json(
                    200,
                    {
                        "user": {
                            "id": row["id"],
                            "username": row["username"],
                            "display_name": row["display_name"],
                            "role": row["role"],
                            "status": row["status"],
                            "color": row["color"],
                        }
                    },
                    extra_headers=[("Set-Cookie", self.make_session_cookie(token))],
                )
                return

            if path == "/api/auth/register":
                invite_code = str(data.get("invite_code", "")).strip().upper()
                username = str(data.get("username", "")).strip().lower()
                display_name = str(data.get("display_name", "")).strip()
                password = str(data.get("password", ""))
                secret_answer = str(data.get("secret_answer", "")).strip().lower()

                errors = {}
                if not invite_code:
                    errors["invite_code"] = "친구에게 받은 초대 코드를 입력해 주세요."
                if not USERNAME_RE.match(username):
                    errors["username"] = "아이디는 영문 소문자·숫자·밑줄(_) 3~24자로 입력해 주세요."
                if not display_name or len(display_name) > 20:
                    errors["display_name"] = "캘린더에 표시할 이름(별명)을 1~20자로 입력해 주세요."
                if len(password) < 4:
                    errors["password"] = "비밀번호는 4자 이상으로 설정해 주세요."
                if errors:
                    self.send_json(400, {"error": "입력 항목을 확인해 주세요.", "fields": errors})
                    return

                settings = conn.execute("SELECT * FROM group_settings WHERE id = 1").fetchone()

                # 1. Check capacity (<= max_members, default 10)
                total_used_slots = conn.execute(
                    "SELECT COUNT(*) AS c FROM users WHERE status IN ('active', 'pending')"
                ).fetchone()["c"]
                if total_used_slots >= settings["max_members"]:
                    self.send_json(
                        403,
                        {
                            "error": f"이 모임은 정원({settings['max_members']}명)이 가득 차서 더 이상 가입할 수 없습니다."
                        },
                    )
                    return

                # 2. Check invite code
                inv = conn.execute("SELECT * FROM invite_codes WHERE UPPER(code) = ?", (invite_code,)).fetchone()
                if not inv:
                    self.send_json(
                        400,
                        {"error": "유효하지 않은 초대 코드입니다.", "fields": {"invite_code": "초대 코드를 다시 확인해 주세요."}},
                    )
                    return
                if inv["revoked"]:
                    self.send_json(
                        400,
                        {"error": "회수된 초대 코드입니다.", "fields": {"invite_code": "방장이 사용 중지한 초대 코드입니다."}},
                    )
                    return
                if inv["uses_count"] >= inv["max_uses"]:
                    self.send_json(
                        400,
                        {"error": "이미 사용 횟수를 모두 소진한 초대 코드입니다.", "fields": {"invite_code": "새 초대 코드를 요청해 주세요."}},
                    )
                    return
                exp_dt = parse_iso(inv["expires_at"])
                if exp_dt and exp_dt < datetime.utcnow():
                    self.send_json(
                        400,
                        {"error": "만료된 초대 코드입니다.", "fields": {"invite_code": "유효기간이 지난 초대 코드입니다."}},
                    )
                    return

                # 3. Optional group secret question check
                if settings["secret_enabled"]:
                    if not secret_answer or not verify_secret(secret_answer, settings["secret_answer_hash"]):
                        self.send_json(
                            400,
                            {
                                "error": "우리 모임 비밀 질문의 답이 맞지 않습니다.",
                                "fields": {"secret_answer": "친구들만 아는 정답을 정확히 입력해 주세요."},
                            },
                        )
                        return

                # 4. Duplicate username check
                exists = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
                if exists:
                    self.send_json(
                        400,
                        {"error": "이미 사용 중인 아이디입니다.", "fields": {"username": "다른 아이디를 입력해 주세요."}},
                    )
                    return

                color = MEMBER_COLORS[total_used_slots % len(MEMBER_COLORS)]
                status = "pending" if settings["require_approval"] else "active"
                now = utc_now_iso()

                cur = conn.execute(
                    """
                    INSERT INTO users (username, display_name, password_hash, role, status, color, invited_by, invite_code_used, created_at)
                    VALUES (?, ?, ?, 'member', ?, ?, ?, ?, ?)
                    """,
                    (username, display_name, hash_secret(password), status, color, inv["created_by"], inv["code"], now),
                )
                new_user_id = cur.lastrowid

                conn.execute(
                    "UPDATE invite_codes SET uses_count = uses_count + 1 WHERE id = ?",
                    (inv["id"],),
                )

                if status == "pending":
                    conn.commit()
                    self.send_json(
                        201,
                        {
                            "pending": True,
                            "message": "가입 신청이 완료되었습니다. 방장이 승인하면 바로 로그인할 수 있어요.",
                        },
                    )
                    return

                token = secrets.token_urlsafe(32)
                exp = (datetime.utcnow() + timedelta(days=SESSION_DAYS)).replace(microsecond=0).isoformat() + "Z"
                conn.execute(
                    "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                    (token, new_user_id, exp, now),
                )
                conn.commit()
                self.send_json(
                    201,
                    {
                        "pending": False,
                        "user": {
                            "id": new_user_id,
                            "username": username,
                            "display_name": display_name,
                            "role": "member",
                            "status": "active",
                            "color": color,
                        },
                    },
                    extra_headers=[("Set-Cookie", self.make_session_cookie(token))],
                )
                return

            if path == "/api/auth/logout":
                token = self.get_session_token()
                if token:
                    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                    conn.commit()
                self.send_json(200, {"ok": True}, extra_headers=[("Set-Cookie", self.clear_session_cookie())])
                return

            if path == "/api/events":
                user = self.require_auth(conn)
                if not user:
                    return
                title = str(data.get("title", "")).strip()
                event_date = str(data.get("event_date", "")).strip()
                end_date = str(data.get("end_date", "")).strip()
                start_time = str(data.get("start_time", "")).strip()
                end_time = str(data.get("end_time", "")).strip()
                location = str(data.get("location", "")).strip()
                location_address = str(data.get("location_address", "")).strip()[:200]
                location_url = str(data.get("location_url", "")).strip()[:400]
                if location_url and not (location_url.startswith("http://") or location_url.startswith("https://")):
                    location_url = ""
                category = str(data.get("category", "meal")).strip()
                status = str(data.get("status", "confirmed")).strip()
                notes = str(data.get("notes", "")).strip()

                errors = {}
                if not title or len(title) > 80:
                    errors["title"] = "약속 이름을 1~80자로 입력해 주세요."
                if not DATE_RE.match(event_date):
                    errors["event_date"] = "시작 날짜를 선택해 주세요."
                if end_date:
                    if not DATE_RE.match(end_date):
                        errors["end_date"] = "종료 날짜 형식이 올바르지 않습니다."
                    elif DATE_RE.match(event_date) and end_date < event_date:
                        errors["end_date"] = "종료 날짜는 시작 날짜 이후여야 합니다."
                    elif end_date == event_date:
                        end_date = ""
                if start_time and not TIME_RE.match(start_time):
                    errors["start_time"] = "시작 시간 형식이 올바르지 않습니다."
                if end_time and not TIME_RE.match(end_time):
                    errors["end_time"] = "종료 시간 형식이 올바르지 않습니다."
                if category not in ("meal", "trip", "activity", "drinks", "other"):
                    category = "other"
                if status not in ("confirmed", "tentative"):
                    status = "confirmed"
                if errors:
                    self.send_json(400, {"error": "입력 항목을 확인해 주세요.", "fields": errors})
                    return

                now = utc_now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO events (title, event_date, end_date, start_time, end_time, location, location_address, location_url, category, status, notes, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (title, event_date, end_date, start_time, end_time, location, location_address, location_url, category, status, notes, user["id"], now, now),
                )
                eid = cur.lastrowid
                conn.execute(
                    "INSERT INTO event_rsvps (event_id, user_id, status, updated_at) VALUES (?, ?, 'going', ?)",
                    (eid, user["id"], now),
                )
                conn.commit()
                self.send_json(201, {"id": eid})
                return

            m_rsvp = re.match(r"^/api/events/(\d+)/rsvp$", path)
            if m_rsvp:
                user = self.require_auth(conn)
                if not user:
                    return
                eid = int(m_rsvp.group(1))
                status = str(data.get("status", "")).strip()
                if status not in ("going", "maybe", "declined"):
                    self.send_json(400, {"error": "올바른 참석 상태가 아닙니다."})
                    return
                ev = conn.execute("SELECT id FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                now = utc_now_iso()
                conn.execute(
                    """
                    INSERT INTO event_rsvps (event_id, user_id, status, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at
                    """,
                    (eid, user["id"], status, now),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "status": status})
                return

            m_comment = re.match(r"^/api/events/(\d+)/comments$", path)
            if m_comment:
                user = self.require_auth(conn)
                if not user:
                    return
                eid = int(m_comment.group(1))
                body = str(data.get("body", "")).strip()
                if not body or len(body) > 300:
                    self.send_json(400, {"error": "메모는 1~300자로 입력해 주세요."})
                    return
                ev = conn.execute("SELECT id FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                now = utc_now_iso()
                cur = conn.execute(
                    "INSERT INTO event_comments (event_id, user_id, body, created_at) VALUES (?, ?, ?, ?)",
                    (eid, user["id"], body, now),
                )
                conn.commit()
                self.send_json(
                    201,
                    {
                        "comment": {
                            "id": cur.lastrowid,
                            "event_id": eid,
                            "user_id": user["id"],
                            "body": body,
                            "created_at": now,
                            "display_name": user["display_name"],
                            "color": user["color"],
                        }
                    },
                )
                return

            if path == "/api/availability":
                user = self.require_auth(conn)
                if not user:
                    return
                avail_date = str(data.get("date", "")).strip()
                status = str(data.get("status", "free")).strip()
                note = str(data.get("note", "")).strip()[:80]
                if not DATE_RE.match(avail_date):
                    self.send_json(400, {"error": "올바른 날짜 형식이 아닙니다."})
                    return
                if status == "clear":
                    conn.execute(
                        "DELETE FROM availability WHERE user_id = ? AND avail_date = ?",
                        (user["id"], avail_date),
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True, "status": "clear"})
                    return
                if status not in ("free", "busy"):
                    self.send_json(400, {"error": "상태는 free, busy, clear 중 하나여야 합니다."})
                    return
                now = utc_now_iso()
                conn.execute(
                    """
                    INSERT INTO availability (user_id, avail_date, status, note, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, avail_date) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at
                    """,
                    (user["id"], avail_date, status, note, now),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "status": status})
                return

            if path == "/api/polls":
                user = self.require_auth(conn)
                if not user:
                    return
                poll_type = str(data.get("poll_type", "date")).strip()
                if poll_type not in ("date", "restaurant", "schedule"):
                    poll_type = "date"
                title = str(data.get("title", "")).strip()[:80]
                notes = str(data.get("notes", "")).strip()[:300]
                raw_options = data.get("options") or []
                raw_eid = data.get("event_id")
                linked_event_id = None
                if raw_eid not in (None, "", "none"):
                    try:
                        eid_int = int(raw_eid)
                        if conn.execute("SELECT id FROM events WHERE id = ?", (eid_int,)).fetchone():
                            linked_event_id = eid_int
                    except (TypeError, ValueError):
                        pass

                if not title:
                    self.send_json(400, {"error": "투표 제목을 입력해 주세요."})
                    return
                if not isinstance(raw_options, list) or len(raw_options) < 2:
                    self.send_json(400, {"error": "후보를 2개 이상 추가해 주세요."})
                    return

                clean_options = []
                for item in raw_options[:10]:
                    if not isinstance(item, dict):
                        continue
                    if poll_type == "date":
                        od = str(item.get("option_date", "")).strip()
                        ed = str(item.get("end_date", "")).strip()
                        lbl = str(item.get("label", "")).strip()[:40]
                        if not DATE_RE.match(od):
                            continue
                        if ed and (not DATE_RE.match(ed) or ed < od):
                            ed = ""
                        clean_options.append((od, ed, lbl, "", ""))
                    else:
                        lbl = str(item.get("label", "")).strip()[:60]
                        note = str(item.get("note", "")).strip()[:80]
                        url = str(item.get("url", "")).strip()[:300]
                        if url and not (url.startswith("http://") or url.startswith("https://")):
                            url = "https://" + url
                        if not lbl:
                            continue
                        clean_options.append(("", "", lbl, note, url))

                if len(clean_options) < 2:
                    if poll_type == "date":
                        msg = "유효한 후보 날짜를 2개 이상 선택해 주세요."
                    elif poll_type == "restaurant":
                        msg = "후보 식당을 2곳 이상 입력해 주세요."
                    else:
                        msg = "후보 일정을 2개 이상 입력해 주세요."
                    self.send_json(400, {"error": msg})
                    return

                now = utc_now_iso()
                cur = conn.execute(
                    "INSERT INTO date_polls (poll_type, title, notes, status, event_id, created_by, created_at) VALUES (?, ?, ?, 'open', ?, ?, ?)",
                    (poll_type, title, notes, linked_event_id, user["id"], now),
                )
                pid = cur.lastrowid
                for od, ed, lbl, note, url in clean_options:
                    conn.execute(
                        "INSERT INTO date_poll_options (poll_id, option_date, end_date, label, note, url) VALUES (?, ?, ?, ?, ?, ?)",
                        (pid, od, ed, lbl, note, url),
                    )
                conn.commit()
                self.send_json(201, {"id": pid})
                return

            m_poll_vote = re.match(r"^/api/polls/(\d+)/vote$", path)
            if m_poll_vote:
                user = self.require_auth(conn)
                if not user:
                    return
                pid = int(m_poll_vote.group(1))
                try:
                    option_id = int(data.get("option_id"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "투표할 날짜를 선택해 주세요."})
                    return

                poll = conn.execute("SELECT * FROM date_polls WHERE id = ?", (pid,)).fetchone()
                if not poll:
                    self.send_json(404, {"error": "투표를 찾을 수 없습니다."})
                    return
                if poll["status"] != "open":
                    self.send_json(400, {"error": "이미 마감된 투표입니다."})
                    return
                opt = conn.execute(
                    "SELECT id FROM date_poll_options WHERE id = ? AND poll_id = ?",
                    (option_id, pid),
                ).fetchone()
                if not opt:
                    self.send_json(404, {"error": "후보 날짜를 찾을 수 없습니다."})
                    return

                existing = conn.execute(
                    "SELECT 1 FROM date_poll_votes WHERE option_id = ? AND user_id = ?",
                    (option_id, user["id"]),
                ).fetchone()
                if existing:
                    conn.execute(
                        "DELETE FROM date_poll_votes WHERE option_id = ? AND user_id = ?",
                        (option_id, user["id"]),
                    )
                    voted = False
                else:
                    conn.execute(
                        "INSERT INTO date_poll_votes (option_id, user_id, created_at) VALUES (?, ?, ?)",
                        (option_id, user["id"], utc_now_iso()),
                    )
                    voted = True
                conn.commit()
                self.send_json(200, {"ok": True, "voted": voted})
                return

            m_poll_confirm = re.match(r"^/api/polls/(\d+)/confirm$", path)
            if m_poll_confirm:
                user = self.require_auth(conn)
                if not user:
                    return
                pid = int(m_poll_confirm.group(1))
                try:
                    option_id = int(data.get("option_id"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "확정할 날짜를 선택해 주세요."})
                    return

                poll = conn.execute("SELECT * FROM date_polls WHERE id = ?", (pid,)).fetchone()
                if not poll:
                    self.send_json(404, {"error": "투표를 찾을 수 없습니다."})
                    return
                if poll["created_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "투표 작성자 또는 방장만 확정할 수 있습니다."})
                    return
                if poll["status"] != "open":
                    self.send_json(400, {"error": "이미 확정된 투표입니다."})
                    return

                opt = conn.execute(
                    "SELECT * FROM date_poll_options WHERE id = ? AND poll_id = ?",
                    (option_id, pid),
                ).fetchone()
                if not opt:
                    self.send_json(404, {"error": "후보 날짜를 찾을 수 없습니다."})
                    return

                now = utc_now_iso()
                if poll["poll_type"] in ("restaurant", "schedule"):
                    is_rest = poll["poll_type"] == "restaurant"
                    confirmed_eid = poll["event_id"]
                    if confirmed_eid:
                        ev_row = conn.execute("SELECT id, location, notes FROM events WHERE id = ?", (confirmed_eid,)).fetchone()
                        if ev_row:
                            prefix = "확정 식당" if is_rest else "확정 일정"
                            extra_line = f"{prefix}: {opt['label']}"
                            if opt["note"]:
                                extra_line += f" ({opt['note']})"
                            if opt["url"]:
                                extra_line += f"\n{opt['url']}"
                            new_notes = (ev_row["notes"] + "\n" + extra_line).strip() if ev_row["notes"] else extra_line
                            if is_rest:
                                conn.execute(
                                    "UPDATE events SET location = ?, location_address = ?, location_url = ?, notes = ?, updated_at = ? WHERE id = ?",
                                    (opt["label"], opt["note"], opt["url"], new_notes, now, confirmed_eid),
                                )
                            else:
                                conn.execute(
                                    "UPDATE events SET notes = ?, updated_at = ? WHERE id = ?",
                                    (new_notes, now, confirmed_eid),
                                )
                    conn.execute(
                        "UPDATE date_polls SET status = 'closed', confirmed_event_id = ?, confirmed_option_id = ? WHERE id = ?",
                        (confirmed_eid, option_id, pid),
                    )
                    conn.commit()
                    self.send_json(
                        200,
                        {
                            "ok": True,
                            "poll_type": poll["poll_type"],
                            "event_id": confirmed_eid,
                            "confirmed_label": opt["label"],
                        },
                    )
                    return

                note_parts = []
                opt_end = opt["end_date"] if (opt["end_date"] and opt["end_date"] > opt["option_date"]) else ""
                if opt["label"]:
                    note_parts.append(opt["label"])
                if poll["notes"]:
                    note_parts.append(poll["notes"])
                ev_notes = "\n".join(note_parts)

                cur = conn.execute(
                    """
                    INSERT INTO events (title, event_date, end_date, start_time, end_time, location, category, status, notes, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, '', '', '', 'trip', 'confirmed', ?, ?, ?, ?)
                    """,
                    (poll["title"], opt["option_date"], opt_end, ev_notes, user["id"], now, now),
                )
                eid = cur.lastrowid

                # Mark all voters for this winning option (and confirmer) as going
                voters = conn.execute(
                    "SELECT user_id FROM date_poll_votes WHERE option_id = ?",
                    (option_id,),
                ).fetchall()
                going_ids = {r["user_id"] for r in voters}
                going_ids.add(user["id"])
                for uid in going_ids:
                    conn.execute(
                        "INSERT OR IGNORE INTO event_rsvps (event_id, user_id, status, updated_at) VALUES (?, ?, 'going', ?)",
                        (eid, uid, now),
                    )

                conn.execute(
                    "UPDATE date_polls SET status = 'closed', confirmed_event_id = ?, confirmed_option_id = ? WHERE id = ?",
                    (eid, option_id, pid),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "poll_type": "date", "event_id": eid, "event_date": opt["option_date"]})
                return

            if path == "/api/admin/invites":
                user = self.require_host(conn)
                if not user:
                    return
                label = str(data.get("label", "")).strip()[:40] or "친구 초대 코드"
                custom_code = str(data.get("code", "")).strip().upper()
                try:
                    max_uses = int(data.get("max_uses", 1))
                except (TypeError, ValueError):
                    max_uses = 1
                max_uses = max(1, min(10, max_uses))

                try:
                    expires_days = int(data.get("expires_days", 7))
                except (TypeError, ValueError):
                    expires_days = 7

                if custom_code:
                    if not re.match(r"^[A-Z0-9-]{4,24}$", custom_code):
                        self.send_json(400, {"error": "커스텀 코드는 영문 대문자·숫자·하이픈 4~24자로 입력해 주세요."})
                        return
                    code = custom_code
                else:
                    code = generate_invite_code()

                exists = conn.execute("SELECT id FROM invite_codes WHERE UPPER(code) = ?", (code,)).fetchone()
                if exists:
                    self.send_json(400, {"error": "이미 같은 초대 코드가 존재합니다."})
                    return

                expires_at = None
                if expires_days > 0:
                    expires_at = (datetime.utcnow() + timedelta(days=expires_days)).replace(microsecond=0).isoformat() + "Z"

                now = utc_now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO invite_codes (code, label, max_uses, uses_count, expires_at, revoked, created_by, created_at)
                    VALUES (?, ?, ?, 0, ?, 0, ?, ?)
                    """,
                    (code, label, max_uses, expires_at, user["id"], now),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid, "code": code})
                return

            m_revoke = re.match(r"^/api/admin/invites/(\d+)/revoke$", path)
            if m_revoke:
                user = self.require_host(conn)
                if not user:
                    return
                iid = int(m_revoke.group(1))
                conn.execute("UPDATE invite_codes SET revoked = 1 WHERE id = ?", (iid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_approve = re.match(r"^/api/admin/members/(\d+)/approve$", path)
            if m_approve:
                user = self.require_host(conn)
                if not user:
                    return
                mid = int(m_approve.group(1))
                conn.execute("UPDATE users SET status = 'active' WHERE id = ? AND status = 'pending'", (mid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_remove = re.match(r"^/api/admin/members/(\d+)/remove$", path)
            if m_remove:
                user = self.require_host(conn)
                if not user:
                    return
                mid = int(m_remove.group(1))
                if mid == user["id"]:
                    self.send_json(400, {"error": "방장 본인 계정은 삭제할 수 없습니다."})
                    return
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (mid,))
                conn.execute("DELETE FROM users WHERE id = ?", (mid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path == "/api/expenses":
                user = self.require_auth(conn)
                if not user:
                    return
                try:
                    eid = int(data.get("event_id"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "연결할 약속을 선택해 주세요."})
                    return
                ev = conn.execute("SELECT id FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                title = str(data.get("title", "")).strip()[:60]
                if not title:
                    self.send_json(400, {"error": "항목 이름을 입력해 주세요. (예: 1차 고기, 술)"})
                    return
                try:
                    amount = int(data.get("amount"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "금액을 숫자로 입력해 주세요."})
                    return
                if amount <= 0 or amount > 100_000_000:
                    self.send_json(400, {"error": "금액은 1원 ~ 1억원 사이로 입력해 주세요."})
                    return
                try:
                    paid_by = int(data.get("paid_by"))
                except (TypeError, ValueError):
                    paid_by = user["id"]
                payer = conn.execute("SELECT id FROM users WHERE id = ? AND status = 'active'", (paid_by,)).fetchone()
                if not payer:
                    self.send_json(400, {"error": "결제한 멤버를 선택해 주세요."})
                    return
                raw_splits = data.get("split_user_ids")
                if not isinstance(raw_splits, list):
                    self.send_json(400, {"error": "나눌 사람을 1명 이상 선택해 주세요."})
                    return
                active_ids = {
                    r["id"]
                    for r in conn.execute("SELECT id FROM users WHERE status = 'active'").fetchall()
                }
                split_ids = []
                for uid in raw_splits:
                    try:
                        uid_int = int(uid)
                    except (TypeError, ValueError):
                        continue
                    if uid_int in active_ids and uid_int not in split_ids:
                        split_ids.append(uid_int)
                if not split_ids:
                    self.send_json(400, {"error": "나눌 사람을 1명 이상 선택해 주세요."})
                    return
                now = utc_now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO event_expenses (event_id, title, amount, paid_by, split_user_ids, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (eid, title, amount, paid_by, json.dumps(split_ids), user["id"], now),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid})
                return

            if path == "/api/expenses/toggle-paid":
                user = self.require_auth(conn)
                if not user:
                    return
                try:
                    eid = int(data.get("event_id"))
                    from_uid = int(data.get("from_user_id"))
                    to_uid = int(data.get("to_user_id"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "송금 정보가 올바르지 않습니다."})
                    return
                if user["id"] != from_uid:
                    self.send_json(403, {"error": "송금하는 본인만 체크할 수 있습니다."})
                    return
                existing = conn.execute(
                    "SELECT 1 FROM event_settlement_paid WHERE event_id = ? AND from_user_id = ? AND to_user_id = ?",
                    (eid, from_uid, to_uid),
                ).fetchone()
                if existing:
                    conn.execute(
                        "DELETE FROM event_settlement_paid WHERE event_id = ? AND from_user_id = ? AND to_user_id = ?",
                        (eid, from_uid, to_uid),
                    )
                    paid = False
                else:
                    conn.execute(
                        "INSERT INTO event_settlement_paid (event_id, from_user_id, to_user_id, paid_at) VALUES (?, ?, ?, ?)",
                        (eid, from_uid, to_uid, utc_now_iso()),
                    )
                    paid = True
                conn.commit()
                # Check if all transfers for this event are now complete
                exp_rows = conn.execute(
                    "SELECT amount, paid_by, split_user_ids FROM event_expenses WHERE event_id = ? ORDER BY id ASC",
                    (eid,),
                ).fetchall()
                exps_parsed = []
                for er in exp_rows:
                    try:
                        sids = [int(x) for x in json.loads(er["split_user_ids"])]
                    except Exception:
                        sids = []
                    exps_parsed.append({"amount": er["amount"], "paid_by": er["paid_by"], "split_user_ids": sids})
                paid_set = {
                    (r["from_user_id"], r["to_user_id"])
                    for r in conn.execute(
                        "SELECT from_user_id, to_user_id FROM event_settlement_paid WHERE event_id = ?",
                        (eid,),
                    ).fetchall()
                }
                meta_row = conn.execute(
                    "SELECT manual_completed FROM event_settlement_meta WHERE event_id = ?",
                    (eid,),
                ).fetchone()
                st_info = compute_event_settlement_status(
                    exps_parsed,
                    paid_set,
                    bool(meta_row["manual_completed"]) if meta_row else False,
                )
                self.send_json(
                    200,
                    {
                        "ok": True,
                        "paid": paid,
                        "completed": st_info["completed"],
                        "paid_count": st_info["paid_count"],
                        "total_transfers": st_info["total_transfers"],
                    },
                )
                return

            if path == "/api/expenses/toggle-complete":
                user = self.require_auth(conn)
                if not user:
                    return
                try:
                    eid = int(data.get("event_id"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "약속을 선택해 주세요."})
                    return
                ev = conn.execute("SELECT id FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                row = conn.execute(
                    "SELECT manual_completed FROM event_settlement_meta WHERE event_id = ?",
                    (eid,),
                ).fetchone()
                new_val = 0 if (row and row["manual_completed"]) else 1
                now = utc_now_iso()
                conn.execute(
                    """
                    INSERT INTO event_settlement_meta (event_id, bank_info, manual_completed, updated_at)
                    VALUES (?, '', ?, ?)
                    ON CONFLICT(event_id) DO UPDATE SET manual_completed = excluded.manual_completed, updated_at = excluded.updated_at
                    """,
                    (eid, new_val, now),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "manual_completed": bool(new_val)})
                return

            self.send_json(404, {"error": "API endpoint not found"})
        finally:
            conn.close()

    # ------------------------------------------------------------------ PUT API
    def handle_api_put(self, path: str):
        data = self.read_json()
        if data is None:
            self.send_json(400, {"error": "잘못된 JSON 요청입니다."})
            return

        conn = get_conn()
        try:
            m_ev = re.match(r"^/api/events/(\d+)$", path)
            if m_ev:
                user = self.require_auth(conn)
                if not user:
                    return
                eid = int(m_ev.group(1))
                ev = conn.execute("SELECT * FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                if ev["created_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "약속 작성자 또는 방장만 수정할 수 있습니다."})
                    return

                title = str(data.get("title", ev["title"])).strip()
                event_date = str(data.get("event_date", ev["event_date"])).strip()
                end_date = str(data.get("end_date", ev["end_date"])).strip()
                start_time = str(data.get("start_time", ev["start_time"])).strip()
                end_time = str(data.get("end_time", ev["end_time"])).strip()
                location = str(data.get("location", ev["location"])).strip()
                location_address = str(data.get("location_address", ev["location_address"] if "location_address" in ev.keys() else "")).strip()[:200]
                location_url = str(data.get("location_url", ev["location_url"] if "location_url" in ev.keys() else "")).strip()[:400]
                if location_url and not (location_url.startswith("http://") or location_url.startswith("https://")):
                    location_url = ""
                category = str(data.get("category", ev["category"])).strip()
                status = str(data.get("status", ev["status"])).strip()
                notes = str(data.get("notes", ev["notes"])).strip()

                if not title or not DATE_RE.match(event_date):
                    self.send_json(400, {"error": "약속 이름과 시작 날짜를 확인해 주세요."})
                    return
                if end_date:
                    if not DATE_RE.match(end_date) or end_date < event_date:
                        self.send_json(400, {"error": "종료 날짜는 시작 날짜 이후여야 합니다.", "fields": {"end_date": "시작 날짜 이후로 선택해 주세요."}})
                        return
                    if end_date == event_date:
                        end_date = ""
                if category not in ("meal", "trip", "activity", "drinks", "other"):
                    category = "other"
                if status not in ("confirmed", "tentative"):
                    status = "confirmed"

                conn.execute(
                    """
                    UPDATE events
                    SET title = ?, event_date = ?, end_date = ?, start_time = ?, end_time = ?, location = ?,
                        location_address = ?, location_url = ?, category = ?, status = ?, notes = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (title, event_date, end_date, start_time, end_time, location, location_address, location_url, category, status, notes, utc_now_iso(), eid),
                )
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_photo_put = re.match(r"^/api/photos/(\d+)$", path)
            if m_photo_put:
                user = self.require_auth(conn)
                if not user:
                    return
                pid = int(m_photo_put.group(1))
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (pid,)).fetchone()
                if not row:
                    self.send_json(404, {"error": "사진을 찾을 수 없습니다."})
                    return
                if row["uploaded_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "올린 사람 또는 방장만 수정할 수 있습니다."})
                    return
                raw_eid = data.get("event_id")
                new_event_id = None
                if raw_eid not in (None, "", "none"):
                    try:
                        eid_int = int(raw_eid)
                        ev_exists = conn.execute("SELECT id FROM events WHERE id = ?", (eid_int,)).fetchone()
                        if ev_exists:
                            new_event_id = eid_int
                    except (TypeError, ValueError):
                        pass
                new_caption = str(data.get("caption", row["caption"])).strip()[:120]
                conn.execute(
                    "UPDATE photos SET event_id = ?, caption = ? WHERE id = ?",
                    (new_event_id, new_caption, pid),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "event_id": new_event_id})
                return

            if path == "/api/expenses/meta":
                user = self.require_auth(conn)
                if not user:
                    return
                try:
                    eid = int(data.get("event_id"))
                except (TypeError, ValueError):
                    self.send_json(400, {"error": "약속을 선택해 주세요."})
                    return
                ev = conn.execute("SELECT id FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                bank_info = str(data.get("bank_info", "")).strip()[:120]
                now = utc_now_iso()
                conn.execute(
                    """
                    INSERT INTO event_settlement_meta (event_id, bank_info, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(event_id) DO UPDATE SET bank_info = excluded.bank_info, updated_at = excluded.updated_at
                    """,
                    (eid, bank_info, now),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "bank_info": bank_info})
                return

            if path == "/api/admin/place-api":
                user = self.require_host(conn)
                if not user:
                    return
                rest_key = str(data.get("kakao_rest_api_key", "")).strip()
                if not rest_key:
                    self.send_json(400, {"error": "카카오 REST API 키를 입력해 주세요."})
                    return
                try:
                    query_kakao_local("성수역", rest_key, size=1)
                except HTTPError as he:
                    if he.code in (401, 403):
                        self.send_json(
                            400,
                            {"error": "인증 실패: REST API 키 확인 및 [제품 설정 → 카카오맵 → 사용 설정 ON] 여부를 확인해 주세요."},
                        )
                    else:
                        self.send_json(400, {"error": f"카카오 API 연결 오류 (HTTP {he.code})"})
                    return
                except URLError:
                    self.send_json(400, {"error": "카카오 서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요."})
                    return
                except Exception:
                    self.send_json(400, {"error": "API 키 확인 중 오류가 발생했습니다."})
                    return
                save_kakao_api_key(rest_key)
                self.send_json(200, {"ok": True, "configured": True})
                return

            if path == "/api/admin/settings":
                user = self.require_host(conn)
                if not user:
                    return
                settings = conn.execute("SELECT * FROM group_settings WHERE id = 1").fetchone()
                group_name = str(data.get("group_name", settings["group_name"])).strip()[:32] or "여행팟"
                try:
                    max_members = int(data.get("max_members", settings["max_members"]))
                except (TypeError, ValueError):
                    max_members = 10
                max_members = max(2, min(10, max_members))
                require_approval = 1 if data.get("require_approval") else 0
                secret_enabled = 1 if data.get("secret_enabled") else 0
                secret_question = str(data.get("secret_question", settings["secret_question"])).strip()[:100]
                secret_answer = str(data.get("secret_answer", "")).strip().lower()

                new_answer_hash = settings["secret_answer_hash"]
                if secret_answer:
                    new_answer_hash = hash_secret(secret_answer)
                if secret_enabled and (not secret_question or not new_answer_hash):
                    self.send_json(400, {"error": "비밀 질문을 켜려면 질문과 정답을 모두 입력해 주세요."})
                    return

                conn.execute(
                    """
                    UPDATE group_settings
                    SET group_name = ?, max_members = ?, require_approval = ?,
                        secret_enabled = ?, secret_question = ?, secret_answer_hash = ?
                    WHERE id = 1
                    """,
                    (group_name, max_members, require_approval, secret_enabled, secret_question, new_answer_hash),
                )
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            self.send_json(404, {"error": "API endpoint not found"})
        finally:
            conn.close()

    # ------------------------------------------------------------------ DELETE API
    def handle_api_delete(self, path: str):
        conn = get_conn()
        try:
            m_ev = re.match(r"^/api/events/(\d+)$", path)
            if m_ev:
                user = self.require_auth(conn)
                if not user:
                    return
                eid = int(m_ev.group(1))
                ev = conn.execute("SELECT * FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self.send_json(404, {"error": "약속을 찾을 수 없습니다."})
                    return
                if ev["created_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "약속 작성자 또는 방장만 삭제할 수 있습니다."})
                    return
                conn.execute("DELETE FROM events WHERE id = ?", (eid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_comment_del = re.match(r"^/api/comments/(\d+)$", path)
            if m_comment_del:
                user = self.require_auth(conn)
                if not user:
                    return
                cid = int(m_comment_del.group(1))
                row = conn.execute("SELECT id, user_id FROM event_comments WHERE id = ?", (cid,)).fetchone()
                if not row:
                    self.send_json(404, {"error": "메모를 찾을 수 없습니다."})
                    return
                if row["user_id"] != user["id"]:
                    self.send_json(403, {"error": "본인이 작성한 메모만 삭제할 수 있습니다."})
                    return
                conn.execute("DELETE FROM event_comments WHERE id = ?", (cid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_exp_del = re.match(r"^/api/expenses/(\d+)$", path)
            if m_exp_del:
                user = self.require_auth(conn)
                if not user:
                    return
                xid = int(m_exp_del.group(1))
                row = conn.execute("SELECT id, created_by, paid_by FROM event_expenses WHERE id = ?", (xid,)).fetchone()
                if not row:
                    self.send_json(404, {"error": "항목을 찾을 수 없습니다."})
                    return
                if row["created_by"] != user["id"] and row["paid_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "작성자, 결제자 또는 방장만 삭제할 수 있습니다."})
                    return
                conn.execute("DELETE FROM event_expenses WHERE id = ?", (xid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_poll_del = re.match(r"^/api/polls/(\d+)$", path)
            if m_poll_del:
                user = self.require_auth(conn)
                if not user:
                    return
                pid = int(m_poll_del.group(1))
                row = conn.execute("SELECT * FROM date_polls WHERE id = ?", (pid,)).fetchone()
                if not row:
                    self.send_json(404, {"error": "투표를 찾을 수 없습니다."})
                    return
                if row["created_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "투표 작성자 또는 방장만 삭제할 수 있습니다."})
                    return
                conn.execute("DELETE FROM date_polls WHERE id = ?", (pid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            m_photo_del = re.match(r"^/api/photos/(\d+)$", path)
            if m_photo_del:
                user = self.require_auth(conn)
                if not user:
                    return
                pid = int(m_photo_del.group(1))
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (pid,)).fetchone()
                if not row:
                    self.send_json(404, {"error": "사진을 찾을 수 없습니다."})
                    return
                if row["uploaded_by"] != user["id"] and user["role"] != "host":
                    self.send_json(403, {"error": "올린 사람 또는 방장만 삭제할 수 있습니다."})
                    return
                conn.execute("DELETE FROM photos WHERE id = ?", (pid,))
                conn.commit()
                full_path = os.path.abspath(os.path.join(UPLOADS_DIR, row["filename"]))
                if full_path.startswith(os.path.abspath(UPLOADS_DIR)) and os.path.isfile(full_path):
                    try:
                        os.remove(full_path)
                    except OSError:
                        pass
                self.send_json(200, {"ok": True})
                return

            self.send_json(404, {"error": "API endpoint not found"})
        finally:
            conn.close()

    # ------------------------------------------------------------------ PHOTO BINARY UPLOAD
    def handle_photo_upload(self, qs: dict):
        conn = get_conn()
        try:
            user = self.require_auth(conn)
            if not user:
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self.send_json(400, {"error": "잘못된 파일 요청입니다."})
                return
            if length <= 0:
                self.send_json(400, {"error": "빈 파일은 업로드할 수 없습니다."})
                return
            if length > MAX_PHOTO_BYTES:
                self.send_json(413, {"error": "사진 한 장당 최대 25MB까지 업로드할 수 있습니다."})
                return

            raw = self.rfile.read(length)
            mime = detect_image_mime(raw, self.headers.get("Content-Type", ""))
            if not mime:
                self.send_json(400, {"error": "JPG, PNG, WEBP, GIF 이미지 파일만 업로드할 수 있습니다."})
                return

            ext = ALLOWED_IMAGE_MIMES[mime]
            orig_raw = (qs.get("filename") or [f"photo{ext}"])[0]
            original_name = os.path.basename(unquote(orig_raw)).strip()[:120] or f"photo{ext}"
            caption = unquote((qs.get("caption") or [""])[0]).strip()[:120]
            taken_date = (qs.get("taken_date") or [""])[0].strip()
            if taken_date and not DATE_RE.match(taken_date):
                taken_date = ""

            raw_eid = (qs.get("event_id") or [""])[0].strip()
            event_id = None
            event_title = None
            event_date = None
            if raw_eid.isdigit():
                ev_row = conn.execute("SELECT id, title, event_date FROM events WHERE id = ?", (int(raw_eid),)).fetchone()
                if ev_row:
                    event_id = ev_row["id"]
                    event_title = ev_row["title"]
                    event_date = ev_row["event_date"]
                    if not taken_date:
                        taken_date = event_date

            os.makedirs(UPLOADS_DIR, exist_ok=True)
            stored_name = f"{datetime.utcnow().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(6)}{ext}"
            full_path = os.path.join(UPLOADS_DIR, stored_name)
            with open(full_path, "wb") as f:
                f.write(raw)

            now = utc_now_iso()
            cur = conn.execute(
                """
                INSERT INTO photos (filename, original_name, mime_type, size_bytes, caption, taken_date, event_id, uploaded_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (stored_name, original_name, mime, len(raw), caption, taken_date, event_id, user["id"], now),
            )
            pid = cur.lastrowid
            conn.commit()
            self.send_json(
                201,
                {
                    "photo": {
                        "id": pid,
                        "original_name": original_name,
                        "mime_type": mime,
                        "size_bytes": len(raw),
                        "caption": caption,
                        "taken_date": taken_date,
                        "event_id": event_id,
                        "event_title": event_title,
                        "event_date": event_date,
                        "uploaded_by": user["id"],
                        "uploader_name": user["display_name"],
                        "uploader_color": user["color"],
                        "created_at": now,
                        "url": f"/api/photos/{pid}/file",
                        "download_url": f"/api/photos/{pid}/download",
                    }
                },
            )
        finally:
            conn.close()


def main():
    init_db()
    port = int(os.environ.get("PORT", "8787"))
    host = os.environ.get("HOST", "0.0.0.0")
    server = ThreadingHTTPServer((host, port), CalendarHandler)
    print(f"Moim Calendar server listening on http://localhost:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
