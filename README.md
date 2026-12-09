# Talk Talk

Speech to text that stays on your device, in the edulab look. Cohere Transcribe 2 runs in the browser
on WebGPU (WebAssembly as a fallback), with word timestamps, speaker labels and live transcription of
the microphone, another tab or a file. Nothing is uploaded.

The Speak tab goes the other way: text to speech in Polish (7 voices) and English (3 voices) with
[Wilga](https://huggingface.co/lion-ai/wilga), a 24 MB model that runs on the CPU. It shows each sentence
the way the model reads it out (numbers, times and abbreviations in words) and the sounds it is made of,
highlighted as they play.

Live: https://talk-talk.warsztaty-ai.com/

A port of [Earshot](https://huggingface.co/spaces/rjwittams/earshot) by rjwittams (Apache 2.0); see
[NOTICE.md](NOTICE.md) for what was changed.

## Run it

```bash
python3 serve.py          # http://127.0.0.1:8123/
```

Any static host works too. `serve.py` adds the cross-origin isolation headers, which give WebAssembly
threads and the page-memory figure on the Measure tab; the live site is served without them.

The first visit downloads the model from the Hugging Face Hub (Nano: about 285 MB) and keeps it in the
browser. The switch in the top bar changes to Large (Cohere Transcribe 2.0 at full size, about 1.27 GB:
slower, slightly more accurate); Nano is the default. Needs Chrome or Edge with WebGPU for the fast path.

The Speak tab downloads Wilga the first time it is opened (Polish: about 28 MB, English: about 40 MB) and
keeps it in the browser's cache storage. It needs no GPU.

## Useful addresses

- `?encoder=fp32` – full-precision encoder, for GPUs where the 16-bit one gives wrong text.
- `?device=wasm` – run on the CPU.
- `?model=large-q4` – the Large model.
- `?source=media&media=reading&pace=ahead&run=1` – transcribe the bundled 25 s clip on load.
- `#speak` – open the Speak tab.
- `#measurements` – open the Measure tab.

## Layout

- `index.html`, `css/` – the edulab page.
- `js/shell.js` – page shell (icons, nav, Reset). `js/main.js` – the app. Other `js/*.js` – the engine.
- `js/speak.js`, `js/speak-worker.js` – the Speak tab. `js/wilga/` – Wilga's browser library, with its licence.
- `assets/` – tokenizers, mel filters, example recordings.

## Licences

The app is Apache 2.0, like Earshot. Wilga (the Speak tab's model, its text front ends and `js/wilga/wilga.js`)
is CC BY-NC 4.0: free to use and share with attribution, but not for commercial purposes. A commercial use
of this app needs the Speak tab removed or a licence from Wilga's authors.
