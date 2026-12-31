export const JIS_COLORS = {
    '1': '#2f855a',
    '2': '#2b6cb0',
    '3': '#dd6b20',
    '4': '#c53030',
    '外': '#6b46c1',
    '漢検外': '#6b46c1',
    '表外': '#d53f8c',
    '特殊': '#d53f8c'
};

export const DEFAULT_JIS_RATES = { '1': 20, '2': 20, '3': 20, '4': 20, '外': 20 };
const KANKENN_HYOGAI_TARGETS = new Set(['10', '9', '8', '7', '6', '5', '4', '3', '2.5', '2']);

const CHAR_REPLACE_MAP = {
    '叱': '𠮟', '塡': '填', '剝': '剥', '頰': '頬', '箋': '䇳', '喩': '喻', '彙': '彚'
};

const RADICAL_MAP = {
    fish: ['魚'], bird: ['鳥'], tree: ['木'], insect: ['虫'],
    beast: ['犭', '豸'], rain: ['雨'], gate: ['門']
};

export const HAPPENING_GOOD_EFFECTS = [
    { id: 'adv_n', label: '自分がnマス進む（読めないと取消）', weight: 4, jis: [1, 2, 3, 4] },
    { id: 'back_n', label: '相手1人をnマス戻す（読めないと取消）', weight: 4, jis: [1, 2, 3, 4] },
    { id: 'back_2n', label: '相手1人を2nマス戻す（読めないと自分が2n戻る）', weight: 4, jis: [1, 2, 3, 4] },
    { id: 'reset_3', label: '相手1人をスタートへ（読めないと自分がスタートへ）', weight: 1, jis: [3] },
    { id: 'reset_4', label: '相手1人をスタートへ（ペナルティなし）', weight: 1, jis: [4] },
    { id: 're_q', label: '開封済みを？に戻し再抽選', weight: 2, jis: [1, 2] },
    { id: 'swap_pos', label: '相手1人と位置を入れ替える', weight: 1, jis: [3, 4] },
    { id: 'card_hint', label: '一文字分かるカードを入手', weight: 2, jis: [1, 2, 3, 4] },
    { id: 'card_swap', label: '入れ替えカードを入手', weight: 2, jis: [1, 2, 3, 4] },
    { id: 'stop_other', label: '相手1人に足止めマーカー(STOP)を付与', weight: 2, jis: [1, 2, 3, 4] }
];

export const HAPPENING_BAD_EFFECTS = [
    { id: 'self_back_n', label: '自分がnマス戻る', weight: 4 },
    { id: 'self_back_2n', label: '自分が2nマス戻る', weight: 2 },
    { id: 'stop_self_1', label: '自分に足止めマーカー1', weight: 3 },
    { id: 'stop_self_2', label: '自分に足止めマーカー2', weight: 2 },
    { id: 'stop_self_3', label: '自分に足止めマーカー3', weight: 1 },
    { id: 'self_start', label: '自分がスタートマスに戻る', weight: 1 }
];

export function replaceSpecialKanji(str) {
    return Array.from(str || '').map(ch => CHAR_REPLACE_MAP[ch] || ch).join('');
}

export function normalizeJisLabel(raw, fallback = '外') {
    const s = String(raw ?? '').trim();
    if (!s || s === 'undefined' || s === 'null') return fallback;
    if (s.includes('漢検外')) return '漢検外';
    if (s.includes('表外')) return '表外';
    if (s.includes('特殊')) return '特殊';
    if (s.includes('4')) return '4';
    if (s.includes('3')) return '3';
    if (s.includes('2')) return '2';
    if (s.includes('1')) return '1';
    if (s.includes('外')) return '外';
    return s;
}

function stripDecorations(str) {
    return (str || '')
        .replace(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]/g, '')
        .replace(/▲/g, '');
}

export function toHiragana(str) {
    return stripDecorations(str || '')
        .trim()
        .replace(/[－‐‑–—−]/g, '')
        .replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
        .replace(/[・\s ]/g, '');
}

function parseReadingTokens(raw) {
    return (raw || '')
        .replace(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]/g, '')
        .split(/[,、／/]/)
        .map(s => s.trim())
        .filter(Boolean);
}

