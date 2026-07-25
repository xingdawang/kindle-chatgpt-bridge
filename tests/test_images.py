import unittest

from app.images import ImageCache, ImageError


class ImageCacheTests(unittest.TestCase):
    def test_image_is_deduplicated_and_returned(self):
        cache = ImageCache(max_bytes=1024)
        first = cache.put(b"fake-png-data", "image/png")
        second = cache.put(b"fake-png-data", "image/png")
        self.assertEqual(first, second)
        self.assertEqual(cache.get(first)["data"], b"fake-png-data")
        self.assertEqual(cache.stats()["count"], 1)

    def test_unsupported_image_type_is_rejected(self):
        cache = ImageCache(max_bytes=1024)
        with self.assertRaises(ImageError):
            cache.put(b"<svg></svg>", "image/svg+xml")

    def test_lru_cache_evicts_old_image(self):
        cache = ImageCache(max_bytes=10)
        first = cache.put(b"123456", "image/png")
        second = cache.put(b"abcdef", "image/png")
        self.assertIsNone(cache.get(first))
        self.assertIsNotNone(cache.get(second))


if __name__ == "__main__":
    unittest.main()
