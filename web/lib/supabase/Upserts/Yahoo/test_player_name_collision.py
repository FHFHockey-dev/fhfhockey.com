"""Invented player records only, no provider or actual mapping data."""
import json
import unittest
from pathlib import Path
from unittest.mock import patch, mock_open

import populate_yahoo_nhl_mapping as job
from player_name_matcher import normalize_name, score_name_parts


def players(*entries):
    return {key: {"name": name, "team": team, "position": "C",
                  "clean_name": normalize_name(name)} for key, name, team in entries}


class AccentCollisionTests(unittest.TestCase):
    def test_unique_accent_pairs_both_directions(self):
        for raw in ("Invented Àlva", "Invented A\u0300lva"):
            nhl = players((101, raw, "AAA"))
            yahoo = players((201, "Invented Alva", "AAA"))
            forward, unmatched = job.match_players(nhl, yahoo)
            self.assertEqual([(m["nhl_player_id"], m["yahoo_player_id"], m["match_method"]) for m in forward],
                             [("101", 201, "exact_normalized")])
            self.assertEqual(unmatched, [])
            missing, reverse = job.analyze_yahoo_to_nhl(nhl, yahoo, [])
            self.assertEqual([(m["nhl_player_id"], m["yahoo_player_id"]) for m in reverse], [("101", 201)])
            self.assertEqual(missing, [])
            self.assertEqual(job.analyze_yahoo_to_nhl(nhl, yahoo, forward), ([], []))

    def test_accent_created_group_collision_both_directions_order_independent(self):
        unique = ((101, "Invented Alva", "AAA"),)
        ambiguous = ((201, "Invented Alva", "AAA"), (202, "Invented Àlva", "BBB"))
        for rows in (ambiguous, tuple(reversed(ambiguous))):
            nhl, yahoo = players(*unique), players(*rows)
            self.assertEqual(job.match_players(nhl, yahoo)[0], [])
            self.assertEqual(len(job.match_players(nhl, yahoo)[1]), 1)
            self.assertEqual(job.analyze_yahoo_to_nhl(nhl, yahoo, [])[1], [])
            self.assertEqual(len(job.analyze_yahoo_to_nhl(nhl, yahoo, [])[0]), 2)
            self.assertEqual(job.match_players(yahoo, nhl)[0], [])
            self.assertEqual(job.analyze_yahoo_to_nhl(yahoo, nhl, [])[1], [])

    def test_context_and_manual_override_cannot_bypass_ambiguous_groups(self):
        nhl = players((101, "Invented Vane", "AAA"))
        yahoo = players((201, "Invented Alva", "AAA"), (202, "Invented Àlva", "BBB"))
        self.assertEqual(job.match_players(nhl, yahoo, {"invented vane":"Invented Alva"})[0], [])
        self.assertEqual(job.analyze_yahoo_to_nhl(yahoo, nhl, [], {"invented vane":"Invented Alva"})[1], [])

    def test_manual_conflicting_collapsed_keys_are_blocked_across_files(self):
        a = [{"unmatchedName":"Invented Àlva","correctedName":"Invented Vane","sourceToUpsertTo":"yahoo_players"}]
        b = [{"unmatchedName":"Invented Alva","correctedName":"Invented Rane","sourceToUpsertTo":"yahoo_players"}]
        def fake_open(path, *args, **kwargs):
            return mock_open(read_data=json.dumps(a if path.name == "name_mapping_overrides.json" else b))()
        with patch.object(Path, "exists", return_value=True), patch("builtins.open", side_effect=fake_open):
            forward, reverse = job.load_name_overrides()
        nhl = players((101, "Invented Àlva", "AAA"))
        yahoo = players((201, "Invented Vane", "AAA"), (202, "Invented Rane", "AAA"), (203, "Invented Alva", "AAA"))
        self.assertEqual(job.match_players(nhl, yahoo, forward)[0], [])
        self.assertEqual(reverse, {})

    def test_two_distinct_source_keys_cannot_claim_one_target(self):
        nhl = players((101, "Invented Alva", "AAA"), (102, "Different Vane", "AAA"))
        yahoo = players((201, "Invented Àlva", "AAA"))
        result, unmatched = job.match_players(nhl, yahoo, {"different vane":"Invented Àlva"})
        self.assertEqual(result, [])
        self.assertEqual(len(unmatched), 2)
        missing, reverse = job.analyze_yahoo_to_nhl(yahoo, nhl, [], {"different vane":"Invented Àlva"})
        self.assertEqual(reverse, [])
        self.assertEqual(len(missing), 2)

    def test_reverse_does_not_propose_two_to_one_against_forward(self):
        nhl = players((101, "Invented Alva", "AAA"))
        yahoo = players((201, "Invented Àlva", "AAA"), (202, "Different Vane", "AAA"))
        previous = [{"nhl_player_id":"101", "yahoo_player_id":201}]
        missing, reverse = job.analyze_yahoo_to_nhl(nhl, yahoo, previous, {"different vane":"Invented Alva"})
        self.assertEqual(reverse, [])
        self.assertEqual([m["yahoo_player_id"] for m in missing], [202])

    def test_non_decomposing_letters_are_not_transliterated(self):
        for ch, plain in zip("øłßæđ", ("o","l","ss","ae","d")):
            self.assertNotEqual(normalize_name("Madeup "+ch), normalize_name("Madeup "+plain))

    def test_unchanged_distinct_group_fuzzy_and_suffix(self):
        self.assertEqual(normalize_name("Invented O'Vane Jr."), "invented ovane")
        self.assertEqual(score_name_parts("Mike Madeup", "Michael Madeup"), (100,100))
        nhl = players((101, "Mike Madeup", "AAA"))
        yahoo = players((201, "Michael Madeup", "AAA"))
        maps, misses = job.match_players(nhl, yahoo)
        self.assertEqual((maps[0]["match_method"], maps[0]["yahoo_player_id"], misses), ("fuzzy_qualified", 201, []))

    def test_blank_mark_only_key_is_not_identity(self):
        nhl = players((101, "\u0301", "AAA"))
        yahoo = players((201, "\u0301", "AAA"))
        self.assertEqual(job.match_players(nhl, yahoo)[0], [])
        self.assertEqual(job.analyze_yahoo_to_nhl(nhl, yahoo, [])[1], [])

    def test_manual_fuzzy_cannot_choose_using_context_between_two_qualified_ids(self):
        nhl = players((101, "Distinct Person", "AAA"))
        yahoo = players((201, "Invented Longsurname", "AAA"),
                        (202, "Invented Longsurnames", "BBB"))
        # Misspelling has no exact target; both names pass the 90/50 thresholds.
        self.assertGreaterEqual(score_name_parts("Invented Longsurnam", yahoo[201]["name"])[0], 90)
        self.assertGreaterEqual(score_name_parts("Invented Longsurnam", yahoo[202]["name"])[0], 90)
        self.assertEqual(job.match_players(nhl, yahoo, {"distinct person":"Invented Longsurnam"})[0], [])
