// The Speak view: text to speech with Wilga (lion-ai/wilga, CC BY-NC 4.0), on this device.
// The model runs in js/speak-worker.js; this file is the view, and js/speech-out.js plays and draws the speech.
// It publishes its state on #viewSpeak: data-state (idle | loading | ready | speaking | done | error), data-language,
// data-voice, data-sentences, data-sounds, and from speech-out.js data-pieces, data-duration, data-playing, data-position.
import { speechOut } from "./speech-out.js";
import { SAMPLES } from "./samples.js";

// ─── Constants ───
const LANGUAGES = { pl: "Polish", en: "English" };
const VOICES = {
    dorota: "mature woman", marta: "woman, warm", zosia: "young woman", nela: "young woman, melancholic",
    tomasz: "man, baritone", kuba: "young man", jerzy: "older man", emma: "woman", james: "man", henry: "man",
};
// The voice chosen when none is saved; a language not listed here takes Wilga's own default.
const DEFAULT_VOICE = { pl: "tomasz" };
const BYTES = { pl: { model: 24.2e6, frontend: 4.3e6 }, en: { model: 24.2e6, frontend: 16e6 } }; // download sizes, for the bar
const SENTENCE_GAP = 0.25, PIECE_GAP = 0.1; // seconds of silence between sentences, and inside a split sentence
const HOP = 256;                            // samples in one model frame
const SILENT = new Set(["<pad>", "<bos>", "<eos>"]);
const PUNCTUATION = new Set([",", ".", "?", "!", ";", ":", String.fromCharCode(8212), String.fromCharCode(8230)]); // a pause mark (the last two: long dash, ellipsis) closes its word

// ─── State ───
const state = {
    language: localStorage.getItem("speakLang") === "en" ? "en" : "pl",
    ready: {},          // language -> {voices, defaultVoice, sampleRate, seconds}
    progress: {},       // language -> {model, frontend} fractions
    asked: {},          // language -> true once its model was asked for
    edited: false,      // the text is the user's own, so a language switch keeps it
    id: 0,              // the current request; answers to older ones are dropped
    marks: [],          // {el, block, t0, t1} for every sound, in time order
    blocks: [],         // one element per sentence
    now: null,
};

// ─── DOM refs ───
const $ = (id) => document.getElementById(id);
const view = $("viewSpeak"), text = $("spText"), speakBtn = $("spSpeak"), voice = $("spVoice"), speed = $("spSpeed");
const list = $("spList");
const worker = new Worker(new URL("./speak-worker.js", import.meta.url), { type: "module" });

// ─── Helpers ───
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function publish(patch) {
    for (const [k, v] of Object.entries(patch))
        view.dataset[k] = String(v);
}

function setStatus(message, error = false) {
    $("spStatus").textContent = message;
    $("spStatus").classList.toggle("err", error);
}

function load(language) {
    if (state.asked[language])
        return;
    state.asked[language] = true;
    if (!out.busy) publish({ state: "loading" });
    worker.postMessage({ type: "load", language });
}

// ─── Player ───
// One model call is one piece of speech (js/speech-out.js); the sound under the playhead is marked here.
const out = speechOut({ view, wave: $("spWave"), playBtn: $("spPlay"), time: $("spTime"), onPlayhead: renderNow });

// ─── Render ───
function renderModel() {
    const l = state.language, name = `Wilga (${LANGUAGES[l]})`, ready = state.ready[l], p = state.progress[l];
    const bar = $("spBarWrap");
    if (ready) {
        bar.classList.add("done");
        $("spModelStatus").textContent = `${name} is ready on the CPU, loaded in ${ready.seconds.toFixed(1)} s.`;
    }
    else {
        const total = BYTES[l].model + BYTES[l].frontend;
        const got = p ? (p.model ?? 0) * BYTES[l].model + (p.frontend ?? 0) * BYTES[l].frontend : 0;
        bar.classList.remove("done");
        $("spBar").style.width = `${Math.round(100 * got / total)}%`;
        $("spModelStatus").textContent = p ? `Downloading ${name}: ${Math.round(got / 1e6)} of ${Math.round(total / 1e6)} MB`
            : `Loading ${name}…`;
    }
    speakBtn.disabled = !ready || out.busy || !text.value.trim();
    voice.disabled = !ready;
}

