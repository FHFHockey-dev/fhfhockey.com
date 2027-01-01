"""Yahoo audit §16 normalization vectors against the production normalizer."""

import unittest
import unicodedata
from unittest.mock import patch

from player_name_matcher import NORM_SPEC, normalize_name


class YahooNameAccentTests(unittest.TestCase):
    def test_explicit_spec_diacritics_in_lower_and_upper_case(self):
        pairs = (
            ("é", "e"), ("ö", "o"), ("ü", "u"), ("ï", "i"),
            ("š", "s"), ("ć", "c"), ("č", "c"), ("ř", "r"),
            ("ĺ", "l"), ("í", "i"), ("á", "a"), ("ó", "o"),
        )
        for accent, plain in pairs:
            for spelling in (accent, accent.upper()):
                with self.subTest(spelling=spelling):
                    self.assertEqual(
                        normalize_name(f"Invent{spelling}d T{spelling}ster"),
                        f"invent{plain}d t{plain}ster",
                    )

    def test_decomposed_spelling_matches_the_same_accented_name(self):
        accented = "Inventéd Téstér"
        decomposed = unicodedata.normalize("NFD", accented)
        self.assertNotEqual(accented, decomposed)
        self.assertEqual(normalize_name(accented), "invented tester")
        self.assertEqual(normalize_name(decomposed), "invented tester")

    def test_unicode_fallback_handles_accent_not_in_explicit_map(self):
        for accented, expected in (
            ("Inventèd Tèster", "invented tester"),
            ("Inventãd Tãster", "inventad taster"),
            ("Inventêd Têster", "invented tester"),
        ):
            with self.subTest(accented=accented):
                self.assertEqual(normalize_name(accented), expected)

    def test_full_name_alias_map_and_unmapped_control(self):
        # Invented full-name key, deliberately different from the returned name.
        # patch.dict restores the shared specification after both assertions.
        with patch.dict(NORM_SPEC, {"alias_map": {"invented ovane": "invented canonical"}}):
            self.assertEqual(normalize_name("Inventèd O'Vane Jr."), "invented canonical")
            self.assertEqual(normalize_name("Inventèd O'Rane Jr."), "invented orane")


if __name__ == "__main__":
    unittest.main()
