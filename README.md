# Whisper Base Sandbox

A standalone browser tester that records or uploads clips up to three minutes, detects the spoken language, and returns English text. It keeps one multilingual Base model loaded and accepts one translation at a time. Use the Technical English and Technical Hinglish samples to compare the transcript with an English reference.

## Install on the VM

Use an x86-64 Linux VM with Node.js 22 or newer. On Debian or Ubuntu, install Git and curl if needed.

~~~bash
sudo apt update
sudo apt install -y git curl ca-certificates
node --version
~~~

Install [Node.js 22 LTS for Linux x64](https://nodejs.org/en/download) if the VM has an older version. Clone this repository and enter its directory. A private repo requires read access for the VM, for example a GitHub read-only deploy key.

~~~bash
git clone YOUR_GITHUB_CLONE_URL whisper-base-sandbox
cd whisper-base-sandbox
bash setup-linux.sh
~~~

Setup downloads the precompiled Linux x64 CPU worker from whisper.cpp b5907 and the 142 MiB multilingual Base weights. It verifies both SHA-256 checksums on first install. The CPU worker selects an instruction set supported by the VM. No compiler or CUDA is required. Git contains the app and the samples. The worker and model are stored in the ignored `.runtime/` directory.

## Give testers an HTTPS URL

Install and sign in to [Tailscale on the new VM](https://tailscale.com/docs/install/linux). Create a persistent [Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel) for the loopback app.

~~~bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo systemctl enable --now tailscaled
sudo tailscale up
sudo tailscale funnel --bg http://127.0.0.1:48154
~~~

Open any sign-in or Funnel approval link it prints and rerun the last command if prompted. Paste the exact HTTPS URL into the deployment command from the repository root.

~~~bash
bash deploy-vm.sh https://your-vm.your-network.ts.net
~~~

The script installs a systemd service that starts on boot. Whisper starts with one CPU thread on the e2-micro. The Node and worker ports listen on loopback. Testers only need the HTTPS link. Anyone with the Funnel URL can submit a clip.

## Verify and update

Open the public URL, record a short English clip, and confirm it returns a transcript. To check the service or run the bundled benchmark on the VM:

~~~bash
sudo systemctl status whisper-base-sandbox --no-pager
curl -fsS http://127.0.0.1:48154/api/status
node benchmark.mjs 3
~~~

To deploy a source update from the cloned repository:

~~~bash
git pull --ff-only
bash deploy-vm.sh https://your-vm.your-network.ts.net
~~~

For errors, run `sudo journalctl -u whisper-base-sandbox -n 50 --no-pager`.

## Sample credits

- Technical English is an original script synthesized with Microsoft Zira.
- Technical Hinglish joins three excerpts from the [OpenSLR MUCS 2021 Hindi–English dataset](https://www.openslr.org/104/), segments 103085_w5Jyq3XMbb3WwiKQ_0037–0039, distributed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The test files were sourced from the [MUCS dataset distribution](https://huggingface.co/datasets/dianavdavidson/MUCS-Hinglish).
