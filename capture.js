/**
 * 채팅 메시지를 시뮬 항목으로 캡처하는 메시지 액션 버튼.
 */
import {
    eventSource,
    event_types,
    chat,
    chat_metadata,
    getCurrentChatId,
    reloadCurrentChat,
} from '../../../../script.js';
import { hideChatMessageRange } from '../../../chats.js';
import { uuidv4 } from '../../../utils.js';
import { SIM_SAVE_BTN_CLASS } from './constants.js';
import { getDefaultInjectPosition } from './config.js';
import { getCurrentPresetName } from './preset.js';
import {
    addSim,
    getSimulations,
    getChapters,
    saveSimulations,
    saveSimulationsVerified,
} from './store.js';
import { openPopupToSim } from './popup.js';
import { makeChatAnchor, setResponseAnchor, fillSimFromMessages } from './responseData.js';


/**
 * 채팅 메시지 하나를 현재 챗의 시뮬 목록에 새 항목으로 저장.
 *  - responses[0] = 그 메시지 본문
 *  - promptText  = 바로 앞(가장 가까운) 유저 메시지 (없으면 빈 값)
 */
export function captureMessageToSim(mesId) {
    const idx = Number(mesId);
    if (!Number.isInteger(idx) || idx < 0 || idx >= chat.length) return;
    const msg = chat[idx];
    if (!msg) return;

    const responseText = msg.mes ?? '';
    if (!responseText.trim()) {
        toastr.warning('빈 메시지는 저장할 수 없습니다.', '시뮬 매니저');
        return;
    }

    // 바로 앞 유저 메시지 찾기 (시뮬 이어쓰기/재생성 시 <original_request> 로 사용)
    let promptText = '';
    for (let i = idx - 1; i >= 0; i--) {
        if (chat[i]?.is_user) { promptText = chat[i].mes ?? ''; break; }
    }

    const snippet = responseText.replace(/\s+/g, ' ').trim().slice(0, 40);

    const sim = {
        id: `sim_${uuidv4()}`,
        promptText: promptText,
        promptName: `📥 ${snippet}${responseText.trim().length > 40 ? '…' : ''}`,
        responses: [responseText],
        currentIndex: 0,
        createdAt: Date.now(),
        presetName: getCurrentPresetName(),
        togglePresetName: '',
        injectPosition: getDefaultInjectPosition(),
        swapCharUser: false,
        swapPronouns: false,
        importedFrom: 'message', // 메시지에서 캡처했음을 표시
    };
    setResponseAnchor(sim, 0, makeChatAnchor(chat, idx));
    addSim(sim);
    saveSimulations();

    if (typeof toastr !== 'undefined') {
        toastr.success('시뮬 목록에 저장했습니다.', '시뮬 매니저', {
            timeOut: 4000,
            onclick: () => openPopupToSim(sim.id),
        });
    }
}

export const RANGE_AFTER_MODES = ['hide', 'delete', 'keep'];

/**
 * 채팅 메시지 한 구간을 주고받은 그대로 시뮬 하나로 옮긴다.
 * @param {object} opts
 * @param {number} opts.start 첫 메시지 번호
 * @param {number} opts.end 마지막 메시지 번호 (포함)
 * @param {'hide'|'delete'|'keep'} [opts.after='hide'] 옮긴 뒤 채팅에 남은 원본을 어떻게 할지
 * @param {string} [opts.title] 시뮬 제목
 * @param {string} [opts.chapterId] 넣을 챕터 (비우면 지금 챕터)
 * @returns {Promise<object>} 만든 시뮬
 */
