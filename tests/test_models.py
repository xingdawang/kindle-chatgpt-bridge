import unittest

from app.models import ValidationError, normalize_recents, normalize_snapshot


class ModelTests(unittest.TestCase):
    def test_snapshot_is_normalized(self):
        result = normalize_snapshot(
            {
                "source": "current",
                "page": {
                    "id": "conversation-1",
                    "title": "Example",
                    "url": "https://chatgpt.com/c/conversation-1",
                    "status": "streaming",
                },
                "messages": [
                    {
                        "id": "m1",
                        "role": "assistant",
                        "streaming": True,
                        "blocks": [
                            {"type": "paragraph", "text": "Hello"},
                            {"type": "unknown", "text": "Ignored"},
                        ],
                    }
                ],
            }
        )
        self.assertEqual(result["source"], "current")
        self.assertEqual(result["page"]["status"], "streaming")
        self.assertEqual(result["messages"][0]["blocks"], [{"type": "paragraph", "text": "Hello"}])

    def test_snapshot_rejects_non_chatgpt_url(self):
        with self.assertRaises(ValidationError):
            normalize_snapshot(
                {
                    "source": "current",
                    "page": {
                        "id": "bad",
                        "title": "Bad",
                        "url": "https://example.com/c/bad",
                    },
                }
            )

    def test_recents_reject_invalid_and_duplicate_entries(self):
        result = normalize_recents(
            {
                "recents": [
                    {
                        "conversation_id": "one",
                        "title": "One",
                        "url": "https://chatgpt.com/c/one",
                    },
                    {
                        "conversation_id": "one",
                        "title": "Duplicate",
                        "url": "https://chatgpt.com/c/one",
                    },
                    {
                        "conversation_id": "bad",
                        "title": "Bad",
                        "url": "https://example.com/c/bad",
                    },
                ]
            }
        )
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["conversation_id"], "one")

    def test_pinned_recents_are_preserved_and_sorted_first(self):
        result = normalize_recents(
            {
                "recents": [
                    {
                        "conversation_id": "normal",
                        "title": "Normal",
                        "url": "https://chatgpt.com/c/normal",
                        "pinned": False,
                    },
                    {
                        "conversation_id": "pinned",
                        "title": "Pinned",
                        "url": "https://chatgpt.com/c/pinned",
                        "pinned": True,
                    },
                ]
            }
        )
        self.assertEqual(result[0]["conversation_id"], "pinned")
        self.assertTrue(result[0]["pinned"])

    def test_image_block_keeps_only_safe_urls(self):
        image_id = "a" * 64
        result = normalize_snapshot(
            {
                "source": "current",
                "page": {
                    "id": "images",
                    "title": "Images",
                    "url": "https://chatgpt.com/c/images",
                },
                "messages": [
                    {
                        "id": "m1",
                        "role": "assistant",
                        "blocks": [
                            {
                                "type": "image",
                                "text": "Generated image",
                                "image_url": "/api/images/" + image_id,
                                "remote_url": "https://files.oaiusercontent.com/example.png",
                            }
                        ],
                    }
                ],
            }
        )
        block = result["messages"][0]["blocks"][0]
        self.assertEqual(block["image_url"], "/api/images/" + image_id)
        self.assertTrue(block["remote_url"].startswith("https://"))

    def test_compact_link_metadata_is_preserved(self):
        result = normalize_snapshot(
            {
                "source": "current",
                "page": {
                    "id": "links",
                    "title": "Links",
                    "url": "https://chatgpt.com/c/links",
                },
                "messages": [
                    {
                        "id": "m1",
                        "role": "assistant",
                        "blocks": [
                            {
                                "type": "paragraph",
                                "text": "Tax explanation.",
                                "links": [
                                    {
                                        "text": "Revenue +1",
                                        "href": "https://revenue.ie/example",
                                        "compact": True,
                                    }
                                ],
                            }
                        ],
                    }
                ],
            }
        )
        link = result["messages"][0]["blocks"][0]["links"][0]
        self.assertTrue(link["compact"])


if __name__ == "__main__":
    unittest.main()
