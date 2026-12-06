import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const project = dirname(fileURLToPath(import.meta.url));
const runtime = join(project, '.runtime');
const host = '127.0.0.1';
const port = Number(process.env.WHISPER_UI_PORT ?? 48154);
const workerPort = Number(process.env.WHISPER_WORKER_PORT ?? 48155);
const threads = Number(process.env.WHISPER_THREADS ?? 1);
const localHost = host + ':' + port;
const localUrl = 'http://' + localHost;
const publicUrl = process.env.WHISPER_PUBLIC_URL ? new URL(process.env.WHISPER_PUBLIC_URL) : null;
if (publicUrl && publicUrl.protocol !== 'https:') {
  console.error('WHISPER_PUBLIC_URL must use HTTPS.');
  process.exit(1);
}
const base = publicUrl?.origin ?? localUrl;
const allowedHosts = new Set([localHost, publicUrl?.host]);
const allowedOrigins = new Set([localUrl, publicUrl?.origin]);
const workerPath = '/' + randomUUID();
const workerUrl = 'http://' + host + ':' + workerPort + workerPath;
const modelName = 'Whisper base';
const modelMiB = 142;
const maxAudioSeconds = 180;
const audioLimit = 44 + maxAudioSeconds * 16000 * 2;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/capture.js', ['capture.js', 'text/javascript; charset=utf-8']],
  ['/accuracy.mjs', ['accuracy.mjs', 'text/javascript; charset=utf-8']],
  ['/samples/english.wav', ['samples/english.wav', 'audio/wav']],
  ['/samples/hinglish.wav', ['samples/hinglish.wav', 'audio/wav']],
]);

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function validWav(data) {
  return data.length >= 46 && data.length % 2 === 0 &&
    data.toString('ascii', 0, 4) === 'RIFF' && data.readUInt32LE(4) === data.length - 8 &&
    data.toString('ascii', 8, 16) === 'WAVEfmt ' && data.readUInt32LE(16) === 16 &&
    data.readUInt16LE(20) === 1 && data.readUInt16LE(22) === 1 &&
    data.readUInt32LE(24) === 16000 && data.readUInt32LE(28) === 32000 &&
    data.readUInt16LE(32) === 2 && data.readUInt16LE(34) === 16 &&
    data.toString('ascii', 36, 40) === 'data' && data.readUInt32LE(40) === data.length - 44;
}

async function transcribe(req, res) {
  const started = performance.now();
  const length = Number(req.headers['content-length']);
  if (req.headers['content-type'] !== 'audio/wav' || !Number.isInteger(length)) {
    return json(res, 400, { error: 'Send a WAV file with its length.' });
  }
  if (length > audioLimit) return json(res, 413, { error: 'Use a clip up to 3 minutes.' });

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const audio = Buffer.concat(chunks);
  if (!validWav(audio)) return json(res, 400, { error: 'Expected a 16 kHz mono PCM WAV file.' });

  const durationSeconds = (audio.length - 44) / 32000;
  let peak = 0;
  for (let offset = 44; offset < audio.length; offset += 2) {
    peak = Math.max(peak, Math.abs(audio.readInt16LE(offset)));
  }
  if (peak <= 1) {
    console.info(JSON.stringify({ event: 'silent-input', durationSeconds }));
    return json(res, 200, {
      text: '', language: null, durationSeconds, workerMs: 0, serverMs: Math.round(performance.now() - started),
    });
  }

  const form = new FormData();
  form.set('file', new Blob([audio], { type: 'audio/wav' }), 'clip.wav');
  form.set('language', 'auto');
  form.set('translate', 'true');
  form.set('response_format', 'verbose_json');
  form.set('token_timestamps', 'false');
  form.set('no_language_probabilities', 'true');
  form.set('temperature', '0');
  form.set('temperature_inc', '0.2');
  form.set('beam_size', '5');
  form.set('best_of', '5');
  form.set('suppress_non_speech', 'true');
  const workerStart = performance.now();
  const upstream = await fetch(workerUrl + '/inference', {
    method: 'POST', body: form, signal: AbortSignal.timeout(120000),
  });
  const payload = await upstream.json();
  const workerMs = performance.now() - workerStart;
  if (!upstream.ok || typeof payload.text !== 'string') {
    return json(res, 502, { error: 'Whisper could not translate this clip.' });
  }
  const segments = Array.isArray(payload.segments) ? payload.segments : [];
  const needsReview = segments.length > 0 && segments.every(segment => segment.avg_logprob < -1);
  const result = {
    text: payload.text.trim(), language: payload.language ?? null, durationSeconds, needsReview,
    workerMs: Math.round(workerMs), serverMs: Math.round(performance.now() - started),
  };
  console.info(JSON.stringify({
    event: 'translation', language: result.language, durationSeconds, peak, segments: segments.length,
    needsReview, workerMs: result.workerMs, serverMs: result.serverMs,
  }));
  return json(res, 200, result);
}

