#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

public_url=${1:-}
if [[ ! $public_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
  printf 'Usage: bash deploy-vm.sh https://your-vm.your-network.ts.net\n' >&2
  exit 1
fi
if (( EUID == 0 )); then
  printf '%s\n' 'Run as your regular SSH user. The script invokes sudo for systemd.' >&2
  exit 1
fi
node_path=$(command -v node) || { printf '%s\n' 'Install Node.js 22 first.' >&2; exit 1; }
node_path=$(realpath "$node_path")
repo_dir=$(pwd -P)
if [[ ! $repo_dir =~ ^/[a-zA-Z0-9_/.-]+$ || ! $node_path =~ ^/[a-zA-Z0-9_/.-]+$ ]]; then
  printf '%s\n' 'Use standard Linux paths for the repo and Node executable.' >&2
  exit 1
fi
"$node_path" -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1)' ||
  { printf '%s\n' 'Install Node.js 22 or newer first.' >&2; exit 1; }

bash setup-linux.sh
sudo tee /etc/systemd/system/whisper-base-sandbox.service >/dev/null <<EOF
[Unit]
Description=Whisper Base Sandbox
After=network.target

[Service]
User=$(id -un)
WorkingDirectory=$repo_dir
ExecStart=$node_path server.mjs
Environment=WHISPER_PUBLIC_URL=$public_url
Environment=WHISPER_UI_PORT=48154
Environment=WHISPER_WORKER_PORT=48155
Environment=WHISPER_THREADS=1
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable whisper-base-sandbox.service
sudo systemctl restart whisper-base-sandbox.service
for attempt in {1..30}; do
  if status=$(curl -fsS --max-time 2 http://127.0.0.1:48154/api/status 2>/dev/null); then
    printf '%s\n' "$status"
    exit 0
  fi
  sleep 1
done
sudo journalctl -u whisper-base-sandbox.service -n 20 --no-pager >&2
exit 1
