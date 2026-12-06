import { wordErrorRate } from './accuracy.mjs';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));
const sampleLimit = 180;
const results = [];
let engine, clip, latest, recorder, activity, previewUrl;
const wave = ui.wave.getContext('2d');
const ms = value => value + ' ms';
const seconds = value => (value / 1000).toFixed(2) + ' s';
const formatDuration = value => value < 60 ? value + ' s' : Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0');

function refreshControls() {
  const busy = Boolean(activity);
  const recording = activity === 'recording';
  ui.record.disabled = !engine || (busy && !recording);
  ui.record.dataset.recording = String(recording);
  ui.recordText.textContent = recording ? 'Stop & translate' : 'Record';
  for (const control of [ui.upload, ui.englishSample, ui.hinglishSample, ui.reference]) {
    control.disabled = busy;
  }
  ui.run.disabled = ui.repeat.disabled = !clip || !engine || busy;
  ui.copy.disabled = !latest?.text || busy;
  ui.export.disabled = !results.length || busy;
}

function showStatus(message) {
  ui.activity.textContent = message;
}

function paintWave(samples) {
  const width = ui.wave.clientWidth;
  const height = ui.wave.clientHeight;
  const ratio = window.devicePixelRatio || 1;
  if (ui.wave.width !== Math.round(width * ratio) || ui.wave.height !== Math.round(height * ratio)) {
    ui.wave.width = Math.round(width * ratio);
    ui.wave.height = Math.round(height * ratio);
  }
  wave.setTransform(ratio, 0, 0, ratio, 0, 0);
  wave.clearRect(0, 0, width, height);
  const count = Math.max(1, Math.floor((width - 24) / 5));
  wave.strokeStyle = '#324961';
  wave.beginPath();
  wave.moveTo(12, height / 2);
  wave.lineTo(width - 12, height / 2);
  wave.stroke();
  if (!samples?.length) return;

  wave.fillStyle = '#8ae9c8';
  for (let index = 0; index < count; index++) {
    const start = Math.floor(index * samples.length / count);
    const end = Math.floor((index + 1) * samples.length / count);
    let peak = 0;
    for (let cursor = start; cursor < end; cursor++) peak = Math.max(peak, Math.abs(samples[cursor]));
    const amplitude = Math.min(height - 8, Math.max(2, peak * height * 1.5));
    wave.fillRect(12 + index * 5, (height - amplitude) / 2, 2, amplitude);
  }
}

function pcmWav(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']]) {
    [...text].forEach((letter, i) => view.setUint8(offset + i, letter.charCodeAt(0)));
  }
  for (const [offset, value] of [[4, buffer.byteLength - 8], [16, 16], [24, 16000], [28, 32000], [40, buffer.byteLength - 44]]) {
    view.setUint32(offset, value, true);
  }
  for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) view.setUint16(offset, value, true);
  samples.forEach((sample, index) => {
    const level = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + 2 * index, Math.min(32767, Math.round(level * 32768)), true);
  });
  return new Blob([buffer], { type: 'audio/wav' });
}

async function prepareAudio(blob) {
  if (!blob.size || blob.size > 75 * 1024 * 1024) throw new Error('Choose an audio file up to 75 MiB.');
  const decoder = new OfflineAudioContext(1, 1, 16000);
  let buffer;
  try {
    buffer = await decoder.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('This browser could not decode the audio. Try a WAV or MP3 file.');
  }
  if (buffer.duration > sampleLimit) throw new Error('Choose an audio clip up to 3 minutes.');
  return normalizeAudio(buffer);
}

async function normalizeAudio(buffer) {
  const length = Math.min(sampleLimit * 16000, Math.round(buffer.duration * 16000));
  if (length < 1600) throw new Error('Record at least a tenth of a second of audio.');
  if (buffer.sampleRate === 16000 && buffer.numberOfChannels === 1) {
    const samples = buffer.getChannelData(0).subarray(0, length);
    return { wav: pcmWav(samples), samples, duration: length / 16000 };
  }
  const renderer = new OfflineAudioContext(1, length, 16000);
  const source = renderer.createBufferSource();
  source.buffer = buffer;
  source.connect(renderer.destination);
  source.start();
  const normalized = await renderer.startRendering();
  const samples = normalized.getChannelData(0);
  return { wav: pcmWav(samples), samples, duration: length / 16000 };
}

function updateAccuracy() {
  const score = latest ? wordErrorRate(ui.reference.value, latest.text) : null;
  ui.accuracy.textContent = score === null
    ? 'Word error rate counts wording differences. Review translated meaning against the audio.'
    : score.toFixed(1) + '% word error rate against the reference. Valid paraphrases can count as differences.';
}

function resetResult() {
  latest = null;
  ui.transcript.textContent = 'Your transcript will appear here.';
  ui.transcript.classList.add('empty');
  ui.total.textContent = '—';
  ui.totalLabel.textContent = 'Action to transcript';
  for (const cell of [ui.prepare, ui.worker, ui.server, ui.rtf]) cell.textContent = '—';
  ui.target.textContent = '≤ 2 s target';
  delete ui.target.dataset.pass;
  updateAccuracy();
}

