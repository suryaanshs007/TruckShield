#!/usr/bin/env bash
# Health of every local component. Exit code 0 only when all core services are up.
# Pass --require-live to also require all expected live Wokwi boards to be LIVE: hello plus a fresh roundtrip
# (engine sim/ping -> board sim/pong for the current run, or tick acks) within the last few seconds.
ok=0
require_live=0
[ "${1:-}" = "--require-live" ] && require_live=1

chk() {
  if out=$(curl -fsS --max-time 3 "$2" 2>/dev/null) && { [ -z "${3:-}" ] || printf '%s' "$out" | grep -q "$3"; }; then
    printf '  %-10s UP    %s\n' "$1" "$(printf '%s' "$out" | tr -s '\n ' ' ' | head -c 100)"
  else
    printf '  %-10s DOWN  %s\n' "$1" "$2"
    ok=1
  fi
}
echo "health:"
chk server  http://127.0.0.1:8080/actuator/health '"status":"UP"'
chk patrol  http://127.0.0.1:8080/api/status      '"mqttConnected":true'
chk engine  http://127.0.0.1:8790/api/health      '"ok":true'
chk broker  http://127.0.0.1:9001/                'truckshield broker ok'
chk web     http://127.0.0.1:5199/                'TruckShield'

if state_json=$(curl -fsS --max-time 3 http://127.0.0.1:8790/api/state 2>/dev/null); then
  clients_json=$(curl -fsS --max-time 3 http://127.0.0.1:9001/clients 2>/dev/null || printf '{}')
  board_line=$(node -e '
    const s = JSON.parse(process.argv[1]);
    let c = {};
    try { c = JSON.parse(process.argv[2]); } catch {}
    const devs = Array.isArray(s.devices) ? s.devices : [];
    const parts = devs.map((d) => {
      const n = (c.wokwi && c.wokwi[d.id]) ? c.wokwi[d.id].length : 0;
      const st = d.backend === "wokwi-live"
        ? (d.hello && d.roundtrip && d.fresh && !d.stale ? `LIVE_WOKWI(mqtt=${n},rtt=${d.rttMs ?? "?"}ms)` : d.stale ? "WOKWI_STALE" : d.hello ? "WOKWI_HELLO_NO_ROUNDTRIP" : "WOKWI_WAIT")
        : (d.fallbackChosen ? "FALLBACK" : "LOCAL_FW");
      return `${d.id}=${st}`;
    });
    const missing = devs.filter((d) => d.expectedBackend === "wokwi-live" && (d.backend !== "wokwi-live" || !d.hello || !d.roundtrip || !d.fresh || d.stale)).length;
    console.log(`${missing}|${parts.join(" ")}`);
  ' "$state_json" "$clients_json" 2>/dev/null || printf '1|unreadable')
  missing_cnt="${board_line%%|*}"
  board_summary="${board_line#*|}"
  if [ "$missing_cnt" = "0" ]; then
    printf '  %-10s OK    %s\n' "boards" "$board_summary"
  else
    printf '  %-10s WAIT  %s\n' "boards" "$board_summary"
    [ "$require_live" = "1" ] && ok=1
  fi
fi
exit $ok
