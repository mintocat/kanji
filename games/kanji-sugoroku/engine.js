export const JIS_COLORS = {
    '1': '#2f855a', // 緑
    '2': '#2b6cb0', // 青
    '3': '#dd6b20', // オレンジ
    '4': '#c53030', // 赤
    '外': '#6b46c1', // 紫
    '表外': '#d53f8c', // ピンク
    '特殊': '#d53f8c'  // ピンク
};

const RADICAL_MAP = {
    fish: ['魚'],
    bird: ['鳥'],
    tree: ['木'],
    insect: ['虫'],
    beast: ['犭', '豸'],
    rain: ['雨'],
    gate: ['門']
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
    { id: 'stop_other', label: '相手1人に足止めマーカー(5-k)を付与', weight: 2, jis: [1, 2, 3, 4] }
];

export const HAPPENING_BAD_EFFECTS = [
    { id: 'self_back_n', label: '自分がnマス戻る', weight: 4 },
    { id: 'self_back_2n', label: '自分が2nマス戻る', weight: 2 },
    { id: 'stop_self_1', label: '自分に足止めマーカー1', weight: 3 },
    { id: 'stop_self_2', label: '自分に足止めマーカー2', weight: 2 },
    { id: 'stop_self_3', label: '自分に足止めマーカー3', weight: 1 },
    { id: 'self_start', label: '自分がスタートマスに戻る', weight: 1 }
];

export function toHiragana(str) {
    return (str || '')
        .trim()
        .replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
        .replace(/[・\s]/g, '');
}

function splitCsvLine(line) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') q = !q;
        else if (ch === ',' && !q) { out.push(cur); cur = ''; }
        else cur += ch;
    }
    out.push(cur);
    return out;
}

export async function loadSugorokuData() {
    const kanjiMap = new Map();
    const jukugoList = [];

    const loadKanjiCsv = async (path) => {
        const res = await fetch(path);
        if (!res.ok) return;
        const lines = (await res.text()).replace(/\r/g, '').split('\n');
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            const cols = splitCsvLine(lines[i]);
            const kanji = (cols[0] || '').trim();
            if (!kanji) continue;
            const kunRaw = cols[2] || '';
            const kunNoOkuri = kunRaw.split(',')
                .map(s => s.replace(/①|②|③|④|⑤/g, '').trim())
                .filter(s => s && !s.includes('(') && !s.includes('（'))
                .map(toHiragana);
            const radical = (cols[6] || '').trim();
            const jis = (cols[10] || '外').trim() || '外';
            kanjiMap.set(kanji, { kanji, radical, kunNoOkuri, jis });
        }
    };

    await loadKanjiCsv('../../data/JIS内.csv');
    await loadKanjiCsv('../../data/JIS外.csv');
    if (kanjiMap.size === 0) await loadKanjiCsv('../../data/JIS外漢検範囲内.csv');

    const jRes = await fetch('../../data/jukugo.csv');
    if (jRes.ok) {
        const lines = (await jRes.text()).replace(/\r/g, '').split('\n');
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            const cols = splitCsvLine(lines[i]);
            const word = (cols[0] || '').trim();
            const readings = (cols[1] || '').split(/[、,／/]/).map(toHiragana).filter(Boolean);
            const col4 = (cols[4] || '').trim();
            if (!word || readings.length === 0) continue;

            let jisLabel = '1';
            if (col4.includes('表外読み')) jisLabel = '表外';
            else if (col4.includes('当て字') || col4.includes('熟字訓')) jisLabel = '特殊';
            else {
                let maxOrder = 1;
                for (const ch of Array.from(word)) {
                    const j = kanjiMap.get(ch)?.jis || '外';
                    const order = j === '外' ? 99 : Number(j) || 1;
                    if (order > maxOrder) { maxOrder = order; jisLabel = j; }
                }
            }
            jukugoList.push({ word, readings, jisLabel });
        }
    }

    return { kanjiMap, jukugoList };
}

export function pickQuestion(theme, data, usedPrompts = new Set()) {
    const baseTheme = theme.startsWith('hw-') ? theme.slice(3) : theme;
    if (baseTheme === 'jukugo') {
        const pool = data.jukugoList.filter(j => !usedPrompts.has(j.word));
        const src = pool.length ? pool : data.jukugoList;
        const item = src[Math.floor(Math.random() * src.length)];
        return {
            prompt: item.word, answers: item.readings, jisLabel: item.jisLabel,
            coinReward: item.jisLabel === '外' ? 3 : item.jisLabel === '4' ? 2 : item.jisLabel === '3' ? 1 : 0,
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
    const src = pool.length ? pool : fallback;
    const pick = src[Math.floor(Math.random() * src.length)];
    return {
        prompt: pick.kanji, answers: pick.kunNoOkuri, jisLabel: pick.jis,
        coinReward: pick.jis === '外' ? 3 : pick.jis === '4' ? 2 : pick.jis === '3' ? 1 : 0,
        isHandwriting: theme.startsWith('hw-')
    };
}

export function pickJis1to4Kanji(data, jisLevel) {
    const pool = Array.from(data.kanjiMap.values()).filter(
        k => String(k.jis) === String(jisLevel) && k.kunNoOkuri.length > 0
    );
    const item = pool[Math.floor(Math.random() * pool.length)];
    return { kanji: item.kanji, answers: item.kunNoOkuri, jis: Number(jisLevel) };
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

export function buildHintString(answer, revealedIndices) {
    const chars = Array.from(answer);
    return chars.map((ch, idx) => (revealedIndices.includes(idx) ? ch : '⚫︎')).join('');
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
