"""Run one queue cycle. Designed for a supervised periodic invocation."""
import argparse
import json
import os
from pathlib import Path

from .queue import MarketingQueue
from .vk import VkStories


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--catalog", required=True, type=Path)
    parser.add_argument("--live", action="store_true", help="Allow real VK calls")
    args = parser.parse_args()
    os.umask(0o077)

    def read_catalog():
        return json.loads(args.catalog.read_text(encoding="utf-8"))

    queue = MarketingQueue(args.database, read_catalog)
    vk = VkStories(243301102, "flowera_ulsk") if args.live else None
    result = queue.tick(vk)
    if result is not None:
        print(json.dumps({"id": result["id"], "status": result.get("status", result.get("state"))}))


if __name__ == "__main__":
    main()
