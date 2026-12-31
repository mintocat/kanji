import { ref, set, remove } from '../../js/firebase-config.js';
import {
    buildHappeningChoices, pickWeighted, randRangeInt, toHiragana,
    pickQuestion, formatEffectText, HAPPENING_BAD_EFFECTS, JIS_COLORS
} from './engine.js';

let hapResolver = null;
let stopResolver = null;
let busy = false;

export function initSharedModals(db, gameName, getRoomId, getMyName) {
    const hapInput = document.getElementById('hap-answer-input');
    const hapSubmit = document.getElementById('hap-submit-btn');
    const hapSkip = document.getElementById('hap-skip-btn');

    hapInput.addEventListener('input', async () => {
        const roomId = getRoomId();
        if (!roomId) return;
        await set(ref(db, `rooms/${gameName}/${roomId}/typing`), {
            name: getMyName(), text: hapInput.value, scope: 'happening', at: Date.now()
        });
    });
    hapSubmit.addEventListener('click', () => hapResolver && hapResolver(hapInput.value));
    hapInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) hapSubmit.click();
    });
    hapSkip.addEventListener('click', () => hapResolver && hapResolver(''));

    const stopInput = document.getElementById('stop-answer-input');
    const stopSubmit = document.getElementById('stop-submit-btn');
    const stopPass = document.getElementById('stop-pass-btn');
    stopInput.addEventListener('input', async () => {
        const roomId = getRoomId();
        if (!roomId) return;
        await set(ref(db, `rooms/${gameName}/${roomId}/typing`), {
            name: getMyName(), text: stopInput.value, scope: 'stop', at: Date.now()
        });
    });
    stopSubmit.addEventListener('click', () => stopResolver && stopResolver(stopInput.value));
    stopInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) stopSubmit.click();
    });
    stopPass.addEventListener('click', () => stopResolver && stopResolver(''));
}

export function renderSharedHappening(hapState, myId) {
    const modal = document.getElementById('happening-modal');
    if (!hapState || !hapState.active) {
        modal.classList.add('hidden');
        return;
    }
    document.getElementById('hap-title').textContent = `ハプニングマス（${hapState.actorName}）`;
    document.getElementById('hap-kanjis').innerHTML = (hapState.choices || []).map((c, i) =>
        `<div id="hap-card-${i}" class="hap-card">
            <span class="hap-jis" style="--c:${JIS_COLORS[String(c.jis)]}">${c.jis}</span>
            <div class="hap-kanji-char">${c.kanji}</div>
            <div class="hap-eff-text">${c.effectText}</div>
        </div>`
    ).join('');
    document.getElementById('hap-controls-wrap').classList.toggle('hidden', hapState.actorId !== myId);
    modal.classList.remove('hidden');
}

export function renderSharedStop(stopState, myId) {
    const stage = document.getElementById('stop-stage');
    if (!stopState || !stopState.active) {
        stage.classList.add('hidden');
        return;
    }
    document.getElementById('stop-title').textContent = `${stopState.actorName} の足止め解除（${stopState.k}問中1問で解除）`;
    document.getElementById('stop-items').innerHTML = (stopState.items || []).map(it =>
        `<div class="stop-card">
            <span class="jis" style="--c:${JIS_COLORS[String(it.jis)]}">${it.jis}</span>
            <div class="kanji">${it.kanji}</div>
        </div>`
    ).join('');
    document.getElementById('stop-controls').classList.toggle('hidden', stopState.actorId !== myId);
    stage.classList.remove('hidden');
}

