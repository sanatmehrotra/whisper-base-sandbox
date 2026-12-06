import { readFile } from 'node:fs/promises';
import { wordErrorRate } from './accuracy.mjs';

const base = 'http://127.0.0.1:' + (process.env.WHISPER_UI_PORT ?? 48154);
const count = Number(process.argv[2] ?? 5);
if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('Specify 1 to 50 warm runs.');

function normalizeWav(buffer) {
  let format, audio;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('The sample is not a RIFF WAV file.');
  }
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const name = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const contents = buffer.subarray(offset + 8, offset + 8 + size);
    if (name === 'fmt ') format = contents;
    if (name === 'data') audio = contents;
    offset += 8 + size + (size % 2);
  }
  if (!audio || !format || format.length < 16 || format.readUInt16LE(0) !== 1 ||
      format.readUInt16LE(2) !== 1 || format.readUInt32LE(4) !== 16000 ||
      format.readUInt16LE(14) !== 16) throw new Error('The sample must be 16 kHz mono PCM.');
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(audio.length + 36, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  format.copy(head, 20, 0, 16);
  head.write('data', 36);
  head.writeUInt32LE(audio.length, 40);
  return Buffer.concat([head, audio]);
}

async function sample(file) {
  return normalizeWav(await readFile(new URL('./samples/' + file, import.meta.url)));
}

async function translate(audio) {
  const start = performance.now();
  const response = await fetch(base + '/api/transcribe', {
    method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: audio,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Translation failed.');
  return { ...result, clientMs: Math.round(performance.now() - start) };
}

const info = await fetch(base + '/api/status').then(response => response.json());
console.log(JSON.stringify(info));
const english = await sample('english.wav');
const englishReference = info.englishReference ?? '';
const hinglish = info.hinglishSample ? await sample('hinglish.wav') : null;
const cases = [{ label: 'Technical English', audio: english, reference: englishReference }];
if (hinglish) {
  const mixed = Buffer.concat([english, Buffer.alloc(8000), hinglish.subarray(44)]);
  mixed.writeUInt32LE(mixed.length - 8, 4);
  mixed.writeUInt32LE(mixed.length - 44, 40);
  cases.push(
    { label: 'Technical Hinglish', audio: hinglish, reference: info.hinglishReference },
    { label: 'English followed by Hinglish', audio: mixed, reference: englishReference + ' ' + info.hinglishReference },
  );
}

console.log('First English request on this benchmark run:');
console.log(await translate(english));
for (const test of cases) {
  const runs = [];
  for (let run = 0; run < count; run++) runs.push(await translate(test.audio));
  const elapsed = runs.map(result => result.clientMs).sort((a, b) => a - b);
  const median = (elapsed[Math.floor((count - 1) / 2)] + elapsed[Math.floor(count / 2)]) / 2;
  const result = runs.at(-1);
  console.log(JSON.stringify({
    test: test.label, audioSeconds: result.durationSeconds, runs: count,
    medianMs: median, p95Ms: elapsed[Math.ceil(count * 0.95) - 1],
    maxMs: elapsed.at(-1), passed: elapsed.filter(value => value <= 2000).length,
    workerMs: runs.map(row => row.workerMs),
    realTimeFactor: Number((runs.reduce((sum, row) => sum + row.workerMs, 0) / count / 1000 / result.durationSeconds).toFixed(3)),
    referenceWordErrorRate: wordErrorRate(test.reference, result.text),
    detected: result.language, text: result.text,
  }));
}