function loadAudio(prepared, name, reference, started) {
  clip = { ...prepared, name, preparationMs: Date.now() - started };
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(clip.wav);
  ui.playback.src = ui.download.href = previewUrl;
  ui.playback.hidden = ui.download.hidden = false;
  ui.clipName.textContent = name;
  ui.clipTime.textContent = formatDuration(clip.duration < 60 ? clip.duration.toFixed(2) : clip.duration);
  ui.reference.value = reference;
  resetResult();
  paintWave(clip.samples);
}

async function selectClip(getBlob, name, reference) {
  activity = 'preparing';
  refreshControls();
  showStatus('Preparing audio…');
  try {
    const started = Date.now();
    loadAudio(await prepareAudio(await getBlob()), name, reference ?? '', started);
    showStatus('Ready to translate.');
  } catch (error) {
    showStatus(error.message);
  } finally {
    activity = null;
    refreshControls();
  }
}

function addResult(result) {
  results.push(result);
  const row = document.createElement('tr');
  const label = result.language ? result.language[0].toUpperCase() + result.language.slice(1) : '—';
  for (const value of [result.clip, label, ms(result.endToEndMs), ms(result.workerMs), result.passed ? 'Met' : 'Missed']) {
    const cell = row.insertCell();
    cell.textContent = value;
  }
  ui.runs.prepend(row);
  ui.historyTable.hidden = false;
}

