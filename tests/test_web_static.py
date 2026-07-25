from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent.parent


class WebStaticTests(unittest.TestCase):
    def test_kindle_pages_do_not_use_native_select_dropdowns(self):
        for name in ("index.html", "recents.html", "settings.html"):
            source = (ROOT / "web" / name).read_text(encoding="utf-8")
            self.assertNotIn("<select", source.lower(), name)

    def test_reader_has_page_turn_controls(self):
        source = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="page-up"', source)
        self.assertIn("↑ 上页", source)
        self.assertIn('id="page-down"', source)
        self.assertIn("↓ 下页", source)
        script = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        self.assertIn("lineHeight * 2", script)

    def test_menu_uses_distinct_chinese_history_actions(self):
        for name in ("index.html", "recents.html"):
            source = (ROOT / "web" / name).read_text(encoding="utf-8")
            self.assertIn("当前对话（Mac）", source, name)
            self.assertIn("继续阅读历史对话", source, name)
            self.assertIn("选择其他历史对话", source, name)
            self.assertNotIn(">Recents<", source, name)
            self.assertIn("强制同步", source, name)
            self.assertNotIn("刷新数据", source, name)


if __name__ == "__main__":
    unittest.main()
