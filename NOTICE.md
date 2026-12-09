# Notice

Talk Talk is a port of **Earshot** by rjwittams to the edulab design system.

- Original: https://huggingface.co/spaces/rjwittams/earshot (source: https://github.com/rjwittams/earshot), licensed under Apache 2.0.
- Copied on 2026-12-09 from revision `acd584b61a48819ebf8850c765fc2a4e3e63844a`.
- The Apache 2.0 licence text is in [LICENSE](LICENSE).

## What is unchanged

Everything in `js/` except the three files listed below, and everything in `assets/`: the speech
engine, the hand-written WebGPU decoder, word alignment, live transcription, speaker labelling and
the example recordings.

## What was changed

| File | Change |
|---|---|
| `index.html` | Rewritten: edulab top bar, two views (Transcribe, Measurements), cards. Element ids the scripts use are kept. |
| `css/app.css`, `css/tokens.css` | New: edulab styles and tokens in place of the original inline styles. |
| `js/shell.js` | New: icons, nav arrows, the Reset dialog. |
| `js/main.js` | Model files come from the Hugging Face Hub by default, on localhost too (`?models=local` reads `models/`). The Measurements side panel is a view of its own (`#measurements`). The four timing stages have edulab tones. The top bar has a model switch (Nano or Large, with a download-size prompt for a model not yet stored); the engine button beside it shows only GPU or CPU. The full-size model is named "Large". The engine dialog ignores clicks while it is opening (repeated clicks used to duplicate the model rows). |
| `js/overview.js` | Time labels on the overview are 14 px (were 10 px). The dark-mode repaint listener is removed. |
| `js/transcript.js` | Timeline ruler labels are 14 px (were 10 px), with a taller ruler and strip to hold them. The dark-mode repaint listener is removed. |
| all `js/*.js` | Source-map comments removed (the maps are not shipped). |

## Third-party models and data

- Speech recognition: Cohere Transcribe 2 (Apache 2.0), ONNX builds by rjwittams, downloaded from the Hugging Face Hub at run time.
- Voice prints: WeSpeaker `wespeaker-voxceleb-resnet34-LM` (CC BY 4.0), downloaded at run time.
- `assets/bench.wav`: a 25 s clip from FLEURS (CC BY 4.0).
- `assets/hearing/*`: U.S. Senate Banking Committee hearing video, U.S. government work.
- ONNX Runtime Web and Lucide icons load from jsDelivr.
