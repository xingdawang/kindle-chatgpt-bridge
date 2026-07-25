import unittest

from app.models import normalize_recents, normalize_snapshot
from app.state import StateStore


def snapshot(source, conversation_id):
    return normalize_snapshot(
        {
            "source": source,
            "page": {
                "id": conversation_id,
                "title": conversation_id,
                "url": "https://chatgpt.com/c/" + conversation_id,
                "status": "complete",
            },
            "messages": [
                {
                    "id": "m-" + conversation_id,
                    "role": "assistant",
                    "blocks": [{"type": "paragraph", "text": conversation_id}],
                }
            ],
        }
    )


class StateStoreTests(unittest.TestCase):
    def test_current_and_bridge_are_independent(self):
        store = StateStore()
        store.update_view(snapshot("current", "live"))
        store.update_view(snapshot("bridge", "history"))
        self.assertEqual(store.get_view("current")["page"]["id"], "live")
        self.assertEqual(store.get_view("bridge")["page"]["id"], "history")

    def test_duplicate_snapshot_does_not_increment_version(self):
        store = StateStore()
        changed, version = store.update_view(snapshot("current", "live"))
        self.assertTrue(changed)
        changed, second_version = store.update_view(snapshot("current", "live"))
        self.assertFalse(changed)
        self.assertEqual(version, second_version)

    def test_latest_open_command_supersedes_older_one(self):
        store = StateStore()
        store.update_recents(
            normalize_recents(
                {
                    "recents": [
                        {
                            "conversation_id": "one",
                            "title": "One",
                            "url": "https://chatgpt.com/c/one",
                        },
                        {
                            "conversation_id": "two",
                            "title": "Two",
                            "url": "https://chatgpt.com/c/two",
                        },
                    ]
                }
            )
        )
        items = store.get_recents()["items"]
        first = store.create_command("open_conversation", items[0]["recent_id"])
        second = store.create_command("open_conversation", items[1]["recent_id"])
        self.assertEqual(store.get_command(first["command_id"])["status"], "superseded")
        claimed = store.claim_next_command("test-extension")
        self.assertEqual(claimed["command_id"], second["command_id"])

    def test_force_sync_commands_are_supported(self):
        store = StateStore()
        for command_type in (
            "force_sync_current",
            "force_sync_bridge",
            "force_sync_recents",
        ):
            command = store.create_command(command_type)
            claimed = store.claim_next_command("test-extension")
            self.assertEqual(claimed["command_id"], command["command_id"])
            self.assertEqual(claimed["type"], command_type)
            finished = store.finish_command(command["command_id"], "succeeded")
            self.assertEqual(finished["status"], "succeeded")


if __name__ == "__main__":
    unittest.main()
