from io import BytesIO
import json
import os
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs

from .vk import VkError, VkStories


class FakeOpener:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests = []

    def open(self, request, timeout):
        self.requests.append(request)
        return BytesIO(json.dumps(next(self.responses)).encode())


@patch.dict(os.environ, {"VK_COMMUNITY_TOKEN": "test-token"})
class TransportTest(unittest.TestCase):
    def test_publish_delete_and_stats_contract(self):
        opener = FakeOpener([
            {"response": {"groups": [{"id": 123, "screen_name": "flowera_test"}]}},
            {"response": {"upload_url": "https://upload.vk.com/test"}},
            {"response": {"upload_result": "receipt"}},
            {"response": {"count": 1, "items": [{"id": 9, "owner_id": -123}]}},
            {"response": {"views": {"count": 4}}},
            {"response": 1},
        ])
        vk = VkStories(123, "flowera_test", opener=opener)
        story = vk.save(vk.prepare(b"jpeg-bytes"))
        self.assertEqual(story, 9)
        self.assertEqual(vk.stats(story)["views"]["count"], 4)
        vk.delete(story)
        upload = opener.requests[2]
        self.assertIn(b'filename="story.jpg"', upload.data)
        self.assertIn(b"jpeg-bytes", upload.data)
        self.assertNotIn(b"test-token", upload.data)
        params = parse_qs(opener.requests[-1].data.decode())
        self.assertEqual(params["stories"], ["-123_9"])

    def test_blocks_unexpected_upload_host(self):
        opener = FakeOpener([
            {"response": [{"id": 123, "screen_name": "flowera_test"}]},
            {"response": {"upload_url": "https://upload.vk.com.example.org/"}},
        ])
        with self.assertRaisesRegex(VkError, "Unexpected upload endpoint"):
            VkStories(123, "flowera_test", opener=opener).prepare(b"jpeg-bytes")
        self.assertEqual(len(opener.requests), 2)

    def test_error_does_not_echo_api_response(self):
        opener = FakeOpener([{"error": {"error_code": 15, "error_msg": "test-token"}}])
        with self.assertRaisesRegex(VkError, r"^stories.save: API error 15$"):
            VkStories(123, "flowera_test", opener=opener).save("receipt")
