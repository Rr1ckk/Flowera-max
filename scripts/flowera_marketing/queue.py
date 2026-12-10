"""Durable single-host publication queue for the Flowera cabinet."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import sqlite3
from uuid import uuid4
from zoneinfo import ZoneInfo

from .media import validate_media

ULYANOVSK = ZoneInfo("Europe/Ulyanovsk")
STATS_INTERVAL = 900
STATS_WINDOW = 24 * 3600


def schedule_timestamp(local):
    date = datetime.strptime(local, "%Y-%m-%dT%H:%M")
    if date.strftime("%Y-%m-%dT%H:%M") != local:
        raise ValueError("Use YYYY-MM-DDTHH:MM in Ulyanovsk time")
    return int(date.replace(tzinfo=ULYANOVSK).timestamp())


def require_owner(principal):
    # This principal must come from the cabinet's authenticated server session.
    if (principal.get("active") is not True or principal.get("role") != "owner"
            or not isinstance(principal.get("id"), str) or not principal["id"].strip()):
        raise PermissionError("Active owner required")
    return principal["id"]


class MarketingQueue:
    def __init__(self, database, load_catalog, *, now=None, max_catalog_age=timedelta(hours=8)):
        self.database = database
        self.load_catalog = load_catalog
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.max_catalog_age = max_catalog_age
        with self._transaction() as db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS publications (
                    id TEXT PRIMARY KEY, digest TEXT NOT NULL, original BLOB NOT NULL,
                    product TEXT NOT NULL, price_kopecks INTEGER NOT NULL, due INTEGER NOT NULL,
                    replaces TEXT REFERENCES publications(id), status TEXT NOT NULL,
                    approved_by TEXT, approved_at INTEGER, approved_upload_digest TEXT, cancelled_by TEXT, cancelled_at INTEGER,
                    story_id INTEGER UNIQUE, published_at INTEGER, retirement TEXT,
                    stats_json TEXT, stats_at INTEGER, next_stats INTEGER,
                    error TEXT
                )
            """)
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS publication_digest
                ON publications(digest) WHERE status NOT IN ('cancelled', 'rejected')
            """)
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS publication_upload_digest
                ON publications(approved_upload_digest) WHERE status NOT IN ('cancelled', 'rejected')
            """)
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS publication_replacement
                ON publications(replaces) WHERE replaces IS NOT NULL
                AND status NOT IN ('cancelled', 'rejected')
            """)

    @contextmanager
    def _transaction(self):
        db = sqlite3.connect(self.database, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("BEGIN IMMEDIATE")
            with db:
                yield db
        finally:
            db.close()

    def _now(self):
        return int(self.now().timestamp())

    @staticmethod
    def _row(db, publication_id):
        row = db.execute("SELECT * FROM publications WHERE id = ?", (publication_id,)).fetchone()
        if row is None:
            raise LookupError("Publication not found")
        return row

    @staticmethod
    def _public(row):
        result = dict(row)
        del result["original"]
        result["scheduled_local"] = datetime.fromtimestamp(result["due"], ULYANOVSK).isoformat()
        result["stats"] = json.loads(result.pop("stats_json") or "null")
        return result

    def get(self, publication_id):
        with self._transaction() as db:
            return self._public(self._row(db, publication_id))

    def list(self):
        with self._transaction() as db:
            return [self._public(row) for row in db.execute("SELECT * FROM publications ORDER BY due, id")]

    def submit(self, data, *, digest, product, price_kopecks, scheduled_local, replaces=None):
        validate_media(data, digest)
        if not isinstance(product, str) or not product.isascii() or not product.isdecimal():
            raise ValueError("Invalid product ID")
        if type(price_kopecks) is not int or price_kopecks <= 0:
            raise ValueError("Expected a positive price in kopecks")
        due = schedule_timestamp(scheduled_local)
        if due <= self._now():
            raise ValueError("Publication must be scheduled in the future")
        self._check_catalog(product, price_kopecks)
        publication_id = uuid4().hex
        with self._transaction() as db:
            if replaces:
                target = self._row(db, replaces)
                if target["status"] != "published" or target["retirement"] not in (None, "done"):
                    raise ValueError("Replacement requires a current published story")
            try:
                db.execute("""
                    INSERT INTO publications (id, digest, original, product, price_kopecks, due, replaces, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'draft')
                """, (publication_id, digest, data, product, price_kopecks, due, replaces))
            except sqlite3.IntegrityError:
                raise ValueError("Image or replacement is already registered") from None
        return self.get(publication_id)

    def preview(self, publication_id, principal):
        require_owner(principal)
        with self._transaction() as db:
            row = self._row(db, publication_id)
            jpeg = validate_media(row["original"], row["digest"])
            return jpeg, sha256(jpeg).hexdigest()

    def approve(self, publication_id, principal, *, expected_sha, preview_sha):
        owner = require_owner(principal)
        with self._transaction() as db:
            row = self._row(db, publication_id)
            if row["status"] != "draft" or row["due"] <= self._now():
                raise ValueError("Only a future draft can be approved")
            if row["digest"] != expected_sha or sha256(validate_media(row["original"], expected_sha)).hexdigest() != preview_sha:
                raise ValueError("Approved image differs from the publication preview")
            self._check_catalog(row["product"], row["price_kopecks"])
            try:
                db.execute("""
                    UPDATE publications SET status = 'queued', approved_by = ?, approved_at = ?,
                        approved_upload_digest = ? WHERE id = ?
                """, (owner, self._now(), preview_sha, publication_id))
            except sqlite3.IntegrityError:
                raise ValueError("The VK preview is already registered") from None
        return self.get(publication_id)

    def cancel(self, publication_id, principal):
        owner = require_owner(principal)
        with self._transaction() as db:
            if self._row(db, publication_id)["status"] not in ("draft", "queued"):
                raise ValueError("Publication has already been claimed or resolved")
            db.execute("""
                UPDATE publications SET status = 'cancelled', cancelled_by = ?, cancelled_at = ? WHERE id = ?
            """, (owner, self._now(), publication_id))
        return self.get(publication_id)

    def _check_catalog(self, product, price_kopecks):
        from decimal import Decimal, InvalidOperation

        try:
            catalog = self.load_catalog()
            synced = datetime.fromisoformat(catalog["syncedAt"])
            if synced.tzinfo is None or not timedelta(0) <= self.now() - synced <= self.max_catalog_age:
                raise ValueError
            rows = [item for item in catalog["products"] if str(item["productId"]) == product]
            if len(rows) != 1 or product in set(map(str, catalog.get("hiddenProductIds", []))):
                raise ValueError
            row = rows[0]
            if (row.get("isActive") is not True or row.get("isArchived") is not False
                    or row.get("reviewStatus") != "price_approved"
                    or type(row.get("stock")) is not int or row["stock"] <= 0
                    or Decimal(str(row["floweraPrice"])) * 100 != price_kopecks):
                raise ValueError
        except (OSError, TypeError, ValueError, KeyError, InvalidOperation):
            raise ValueError("Current catalog does not confirm approved price and stock") from None

    def tick(self, vk=None):
        """Dry run by default. A trusted scheduler may supply a live VkStories instance."""
        result = None
        with self._transaction() as db:
            row = db.execute("""
                SELECT * FROM publications WHERE status = 'queued' AND due <= ?
                ORDER BY due, id LIMIT 1
            """, (self._now(),)).fetchone()
            if row is not None:
                try:
                    self._check_catalog(row["product"], row["price_kopecks"])
                    jpeg = validate_media(row["original"], row["digest"])
                    if not row["approved_by"] or sha256(jpeg).hexdigest() != row["approved_upload_digest"]:
                        raise ValueError("Publication bytes differ from owner approval")
                except ValueError as error:
                    if vk is not None:
                        db.execute("UPDATE publications SET status = 'rejected', error = ? WHERE id = ?",
                                   (str(error), row["id"]))
                    result = {"id": row["id"], "state": "rejected", "dry_run": vk is None}
                else:
                    result = {"id": row["id"], "state": "ready", "dry_run": vk is None}
                    if vk is not None:
                        db.execute("UPDATE publications SET status = 'sending' WHERE id = ?", (row["id"],))
        if vk is None:
            return result
        if result is not None and result["state"] == "ready":
            self._publish(vk, row, jpeg)
        self._retire_replaced(vk)
        self._collect_stats(vk)
        return self.get(row["id"]) if row is not None else None

    def _publish(self, vk, row, jpeg):
        from .vk import VkError

        try:
            receipt = vk.prepare(jpeg)
        except VkError:
            self._set_state(row["id"], "rejected", "VK upload failed before stories.save")
            return
        try:
            # Fresh check immediately before the irreversible call.
            self._check_catalog(row["product"], row["price_kopecks"])
        except ValueError as error:
            self._set_state(row["id"], "rejected", str(error))
            return
        try:
            story_id = vk.save(receipt)
        except VkError:
            self._set_state(row["id"], "needs_review", "VK save outcome is unknown")
            return
        with self._transaction() as db:
            now = self._now()
            db.execute("""
                UPDATE publications SET status = 'published', story_id = ?, published_at = ?,
                    next_stats = ?, retirement = ? WHERE id = ?
            """, (story_id, now, now, "pending" if row["replaces"] else None, row["id"]))

    def _set_state(self, publication_id, status, error):
        with self._transaction() as db:
            db.execute("UPDATE publications SET status = ?, error = ? WHERE id = ?",
                       (status, error, publication_id))

    def _retire_replaced(self, vk):
        from .vk import VkError

        with self._transaction() as db:
            row = db.execute("""
                SELECT new.id, old.story_id FROM publications new
                JOIN publications old ON old.id = new.replaces
                WHERE new.retirement = 'pending' ORDER BY new.published_at LIMIT 1
            """).fetchone()
            if row is None:
                return
            db.execute("UPDATE publications SET retirement = 'deleting' WHERE id = ?", (row["id"],))
        try:
            vk.delete(row["story_id"])
        except VkError:
            retirement = "needs_review"
        else:
            retirement = "done"
        with self._transaction() as db:
            db.execute("UPDATE publications SET retirement = ? WHERE id = ?", (retirement, row["id"]))

    def _collect_stats(self, vk):
        from .vk import VkError

        with self._transaction() as db:
            now = self._now()
            rows = db.execute("""
                SELECT id, story_id FROM publications
                WHERE next_stats <= ? AND published_at >= ?
                AND NOT EXISTS (SELECT 1 FROM publications next
                    WHERE next.replaces = publications.id AND next.retirement = 'done')
                ORDER BY next_stats LIMIT 10
            """, (now, now - STATS_WINDOW)).fetchall()
            db.executemany("UPDATE publications SET next_stats = ? WHERE id = ?",
                           ((now + STATS_INTERVAL, row["id"]) for row in rows))
        for row in rows:
            try:
                stats = vk.stats(row["story_id"])
            except VkError:
                continue
            with self._transaction() as db:
                db.execute("""
                    UPDATE publications SET stats_json = ?, stats_at = ?
                    WHERE id = ? AND (stats_at IS NULL OR stats_at < ?)
                """, (json.dumps(stats), now, row["id"], now))
