"""VK stories transport. Uses the existing community token."""
import json
import os
import secrets
from urllib.parse import urlencode, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


class VkError(RuntimeError):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class VkStories:
    def __init__(self, community_id, screen_name, *, opener=None):
        self.community_id = community_id
        self.screen_name = screen_name
        self._token = os.environ.get("VK_COMMUNITY_TOKEN")
        if not self._token:
            raise VkError("VK_COMMUNITY_TOKEN is unavailable")
        self._opener = opener or build_opener(NoRedirect())

    def _post(self, url, body, mime, label):
        request = Request(url, data=body, headers={"Content-Type": mime}, method="POST")
        try:
            with self._opener.open(request, timeout=25) as response:
                result = json.loads(response.read(2 * 1024 * 1024))
        except (OSError, ValueError):
            raise VkError(f"{label}: invalid or missing response") from None
        if not isinstance(result, dict):
            raise VkError(f"{label}: invalid response")
        if "error" in result:
            error = result["error"]
            code = error.get("error_code") if isinstance(error, dict) else None
            raise VkError(f"{label}: API error {code if type(code) is int else 'unknown'}")
        return result

    def _api(self, method, **params):
        body = urlencode(dict(params, access_token=self._token, v="5.199")).encode()
        return self._post("https://api.vk.com/method/" + method, body,
                          "application/x-www-form-urlencoded", method).get("response")

    def prepare(self, jpeg):
        result = self._api("groups.getById", group_ids=self.screen_name)
        groups = result.get("groups") if isinstance(result, dict) else result
        if not isinstance(groups, list) or len(groups) != 1 or not isinstance(groups[0], dict):
            raise VkError("Community identity could not be verified")
        if groups[0].get("id") != self.community_id or groups[0].get("screen_name") != self.screen_name:
            raise VkError("Community identity mismatch")
        server = self._api("stories.getPhotoUploadServer", group_id=self.community_id, add_to_news=1)
        url = server.get("upload_url") if isinstance(server, dict) else None
        if not isinstance(url, str):
            raise VkError("Upload URL missing")
        parsed = urlsplit(url)
        allowed = ("vk.com", "vk.ru", "userapi.com", "vkuseraudio.net", "vkuserphoto.ru", "vkuservideo.net")
        host = parsed.hostname or ""
        if (parsed.scheme != "https" or parsed.username is not None or parsed.password is not None
                or parsed.port not in (None, 443)
                or not any(host == domain or host.endswith("." + domain) for domain in allowed)):
            raise VkError("Unexpected upload endpoint")
        boundary = secrets.token_hex(24)
        header = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="story.jpg"'
                  '\r\nContent-Type: image/jpeg\r\n\r\n').encode()
        body = header + jpeg + f"\r\n--{boundary}--\r\n".encode()
        uploaded = self._post(url, body, f"multipart/form-data; boundary={boundary}", "Story upload")
        result = uploaded.get("response", uploaded)
        receipt = result.get("upload_result") if isinstance(result, dict) else None
        if not isinstance(receipt, str) or not receipt:
            raise VkError("Story upload receipt missing")
        return receipt

    def save(self, receipt):
        result = self._api("stories.save", upload_results=receipt)
        items = result.get("items") if isinstance(result, dict) else result
        if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
            raise VkError("Story save needs reconciliation")
        story = items[0]
        if story.get("owner_id") != -self.community_id or type(story.get("id")) is not int or story["id"] <= 0:
            raise VkError("Story identity could not be verified")
        return story["id"]

    def delete(self, story_id):
        story = f"-{self.community_id}_{story_id}"
        result = self._api("stories.delete", stories=story)
        if result != 1 and not (isinstance(result, dict) and result.get(story) == 1):
            raise VkError("Deletion needs reconciliation")

    def stats(self, story_id):
        result = self._api("stories.getStats", owner_id=-self.community_id, story_id=story_id)
        if not isinstance(result, dict) or not isinstance(result.get("views"), dict):
            raise VkError("Unexpected story statistics")
        return result