function buildOmoteKeys(raw) {
    const keys = new Set();
    for (const tok of parseReadingTokens(raw)) {
        const clean = tok.replace(/▲/g, '');
        const m = clean.match(/^([^\(（]+)[\(（]([^\)）]+)[\)）]$/);
        if (m) {
            const stem = toHiragana(m[1]);
            const okuri = toHiragana(m[2]);
            if (stem) keys.add(stem);
            if (stem && okuri) keys.add(stem + okuri);
        } else {
            const full = toHiragana(clean);
            if (full) keys.add(full);
        }
    }
    return keys;
}

function isOmoteReading(tok, omoteKeys) {
    const clean = tok.replace(/▲/g, '');
    const m = clean.match(/^([^\(（]+)[\(（]([^\)）]+)[\)）]$/);
    if (m) {
        const stem = toHiragana(m[1]);
        const full = toHiragana(m[1] + m[2]);
        return omoteKeys.has(stem) || omoteKeys.has(full);
    }
    return omoteKeys.has(toHiragana(clean));
}

function splitCsvLine(line) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (q && line[i + 1] === '"') { cur += '"'; i++; }
            else q = !q;
        } else if (ch === ',' && !q) {
            out.push(cur); cur = '';
        } else {
            cur += ch;
        }
    }
    out.push(cur);
    return out;
}

export function formatEffectText(template, { n = 1, k = 1 } = {}) {
    const stopK = Math.max(1, 5 - k);
    return template
        .replace(/STOP/g, String(stopK))
        .replace(/2n/g, String(2 * n))
        .replace(/n/g, String(n));
}

function calcJukugoJis(word, kanjiMap) {
    const nonKana = Array.from(word).filter(ch => !/[\u3040-\u309f]/.test(ch));
    const targetChars = nonKana.length ? nonKana : Array.from(word);
    let jisLabel = '1', maxOrder = 1;
    for (const ch of targetChars) {
        const j = normalizeJisLabel(kanjiMap.get(ch)?.jis, '外');
        const order = j === '外' ? 99 : Number(j) || 1;
        if (order > maxOrder) { maxOrder = order; jisLabel = j; }
    }
    return jisLabel;
}

