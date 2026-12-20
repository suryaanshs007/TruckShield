#!/usr/bin/env bash
# Reset the world (and the cloud server's demo state) to a scenario: scripts/reset.sh [scenario] [seed]
sc="${1:-relay-main}"; seed="${2:-}"
body="{\"action\":\"reset\",\"scenario\":\"$sc\",\"autoplay\":false${seed:+,\"seed\":$seed}}"
curl -fsS -X POST -H 'content-type: application/json' -d "$body" http://127.0.0.1:8790/api/control | head -c 300; echo
