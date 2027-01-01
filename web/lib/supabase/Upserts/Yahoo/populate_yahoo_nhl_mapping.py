#!/usr/bin/env python3
# Repository-relative Yahoo/NHL mapping utility.

import os
import logging
from datetime import datetime
from collections import Counter
from dotenv import load_dotenv
from supabase import create_client, Client
import json
from pathlib import Path

try:
    from .player_name_matcher import (
        NORM_SPEC,
        MIN_LAST_NAME_SCORE,
        MIN_FIRST_NAME_SCORE,
        best_qualified_player_match,
        normalize_name,
        score_name_parts,
    )
except ImportError:
    from player_name_matcher import (
        NORM_SPEC,
        MIN_LAST_NAME_SCORE,
        MIN_FIRST_NAME_SCORE,
        best_qualified_player_match,
        normalize_name,
        score_name_parts,
    )

# -----------------------------------------------------------------------------
# CONFIG & ENV
# -----------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s'
)

ENV_FILE = Path(__file__).resolve().parents[4] / ".env.local"
load_dotenv(ENV_FILE)

SUPABASE_URL = os.getenv('NEXT_PUBLIC_SUPABASE_URL')
SUPABASE_KEY = os.getenv('SUPABASE_SERVICE_ROLE_KEY')

supabase: Client | None = None
if SUPABASE_URL and SUPABASE_KEY:
    supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

# -----------------------------------------------------------------------------
# HELPER FUNCTIONS
# -----------------------------------------------------------------------------

def load_name_overrides():
    """Load manual name mapping overrides if present.

    Expected JSON schema: list of entries or {"data": [...]} with keys like
      {
        "unmatchedName": "...",
        "correctedName": "...",
        "sourceToUpsertTo": "yahoo_players|projections|nhl",
        "notes": "..."
      }

    We build two lookup maps (normalized keys); None means conflicting
    name-only corrections require review, not fallback:
      - forward_overrides: NHL -> Yahoo (key=normalized unmatchedName, val=correctedName)
      - reverse_overrides: Yahoo -> NHL (key=normalized unmatchedName, val=correctedName)
    """
    base = Path(__file__).resolve().parent
    overrides_path = base / 'name_mapping_overrides.json'
    todo_path = base / 'name_mapping_todo.json'
    forward_overrides = {}
    reverse_overrides = {}

    def remember_override(overrides, key, corrected):
        # A conflict stays blocked even when a later file repeats one correction.
        if key in overrides and (overrides[key] is None or
                normalize_name(overrides[key]) != normalize_name(corrected)):
            overrides[key] = None
        else:
            overrides[key] = corrected

    def merge_entries(entries):
        nonlocal forward_overrides, reverse_overrides
        if not isinstance(entries, list):
            return
        for entry in entries:
            e = entry or {}
            data = e.get('data') if isinstance(e, dict) and 'data' in e else e
            unmatched = normalize_name((data or {}).get('unmatchedName') or '')
            corrected = (data or {}).get('correctedName') or ''
            target = ((data or {}).get('sourceToUpsertTo') or '').lower()
            if not unmatched or not corrected:
                continue
            if 'yahoo' in target:
                remember_override(forward_overrides, unmatched, corrected)
            elif ('nhl' in target) or ('projection' in target):
                remember_override(reverse_overrides, unmatched, corrected)
            else:
                remember_override(forward_overrides, unmatched, corrected)
                remember_override(reverse_overrides, unmatched, corrected)

    # Neither file may silently replace a conflicting name-only correction.
    try:
        if overrides_path.exists():
            with open(overrides_path, 'r', encoding='utf-8') as fh:
                raw = json.load(fh)
            merge_entries(raw.get('data') if isinstance(raw, dict) else raw)
    except Exception as e:
        logging.warning(f"Failed to load overrides JSON: {e}")

    # Also fold in any corrections directly placed in the TODO file
    try:
        if todo_path.exists():
            with open(todo_path, 'r', encoding='utf-8') as fh:
                raw = json.load(fh)
            merge_entries(raw.get('data') if isinstance(raw, dict) else raw)
    except Exception as e:
        logging.warning(f"Failed to read name_mapping_todo.json: {e}")
    
    return forward_overrides, reverse_overrides


