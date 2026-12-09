# --- after the sealed commit (REC ran while the write above was not yet flushed) ---
[ "$(rb rec 2026-12-10 "$fp")" = RECORDED ]
echo "ok  REC committed while a write made between the calls was not yet flushed: an immediate readback says RECORDED"
refused "k1_ar4rec_no_pre" rec 2026-12-10 fixture "$fp"
refused "k1_ar4pre_row_exists" pre 2026-12-10 fixture "$fp"
echo "ok  after REC: a second REC (no_pre) and a PRE (row_exists) are refused"
wait $bg; sleep 2
[ "$(rb rec 2026-12-10 "$fp")" = DIFFERS ]
[ "$("${psql[@]}" -At -c "set role service_role; select public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10') is null
  and public.read_rankings_publication_readiness(20262027, '2026-11-19', '2026-12-10') = public.k1_readiness_compute(20262027, '2026-11-19', '2026-12-10')
  and public.read_k1_rebaseline_input_check('2026-12-10') = public.k1_input_check_compute('2026-12-10')" | tail -1)" = t ]
echo "ok  flush lag: once that write is flushed the readback says DIFFERS and both wrappers compute (hence: A-R5 only after a RECORDED readback taken >= 60 s after REC)"
python3 -I "@HERE@/build_probe.py" 2026-12-10 "@TMP@/probe" >/dev/null
"${psql[@]}" -At -c "select row_to_json(t) from ($(sed -e '/^begin transaction/d' -e '/^set local/d' -e '/^--/d' "@TMP@/probe/INPUT-CHECK-TIMING-2026-12-10.sql" | sed 's/;$//')) t" > "@TMP@/pr.json"
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); r["ro"]="on"; r["stmt_timeout"]="115s"; json.dump([r], open(sys.argv[1],"w"))' "@TMP@/pr.json"
pv=$(python3 -I "@HERE@/check_probe.py" "@TMP@/pr.json") && echo "$pv" | grep -q '"verdict": "FITS"'
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); r[0]["input_check_ms"]=57501; json.dump(r, open(sys.argv[1],"w"))' "@TMP@/pr.json"
ps=$(python3 -I "@HERE@/check_probe.py" "@TMP@/pr.json" && echo "exit 0" || echo "exit $?")
echo "$ps" | grep -q '"verdict": "STOP"' && echo "$ps" | grep -q "^exit 2$" || { echo "probe checker did not STOP at 57501 ms: $ps"; exit 1; }
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); r[0]["input_check_ms"]=35000; json.dump(r, open(sys.argv[1],"w"))' "@TMP@/pr.json"
pp=$(python3 -I "@HERE@/check_probe.py" "@TMP@/pr.json" && echo "exit 0" || echo "exit $?")
echo "$pp" | grep -q '"verdict": "STOP"' && echo "$pp" | grep -q "projected G-R2c 63000 ms" || { echo "probe checker did not STOP on the G-R2c projection: $pp"; exit 1; }
echo "ok  probe: the timing read runs read-only as postgres; its checker says FITS here ($(echo "$pv" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["input_check_ms"])') ms) and STOP (exit 2) above 57.5 s, or when 1.8 x the probe (projected G-R2c) is over 57.5 s (35,000 ms -> 63,000)"
