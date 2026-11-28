#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /home/runner

check_identity() {
    python3 - <<'PY'
import json, os
from pathlib import Path
c = json.loads(Path('.runner').read_text(encoding='utf-8-sig'))
assert c['agentName'] == os.environ['RUNNER_NAME'], 'Runner identity mismatch'
assert c['gitHubUrl'].rstrip('/').lower() == os.environ['RUNNER_URL'].rstrip('/').lower(), 'Repository mismatch'
assert c['agentId'] > 0
assert Path('.credentials').is_file()
print('Registered identity verified:', c['agentName'])
PY
}

case "${1:-run}" in
    register)
        if [[ -s .runner ]]; then
            check_identity
            exit 0
        fi
        IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN
        [[ -n "$ACTIONS_RUNNER_INPUT_TOKEN" ]] || { echo 'A registration token is required' >&2; exit 2; }
        export ACTIONS_RUNNER_INPUT_TOKEN
        ./config.sh --unattended --url "$RUNNER_URL" --name "$RUNNER_NAME" \
            --labels "$RUNNER_LABELS" --work _work
        unset ACTIONS_RUNNER_INPUT_TOKEN
        chmod 600 .runner .credentials .credentials_rsaparams
        check_identity
        ;;
    run)
        check_identity
        mkdir -p "$RUNNER_TOOL_CACHE"
        exec ./run.sh
        ;;
    identity)
        check_identity
        ;;
    *)
        exec "$@"
        ;;
esac
