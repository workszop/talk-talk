# Talk Talk

Speech to text that stays on your device, in the edulab look. Cohere Transcribe 2 runs in the browser
on WebGPU (WebAssembly as a fallback), with word timestamps, speaker labels and live transcription of
the microphone, another tab or a file. Nothing is uploaded.

Live: https://talk-talk.warsztaty-ai.com/

A port of [Earshot](https://huggingface.co/spaces/rjwittams/earshot) by rjwittams (Apache 2.0); see
[NOTICE.md](NOTICE.md) for what was changed.

## Run it

```bash
python3 serve.py          # http://127.0.0.1:8123/
```

Any static host works too. `serve.py` adds the cross-origin isolation headers, which give WebAssembly
threads and the page-memory figure in Measurements; the live site is served without them.

The first visit downloads the model from the Hugging Face Hub (Nano: about 285 MB) and keeps it in the
browser. The switch in the top bar changes to Large (Cohere Transcribe 2.0 at full size, about 1.27 GB:
slower, slightly more accurate); Nano is the default. Needs Chrome or Edge with WebGPU for the fast path.

## Useful addresses

- `?encoder=fp32` – full-precision encoder, for GPUs where the 16-bit one gives wrong text.
- `?device=wasm` – run on the CPU.
- `?model=large-q4` – the Large model.
- `?source=media&media=reading&pace=ahead&run=1` – transcribe the bundled 25 s clip on load.
- `#measurements` – open the Measurements view.

## Layout

- `index.html`, `css/` – the edulab page.
- `js/shell.js` – page shell (icons, nav, Reset). `js/main.js` – the app. Other `js/*.js` – the engine.
- `assets/` – tokenizers, mel filters, example recordings.
