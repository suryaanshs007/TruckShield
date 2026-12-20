#!/usr/bin/env bash
# Seed demo data: the server seeds OSM safe zones itself on start. This records the hero run
# (relay-main, seed 48) with a patrol acknowledgement made through the real REST API.
set -e
cd "$(dirname "$0")/../sim" && npx tsx src/hero-run.ts "$@"