export async function loadSugorokuData() {
    const kanjiMap = new Map();
    const hyogaiKunList = [];
    const jukugoList = [];
    const placeList = [];

    const loadKanjiCsv = async (path, fallbackJis = '外', isJisNai = false) => {
        const res = await fetch(path);
        if (!res.ok) return;
        const lines = (await res.text()).replace(/\r/g, '').split('\n');
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            const cols = splitCsvLine(lines[i]);
            if ((cols[15] || '').trim() === '簡体字') continue;
            const kanji = replaceSpecialKanji((cols[0] || '').trim());
            if (!kanji) continue;

            const onRaw = (cols[1] || '').replace(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]/g, '').trim();
            const kunRaw = (cols[2] || '').replace(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]/g, '').trim();
            const omoteOnKeys = buildOmoteKeys(cols[3] || '');
            const omoteKunKeys = buildOmoteKeys(cols[4] || '');

            const kunTokens = parseReadingTokens(kunRaw);
            const kunNoOkuri = kunTokens
                .filter(s => !s.includes('(') && !s.includes('（'))
                .map(toHiragana)
                .filter(Boolean);

            const kanken = (cols[9] || '').trim();
            const radical = (cols[6] || '').trim();
            const jis = normalizeJisLabel(cols[10], fallbackJis);
            const meaning = (cols[12] || '').trim();

            kanjiMap.set(kanji, { kanji, on: onRaw, kun: kunRaw, kunNoOkuri, radical, jis, meaning });

            if (isJisNai && KANKENN_HYOGAI_TARGETS.has(kanken)) {
                const hyogaiKun = kunTokens.filter(tok => !isOmoteReading(tok, omoteKunKeys));
                const hyogaiOn = parseReadingTokens(onRaw).filter(tok => !isOmoteReading(tok, omoteOnKeys));
                if (hyogaiKun.length > 0) {
                    hyogaiKunList.push({
                        kanji, kanken, meaning,
                        on: hyogaiOn.map(t => t.replace(/▲/g, '')).join('、'),
                        kun: hyogaiKun.map(t => t.replace(/▲/g, '')).join('、'),
                        hyogaiKunTokens: hyogaiKun
                    });
                }
            }
        }
    };

    await loadKanjiCsv('../../data/JIS内.csv', '1', true);
    await loadKanjiCsv('../../data/JIS外.csv', '外', false);

    const jRes = await fetch('../../data/jukugo.csv');
    if (jRes.ok) {
        const lines = (await jRes.text()).replace(/\r/g, '').split('\n');
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            const cols = splitCsvLine(lines[i]);
            const rawWord = (cols[0] || '').trim();
            const wordCandidates = rawWord.split('・').map(s => replaceSpecialKanji(s.trim())).filter(Boolean);
            const word = wordCandidates[Math.floor(Math.random() * wordCandidates.length)] || rawWord;
            const rawReadingCol = cols[1] || '';
            const hasKankengai = /▲/.test(rawReadingCol);
            const readings = rawReadingCol.split(/[、,／/]/).map(toHiragana).filter(Boolean);
            const col4 = (cols[4] || '').trim();
            if (!word || readings.length === 0) continue;

            const isHyogaiYomi = col4 === '表外読み';
            let jisLabel = hasKankengai ? '漢検外' : (isHyogaiYomi ? '表外' : calcJukugoJis(word, kanjiMap));
            if (!hasKankengai && !isHyogaiYomi && (cols[5] || '').includes('当て字')) jisLabel = '特殊';
            jukugoList.push({ word, wordCandidates, readings, jisLabel, meaning: cols[2] || '', isHyogaiYomi });
        }
    }

    const pRes = await fetch('../../data/地名.csv');
    if (pRes.ok) {
        const lines = (await pRes.text()).replace(/\r/g, '').split('\n');
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            const cols = splitCsvLine(lines[i]);
            const name = replaceSpecialKanji((cols[0] || '').trim());
            const reading = toHiragana(cols[1] || '');
            const place = (cols[2] || '').trim();
            const hasDiff = (cols[3] || '').trim() === 'はい';
            const difficulty = normalizeJisLabel(cols[4] || '', '1');
            if (name && reading) placeList.push({ name, reading, place, hasDiff, difficulty });
        }
    }

    return { kanjiMap, hyogaiKunList, jukugoList, placeList };
}

function pickByJisRates(candidates, jisRates) {
    const rates = jisRates || DEFAULT_JIS_RATES;
    const byJis = new Map();
    for (const item of candidates) {
        const key = normalizeJisLabel(item.jisLabel ?? item.jis, '外');
        const bucket = (key === '表外' || key === '特殊' || key === '漢検外') ? '外' : key;
        if (!byJis.has(bucket)) byJis.set(bucket, []);
        byJis.get(bucket).push(item);
    }
    const entries = Array.from(byJis.entries()).map(([k, arr]) => [k, arr, Math.max(0, Number(rates[k] ?? 20))]);
    const total = entries.reduce((s, [, , w]) => s + w, 0);
    if (total <= 0) return candidates[Math.floor(Math.random() * candidates.length)];
    let r = Math.random() * total;
    for (const [, arr, w] of entries) {
        r -= w;
        if (r <= 0) return arr[Math.floor(Math.random() * arr.length)];
    }
    return candidates[Math.floor(Math.random() * candidates.length)];
}

