from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest

from PIL import Image

from .queue import MarketingQueue, ULYANOVSK
from .vk import VkError


OWNER = {"id": "owner-test", "role": "owner", "active": True}


class FakeVK:
    def __init__(self):
        self.events = []
        self.story_id = 0
        self.ambiguous = False

    def prepare(self, jpeg):
        self.events.append("upload")
        with Image.open(BytesIO(jpeg)) as image:
            assert image.format == "JPEG"
        return "test-receipt"

    def save(self, receipt):
        assert receipt == "test-receipt"
        self.events.append("save")
        if self.ambiguous:
            raise VkError("No response")
        self.story_id += 1
        return self.story_id

    def delete(self, story_id):
        self.events.append(("delete", story_id))

    def stats(self, story_id):
        self.events.append(("stats", story_id))
        return {"views": {"count": story_id}}


class MarketingTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.now = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
        self.product = {"productId": 1, "isActive": True, "isArchived": False, "stock": 1,
                        "floweraPrice": 4650, "reviewStatus": "price_approved"}
        self.catalog = {"syncedAt": self.now.isoformat(), "products": [self.product]}
        self.queue = MarketingQueue(Path(directory.name) / "queue.sqlite", lambda: self.catalog,
                                    now=lambda: self.now)
        self.vk = FakeVK()

    def draft(self, color="red", fmt="PNG", replaces=None):
        output = BytesIO()
        Image.new("RGB", (8, 8), color).save(output, format=fmt)
        data = output.getvalue()
        local = (self.now + timedelta(minutes=1)).astimezone(ULYANOVSK).strftime("%Y-%m-%dT%H:%M")
        return self.queue.submit(data, digest=sha256(data).hexdigest(), product="1",
                                 price_kopecks=465000, scheduled_local=local, replaces=replaces)

    def approve(self, row):
        _, preview_sha = self.queue.preview(row["id"], OWNER)
        return self.queue.approve(row["id"], OWNER, expected_sha=row["digest"], preview_sha=preview_sha)

    def due(self):
        self.now += timedelta(minutes=2)

    def test_approval_timezone_deduplication_and_statistics(self):
        row = self.draft()
        self.assertEqual(row["scheduled_local"], "2026-12-10T16:01:00+04:00")
        with self.assertRaises(PermissionError):
            self.queue.approve(row["id"], dict(OWNER, role="manager"),
                               expected_sha=row["digest"], preview_sha="invalid")
        with self.assertRaises(ValueError):
            self.queue.approve(row["id"], OWNER, expected_sha=row["digest"], preview_sha="invalid")
        self.assertIsNone(self.queue.tick(self.vk))
        self.approve(row)
        with self.assertRaises(ValueError):
            self.draft()
        self.due()
        self.assertEqual(self.queue.tick()["state"], "ready")
        self.assertEqual(self.vk.events, [])
        self.assertEqual(self.queue.tick(self.vk)["story_id"], 1)
        self.queue.tick(self.vk)
        self.assertEqual(self.vk.events, ["upload", "save", ("stats", 1)])
        self.now += timedelta(minutes=15)
        self.queue.tick(self.vk)
        self.assertEqual(self.vk.events.count(("stats", 1)), 2)

    def test_replace_saves_first(self):
        original = self.approve(self.draft(fmt="JPEG"))
        self.due()
        self.queue.tick(self.vk)
        replacement = self.approve(self.draft("green", replaces=original["id"]))
        self.due()
        result = self.queue.tick(self.vk)
        self.assertEqual(result["id"], replacement["id"])
        self.assertEqual(result["story_id"], 2)
        self.assertEqual(result["retirement"], "done")
        self.assertEqual(self.vk.events[-4:], ["upload", "save", ("delete", 1), ("stats", 2)])

    def test_ambiguous_save_never_retries(self):
        row = self.approve(self.draft())
        self.due()
        self.vk.ambiguous = True
        self.assertEqual(self.queue.tick(self.vk)["status"], "needs_review")
        self.queue.tick(self.vk)
        self.assertEqual(self.vk.events, ["upload", "save"])
        with self.assertRaises(ValueError):
            self.queue.cancel(row["id"], OWNER)

    def test_rechecks_catalog_and_honors_cancel(self):
        row = self.approve(self.draft())
        self.queue.cancel(row["id"], OWNER)
        self.approve(self.draft("blue"))
        self.due()
        self.product["stock"] = 0
        self.assertEqual(self.queue.tick(self.vk)["status"], "rejected")
        self.assertEqual(self.vk.events, [])

    def test_concurrent_workers_do_not_resend(self):
        row = self.approve(self.draft())
        self.due()
        entered = Event()
        release = Event()
        original = self.vk.prepare

        def blocked(jpeg):
            entered.set()
            if not release.wait(5):
                raise RuntimeError("Timed out waiting for the second worker")
            return original(jpeg)

        self.vk.prepare = blocked
        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(self.queue.tick, self.vk)
            try:
                self.assertTrue(entered.wait(5))
                self.assertIsNone(executor.submit(self.queue.tick, self.vk).result(5))
                with self.assertRaises(ValueError):
                    self.queue.cancel(row["id"], OWNER)
            finally:
                release.set()
            self.assertEqual(first.result(5)["status"], "published")
        self.assertEqual(self.vk.events.count("save"), 1)

    def test_bad_media(self):
        from .media import validate_media
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            validate_media(b"invalid", "0" * 64)
        with self.assertRaisesRegex(ValueError, "Invalid JPEG or PNG"):
            validate_media(b"invalid", sha256(b"invalid").hexdigest())


if __name__ == "__main__":
    unittest.main()