def get_nhl_players():
    """Fetch NHL player data from projection sources."""
    logging.info("Fetching NHL players from projection sources...")
    
    # Get players from your actual projection tables based on the config
    projection_tables = [
        'projections_apples_ginos',
        'projections_cullen', 
        'projections_cullen_goalies',
        'projections_cullen_top_400',
        'projections_dom_skaters',
        'projections_dom_goalies',
        'projections_dtz_skaters',
        'projections_dtz_goalies'
    ]
    
    all_nhl_players = {}
    
    for table in projection_tables:
        try:
            logging.info(f"Fetching from {table}...")
            
            # Use different column names based on the table
            if table == 'projections_cullen_goalies':
                # Known: no Position column
                select_cols = "player_id, Goalie, Team_Abbreviation"
                name_col = 'Goalie'
            elif table == 'projections_dom_goalies':
                # Known: no Team_Abbreviation column
                select_cols = "player_id, Player_Name, Position"
                name_col = 'Player_Name'
            elif table == 'projections_dom_skaters':
                # Known: no Team_Abbreviation column
                select_cols = "player_id, Player_Name, Position"
                name_col = 'Player_Name'
            else:
                # Default case includes team and position
                select_cols = "player_id, Player_Name, Team_Abbreviation, Position"
                name_col = 'Player_Name'
            
            resp = supabase.table(table).select(select_cols).execute()
            
            for player in resp.data:
                nhl_id = player.get('player_id')
                name = player.get(name_col)
                team = player.get('Team_Abbreviation')
                position = player.get('Position')
                
                if nhl_id and name:
                    if nhl_id not in all_nhl_players:
                        all_nhl_players[nhl_id] = {
                            'nhl_id': nhl_id,
                            'name': name,
                            'team': team,
                            'position': position,
                            'clean_name': normalize_name(name)
                        }
        except Exception as e:
            logging.warning(f"Could not fetch from {table}: {e}")
            continue
    
    logging.info(f"Found {len(all_nhl_players)} unique NHL players")
    return all_nhl_players

def get_yahoo_players():
    """Fetch Yahoo player data."""
    logging.info("Fetching Yahoo players...")
    
    all_yahoo_players = {}
    page_size = 1000
    start = 0
    
    while True:
        resp = supabase.table("yahoo_players") \
                       .select("player_id, full_name, editorial_team_abbreviation, display_position") \
                       .range(start, start + page_size - 1) \
                       .execute()
        
        data = resp.data
        if not data:
            break
            
        for player in data:
            yahoo_id = player.get('player_id')
            name = player.get('full_name')
            team = player.get('editorial_team_abbreviation')
            position = player.get('display_position')
            
            if yahoo_id and name:
                all_yahoo_players[yahoo_id] = {
                    'yahoo_id': yahoo_id,
                    'name': name,
                    'team': team,
                    'position': position,
                        'clean_name': normalize_name(name)
                }
        
        start += page_size
        if len(data) < page_size:
            break
    
    logging.info(f"Found {len(all_yahoo_players)} Yahoo players")
    return all_yahoo_players

def _name_groups(players):
    """Group distinct record IDs by current comparison key, never last-wins."""
    groups = {}
    for pid, player in players.items():
        key = normalize_name(player["name"])
        groups.setdefault(key, []).append(pid)
    return groups


def _ambiguous_key(groups, key):
    return not key or len(groups.get(key, [])) > 1


def _unmatched_player(player_id, player, direction):
    return {
        f"{direction}_player_id": str(player_id) if direction == "nhl" else player_id,
        f"{direction}_player_name": player["name"],
        f"{direction}_normalized": normalize_name(player["name"]),
        "team": player.get("team"),
        "position": player.get("position"),
    }