function renderVoices() {
    const ready = state.ready[state.language];
    voice.replaceChildren();
    if (!ready)
        return;
    const saved = localStorage.getItem(`speakVoice.${state.language}`);
    const preferred = DEFAULT_VOICE[state.language];
    const chosen = ready.voices.includes(saved) ? saved : ready.voices.includes(preferred) ? preferred : ready.defaultVoice;
    for (const v of ready.voices)
        voice.add(new Option(VOICES[v] ? `${cap(v)} (${VOICES[v]})` : cap(v), v, false, v === chosen));
    publish({ voice: voice.value });
}

function renderLanguage() {
    for (const r of document.querySelectorAll("input[name=spLang]"))
        r.checked = r.value === state.language;
    text.lang = state.language;
    if (!state.edited)
        text.value = SAMPLES[state.language];
    publish({ language: state.language });
    renderVoices();
    renderModel();
}

function renderSpeed() {
    $("spSpeedOut").textContent = `${Number(speed.value).toFixed(2)}×`;
}

function renderPlan(sentences) {
    state.blocks = sentences.map((s) => {
        const block = document.createElement("div"), said = document.createElement("p"), sounds = document.createElement("p");
        block.className = "sp-sent";
        said.className = "sp-said";
        said.textContent = s;
        sounds.className = "sp-sounds";
        sounds.lang = "und-fonipa";
        block.append(said, sounds);
        return block;
    });
    list.replaceChildren(...state.blocks);
    list.hidden = false;
    $("spEmpty").hidden = true;
    publish({ sentences: sentences.length });
}

// One model call: its audio joins the recording and its sounds join the sentence's line, each with its time.
function renderPiece(m) {
    const piece = out.append(m.audio, m.first ? SENTENCE_GAP : PIECE_GAP);
    const frames = m.tokens.reduce((a, t) => a + t.n, 0);
    const perFrame = frames ? m.audio.length / frames / out.rate : HOP / out.rate; // the audio is frames x 256 samples
    const block = state.blocks[m.sentence], line = block?.querySelector(".sp-sounds");
    let at = piece.t0, word = null;
    for (const t of m.tokens) {
        const t0 = at;
        at += t.n * perFrame;
        if (SILENT.has(t.s) || !line)
            continue;
        if (t.s === "<sp>") { word = null; continue; }
        if (!word) {
            if (line.childNodes.length)
                line.append(" ");
            word = document.createElement("span");
            word.className = "sp-word";
            line.append(word);
        }
        const el = document.createElement("span");
        el.className = t.stress === 1 ? "sp-sound stressed" : "sp-sound";
        el.textContent = t.s;
        el.title = `${t.s}: ${Math.round((at - t0) * 1000)} ms${t.stress === 1 ? ", stressed" : ""}`;
        word.append(el);
        state.marks.push({ el, block, t0, t1: at });
        if (PUNCTUATION.has(t.s)) word = null;
    }
    publish({ sounds: state.marks.length });
    if (state.blocks.length > 1)
        setStatus(`Speaking: sentence ${m.sentence + 1} of ${state.blocks.length}`);
    if (out.pieces.length === 1) out.play(0);           // start with the first sentence
    else out.join(piece);
}

function renderNow(t) {
    // the sound under the playhead: marks are in time order, with gaps (pauses) between some
    let lo = 0, hi = state.marks.length - 1, hit = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1, m = state.marks[mid];
        if (t < m.t0) hi = mid - 1;
        else if (t >= m.t1) lo = mid + 1;
        else { hit = m; break; }
    }
    if (hit !== state.now) {
        state.now?.el.classList.remove("now");
        if (state.now?.block !== hit?.block) {
            state.now?.block.classList.remove("now");
            hit?.block.classList.add("now");
            hit?.block.scrollIntoView({ block: "nearest" });
        }
        hit?.el.classList.add("now");
        state.now = hit;
    }
}