export function pickQuestion(theme, data, usedPrompts = new Set(), jisRates = DEFAULT_JIS_RATES) {
    const baseTheme = theme.startsWith('hw-') ? theme.slice(3) : theme;

    if (baseTheme === 'hyogai-kun') {
        const pool = data.hyogaiKunList.filter(x => !usedPrompts.has(x.kanji));
        const src = pool.length ? pool : data.hyogaiKunList;
        const item = src[Math.floor(Math.random() * src.length)];
        const tokens = item.hyogaiKunTokens;
        const chosenTok = tokens[Math.floor(Math.random() * tokens.length)];
        const isKankengai = /▲/.test(chosenTok);
        const cleanTok = chosenTok.replace(/▲/g, '');
        const m = cleanTok.match(/^([^\(（]+)[\(（]([^\)）]+)[\)）]$/);
        const okuriSuffix = m ? toHiragana(m[2]) : '';
        const prompt = m ? `${item.kanji}${okuriSuffix}` : item.kanji;
        const stem = toHiragana(m ? m[1] : cleanTok);
        const full = toHiragana(cleanTok.replace(/[()（）]/g, ''));
        const chosenAnswers = Array.from(new Set([stem, full].filter(Boolean)));
        const otherHyogaiReadings = tokens
            .filter(t => t !== chosenTok)
            .flatMap(t => {
                const ct = t.replace(/▲/g, '');
                const tm = ct.match(/^([^\(（]+)[\(（]([^\)）]+)[\)）]$/);
                return tm ? [toHiragana(tm[1]), toHiragana(tm[1] + tm[2])] : [toHiragana(ct)];
            })
            .filter(Boolean);
        return {
            prompt,
            answers: chosenAnswers,
            otherHyogaiReadings,
            allHyogaiTokens: tokens.map(t => t.replace(/▲/g, '')),
            chosenToken: cleanTok,
            okuriSuffix,
            jisLabel: isKankengai ? '漢検外' : '表外',
            readingMode: 'hyogai-kun',
            on: item.on, kun: item.kun, meaning: item.meaning,
            coinReward: 0, isHandwriting: false
        };
    }

    if (baseTheme === 'hyogai-yomi') {
        const list = data.jukugoList.filter(j => j.isHyogaiYomi);
        const pool = list.filter(j => !usedPrompts.has(j.word));
        const item = (pool.length ? pool : list)[Math.floor(Math.random() * (pool.length ? pool.length : list.length))];
        const word = (item.wordCandidates || [item.word])[Math.floor(Math.random() * (item.wordCandidates || [item.word]).length)];
        return {
            prompt: word, answers: item.readings, jisLabel: item.jisLabel === '漢検外' ? '漢検外' : '表外',
            readingMode: 'any', on: '', kun: item.readings.join('、'), meaning: item.meaning,
            coinReward: 0, isHandwriting: false
        };
    }

    if (baseTheme === 'place') {
        const pool = data.placeList.filter(p => !usedPrompts.has(p.name));
        const item = (pool.length ? pool : data.placeList)[Math.floor(Math.random() * (pool.length ? pool.length : data.placeList.length))];
        return {
            prompt: item.name, answers: [item.reading], jisLabel: item.difficulty,
            topNote: item.hasDiff ? item.place : '',
            readingMode: 'any', on: '', kun: item.reading, meaning: `${item.place}（難易度${item.difficulty}）`,
            coinReward: item.difficulty === '外' ? 3 : item.difficulty === '4' ? 2 : item.difficulty === '3' ? 1 : 0,
            isHandwriting: false
        };
    }

    if (baseTheme === 'jukugo') {
        const pool = data.jukugoList.filter(j => !usedPrompts.has(j.word));
        const item = pickByJisRates(pool.length ? pool : data.jukugoList, jisRates);
        const word = (item.wordCandidates || [item.word])[Math.floor(Math.random() * (item.wordCandidates || [item.word]).length)];
        const jisLabel = item.jisLabel === '漢検外' ? '漢検外' : calcJukugoJis(word, data.kanjiMap);
        return {
            prompt: word, answers: item.readings, jisLabel, readingMode: 'any',
            on: '', kun: item.readings.join('、'), meaning: item.meaning,
            coinReward: jisLabel === '外' ? 3 : jisLabel === '4' ? 2 : jisLabel === '3' ? 1 : 0,
            isHandwriting: false
        };
    }

    const radicals = RADICAL_MAP[baseTheme] || [];
    const pool = Array.from(data.kanjiMap.values()).filter(
        k => radicals.some(r => k.radical.includes(r)) && k.kunNoOkuri.length > 0 && !usedPrompts.has(k.kanji)
    );
    const fallback = Array.from(data.kanjiMap.values()).filter(
        k => radicals.some(r => k.radical.includes(r)) && k.kunNoOkuri.length > 0
    );
    const pick = pickByJisRates(pool.length ? pool : fallback, jisRates);
    const jisLabel = normalizeJisLabel(pick.jis, '外');
    return {
        prompt: pick.kanji, answers: pick.kunNoOkuri, jisLabel, readingMode: 'kun',
        on: pick.on, kun: pick.kun, meaning: pick.meaning,
        coinReward: jisLabel === '外' ? 3 : jisLabel === '4' ? 2 : jisLabel === '3' ? 1 : 0,
        isHandwriting: theme.startsWith('hw-')
    };
}

