"""Every kind of row the forecast ledger can hold, against 20270102100000_forge_accountability_season.sql. Run it through forge_accountability_season.sh.
The expected results were written by hand from the row rules, before the SQL was run. None is computed from it. All rows are made up."""
import json, os, subprocess, sys, tempfile, time
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
import psycopg2
from psycopg2.extras import execute_values

ROOT = Path(__file__).resolve().parents[2]; M = ROOT / "supabase/migrations"; PG = Path(os.environ["PG_BIN"]); FILE = (M / "20270102100000_forge_accountability_season.sql").read_text()
ENV = {k: v for k, v in os.environ.items() if not k.startswith("PG")} | {"LC_ALL": "C"}; bad = 0
def check(name, ok, detail=""):
    global bad; bad += not ok; print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail != "" and not ok else ""), flush=True)
X, R, L, S = "bridge_exact", "bridge_reaimed", "naive_last5", "naive_season"; NAN = Decimal("NaN"); D, D2 = "2026-12-10", "2026-12-12"
# (player, game, source, projected points, chance to play, dressed, result, extras). Settled whenever `dressed` is known.
r = lambda p, src, exp, chance, dressed, act, game=500, day=D, **more: dict(player=p, game=game, source=src, exp=exp, chance=chance, dressed=dressed, act=act, day=day) | more
# what the view must hold: (day, game, status, covered, projected, actual, baseline)
v = lambda status, covered, exp, act, base=None, game=500, day=D: (day, game, status, covered, exp, act, base)
KINDS = [
    ("A1 exact", [r(1, X, 2.65, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("A2 re-aimed", [r(2, R, 2.65, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("A3 confirmed in", [r(3, X, 2.65, 1, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("A4 blank, played", [r(4, X, None, None, True, 3.8)], [v("no_number", False, None, 3.8)]),
    ("A5 blank, sat", [r(5, X, None, None, False, 0)], [v("no_number", False, None, None)]),
    ("A6 out, sat", [r(6, X, 0, 0, False, 0)], [v("reported_out", False, 0, None)]),
    ("A7 out, played", [r(7, X, 0, 0, True, 3.8)], [v("graded", False, 0, 3.8)]),
    ("A8 out, one stat empty", [r(8, X, None, 0, False, 0)], [v("reported_out", False, None, None)]),
    ("A9 one projected stat empty", [r(9, X, None, None, True, 3.8)], [v("no_number", False, None, 3.8)]),
    ("A10 projected, sat", [r(10, X, 2.65, None, False, 0)], [v("sat_out", True, 2.65, None)]),
    ("B1 last-5 of five games", [r(21, L, 3.85, None, True, 3.8)], []), ("B2 last-5 of one game", [r(22, L, 3.85, None, True, 3.8)], []),
    ("B3 last-5 with a stat never recorded", [r(23, L, None, None, True, 3.8)], []), ("B4 no last-5 row", [r(24, X, 2.65, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("B5 last-5 alone", [r(25, L, 3.85, None, True, 3.8)], []), ("B6 last-5, sat", [r(26, X, 2.65, None, False, 0), r(26, L, 3.85, None, False, None)], [v("sat_out", True, 2.65, None)]),
    ("B7 season average", [r(27, S, 3.85, None, None, None)], []),
    ("C1 open", [r(31, X, 2.65, None, None, None)], [v("open", True, 2.65, None)]), ("C2 played, no official box score", [r(32, X, 2.65, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("C3 dressed, no stat line", [r(33, X, 2.65, None, None, None)], [v("open", True, 2.65, None)]), ("C4 one result stat empty", [r(34, X, 2.65, None, True, None)], [v("incomplete", True, 2.65, None)]),
    ("C5 listed for the other team", [r(35, X, 2.65, None, None, None)], [v("open", True, 2.65, None)]), ("C6 corrected", [r(36, X, 2.65, None, True, 6.8)], [v("graded", True, 2.65, 6.8)]),
    ("C7 withdrawn", [r(37, X, 2.65, None, None, None)], [v("open", True, 2.65, None)]),
    ("C8 half corrected", [r(38, X, 2.65, None, True, 6.8), r(38, L, 3.85, None, True, 3.8)], [v("graded", True, 2.65, 6.8)]),
    ("D1 exact and re-aimed", [r(41, R, 2.65, None, True, 3.8), r(41, X, 3.25, None, True, 3.8)], [v("graded", True, 3.25, 3.8)]),
    ("D2 blank exact, real re-aimed", [r(42, R, 2.65, None, True, 3.8), r(42, X, None, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("D3 game moved by two days", [r(43, X, 2.65, None, True, 3.8, game=510), r(43, X, 2.65, None, True, 3.8, game=510, day=D2)], [v("moved", False, 2.65, None, game=510), v("graded", True, 2.65, 3.8, game=510, day=D2)]),
    ("D4 game moved far away", [r(44, X, 2.65, None, None, None, game=511)], [v("moved", False, 2.65, None, game=511)]),
    ("D5 traded between two saves", [r(45, X, 2.65, None, False, 0), r(45, X, 2.65, None, True, 3.8, game=501, team=6)], [v("graded", True, 2.65, 3.8, game=501)]),
    *[(name, [r(p, X, exp, None, dressed, act, cls="goalie")], []) for name, p, exp, dressed, act in (("E1 goalie started", 51, 3.35, True, 7), ("E2 goalie on the bench", 52, 3.35, True, 0), ("E3 goalie didn't dress", 53, 3.35, False, 0), ("E4 goalie, no win number", 54, None, None, None), ("E5 goalie, start chance unknown", 55, None, None, None))]]
MORE = [  # combinations the list above has no row for
    ("A8 but he plays", [r(61, X, None, 0, True, 3.8)], [v("no_number", False, None, 3.8)]), ("reported out, no result yet", [r(62, X, 0, 0, None, None)], [v("reported_out", False, 0, None)]),
    ("matched with last-5", [r(63, X, 2.65, None, True, 3.8), r(63, L, 3.85, None, True, 3.8)], [v("graded", True, 2.65, 3.8, 3.85)]), ("matched, but last-5 has no number", [r(64, X, 2.65, None, True, 3.8), r(64, L, None, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("projection NaN", [r(65, X, NAN, None, True, 3.8)], [v("no_number", False, None, 3.8)]), ("result NaN", [r(66, X, 2.65, None, True, NAN)], [v("incomplete", True, 2.65, None)]),
    ("last-5 NaN", [r(67, X, 2.65, None, True, 3.8), r(67, L, NAN, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]), ("NaN exact, real re-aimed", [r(68, X, NAN, None, True, 3.8), r(68, R, 2.65, None, True, 3.8)], [v("graded", True, 2.65, 3.8)]),
    ("goalie stored as a skater", [r(71, X, 7777, None, True, 7777), r(71, L, 7777, None, True, 7777)], [v("position_unknown", False, None, None)]), ("no position on record", [r(72, X, 7777, None, True, 7777)], [v("position_unknown", False, None, None)]),
    ("game called off, date not changed", [r(73, X, 2.65, None, None, None, game=512)], [v("moved", False, 2.65, None, game=512)]), ("traded, neither game settled", [r(74, X, 2.65, None, None, None), r(74, X, 3.0, None, None, None, game=501, team=6)], [v("open", True, 3.0, None, game=501)]),
    ("traded, but he played for the old team", [r(79, X, 2.65, None, True, 3.8), r(79, X, 3.0, None, False, 0, game=501, team=6)], [v("graded", True, 2.65, 3.8)]),
    ("traded, old game moved away", [r(75, X, 2.65, None, None, None, game=511), r(75, X, 3.0, None, True, 3.8, game=501, team=6)], [v("graded", True, 3.0, 3.8, game=501), v("moved", False, 2.65, None, game=511)]),
    ("both blank", [r(76, X, None, None, False, 0), r(76, R, None, None, False, 0)], [v("no_number", False, None, None)]), ("same forecast basis", [r(77, X, 2.0, None, True, 3.0, basis="conditional_dressed"), r(77, L, 1.0, None, True, 3.0)], [v("graded", True, 2.0, 3.0, 1.0)]),
    ("saved for another day than its game", [r(78, X, 50, None, True, 1, starts="2026-12-14T00:00:00Z")], [])]
POSITIONS = {71: "G"}; NO_PLAYER = {72}

def main(sock, originals):
    def conn(role, db): c = psycopg2.connect(host=sock, port=55643, user=role, dbname=db); c.autocommit = True; return c
    def q(c, s, a=None):
        k = c.cursor(); k.execute(s, a); return k.fetchall() if k.description else None
    def err(c, s):
        try: q(c, s); return ""
        except psycopg2.Error as e: return f"{e.pgcode} {e.diag.message_primary}"
    boss = conn("supabase_admin", "postgres"); q(boss, "create role postgres login createrole bypassrls; create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; grant anon, authenticated, service_role to postgres")
    def fresh(db):
        q(boss, f"create database {db} owner postgres"); p = conn("postgres", db); q(conn("supabase_admin", db), "grant all on schema public to postgres; grant usage on schema public to anon, authenticated, service_role")
        # The test database starts with full default grants, so the file's own grants are what is checked.
        q(p, "alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant all on functions to anon, authenticated, service_role")
        q(p, "create function public.update_updated_at_column() returns trigger language plpgsql as 'begin new.updated_at = now(); return new; end'"); base = (M / "20260716112908_production_schema_baseline.sql").read_text()
        for f in ("20261021230025_forge_served_forecast_ledger.sql", "20261022181002_forge_served_forecast_ledger_market_source.sql"): q(p, "begin;" + (M / f).read_text() + ";commit;")
        q(p, (M / "20261112100000_add_forge_ledger_forecast_basis_and_universe.sql").read_text())
        for start in ('CREATE TYPE public."NHL_Position_Code"', "CREATE TABLE public.games (", "CREATE TABLE public.players ("): i = base.index(start); q(p, base[i:base.index(");", i) + 2])
        q(p, (M / "20261113180000_games_game_state.sql").read_text() + ";alter table public.games add primary key (id); alter table public.players add primary key (id); create index on public.games (date)"); return p
    def games(p, rows): execute_values(p.cursor(), 'insert into public.games(id,date,"seasonId",type,"homeTeamId","awayTeamId",game_schedule_state,game_state,game_state_observed_at) values %s', [(g, d, 20262027, 2, h, a, s, s and "FUT", s and "2026-12-10T10:00:00Z") for g, d, h, a, s in rows])
    def players(p, rows): execute_values(p.cursor(), 'insert into public.players(id,"firstName","lastName","fullName","position","birthDate","heightInCentimeters","weightInKilograms") values %s', [(i, "Made", "Up", "Made Up", pos, "2000-01-01", 185, 90) for i, pos in rows])
    def listed(p, rows): execute_values(p.cursor(), "insert into public.forge_served_forecast_universe(served_date,season_id,player_id,game_id,player_class,team_id) values %s", [(d, 20262027, i, g, "skater", t) for d, i, g, t in rows], page_size=5000)
    def ledger(p, rows): execute_values(p.cursor(), "insert into public.forge_served_forecast_ledger(served_date,season_id,player_id,game_id,source,player_class,team_id,opponent_team_id,is_home,scheduled_at,participation_probability,exp_fantasy_points,act_fantasy_points,dressed,settled_at,forecast_basis) values %s",
        [(x["day"], 20262027, x["player"], 2026020000 + x["game"], x["source"], x.get("cls", "skater"), x.get("team", 10), 8, True, x.get("starts", f"{date.fromisoformat(x['day']) + timedelta(days=1)}T00:00:00Z"), x["chance"], x["exp"], x["act"], x["dressed"], None if x["dressed"] is None else "2026-12-13T11:00:00Z", x.get("basis")) for x in rows], page_size=5000)
    n = lambda x: None if x is None else round(float(x), 6)

    # ---- every kind of row, alone in the view
    p = fresh("kinds"); SNAP = "select md5(string_agg(x, '|' order by x)) from (select 'f'||oid::regprocedure::text||md5(pg_get_functiondef(oid))||coalesce(proacl::text,'-') x from pg_proc where pronamespace='public'::regnamespace union all select 'r'||relname||relkind::text||coalesce(relacl::text,'-')||coalesce(reloptions::text,'-') from pg_class where relnamespace='public'::regnamespace) z"
    before = q(p, SNAP); q(p, FILE); cases = KINDS + MORE; ids = sorted({x["player"] for _, rows, _ in cases for x in rows})
    games(p, [(2026020500, D, 10, 8, None), (2026020501, D, 6, 8, "OK"), (2026020510, D2, 10, 8, "OK"), (2026020511, "2027-02-20", 10, 8, "OK"), (2026020512, D, 10, 8, "PPD")]); players(p, [(i, POSITIONS.get(i, "C")) for i in ids if i not in NO_PLAYER])
    if originals:   # the same 35 kinds as the real save and settle code wrote them, every column
        kept = json.loads(Path(originals).read_text()); check("the original file holds the same kinds, in the same order", [k["kind"] for k in kept] == [k[0] for k in KINDS])
        for k, (name, short, _) in zip(kept, KINDS):
            same = [(o["player_id"], o["source"], n(o["exp_fantasy_points"]), n(o["participation_probability"]), o["dressed"], n(o["act_fantasy_points"]), o["served_date"], o["player_class"]) for o in k["rows"]] == [(x["player"], x["source"], n(x["exp"]), n(x["chance"]), x["dressed"], n(x["act"]), x["day"], x.get("cls", "skater")) for x in short]
            if not same: check(f"{name}: short row equals the original", False)
            for o, x in zip(k["rows"], short): o["game_id"] = 2026020000 + x["game"]   # moved games get their own schedule row here
            for o in k["rows"]: q(p, f"insert into public.forge_served_forecast_ledger({','.join(o)}) values ({','.join(['%s'] * len(o))})", list(o.values()))
        ledger(p, [x for _, rows, _ in MORE for x in rows])
    else: ledger(p, [x for _, rows, _ in cases for x in rows])
    for name, rows, want in cases:
        got = [(str(a), g - 2026020000, s, c, n(e), n(t), n(b)) for a, g, s, c, e, t, b in q(p, "select served_date, game_id, status, covered, projected, actual, baseline from public.forge_accountability_graded_v where player_id = %s order by served_date, game_id", (rows[0]["player"],))]
        check(name, got == [(d, g, s, c, n(e), n(t), n(b)) for d, g, s, c, e, t, b in want], got)
    # ---- the same rows through the functions; every total below was added up by hand
    T = {t[0]: t[1:] for t in q(p, "select * from public.forge_accountability_totals('2026-10-22','2026-12-31')")}
    one = lambda i: (T[i][0], T[i][1], n(T[i][2]), n(T[i][3]), n(T[i][4]), n(T[i][5]), T[i][7], T[i][8]) + T[i][11:]
    #         teams, graded, projected, actual, avg miss, lean, matched, same basis, sat, open, incomplete, no number, out, out but played
    for i, want in {1: ([10], 1, 2.65, 3.8, 1.15, -1.15, 0, 0, 0, 0, 0, 0, 0, 0), 5: ([10], 0, None, None, None, None, 0, 0, 0, 0, 0, 1, 0, 0), 6: ([10], 0, None, None, None, None, 0, 0, 0, 0, 0, 0, 1, 0), 7: ([10], 1, 0, 3.8, 3.8, -3.8, 0, 0, 0, 0, 0, 0, 0, 1),
                    10: ([10], 0, None, None, None, None, 0, 0, 1, 0, 0, 0, 0, 0), 31: ([10], 0, None, None, None, None, 0, 0, 0, 1, 0, 0, 0, 0), 34: ([10], 0, None, None, None, None, 0, 0, 0, 0, 1, 0, 0, 0), 43: ([10], 1, 2.65, 3.8, 1.15, -1.15, 0, 0, 0, 0, 0, 0, 0, 0),
                    45: ([6], 1, 2.65, 3.8, 1.15, -1.15, 0, 0, 0, 0, 0, 0, 0, 0), 63: ([10], 1, 2.65, 3.8, 1.15, -1.15, 1, 0, 0, 0, 0, 0, 0, 0), 77: ([10], 1, 2, 3, 1, -1, 1, 1, 0, 0, 0, 0, 0, 0)}.items(): check(f"totals for player {i}", one(i) == want, one(i))
    check("totals: nobody with only a moved game, an unknown position, a last-5 row or a goalie row", not set(T) & {44, 73, 71, 72, 21, 22, 23, 25, 27, 51, 52, 53, 54, 55, 78})
    day = {str(d[0]): d[1:] for d in q(p, "select * from public.forge_accountability_daily('2026-10-22','2026-12-31')")}
    # Graded on Dec 10, 18 players: 1 2 3 24 32 36 38 42 45 63 64 67 68 79, each projected 2.65, then 7 (projected 0), 41 (3.25), 75 (3) and 77 (2).
    # Projected 14 x 2.65 + 0 + 3.25 + 3 + 2 = 45.35. Results 15 x 3.8 + 2 x 6.8 + 3 = 73.60. Every one was projected low, so the misses add up to 28.25.
    # Matched: 63, 77 (same basis). Sat out: 10, 26. Open: 31, 33, 35, 37, 74. Incomplete: 34, 66. No number: 4, 5, 9, 61, 65, 76. Out: 6, 8, 62. Out but played: 7. Moved: 43, 44, 73, 75. Unknown position: 71, 72.
    want10 = (18, 45.35, 73.60, -28.25, 28.25)
    check("daily sums for Dec 10", tuple(n(x) for x in day[D][:5]) == want10, day[D][:5]); check("daily counts for Dec 10: matched 2 (one on the same basis), sat out 2, open 5, incomplete 2, no number 6, out 3, out but played 1, moved 4, unknown position 2", day[D][6:8] + day[D][10:] == (2, 1, 2, 5, 2, 6, 3, 1, 4, 2), day[D][6:8] + day[D][10:])
    check("daily for Dec 12: the moved game, graded once", set(day) == {D, D2} and (day[D2][0], n(day[D2][1]), n(day[D2][2])) == (1, 2.65, 3.8) and sum(day[D2][10:]) == 0, day)
    # ---- coverage
    q(p, "truncate public.forge_served_forecast_ledger, public.forge_served_forecast_universe, public.games, public.players"); C = "2026-11-10"; g1, g2 = 2026020301, 2026020302; team = lambda t: [t * 100 + i for i in range(18)]
    players(p, [(i, "D") for t in (1, 2, 3, 4) for i in team(t)] + [(900, "G"), (902, "C")]); state = lambda: q(p, f"select list_state, eligible, forecast, position_unknown from public.forge_accountability_coverage('{C}','{C}')")
    def case(name, want, act):
        q(p, "begin"); games(p, [(g1, C, 1, 2, "OK")]); listed(p, [(C, i, g1, t) for t in (1, 2) for i in team(t)]); act(); got = state(); q(p, "rollback"); check("coverage: " + name, got == want, got)
    c = lambda i, exp, chance=None, dressed=True, act=1, game=301, t=1, src=X: r(i, src, exp, chance, dressed, act, game=game, day=C, team=t)
    case("nobody has a number", [("known", 36, 0, 0)], lambda: None); case("one projection, one blank, one reported out, one reported out who played", [("known", 36, 1, 0)], lambda: ledger(p, [c(100, 2), c(101, None), c(102, 0, 0, False, 0), c(103, 0, 0)]))
    case("results change nothing", [("known", 36, 1, 0)], lambda: ledger(p, [c(100, 2, None, False, 0)])); case("last-5 alone is not covered", [("known", 36, 0, 0)], lambda: ledger(p, [c(100, 2, src=L)]))
    second = lambda when, st: (games(p, [(g2, when, 3, 4, st)]), listed(p, [(C, i, g2, t) for t in (3, 4) for i in team(t)]))
    case("a second game", [("known", 72, 0, 0)], lambda: second(C, None)); case("a second game that moved away adds nobody", [("known", 36, 0, 0)], lambda: second("2027-02-01", "OK"))
    case("a second game called off on its date adds nobody", [("known", 36, 0, 0)], lambda: second(C, "PPD")); case("a cancelled game that never got a list does not spoil the day", [("known", 36, 0, 0)], lambda: games(p, [(g2, C, 3, 4, "CNCL")]))
    case("a game with no list", [("incomplete", 36, 0, 0)], lambda: games(p, [(g2, C, 3, 4, "OK")])); case("the only game is called off", [], lambda: q(p, "update public.games set game_schedule_state='PPD'"))
    gone = lambda *more: (listed(p, [(C, i, g2, t) for t in (3, 4) for i in team(t)]), *[m() for m in more])   # g2 has no games row
    case("a listed game missing from the games table stays on its date", [("known", 72, 1, 0)], lambda: gone(lambda: ledger(p, [c(300, 2, game=302, t=3)])))
    case("a saved player missing from the list of such a game", [("incomplete", 72, 0, 0)], lambda: gone(lambda: ledger(p, [c(902, 2, game=302, t=3)])))
    case("the only game is missing from the games table", [("incomplete", 36, 0, 0)], lambda: q(p, "delete from public.games"))
    case("a traded player counts once", [("known", 72, 1, 0)], lambda: (second(C, "OK"), listed(p, [(C, 100, g2, 3)]), ledger(p, [c(100, 2, None, False, 0), c(100, 2.5, game=302, t=3)])))
    case("a goalie and a stranger on the list are left out and counted", [("known", 36, 0, 2)], lambda: (listed(p, [(C, 900, g1, 1), (C, 901, g1, 1)]), ledger(p, [c(900, 7777), c(901, 7777)])))
    case("17 known skaters is not a full team", [("incomplete", 35, 0, 1)], lambda: q(p, "update public.players set \"position\"='G' where id=100")); case("a saved player missing from the list", [("incomplete", 36, 0, 0)], lambda: ledger(p, [c(902, 2)]))
    q(p, "begin"); games(p, [(g1, C, 1, 2, "OK")]); check("coverage: no list at all", state() == [("missing", 0, 0, 0)]); q(p, "rollback")
    # ---- rights, dates, undo
    F = ["totals", "daily", "coverage"]; u = conn("postgres", "kinds"); call = lambda x, y: [err(u, f"select * from public.forge_accountability_{f}({x},{y})") for f in F]
    for role in ("anon", "authenticated"):
        q(u, f"set role {role}"); got = call("'2026-10-22'", "'2026-10-23'") + [err(u, "select 1 from public.forge_accountability_graded_v")]; q(u, "reset role"); check(f"{role} is refused by the three functions and the view", all(e.startswith("42501") for e in got), got)
    q(u, "set role service_role"); check("service_role can run all three", call("'2026-10-22'", "'2026-12-31'") == [""] * 3)
    check("dates: missing, reversed, too early, over 301 days and endless are refused; 301 days are not", all(e.startswith("22023") for x, y in (("null", "'2026-11-01'"), ("'2026-11-01'", "null"), ("'2026-11-02'", "'2026-11-01'"), ("'2026-10-21'", "'2026-11-01'"), ("'2026-10-22'", "'2027-08-19'"), ("'2026-10-22'", "'infinity'"), ("'-infinity'", "'2026-11-01'")) for e in call(x, y)) and call("'2026-10-22'", "'2027-08-18'") == [""] * 3); q(u, "reset role")
    a = q(p, "select proacl::text, prosecdef, proconfig::text from pg_proc where proname like 'forge_accountability%'"); w = q(p, "select relacl::text, reloptions::text from pg_class where relname='forge_accountability_graded_v'")
    check("rights: owner and service_role only, caller's rights, empty search_path", len(a) == 3 and set(a) == {("{postgres=X/postgres,service_role=X/postgres}", False, '{"search_path=\\"\\""}')} and w == [("{postgres=arwdDxt/postgres,service_role=r/postgres}", "{security_invoker=true}")], (a, w))
    lines = FILE.splitlines(); i = next(k for k, x in enumerate(lines) if x.startswith("-- ROLLBACK")); undo = lines[i].split(": ", 1)[1] + " ".join(x.lstrip("- ") for x in lines[i + 1:i + 3]); check("undo: the file's own lines restore the earlier catalog, and it installs again", err(p, undo) == "" and q(p, SNAP) == before and err(p, FILE) == "")
    # ---- a season: 1,312 games, 44 skaters each, three rows a skater plus goalies
    p = fresh("season"); t0 = date(2026, 10, 22); G = [(2026020001 + i, t0 + timedelta(days=i * 180 // 1312), i % 16 * 2 + 1, i % 16 * 2 + 2, "OK") for i in range(1312)]; games(p, G); players(p, [(t * 100 + k, "D") for t in range(1, 33) for k in range(22)] + [(t * 100 + 30, "G") for t in range(1, 33)])
    U = [(d, t * 100 + k, g, t) for g, d, h, aw, _ in G for t in (h, aw) for k in range(22)]; listed(p, U)
    ledger(p, [r(i, s, 2 if s != L else 1, None, True, 3, game=g - 2026020000, day=str(d), team=t) for d, i, g, t in U for s in (X, L, S)] + [r(t * 100 + 30, X, 7777, None, True, 7777, game=g - 2026020000, day=str(d), team=t, cls="goalie") for g, d, h, aw, _ in G for t in (h, aw)]); q(p, FILE); q(p, "vacuum analyze"); q(p, "set role service_role; set statement_timeout='8s'")
    slow = {}
    for f in F: s = time.time(); out = q(p, "select * from public.forge_accountability_%s('2026-10-22','2027-04-19')" % f); slow[f] = round(time.time() - s, 2); size = len(out); tally = sum(x[2] if f == "totals" else x[1] if f == "daily" else x[3] for x in out); shows = {"totals": 704, "daily": 180, "coverage": 180}[f]; check(f"season {f}: {shows} rows, every one of 1,312 x 44 = 57,728 player-games", size == shows and tally == 57728, (size, tally))
    check("a season answers in under 3 seconds each", max(slow.values()) < 3, slow); print("NOTE season seconds:", slow, "ledger rows:", q(p, "select count(*) from public.forge_served_forecast_ledger")[0][0])

with tempfile.TemporaryDirectory(prefix="fas", dir=os.environ.get("BLSH_PG_TMP")) as d:
    subprocess.run([PG / "initdb", "-D", d + "/d", "-A", "trust", "-U", "supabase_admin", "--no-locale", "-E", "UTF8", "--no-sync"], check=True, env=ENV, capture_output=True)
    subprocess.run([PG / "pg_ctl", "-D", d + "/d", "-l", d + "/log", "-w", "-o", f"-k {d} -p 55643 -c listen_addresses='' -c TimeZone=UTC -c fsync=off", "start"], check=True, env=ENV, capture_output=True)
    try: main(d, sys.argv[1] if len(sys.argv) > 1 else None)
    finally: subprocess.run([PG / "pg_ctl", "-D", d + "/d", "-w", "-m", "fast", "stop"], env=ENV, capture_output=True)
print("RESULT", "OK" if not bad else f"{bad} FAILED"); sys.exit(bool(bad))
