#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
  printf '%s\n' 'This installer uses the precompiled Linux x86-64 build.' >&2
  exit 1
fi
mkdir -p .runtime
staging=$(mktemp -d .runtime/setup.XXXXXXXX)
trap 'rm -rf -- "$staging"' EXIT

sha_ok() {
  printf '%s  %s\n' "$1" "$2" | sha256sum --check --status
}

release_dir=.runtime/whisper-b5907
worker="$release_dir/whisper-bin-ubuntu-x64/whisper-server"
if [[ ! -x $worker ]]; then
  if [[ -e $release_dir ]]; then
    printf 'Incomplete worker at %s. Move that directory aside and rerun setup.\n' "$release_dir" >&2
    exit 1
  fi
  curl -fL --retry 3 --connect-timeout 15 \
    https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-ubuntu-x64.tar.gz \
    -o "$staging/worker.tar.gz"
  sha_ok a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd "$staging/worker.tar.gz"
  mkdir "$staging/release"
  tar -xzf "$staging/worker.tar.gz" -C "$staging/release"
  test -x "$staging/release/whisper-bin-ubuntu-x64/whisper-server"
  mv -T "$staging/release" "$release_dir"
fi

model=.runtime/ggml-base.bin
model_hash=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe
if ! sha_ok "$model_hash" "$model" 2>/dev/null; then
  curl -fL --retry 3 --connect-timeout 15 \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin \
    -o "$staging/ggml-base.bin"
  sha_ok "$model_hash" "$staging/ggml-base.bin"
  mv -T "$staging/ggml-base.bin" "$model"
fi

printf '%s\n' 'Precompiled whisper.cpp b5907 and verified multilingual Base weights are ready.'