def analyze_yahoo_to_nhl(nhl_players, yahoo_players, forward_mappings, reverse_overrides=None):
    """Analyze Yahoo -> NHL without proposing ambiguous or competing pairs."""
    logging.info("Analyzing reverse direction (Yahoo -> NHL)...")
    nhl_groups = _name_groups(nhl_players)
    yahoo_groups = _name_groups(yahoo_players)
    forward_pairs = {(str(m["nhl_player_id"]), str(m["yahoo_player_id"])) for m in forward_mappings}
    forward_nhl = {n for n, _ in forward_pairs}
    forward_yahoo = {y for _, y in forward_pairs}
    unmatched = []
    proposals = []
    overrides = reverse_overrides or {}

    for yahoo_id, y in yahoo_players.items():
        norm = normalize_name(y["name"])
        miss = _unmatched_player(yahoo_id, y, "yahoo")
        if (_ambiguous_key(yahoo_groups, norm) or _ambiguous_key(nhl_groups, norm)
                or (norm in overrides and overrides[norm] is None)):
            unmatched.append(miss)
            continue

        nhl_id = None
        matched_conf = None
        corrected = overrides.get(norm)
        if corrected:
            corr_norm = normalize_name(corrected)
            if _ambiguous_key(nhl_groups, corr_norm):
                unmatched.append(miss)
                continue
            nhl_id = next(iter(nhl_groups.get(corr_norm, [])), None)
            matched_conf = 100.0 if nhl_id is not None else None
        if nhl_id is None:
            nhl_id = next(iter(nhl_groups.get(norm, [])), None)
            matched_conf = 100.0 if nhl_id is not None else None
        if nhl_id is None:
            alias_norm = NORM_SPEC.get("alias_map", {}).get(norm)
            if alias_norm:
                if _ambiguous_key(nhl_groups, alias_norm):
                    unmatched.append(miss)
                    continue
                nhl_id = next(iter(nhl_groups.get(alias_norm, [])), None)
                matched_conf = 100.0 if nhl_id is not None else None
        if nhl_id is None:
            cand_id, ln_score, fn_score, _ = best_qualified_player_match(y, nhl_players)
            if cand_id is not None:
                nhl_id = cand_id
                matched_conf = float((ln_score * 0.7) + (fn_score * 0.3))

        if nhl_id is None or _ambiguous_key(nhl_groups, normalize_name(nhl_players[nhl_id]["name"])):
            unmatched.append(miss)
            continue
        pair = (str(nhl_id), str(yahoo_id))
        if pair in forward_pairs:
            continue
        if pair[0] in forward_nhl or pair[1] in forward_yahoo:
            unmatched.append(miss)
            continue
        proposals.append(({
            "nhl_player_id": str(nhl_id),
            "nhl_player_name": nhl_players[nhl_id]["name"],
            "yahoo_player_id": yahoo_id,
            "yahoo_player_name": y["name"],
            "match_confidence": matched_conf,
        }, miss))

    claims = Counter(m["nhl_player_id"] for m, _ in proposals)
    reverse_only_matches = []
    for m, miss in proposals:
        if claims[m["nhl_player_id"]] == 1:
            reverse_only_matches.append(m)
        else:
            unmatched.append(miss)

    logging.info(f"Reverse analysis complete: {len(unmatched)} unmatched Yahoo, {len(reverse_only_matches)} reverse-only matches")
    return unmatched, reverse_only_matches


