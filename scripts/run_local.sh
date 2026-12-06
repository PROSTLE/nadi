#!/bin/sh
# Run Nadi on Linux / WSL for development. Real-time priorities need root:
#   sudo scripts/run_local.sh
# Without root it still runs, just without SCHED_FIFO.
set -e
cd "$(dirname "$0")/.."
make
echo "Open http://localhost:8080/  (Ctrl+C to stop)"
exec ./build/nadi_super -d web -p 8080 "$@"