export async function runStopCheck(ctx, k) {
    const { db, gameName, roomId, uid, order, players, dataset, sounds, animateMove } = ctx;
    const items = Array.from({ length: k }, () => {
        const pool = Array.from(dataset.kanjiMap.values()).filter(x => x.kunNoOkuri.length > 0);
        const pick = pool[Math.floor(Math.random() * pool.length)] || { kanji: '木', jis: '1', answers: ['き'] };
        return { kanji: pick.kanji, jis: pick.jis, answers: pick.kunNoOkuri };
    });
    const stopRef = ref(db, `rooms/${gameName}/${roomId}/stopState`);
    await set(stopRef, { active: true, actorId: uid, actorName: players[uid]?.name || '', k, items });

    document.getElementById('stop-answer-input').value = '';
    const rawAns = await new Promise((resolve) => { stopResolver = resolve; });
    stopResolver = null;
    await remove(stopRef);
    await remove(ref(db, `rooms/${gameName}/${roomId}/typing`));

    const norm = toHiragana(rawAns);
    const ok = norm && items.some(it => (it.answers || []).includes(norm));
    const nextTurn = order[(order.indexOf(uid) + 1) % order.length];
    if (ok) {
        sounds.correct();
        await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/stopMarker`), 0);
        await set(ref(db, `rooms/${gameName}/${roomId}/announce`), {
            id: Date.now(), text: `${players[uid]?.name} が「${rawAns}」で足止め解除！`, kind: 'correct'
        });
        return false;
    }
    sounds.wrong();
    await set(ref(db, `rooms/${gameName}/${roomId}/announce`), {
        id: Date.now(), text: `${players[uid]?.name} は足止めで1回休み`, kind: 'wrong'
    });
    await set(ref(db, `rooms/${gameName}/${roomId}/state`), { ...ctx.roomState, phase: 'roll', turnPlayerId: nextTurn });
    return true;
}

export async function runHappeningFlow(ctx) {
    if (busy) return;
    busy = true;
    const { db, gameName, roomId, uid, order, players, tiles, dataset, roomState, sounds, animateMove } = ctx;
    const nextTurn = order[(order.indexOf(uid) + 1) % order.length];
    const hapRef = ref(db, `rooms/${gameName}/${roomId}/happeningState`);
    const logs = [];

    try {
        const choices = buildHappeningChoices(dataset);
        await set(hapRef, { active: true, actorId: uid, actorName: players[uid]?.name || '', choices });
        document.getElementById('hap-answer-input').value = '';

        const rawAns = await new Promise((resolve) => { hapResolver = resolve; });
        hapResolver = null;

        const norm = toHiragana(rawAns);
        const matched = [];
        choices.forEach((c, i) => {
            if (norm && (c.answers || []).includes(norm)) matched.push(i);
        });

        const me = players[uid] || {};
        const opp = order.find(id => id !== uid);

        if (matched.length > 0) {
            sounds.correct();
            for (const i of matched) {
                const c = choices[i];
                const n = c.n;
                if (c.effectId === 'card_hint') {
                    await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/hintCards`), (me.hintCards ?? 0) + 1);
                    logs.push(`${c.kanji}：一文字カード+1`);
                } else if (c.effectId === 'card_swap') {
                    await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/swapCards`), (me.swapCards ?? 0) + 1);
                    logs.push(`${c.kanji}：入替カード+1`);
                } else if (c.effectId === 're_q') {
                    const targetIdx = tiles.findIndex((t, idx) => idx > 0 && t.revealed && (t.jisLabel === '1' || t.jisLabel === '2'));
                    if (targetIdx !== -1) {
                        const newQ = pickQuestion(roomState.theme, dataset, new Set(tiles.map(t => t.question?.prompt)));
                        await set(ref(db, `rooms/${gameName}/${roomId}/tiles/${targetIdx}`), {
                            ...tiles[targetIdx], revealed: false, jisLabel: newQ.jisLabel, question: newQ,
                            history: [...(tiles[targetIdx].history || []), newQ.prompt]
                        });
                        logs.push(`${c.kanji}：${targetIdx}マスを？に再抽選`);
                    }
                } else if (c.effectId === 'adv_n') {
                    const dest = Math.min(tiles.length - 1, (me.pos ?? 0) + n);
                    const ans = prompt(`進んだ先「${tiles[dest].question?.prompt}」の読みを入力（外すと取消）`);
                    if (ans && (tiles[dest].question?.answers || []).includes(toHiragana(ans))) {
                        await animateMove(uid, me.pos ?? 0, [dest]);
                        logs.push(`${c.kanji}：${n}マス前進`);
                    } else logs.push(`${c.kanji}：前進キャンセル`);
                } else if (c.effectId === 'back_n' && opp) {
                    const dest = Math.max(0, (players[opp].pos ?? 0) - n);
                    const ans = prompt(`戻す先「${tiles[dest].question?.prompt}」の読みを入力（外すと取消）`);
                    if (ans && (tiles[dest].question?.answers || []).includes(toHiragana(ans))) {
                        await animateMove(opp, players[opp].pos ?? 0, [dest]);
                        logs.push(`${c.kanji}：${players[opp].name}を${n}マス戻し`);
                    } else logs.push(`${c.kanji}：戻しキャンセル`);
                } else if (c.effectId === 'back_2n' && opp) {
                    const dest = Math.max(0, (players[opp].pos ?? 0) - 2 * n);
                    const ans = prompt(`戻す先「${tiles[dest].question?.prompt}」の読みを入力（外すと自分が${2 * n}戻る）`);
                    if (ans && (tiles[dest].question?.answers || []).includes(toHiragana(ans))) {
                        await animateMove(opp, players[opp].pos ?? 0, [dest]);
                        logs.push(`${c.kanji}：${players[opp].name}を${2 * n}マス戻し`);
                    } else {
                        await animateMove(uid, me.pos ?? 0, [Math.max(0, (me.pos ?? 0) - 2 * n)]);
                        logs.push(`${c.kanji}：自分が${2 * n}マス後退`);
                    }
                } else if (c.effectId === 'reset_3' && opp) {
                    const ans = prompt(`スタート「${tiles[0].question?.prompt}」の読みを入力（外すと自分が0へ）`);
                    if (ans && (tiles[0].question?.answers || []).includes(toHiragana(ans))) {
                        await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), 0);
                        logs.push(`${c.kanji}：${players[opp].name}を0へ`);
                    } else {
                        await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), 0);
                        logs.push(`${c.kanji}：自分が0へ`);
                    }
                } else if (c.effectId === 'reset_4' && opp) {
                    await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), 0);
                    logs.push(`${c.kanji}：${players[opp].name}を0へ`);
                } else if (c.effectId === 'swap_pos' && opp) {
                    const p1 = me.pos ?? 0, p2 = players[opp].pos ?? 0;
                    await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), p2);
                    await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/pos`), p1);
                    logs.push(`${c.kanji}：${players[opp].name}と位置入替`);
                } else if (c.effectId === 'stop_other' && opp) {
                    const kVal = Math.max(1, 5 - c.jis);
                    await set(ref(db, `rooms/${gameName}/${roomId}/players/${opp}/stopMarker`), kVal);
                    logs.push(`${c.kanji}：${players[opp].name}に足止め${kVal}付与`);
                }
            }
            await set(ref(db, `rooms/${gameName}/${roomId}/announce`), {
                id: Date.now(), text: logs.join(' / '), kind: 'correct'
            });
        } else {
            sounds.wrong();
            const bad = pickWeighted(HAPPENING_BAD_EFFECTS);
            const n = randRangeInt(1, 4);
            const mePos = players[uid]?.pos ?? 0;
            const badText = formatEffectText(bad.label, { n, k: 1 });
            if (bad.id === 'self_start') await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/pos`), 0);
            else if (bad.id === 'self_back_n') await animateMove(uid, mePos, [Math.max(0, mePos - n)]);
            else if (bad.id === 'self_back_2n') await animateMove(uid, mePos, [Math.max(0, mePos - 2 * n)]);
            else if (bad.id.startsWith('stop_self_')) {
                await set(ref(db, `rooms/${gameName}/${roomId}/players/${uid}/stopMarker`), Number(bad.id.slice(-1)));
            }
            await set(ref(db, `rooms/${gameName}/${roomId}/announce`), {
                id: Date.now(), text: `悪い効果：${badText}`, kind: 'wrong'
            });
        }
    } finally {
        hapResolver = null;
        busy = false;
        await remove(hapRef);
        await remove(ref(db, `rooms/${gameName}/${roomId}/typing`));
        await set(ref(db, `rooms/${gameName}/${roomId}/state`), {
            ...roomState, status: 'playing', phase: 'roll',
            turnPlayerId: nextTurn, pendingTileIdx: null, plannedTarget: null, turnStartPos: null
        });
    }
}