def match_players(nhl_players, yahoo_players, forward_overrides=None):
    """Match NHL players to Yahoo candidates, leaving collisions for review."""
    logging.info("Matching NHL players to Yahoo players...")
    nhl_groups = _name_groups(nhl_players)
    yahoo_groups = _name_groups(yahoo_players)
    unmatched = []
    proposals = []
    overrides = forward_overrides or {}

    for nhl_id, nhl_player in nhl_players.items():
        name = normalize_name(nhl_player["name"])
        miss = _unmatched_player(nhl_id, nhl_player, "nhl")
        if (_ambiguous_key(nhl_groups, name) or _ambiguous_key(yahoo_groups, name)
                or (name in overrides and overrides[name] is None)):
            unmatched.append(miss)
            continue

        yahoo_id = None
        method = None
        evidence = {}
        corrected = overrides.get(name)
        if corrected:
            corrected_norm = normalize_name(corrected)
            if _ambiguous_key(yahoo_groups, corrected_norm):
                unmatched.append(miss)
                continue
            exact_candidates = {pid: yahoo_players[pid] for pid in yahoo_groups.get(corrected_norm, [])}
            manual_candidates = exact_candidates
            if not manual_candidates:
                # A name-only correction may not use context to pick between
                # multiple qualified IDs when the corrected exact key is absent.
                manual_candidates = {}
                for pid, player in yahoo_players.items():
                    last, first = score_name_parts(corrected, player["name"])
                    if last >= MIN_LAST_NAME_SCORE and first >= MIN_FIRST_NAME_SCORE:
                        manual_candidates[pid] = player
                if len(manual_candidates) > 1:
                    unmatched.append(miss)
                    continue
            yahoo_id, _, _, evidence = best_qualified_player_match(
                {**nhl_player, "name": corrected}, manual_candidates,
            )
            if yahoo_id is not None:
                method = "manual_override"

        if yahoo_id is None:
            exact_candidates = {pid: yahoo_players[pid] for pid in yahoo_groups.get(name, [])}
            yahoo_id, _, _, evidence = best_qualified_player_match(nhl_player, exact_candidates)
            if yahoo_id is not None:
                method = "exact_normalized"

        if yahoo_id is None:
            alias_norm = NORM_SPEC.get("alias_map", {}).get(name)
            if alias_norm:
                if _ambiguous_key(yahoo_groups, alias_norm):
                    unmatched.append(miss)
                    continue
                alias_candidates = {pid: yahoo_players[pid] for pid in yahoo_groups.get(alias_norm, [])}
                yahoo_id, _, _, evidence = best_qualified_player_match(nhl_player, alias_candidates)
                if yahoo_id is not None:
                    method = "alias"

        if yahoo_id is None:
            yahoo_id, ln_score, fn_score, evidence = best_qualified_player_match(nhl_player, yahoo_players)
            if yahoo_id is not None:
                method = "fuzzy_qualified"

        if yahoo_id is None or _ambiguous_key(yahoo_groups, normalize_name(yahoo_players[yahoo_id]["name"])):
            unmatched.append(miss)
            continue
        yahoo_player = yahoo_players[yahoo_id]
        mapping = {
            "nhl_player_id": str(nhl_id),
            "yahoo_player_id": yahoo_id,
            "nhl_player_name": nhl_player["name"],
            "yahoo_player_name": yahoo_player["name"],
            "nhl_team_abbreviation": nhl_player.get("team"),
            "mapped_position": nhl_player.get("position"),
            "match_confidence": 100.0,
            "match_method": method,
            "match_evidence": evidence,
        }
        if method != "manual_override":
            mapping["yahoo_team"] = yahoo_player.get("team")
        if method == "fuzzy_qualified":
            mapping.update(
                match_confidence=float((ln_score * 0.7) + (fn_score * 0.3)),
                last_name_confidence=float(ln_score), first_name_confidence=float(fn_score),
            )
        proposals.append((mapping, miss))

    claims = Counter(str(m["yahoo_player_id"]) for m, _ in proposals)
    mappings = []
    for m, miss in proposals:
        if claims[str(m["yahoo_player_id"])] == 1:
            mappings.append(m)
        else:
            unmatched.append(miss)
    logging.info(f"Matched {len(mappings)} players, {len(unmatched)} unmatched")
    return mappings, unmatched


