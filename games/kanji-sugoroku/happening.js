import { ref, set } from '../../js/firebase-config.js';
import {
    buildHappeningChoices, pickWeighted, randRangeInt, toHiragana,
    pickQuestion, HAPPENING_BAD_EFFECTS, JIS_COLORS
} from './engine.js';

let activeChoices = [];
let resolver = null;
let busy = false;

export function initHappeningModal() {
    const input = document.getElementById('hap-answer-input');
    const submitBtn = document.getElementById('hap-submit-btn');
    const skipBtn = document.getElementById('hap-skip-btn');

    const finish = (matchedIndices) => {
        if (!resolver) return;
        const fn = resolver;
        resolver = null;
        fn(matchedIndices);
    };

    submitBtn.addEventListener('click', () => {
        const norm = toHiragana(input.value);
        const matched = [];
        activeChoices.forEach((c, i) => {
            if (norm && (c.answers || []).includes(norm)) {
                matched.push(i);
                document.getElementById(`hap-card-${i}`)?.classList.add('matched');
            }
        });
        finish(matched);
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) submitBtn.click();
    });

    skipBtn.addEventListener('click', () => finish([]));
}

async function applyGoodEffect(choice, ctx) {
    const { db, gameName, roomId, uid, order, players, tiles, dataset, roomState } = ctx;
    const me = players[uid] || {};
    const opp = order.find(id => id !== uid);
    const n = choice.n;

    if (choice.effectId === 'card_hint') {
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/hintCards`), (me.hintCards ?? 0) + 1);
    } else if (choice.effectId === 'card_swap') {
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/swapCards`), (me.swapCards ?? 0) + 1);
    } else if (choice.effectId === 're_q') {
        const targetIdx = tiles.findIndex((t, i) => i > 0 && t.revealed && (t.jisLabel === '1' || t.jisLabel === '2'));
        if (targetIdx !== -1) {
            const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question.prompt)));
            await set(ref(db, `rooms/${gameName}/${roomId}/tiles/${targetIdx}`), {
                ...tiles[targetIdx], revealed: false, jisLabel: newQ.jisLabel, question: newQ,
                history: [...(tiles[targetIdx].history || []), newQ.prompt]
            });
        }
    } else if (choice.effectId === 'adv_n') {
        const dest = Math.min(tiles.length - 1, (me.pos ?? 0) + n);
        const ans = prompt(`進んだ先「${tiles[dest].question.prompt}」の読みを入力（外すと取消）`);
        if (ans && tiles[dest].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), dest);
        }
    } else if (choice.effectId === 'back_n' && opp) {
        const dest = Math.max(0, (players[opp].pos ?? 0) - n);
        const ans = prompt(`戻す先「${tiles[dest].question.prompt}」の読みを入力（外すと取消）`);
        if (ans && tiles[dest].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), dest);
        }
    } else if (choice.effectId === 'back_2n' && opp) {
        const dest = Math.max(0, (players[opp].pos ?? 0) - 2 * n);
        const ans = prompt(`戻す先「${tiles[dest].question.prompt}」の読みを入力（外すと自分が2n戻る）`);
        if (ans && tiles[dest].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), dest);
        } else {
            await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), Math.max(0, (me.pos ?? 0) - 2 * n));
        }
    } else if (choice.effectId === 'reset_3' && opp) {
        const ans = prompt(`スタート「${tiles[0].question.prompt}」の読みを入力（外すと自分がスタートへ）`);
        if (ans && tiles[0].question.answers.includes(toHiragana(ans))) {
            await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), 0);
        } else {
            await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), 0);
        }
    } else if (choice.effectId === 'reset_4' && opp) {
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), 0);
    } else if (choice.effectId === 'swap_pos' && opp) {
        const myPos = me.pos ?? 0, oppPos = players[opp].pos ?? 0;
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), oppPos);
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), myPos);
    } else if (choice.effectId === 'stop_other' && opp) {
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/stopMarker`), Math.max(1, 5 - choice.jis));
    }
}

export async function runHappeningModal(ctx) {
    if (busy) return;
    busy = true;
    const { db, gameName, roomId, uid, order, players, dataset, roomState, sounds } = ctx;
    const nextTurn = order[(order.indexOf(uid) + 1) % order.length];

    try {
        activeChoices = buildHappeningChoices(dataset);
        const modal = document.getElementById('happening-modal');
        const kanjisEl = document.getElementById('hap-kanjis');
        const input = document.getElementById('hap-answer-input');
        input.value = '';
        kanjisEl.innerHTML = activeChoices.map((c, i) =>
            `<div id="hap-card-${i}" class="hap-card">
                <span class="hap-jis" style="--c:${JIS_COLORS[String(c.jis)]}">${c.jis}</span>
                <div class="hap-kanji-char">${c.kanji}</div>
                <div class="hap-eff-text">${c.effectText}</div>
            </div>`
        ).join('');
        modal.classList.remove('hidden');

        const matched = await new Promise((resolve) => { resolver = resolve; });
        modal.classList.add('hidden');

        if (matched.length > 0) {
            sounds.correct();
            for (const i of matched) {
                await applyGoodEffect(activeChoices[i], ctx);
            }
            await set(ref(db, `rooms/${gameName}/${roomId}/announce`), {
                id: Date.now(), text: 'ハプニング効果発動！', kind: 'correct'
            });
        } else {
            sounds.wrong();
            const bad = pickWeighted(HAPPENING_BAD_EFFECTS);
            const n = randRangeInt(1, 4);
            const me = players[uid] || {};
            if (bad.id === 'self_start') await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), 0);
            else if (bad.id === 'self_back_n') await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), Math.max(0, (me.pos ?? 0) - n));
            else if (bad.id === 'self_back_2n') await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), Math.max(0, (me.pos ?? 0) - 2 * n));
            else if (bad.id.startsWith('stop_self_')) {
                await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/stopMarker`), Number(bad.id.slice(-1)));
            }
            await set(ref(db, `rooms/${gameName}/${roomId}/announce`), {
                id: Date.now(), text: `悪い効果: ${bad.label}`, kind: 'wrong'
            });
        }
    } finally {
        document.getElementById('happening-modal').classList.add('hidden');
        resolver = null;
        busy = false;
        await set(ref(db, `rooms/${gameName}/${roomId}/state`), {
            ...roomState,
            status: 'playing',
            phase: 'roll',
            turnPlayerId: nextTurn,
            pendingTileIdx: null,
            plannedTarget: null,
            turnStartPos: null
        });
    }
}
