// Runs Wilga (js/wilga/wilga.js, unchanged) off the main thread for the Speak view.
// In:  {type: "load", language}, {type: "speak", id, language, text, voice, speed}.
// Out: {type: "progress", language, stage, fraction}, {type: "ready", language, voices, defaultVoice, sampleRate, seconds},
//      {type: "plan", id, sentences}, {type: "piece", id, sentence, first, audio, tokens},
//      {type: "done", id, seconds}, {type: "error", id, language, message}.
// A piece is one model call: usually a sentence, or part of one the library had to split. Its tokens are
// [{s: symbol, stress, n: frames}], so the page can show which sound is playing.
import { loadWilga, sentences, finished } from "./wilga/wilga.js";

const models = {};

function model(language) {
    if (!models[language]) {
        const started = performance.now();
        models[language] = loadWilga(language, {
            threads: 1,
            onProgress: (stage, fraction) => postMessage({ type: "progress", language, stage, fraction }),
        }).then((tts) => {
            // The library keeps only the audio of a model call. The page also shows how long each sound lasts,
            // so every call that the library accepts is noted here, in order.
            tts.calls = [];
            const run = tts.session.run.bind(tts.session);
            tts.session.run = async (feeds) => {
                const out = await run(feeds);
                const frames = Array.from(out.durations.data, Number);
                if (frames.reduce((a, b) => a + b, 0) <= tts.config.max_frames) { // the same test as Wilga.utterance
                    const ids = Array.from(feeds.tokens.data, Number), stress = Array.from(feeds.stress.data, Number);
                    tts.calls.push(ids.map((id, i) => ({ s: tts.config.symbols[id] ?? "", stress: stress[i], n: frames[i] })));
                }
                return out;
            };
            tts.loadSeconds = (performance.now() - started) / 1000;
            return tts;
        });
        models[language].catch(() => delete models[language]);
    }
    return models[language];
}

onmessage = async ({ data }) => {
    try {
        const tts = await model(data.language);
        if (data.type === "load") {
            postMessage({ type: "ready", language: data.language, voices: tts.voices, defaultVoice: tts.defaultVoice,
                sampleRate: tts.sampleRate, seconds: tts.loadSeconds });
        }
        else if (data.type === "speak") {
            const started = performance.now();
            // What speak() is about to read, sentence by sentence: Polish text is first written out in words.
            const spoken = data.language === "pl" ? tts.frontend.normalize(data.text) : data.text;
            postMessage({ type: "plan", id: data.id, sentences: sentences(finished(spoken), data.language) });
            tts.calls.length = 0;
            let last = -1;
            await tts.speak(data.text, {
                voice: data.voice, speed: data.speed,
                onSentence: (audio, sentence) => {
                    postMessage({ type: "piece", id: data.id, sentence, first: sentence !== last, audio,
                        tokens: tts.calls.shift() ?? [] }, [audio.buffer]);
                    last = sentence;
                },
            });
            postMessage({ type: "done", id: data.id, seconds: (performance.now() - started) / 1000 });
        }
    }
    catch (error) {
        postMessage({ type: "error", id: data.id, language: data.language, message: String((error && error.message) || error) });
    }
};