// ─── Actions ───
function speak() {
    const words = text.value.trim();
    if (!words || !state.ready[state.language] || out.busy)
        return;
    out.unlock();
    Object.assign(state, { id: state.id + 1, marks: [], blocks: [], now: null });
    out.busy = true;
    out.clear(state.ready[state.language].sampleRate);
    list.replaceChildren();
    publish({ state: "speaking", sentences: 0, sounds: 0, voice: voice.value });
    setStatus("Speaking…");
    renderModel();
    worker.postMessage({ type: "speak", id: state.id, language: state.language, text: words, voice: voice.value,
        speed: Number(speed.value) });
}

function finish(seconds) {
    out.busy = false;
    const pace = out.seconds / seconds;
    setStatus(`${out.seconds.toFixed(1)} s of speech made in ${seconds.toFixed(1)} s, ${pace.toFixed(pace < 10 ? 1 : 0)}× faster than real time.`);
    publish({ state: "done" });
    renderModel();
}

// ─── Listeners ───
worker.onmessage = ({ data: m }) => {
    if (m.type === "progress") {
        (state.progress[m.language] ??= {})[m.stage] = m.fraction;
        if (m.language === state.language) renderModel();
    }
    else if (m.type === "ready") {
        state.ready[m.language] = m;
        if (m.language === state.language) {
            renderVoices();
            renderModel();
            if (!out.busy) publish({ state: "ready" });
        }
    }
    else if (m.type === "error") {
        if (m.id == null) { // loading failed: let the next visit or language switch try again
            state.asked[m.language] = false;
            if (m.language === state.language) {
                $("spModelStatus").textContent = `Wilga (${LANGUAGES[m.language]}) did not load: ${m.message}`;
                publish({ state: "error" });
            }
        }
        else if (m.id === state.id) {
            out.busy = false;
            setStatus(`Could not speak this: ${m.message}`, true);
            publish({ state: "error" });
            renderModel();
        }
    }
    else if (m.id !== state.id)
        return;
    else if (m.type === "plan")
        renderPlan(m.sentences);
    else if (m.type === "piece")
        renderPiece(m);
    else if (m.type === "done")
        finish(m.seconds);
};
worker.onerror = (e) => {
    $("spModelStatus").textContent = `The speech worker failed: ${e.message || "it could not start"}`;
    publish({ state: "error" });
};

for (const r of document.querySelectorAll("input[name=spLang]")) {
    r.onchange = () => {
        state.language = r.value;
        localStorage.setItem("speakLang", state.language);
        renderLanguage();
        load(state.language);
    };
}
text.oninput = () => { state.edited = true; renderModel(); };
text.onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) speak(); };
voice.onchange = () => { localStorage.setItem(`speakVoice.${state.language}`, voice.value); publish({ voice: voice.value }); };
speed.oninput = () => { localStorage.setItem("speakSpeed", speed.value); renderSpeed(); };
speakBtn.onclick = speak;
list.onclick = (e) => {
    const mark = state.marks.find((m) => m.el === e.target);
    if (mark) out.play(mark.t0);
};

// The model is fetched the first time the view is shown, not with the page. Leaving the view stops the sound.
const shown = () => {
    if (document.body.dataset.view === "speak") { load(state.language); out.draw(); }
    else if (out.playing) out.pause();
};
new MutationObserver(shown).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });

// ─── Init ───
const savedSpeed = Number(localStorage.getItem("speakSpeed"));
if (savedSpeed >= Number(speed.min) && savedSpeed <= Number(speed.max))
    speed.value = String(savedSpeed);
renderSpeed();
renderLanguage();
out.renderTransport();
publish({ state: "idle" });
shown();