let translating = false;

async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!req.headers.host || !allowedHosts.has(req.headers.host) ||
      (req.headers.origin && !allowedOrigins.has(req.headers.origin))) {
    return json(res, 403, { error: 'Open the sandbox using its own URL.' });
  }
  const url = new URL(req.url, base);
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return json(res, 200, {
      model: modelName, modelMiB, runtime: 'whisper.cpp b5907', threads, workerStartupMs,
      workerBuild: 'release',
      englishReference: 'The electrophysiologist distinguished supraventricular tachycardia from atrial fibrillation. Meanwhile, the cryptographer reviewed the post-quantum key encapsulation mechanism and flagged a nondeterministic race condition.',
      hinglishSample: existsSync(join(project, 'samples', 'hinglish.wav')),
      hinglishReference: 'Now type the following. Reduce costs. Reduce dependence on a few vendors. Develop customized applications. You can change the font type and size here the same way we did in LibreOffice Writer documents. Select one line of text. In the text formatting toolbar, change the font from Albany to Arial Black.',
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/transcribe') {
    if (translating) {
      res.setHeader('Retry-After', '2');
      return json(res, 429, { error: 'Another clip is processing. Please retry in a moment.' });
    }
    translating = true;
    try { await transcribe(req, res); } finally { translating = false; }
    return;
  }
  const asset = staticFiles.get(url.pathname);
  if (req.method !== 'GET' || !asset) return json(res, 404, { error: 'Page not found.' });
  const contents = await readFile(join(project, asset[0])).catch(() => null);
  if (!contents) return json(res, 404, { error: 'This sample is unavailable.' });
  res.writeHead(200, { 'Content-Type': asset[1] });
  res.end(contents);
}

const binaries = join(runtime, 'whisper-b5907', 'whisper-bin-ubuntu-x64');
const binary = join(binaries, 'whisper-server');
const model = join(runtime, 'ggml-base.bin');
if (!existsSync(binary) || !existsSync(model)) {
  console.error('Missing the precompiled Linux worker or Base model. Run bash setup-linux.sh.');
  process.exit(1);
}
if (![port, workerPort].every(value => Number.isInteger(value) && value > 1024 && value <= 65535) ||
    port === workerPort || !Number.isInteger(threads) || threads < 1 || threads > 64) {
  console.error('Use different valid ports and a thread count from 1 to 64.');
  process.exit(1);
}

const workerStarted = performance.now();
const worker = spawn(binary, [
  '--host', host, '--port', String(workerPort), '--model', model,
  '--threads', String(threads), '--no-gpu', '--request-path', workerPath,
], {
  cwd: binaries,
  env: { ...process.env, LD_LIBRARY_PATH: [binaries, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stopReason;
let workerStartupMs;
let logs = '';
const rememberLog = data => { logs = (logs + data.toString()).slice(-4000); };
worker.stdout.on('data', rememberLog);
worker.stderr.on('data', rememberLog);
worker.on('error', error => { stopReason = error.message; });
worker.on('exit', (code, signal) => {
  stopReason = 'Whisper process exited (' + (signal ?? code) + ').';
  if (server.listening) {
    console.error(stopReason);
    server.close();
    process.exitCode = 1;
  }
});

const server = createServer((req, res) => {
  handle(req, res).catch(error => {
    if (!res.destroyed && !res.headersSent) {
      json(res, error.name === 'TimeoutError' ? 504 : 502,
        { error: 'Whisper did not return a result. Check the sandbox terminal and retry.' });
    }
    console.error(error.message);
  });
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    worker.kill();
    server.close();
  });
}
process.on('exit', () => worker.kill());

try {
  for (let attempt = 0; attempt < 100 && workerStartupMs === undefined; attempt++) {
    if (stopReason) throw new Error(stopReason);
    const response = await fetch(workerUrl + '/health', { signal: AbortSignal.timeout(250) }).catch(() => null);
    if (response) await response.arrayBuffer();
    if (response?.ok && !stopReason) {
      workerStartupMs = Math.round(performance.now() - workerStarted);
    } else {
      await delay(100);
    }
  }
  if (workerStartupMs === undefined) throw new Error('Whisper did not become ready.');
  server.on('error', error => {
    console.error(error.message);
    worker.kill();
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log('Whisper Sandbox  ' + base);
    console.log(modelName + ' · CPU · ' + threads + ' threads · ready in ' + workerStartupMs + ' ms');
  });
} catch (error) {
  console.error(error.message + '\n' + logs);
  worker.kill();
  process.exitCode = 1;
}