def upsert_mappings(mappings):
    """Insert mappings into base table yahoo_nhl_player_map.

    Note: yahoo_nhl_player_map_mat is a materialized view and cannot be written to.
    """
    if not mappings:
        logging.info("No mappings to upsert.")
        return
    
    try:
        # Upsert in batches to avoid hitting Supabase limits
        batch_size = 1000
        total_batches = (len(mappings) + batch_size - 1) // batch_size
        
        for i in range(0, len(mappings), batch_size):
            raw_batch = mappings[i:i + batch_size]
            # Whitelist columns for base table yahoo_nhl_player_map
            allowed_keys = {
                'nhl_player_id',
                'nhl_player_name',
                'nhl_team_abbreviation',
                'yahoo_player_id',
                'yahoo_player_name',
                'yahoo_team',
            }
            batch = [
                {k: v for k, v in rec.items() if k in allowed_keys}
                for rec in raw_batch
            ]
            batch_num = (i // batch_size) + 1
            
            logging.info(f"Upserting batch {batch_num}/{total_batches} ({len(batch)} records)")
            
            # Insert into base table (materialized view cannot be updated)
            try:
                resp = supabase.table("yahoo_nhl_player_map").upsert(batch).execute()
            except Exception as e:
                logging.error(f"Error upserting batch {batch_num} into yahoo_nhl_player_map: {e}")
                continue
            
            if hasattr(resp, "error") and resp.error:
                logging.error(f"Error upserting batch {batch_num}: {resp.error}")
            else:
                logging.info(f"Successfully upserted batch {batch_num}")
                
    except Exception as e:
        logging.error(f"Exception while upserting mappings: {e}")


def insert_unmatched(unmatched):
    """Persist unmatched review rows only during an explicit write run."""
    for player in unmatched:
        try:
            resp = supabase.table("yahoo_nhl_player_map_unmatched").insert({
                "nhl_player_id": player["nhl_player_id"],
                "nhl_player_name": player["nhl_player_name"],
                "nhl_normalized": player["nhl_normalized"],
                "candidate_yahoo": [],
            }).execute()
            if hasattr(resp, "error") and resp.error:
                logging.warning(
                    "Could not insert unmatched row for %s: %s",
                    player["nhl_player_name"],
                    resp.error,
                )
        except Exception as error:
            logging.warning(
                "Exception while inserting unmatched for %s: %s",
                player["nhl_player_name"],
                error,
            )


# -----------------------------------------------------------------------------
# MAIN
# -----------------------------------------------------------------------------
def main():
    start_time = datetime.now()

    if supabase is None:
        logging.error(
            "Missing environment variables. Need NEXT_PUBLIC_SUPABASE_URL and "
            "SUPABASE_SERVICE_ROLE_KEY"
        )
        return
    
    # 1. Fetch NHL players from projection sources
    nhl_players = get_nhl_players()
    if not nhl_players:
        logging.error("No NHL players found. Check your projection source tables.")
        return
    
    # 2. Fetch Yahoo players
    yahoo_players = get_yahoo_players()
    if not yahoo_players:
        logging.error("No Yahoo players found. Run yahooAPI.py first to populate yahoo_players table.")
        return
    
    # Load manual overrides if present
    forward_overrides, reverse_overrides = load_name_overrides()
    # 3. Match players using fuzzy name matching (with overrides)
    mappings, unmatched = match_players(nhl_players, yahoo_players, forward_overrides)
    
    # 4. Persistence is a separate explicit maintenance action.
    if os.getenv("YAHOO_MAPPING_WRITE_ENABLED") == "1":
        upsert_mappings(mappings)
        insert_unmatched(unmatched)
    else:
        logging.info(
            "Mapping write skipped; set YAHOO_MAPPING_WRITE_ENABLED=1 to apply."
        )
    
    # 5. Output unmatched list to terminal and JSON for review (forward: NHL -> Yahoo)
    try:
        script_dir = Path(__file__).resolve().parent
        out_path = script_dir / 'unmatched_yahoo_nhl_mapping.json'
        with open(out_path, 'w', encoding='utf-8') as fh:
            json.dump(unmatched, fh, indent=2, ensure_ascii=False)
        logging.info(f"Wrote {len(unmatched)} unmatched entries to {out_path}")
        if unmatched:
            # Also log a concise preview of names
            preview = [u.get('nhl_player_name') for u in unmatched[:20]]
            logging.info(f"Unmatched sample ({min(20, len(preview))} shown): {preview}")
    except Exception as e:
        logging.warning(f"Failed to write unmatched JSON: {e}")
    
    # 6. Reverse direction analysis (Yahoo -> NHL) and outputs
    try:
        reverse_unmatched, reverse_only = analyze_yahoo_to_nhl(nhl_players, yahoo_players, mappings, reverse_overrides)
        script_dir = Path(__file__).resolve().parent
        rev_unmatched_path = script_dir / 'unmatched_yahoo_to_nhl_mapping.json'
        rev_only_path = script_dir / 'reverse_only_matches.json'
        with open(rev_unmatched_path, 'w', encoding='utf-8') as fh:
            json.dump(reverse_unmatched, fh, indent=2, ensure_ascii=False)
        with open(rev_only_path, 'w', encoding='utf-8') as fh:
            json.dump(reverse_only, fh, indent=2, ensure_ascii=False)
        logging.info(
            f"Reverse outputs: {len(reverse_unmatched)} unmatched -> {rev_unmatched_path}, {len(reverse_only)} reverse-only -> {rev_only_path}"
        )
        if reverse_unmatched:
            preview = [u.get('yahoo_player_name') for u in reverse_unmatched[:20]]
            logging.info(f"Reverse unmatched sample ({min(20, len(preview))} shown): {preview}")
    except Exception as e:
        logging.warning(f"Failed reverse analysis outputs: {e}")
    
    # 7. Produce a consolidated manual mapping TODO file combining both directions
    try:
        script_dir = Path(__file__).resolve().parent
        todo_path = script_dir / 'name_mapping_todo.json'
        todo_entries = []
        for u in unmatched:
            note_text = "Need Yahoo version of name in 'correctedName'."
            todo_entries.append({
                'data': {
                    'unmatchedName': u.get('nhl_player_name'),
                    'correctedName': '',
                    'sourceToUpsertTo': 'yahoo_players',
                    'direction': 'NHL->Yahoo',
                    'normalized': u.get('nhl_normalized'),
                    'notes': note_text
                }
            })
        # If reverse_unmatched is not in scope due to earlier exception, default to []
        try:
            _rev_unmatched = reverse_unmatched
        except Exception:
            _rev_unmatched = []
        for u in _rev_unmatched:
            note_text = "Need NHL/Projections version of name in 'correctedName'."
            todo_entries.append({
                'data': {
                    'unmatchedName': u.get('yahoo_player_name'),
                    'correctedName': '',
                    'sourceToUpsertTo': 'projections',
                    'direction': 'Yahoo->NHL',
                    'normalized': u.get('yahoo_normalized'),
                    'notes': note_text
                }
            })
        with open(todo_path, 'w', encoding='utf-8') as fh:
            json.dump(todo_entries, fh, indent=2, ensure_ascii=False)
        logging.info(f"Wrote consolidated mapping TODOs to {todo_path}")
    except Exception as e:
        logging.warning(f"Failed to write name_mapping_todo.json: {e}")
    
    # Timer
    elapsed = datetime.now() - start_time
    minutes = int(elapsed.total_seconds() // 60)
    seconds = elapsed.total_seconds() % 60
    logging.info(f"Completed in {minutes} min {seconds:.2f} sec.")

if __name__ == "__main__":
    main()