export async function captureRangeToSim({ start, end, after = 'hide', title = '', chapterId = '' }) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= chat.length || start > end) {
        throw new Error('메시지 범위가 올바르지 않습니다.');
    }
    if (!RANGE_AFTER_MODES.includes(after)) throw new Error(`after 는 ${RANGE_AFTER_MODES.join(' / ')} 중 하나여야 합니다.`);

    const firstText = String(chat.slice(start, end + 1).find(m => !m.is_user && String(m.mes ?? '').trim())?.mes ?? '');
    const snippet = firstText.replace(/\s+/g, ' ').trim().slice(0, 40);
    const sim = {
        id: `sim_${uuidv4()}`,
        promptText: '',
        promptName: `📥 ${snippet}${firstText.trim().length > 40 ? '…' : ''}`,
        responses: [],
        currentIndex: 0,
        createdAt: Date.now(),
        presetName: getCurrentPresetName(),
        togglePresetName: '',
        injectPosition: getDefaultInjectPosition(),
        swapCharUser: false,
        swapPronouns: false,
        importedFrom: 'message',
    };
    if (!fillSimFromMessages(sim, chat.slice(start, end + 1))) throw new Error('이 범위에는 AI 메시지가 없습니다.');
    if (title.trim()) sim.customTitle = title.trim();
    // 지우면 구간 안 메시지는 사라지니, 그 바로 앞 메시지를 위치 표시로 삼는다
    setResponseAnchor(sim, 0, makeChatAnchor(chat, after === 'delete' ? start - 1 : end));
    addSim(sim);
    if (chapterId && getChapters().some(c => c.id === chapterId)) sim.chapterId = chapterId;

    if (after === 'delete') {
        const removed = chat.splice(start, end - start + 1);
        const wasTainted = chat_metadata.tainted;
        chat_metadata.tainted = true;
        try {
            await saveSimulationsVerified();
        } catch (e) {
            chat.splice(start, 0, ...removed);
            if (wasTainted === undefined) delete chat_metadata.tainted; else chat_metadata.tainted = wasTainted;
            const sims = getSimulations();
            const at = sims.indexOf(sim);
            if (at !== -1) sims.splice(at, 1);
            throw e;
        }
        await shiftItemizedPrompts(start, end);
        await eventSource.emit(event_types.MESSAGE_DELETED, chat.length);
        await reloadCurrentChat();
    } else {
        saveSimulations();
        if (after === 'hide') await hideChatMessageRange(start, end, false);
    }
    return sim;
}

/** 지운 메시지의 프롬프트 기록을 버리고 뒤 메시지들의 번호를 당긴다. 이 기능이 없는 ST 에서는 건너뛴다. */
async function shiftItemizedPrompts(start, end) {
    try {
        const { deleteItemizedPromptForMessage, saveItemizedPrompts } = await import('../../../itemized-prompts.js');
        if (typeof deleteItemizedPromptForMessage !== 'function') return;
        for (let id = end; id >= start; id--) deleteItemizedPromptForMessage(id);
        await saveItemizedPrompts?.(getCurrentChatId());
    } catch (e) {
        console.warn('[SimManager] 프롬프트 기록 정리를 건너뜁니다:', e);
    }
}

/** 메시지 액션 버튼 줄에 '시뮬로 저장' 버튼 주입 (AI 메시지에만, 중복 방지) */
export function injectSaveButton(mesEl) {
    if (!mesEl) return;
    // 유저 메시지엔 달지 않음 (저장해도 의미 없는 시뮬이 됨)
    if (mesEl.getAttribute('is_user') === 'true') return;
    const extra = mesEl.querySelector('.extraMesButtons');
    if (!extra || extra.querySelector('.' + SIM_SAVE_BTN_CLASS)) return;
    const btn = document.createElement('div');
    btn.className = `mes_button ${SIM_SAVE_BTN_CLASS} fa-solid fa-flask`;
    btn.title = '시뮬로 저장';
    extra.insertBefore(btn, extra.firstChild);
}

/** 현재 채팅에 표시된 모든 메시지에 버튼 주입 */
export function refreshSaveButtons() {
    document.querySelectorAll('#chat .mes').forEach(injectSaveButton);
}

/** 버튼 주입 + 클릭 위임 + 렌더 이벤트 바인딩 (init 1회) */
export function setupMessageCapture() {
    // 클릭 위임 (document 1회) — 재렌더에도 살아있음
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('.' + SIM_SAVE_BTN_CLASS);
        if (!btn) return;
        const mesEl = btn.closest('.mes');
        if (!mesEl) return;
        captureMessageToSim(mesEl.getAttribute('mesid'));
    });

    // 새로 렌더되는 메시지에도 버튼 주입
    const reinject = () => refreshSaveButtons();
    eventSource.on(event_types.CHAT_CHANGED, reinject);
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, reinject);
    eventSource.on(event_types.USER_MESSAGE_RENDERED, reinject);
    eventSource.on(event_types.MESSAGE_SWIPED, reinject);
    eventSource.on(event_types.MORE_MESSAGES_LOADED, reinject);
    eventSource.on(event_types.MESSAGE_UPDATED, reinject);

    // 이미 열려 있는 채팅에 즉시 주입
    refreshSaveButtons();
}
