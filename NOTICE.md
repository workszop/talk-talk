# Notice

Talk Talk is a port of **Earshot** by rjwittams to the edulab design system, with a text-to-speech tab
built on **Wilga** by lion-ai and a voice-cloning tab built on **Reverb-TTS** by Software Mansion.

- Original: https://huggingface.co/spaces/rjwittams/earshot (source: https://github.com/rjwittams/earshot), licensed under Apache 2.0.
- Copied on 2026-12-09 from revision `acd584b61a48819ebf8850c765fc2a4e3e63844a`.
- The Apache 2.0 licence text is in [LICENSE](LICENSE).

## What is unchanged

Everything in `js/` except the files listed below, and everything in `assets/`: the speech
engine, the hand-written WebGPU decoder, word alignment, live transcription, speaker labelling and
the example recordings.

## What was changed

| File | Change |
|---|---|
| `index.html` | Rewritten: edulab top bar, four views (Transcribe, Speak, Clone, Measure), cards. Element ids the scripts use are kept. |
| `css/app.css`, `css/tokens.css` | New: edulab styles and tokens in place of the original inline styles. |
| `js/shell.js` | New: icons, nav arrows, the Reset dialog. |
| `js/speak.js`, `js/speak-worker.js` | New, not from Earshot: the Speak view and the worker that runs Wilga. |
| `js/clone.js` | New, not from Earshot: the Clone view, which runs Reverb-TTS. |
| `js/speech-out.js`, `js/samples.js` | New, not from Earshot: the player and waveform, and the sample texts, shared by the Speak and Clone views. |
| `js/reverb/` | New, not from Earshot: bundles of the ruNNtime and Verbalis npm packages, see below. |
| `js/main.js` | Model files come from the Hugging Face Hub by default, on localhost too (`?models=local` reads `models/`). The Measurements side panel is a view of its own (`#measurements`, the Measure tab), and the view switch also knows `#speak` and `#clone`. The four timing stages have edulab tones. The top bar has a model switch (Nano or Large, with a download-size prompt for a model not yet stored); the engine button beside it shows only GPU or CPU. The full-size model is named "Large". The engine dialog ignores clicks while it is opening (repeated clicks used to duplicate the model rows). |
| `js/overview.js` | Time labels on the overview are 14 px (were 10 px). The dark-mode repaint listener is removed. |
| `js/transcript.js` | Timeline ruler labels are 14 px (were 10 px), with a taller ruler and strip to hold them. The dark-mode repaint listener is removed. |
| all `js/*.js` | Source-map comments removed (the maps are not shipped). |

## Wilga (the Speak tab)

- Original: https://huggingface.co/lion-ai/wilga, version 0.3.0, licensed under **CC BY-NC 4.0**
  (Attribution-NonCommercial). Its licence and notice are in [js/wilga/LICENSE](js/wilga/LICENSE) and
  [js/wilga/NOTICE](js/wilga/NOTICE).
- `js/wilga/wilga.js` is `web/wilga.js` from that repository, copied on 2026-12-09 and unchanged.
- The models (`pl/model.onnx`, `en/model.onnx`) and the WebAssembly text front ends are not in this
  repository: the page downloads them from the Hugging Face Hub at run time. ONNX Runtime Web 1.20.1,
  which Wilga runs on, loads from jsDelivr.
- `js/speak-worker.js` wraps the model call to read the length of every sound, which the library itself
  does not return.
- The two sample texts on the Speak tab are the opening lines of Joseph Heller's "Catch-22", in the
  original and in the Polish translation ("Paragraf 22"). They are short quotations and not covered by
  this repository's licence.
- The non-commercial condition covers the Speak tab only. The rest of the app stays Apache 2.0.

## Reverb-TTS (the Clone tab)

- Model: https://huggingface.co/software-mansion/Reverb-TTS by Software Mansion, licensed under **CC BY-NC 4.0**
  (Attribution-NonCommercial). The Clone tab follows its demo,
  https://huggingface.co/spaces/software-mansion/Reverb-TTS-runntime, but shares no code with it: `js/clone.js`
  is written for this app against the published library.
- Audio codec: https://huggingface.co/software-mansion/higgs-audio-v2-tokenizer-Reverb, a quantized build of
  Boson AI's Higgs Audio v2 tokenizer, under the Boson Higgs Audio 2 Community License
  (https://huggingface.co/bosonai/higgs-audio-v2-tokenizer/blob/main/LICENSE).
- Neither model is in this repository: the page downloads Reverb (int4 weights), the codec and the preset
  voices (`voices/*.json` of the model's repository) from the Hugging Face Hub at run time.
- `js/reverb/runntime.js` and `js/reverb/verbalis.js` are bundles of the npm packages `runntime` 0.5.0,
  `typegpu` 0.12.12 and `verbalis` 0.2.1 with their dependencies (MIT and Apache 2.0). What is in them, how
  they were made and the licence texts are in [js/reverb/NOTICE](js/reverb/NOTICE) and
  [js/reverb/LICENSES](js/reverb/LICENSES).
- A voice recorded on the Clone tab is kept only in the browser that recorded it (local storage), as codec
  codes with the sentence that was read. Reset, or "Remove my voice", deletes it.
- The sample texts in German, French, Spanish, Italian and Portuguese were written for this app.
- The non-commercial condition covers the Clone tab, as Wilga's covers the Speak tab. The rest of the app stays Apache 2.0.

## Third-party models and data

- Speech recognition: Cohere Transcribe 2 (Apache 2.0), ONNX builds by rjwittams, downloaded from the Hugging Face Hub at run time.
- Voice prints: WeSpeaker `wespeaker-voxceleb-resnet34-LM` (CC BY 4.0), downloaded at run time.
- `assets/bench.wav`: a 25 s clip from FLEURS (CC BY 4.0).
- `assets/hearing/*`: U.S. Senate Banking Committee hearing video, U.S. government work.
- ONNX Runtime Web and Lucide icons load from jsDelivr.