export function findOtherJukugoReadings(prompt, jukugoList) {
    const chars = Array.from(prompt).filter(ch => !/[\u3040-\u309f]/.test(ch));
    const set = new Set();
    for (const j of jukugoList) {
        const cands = j.wordCandidates || [j.word];
        if (cands.some(w => w !== prompt && chars.every(ch => w.includes(ch)))) {
            (j.readings || []).forEach(r => set.add(r));
        }
    }
    return set;
}

export function pickWeighted(list) {
    const total = list.reduce((s, x) => s + x.weight, 0);
    let r = Math.random() * total;
    for (const item of list) { r -= item.weight; if (r <= 0) return item; }
    return list[list.length - 1];
}

export function randRangeInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function buildHappeningChoices(data) {
    return [1, 2, 3, 4].map((lvl) => {
        const pool = Array.from(data.kanjiMap.values()).filter(
            k => normalizeJisLabel(k.jis, '') === String(lvl) && k.kunNoOkuri.length > 0
        );
        const pick = pool[Math.floor(Math.random() * pool.length)] || {
            kanji: '魚', kunNoOkuri: ['うお'], jis: lvl, on: '', kun: '', meaning: ''
        };
        const eff = pickWeighted(HAPPENING_GOOD_EFFECTS.filter(e => e.jis.includes(lvl)));
        const n = randRangeInt(lvl, 2 ** (lvl + 1));
        return {
            kanji: pick.kanji, jis: lvl, answers: pick.kunNoOkuri,
            on: pick.on, kun: pick.kun, meaning: pick.meaning,
            effectId: eff.id, effectText: formatEffectText(eff.label, { n, k: lvl }),
            n, stopK: Math.max(1, 5 - lvl)
        };
    });
}

export function buildMovePath(fromPos, steps, maxIdx, exactGoal) {
    const path = [];
    let cur = fromPos, dir = 1;
    for (let i = 0; i < steps; i++) {
        if (exactGoal && cur === maxIdx) dir = -1;
        cur += dir;
        if (!exactGoal && cur >= maxIdx) { path.push(maxIdx); break; }
        if (cur < 0) cur = 0;
        path.push(cur);
    }
    return path;
}

export function buildHintString(answer, revealedIndices, suffix = '') {
    const base = Array.from(answer || '').map((ch, idx) => (revealedIndices.includes(idx) ? ch : '⚫︎')).join('');
    return suffix ? `${base}${suffix}` : base;
}

export async function recognizeTop4Kanji(strokes, width, height) {
    if (!strokes.length) return [];
    const ink = strokes.map(s => [s.x, s.y, s.t]);
    const langs = ['ja', 'zh-Hant', 'zh-Hans'];
    const weights = { ja: 10, 'zh-Hant': 8, 'zh-Hans': 2 };
    const scores = new Map();
    const resList = await Promise.allSettled(langs.map(async (lang) => {
        const r = await fetch('https://www.google.com.tw/inputtools/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                options: { enable_pre_space: true },
                requests: [{ writing_guide: { writing_area_width: width, writing_area_height: height }, ink, language: lang, max_num_results: 20 }]
            })
        });
        const json = await r.json();
        return json[0] === 'SUCCESS' ? (json[1]?.[0]?.[1] || []).filter(c => Array.from(c).length === 1) : [];
    }));
    resList.forEach((res, i) => {
        if (res.status !== 'fulfilled') return;
        res.value.forEach((ch, idx) => scores.set(ch, (scores.get(ch) || 0) + weights[langs[i]] / (idx + 1)));
    });
    return Array.from(scores.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([ch]) => ch);
}
