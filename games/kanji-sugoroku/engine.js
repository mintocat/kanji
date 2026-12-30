export const JIS_COLORS = {
    '1': '#48bb78', // 緑
    '2': '#4299e1', // 青
    '3': '#ed8936', // オレンジ
    '4': '#f56565', // 赤
    '外': '#9f7aea', // 紫
    '表外': '#f687b3', // ピンク
    '特殊': '#f687b3'  // ピンク
};

const RADICAL_MAP = {
    fish: ['魚'],
    bird: ['鳥'],
    tree: ['木'],
    insect: ['虫'],
    beast: ['犭', '豸']
};

export function toHiragana(str) {
    return (str || '')
        .trim()
        .replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
        .replace(/[・\s]/g, '');
}

function splitCsvLine(line) {
    const out = [];
    let cur = '';
    let q = false;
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
    const kanjiMap = new Map(); // kanji -> { kanji, radical, kunNoOkuri, jis }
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
            // 送り仮名()がない訓読みのみ抽出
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
            const col4 = (cols[4] || '').trim(); // 0始まりで5列目
            if (!word || readings.length === 0) continue;

            let jisLabel = '1';
            if (col4.includes('表外読み')) jisLabel = '表外';
            else if (col4.includes('当て字') || col4.includes('熟字訓')) jisLabel = '特殊';
            else {
                let maxOrder = 1;
                jisLabel = '1';
                for (const ch of Array.from(word)) {
                    const info = kanjiMap.get(ch);
                    const j = info?.jis || '外';
                    const order = j === '外' ? 99 : Number(j) || 1;
                    if (order > maxOrder) { maxOrder = order; jisLabel = j; }
                }
            }
            jukugoList.push({ word, readings, jisLabel });
        }
    }

    return { kanjiMap, jukugoList };
}

export function pickQuestion(theme, data) {
    const baseTheme = theme.startsWith('hw-') ? theme.slice(3) : theme;
    if (baseTheme === 'jukugo') {
        const item = data.jukugoList[Math.floor(Math.random() * data.jukugoList.length)];
        return {
            prompt: item.word,
            answers: item.readings,
            jisLabel: item.jisLabel,
            coinReward: item.jisLabel === '外' ? 3 : item.jisLabel === '4' ? 2 : item.jisLabel === '3' ? 1 : 0,
            isHandwriting: false
        };
    }

    const radicals = RADICAL_MAP[baseTheme] || [];
    const pool = Array.from(data.kanjiMap.values()).filter(
        k => radicals.some(r => k.radical.includes(r)) && k.kunNoOkuri.length > 0
    );
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const jis = pick.jis;
    return {
        prompt: pick.kanji,
        answers: pick.kunNoOkuri,
        jisLabel: jis,
        coinReward: jis === '外' ? 3 : jis === '4' ? 2 : jis === '3' ? 1 : 0,
        isHandwriting: theme.startsWith('hw-')
    };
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
        const lang = langs[i];
        res.value.forEach((ch, idx) => {
            scores.set(ch, (scores.get(ch) || 0) + weights[lang] / (idx + 1));
        });
    });

    return Array.from(scores.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([ch]) => ch);
}