async function translate(actionStart, action) {
  const response = await fetch('/api/transcribe', {
    method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: clip.wav,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Translation failed.');
  ui.transcript.textContent = result.text || 'No English text was returned.';
  ui.transcript.classList.toggle('empty', !result.text);
  const total = Date.now() - actionStart;
  const run = {
    ...result, clip: clip.name, action, audioPreparationMs: clip.preparationMs,
    endToEndMs: Math.round(total), passed: total <= 2000,
    reference: ui.reference.value, wordErrorRate: wordErrorRate(ui.reference.value, result.text),
  };
  latest = run;
  ui.total.textContent = seconds(run.endToEndMs);
  ui.totalLabel.textContent = action === 'stop' ? 'Stop to transcript' : 'Translate to transcript';
  ui.target.textContent = run.passed ? 'Met ≤ 2 s' : 'Over 2 s';
  ui.target.dataset.pass = String(run.passed);
  ui.prepare.textContent = ms(clip.preparationMs) + (action === 'stop' ? '' : ' before run');
  ui.worker.textContent = ms(result.workerMs);
  ui.server.textContent = ms(result.serverMs);
  ui.rtf.textContent = (result.workerMs / 1000 / result.durationSeconds).toFixed(2) + '×';
  updateAccuracy();
  addResult(run);
  return run;
}

async function runClip(repeats, started = Date.now(), action = 'translate') {
  activity = 'translating';
  refreshControls();
  const batch = [];
  try {
    for (let index = 0; index < repeats; index++) {
      showStatus(repeats === 1 ? 'Translating…' : 'Translating run ' + (index + 1) + ' of ' + repeats + '…');
      batch.push(await translate(index === 0 ? started : Date.now(), action));
    }
    if (!latest.text) showStatus('No English text was returned. Check your input and try again.');
    else if (latest.needsReview) showStatus('Whisper may have misheard this clip. Play it back and check the English text.');
    else if (latest.language && latest.language !== 'english') showStatus('Check the translation against the recording. Whisper can mishear mixed speech.');
    else showStatus('Translation complete.');
    if (repeats > 1) {
      const times = batch.map(run => run.endToEndMs).sort((a, b) => a - b);
      const passCount = batch.filter(run => run.passed).length;
      ui.summary.textContent = 'Last 5 runs · median ' + ms(times[2]) + ' · slowest ' +
        ms(times.at(-1)) + ' · ' + passCount + '/5 met the 2 s target.';
    }
  } catch (error) {
    showStatus(error.message);
    if (batch.length) ui.summary.textContent = 'Repeat check stopped after ' + batch.length + ' successful runs.';
  } finally {
    activity = null;
    refreshControls();
  }
}

async function startRecording() {
  activity = 'requesting';
  refreshControls();
  showStatus('Waiting for microphone access…');
  let stream, context, node, clock, animation, flushTimeout;
  const closeCapture = () => {
    clearInterval(clock);
    clearTimeout(flushTimeout);
    cancelAnimationFrame(animation);
    stream?.getTracks().forEach(track => track.stop());
    if (context && context.state !== 'closed') void context.close();
    recorder = null;
  };
  const restoreClip = error => {
    closeCapture();
    paintWave(clip?.samples);
    ui.clipName.textContent = clip?.name ?? 'Record, upload, or load a sample';
    ui.clipTime.textContent = clip ? formatDuration(clip.duration < 60 ? clip.duration.toFixed(2) : clip.duration) : '0.00 s';
    activity = null;
    showStatus(error);
    refreshControls();
  };
  try {
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode !== 'function') {
      throw new Error('Microphone recording is unavailable here. Open the sandbox over HTTPS or localhost and allow microphone access.');
    }
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    context = new AudioContext();
    await context.audioWorklet.addModule('/capture.js');
    await context.resume();
    node = new AudioWorkletNode(context, 'microphone-capture', {
      channelCount: 1, channelCountMode: 'explicit', processorOptions: { maxSeconds: sampleLimit },
    });
    const mic = context.createMediaStreamSource(stream);
    const meter = context.createAnalyser();
    mic.connect(meter);
    node.connect(context.destination);
    const levels = new Float32Array(meter.fftSize);
    const recordingStarted = Date.now();
    let stoppedAt;
    const stop = () => {
      if (activity !== 'recording') return;
      stoppedAt = Date.now();
      activity = 'preparing';
      clearInterval(clock);
      cancelAnimationFrame(animation);
      refreshControls();
      showStatus('Preparing your recording…');
      flushTimeout = setTimeout(() => restoreClip('The microphone stopped responding. Try recording again.'), 2000);
      node.port.postMessage('stop');
    };
    const draw = () => {
      meter.getFloatTimeDomainData(levels);
      paintWave(levels);
      animation = requestAnimationFrame(draw);
    };
    node.port.onmessage = async ({ data: samples }) => {
      if (activity !== 'preparing') return;
      closeCapture();
      try {
        if (samples.length < context.sampleRate / 10) throw new Error('No microphone audio was captured. Check your input and try again.');
        const buffer = context.createBuffer(1, samples.length, context.sampleRate);
        buffer.copyToChannel(samples, 0);
        loadAudio(await normalizeAudio(buffer), 'Microphone recording', '', stoppedAt);
        await runClip(1, stoppedAt, 'stop');
      } catch (error) {
        restoreClip(error.message);
      }
    };
    node.onprocessorerror = () => restoreClip('The microphone could not capture audio. Try recording again.');
    stream.getAudioTracks().forEach(track => track.addEventListener('ended', stop));
    recorder = { stop };
    activity = 'recording';
    ui.playback.pause();
    ui.clipName.textContent = 'Recording from your microphone';
    ui.clipTime.textContent = '0 s';
    showStatus('Recording. Stops automatically at 3 minutes.');
    mic.connect(node);
    draw();
    clock = setInterval(() => {
      const elapsed = Math.max(0, Math.floor((Date.now() - recordingStarted) / 1000));
      ui.clipTime.textContent = formatDuration(Math.min(elapsed, sampleLimit));
      if (elapsed >= sampleLimit) stop();
    }, 100);
  } catch (error) {
    restoreClip(error.name === 'NotAllowedError'
      ? 'Microphone access was denied. Allow it in your browser or upload a clip.'
      : error.message);
  }
  refreshControls();
}

async function sample(name) {
  const response = await fetch('/samples/' + name + '.wav');
  if (!response.ok) throw new Error('This sample is unavailable.');
  return response.blob();
}

ui.record.addEventListener('click', () => recorder ? recorder.stop() : startRecording());
ui.upload.addEventListener('click', () => ui.file.click());
ui.file.addEventListener('change', () => {
  const file = ui.file.files[0];
  if (file) void selectClip(() => file, file.name);
  ui.file.value = '';
});
ui.englishSample.addEventListener('click', () => selectClip(() => sample('english'), 'English · Technical vocabulary', engine?.englishReference));
ui.hinglishSample.addEventListener('click', () => selectClip(() => sample('hinglish'), 'Hinglish · Software tutorial', engine?.hinglishReference ?? ''));
ui.run.addEventListener('click', () => runClip(1));
ui.repeat.addEventListener('click', () => runClip(5));
ui.reference.addEventListener('input', updateAccuracy);
ui.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(latest.text);
    showStatus('Transcript copied.');
  } catch {
    showStatus('Could not access the clipboard. Select the transcript to copy it manually.');
  }
});
ui.export.addEventListener('click', () => {
  const data = new Blob([JSON.stringify({ engine, results }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'whisper-benchmark.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
window.addEventListener('resize', () => { if (!recorder) paintWave(clip?.samples); });

try {
  const status = await fetch('/api/status');
  if (!status.ok) throw new Error('Engine unavailable.');
  engine = await status.json();
  ui.modelName.textContent = engine.model;
  ui.modelDetails.textContent = 'Multilingual · ' + engine.modelMiB + ' MiB · CPU';
  ui.connection.dataset.ready = 'true';
  ui.connection.textContent = 'Whisper engine ready';
  ui.startup.textContent = ms(engine.workerStartupMs);
  ui.hinglishSample.hidden = !engine.hinglishSample;
} catch {
  ui.connection.textContent = 'Whisper engine unavailable';
  showStatus('Reload this page when the sandbox is ready.');
}
paintWave();
refreshControls();
