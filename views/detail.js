/**
 * 시뮬 상세 뷰와 응답 파트 렌더러.
 */
import { extension_settings } from '../../../../extensions.js';
import { chat, showMoreMessages, getFirstDisplayedMessageId } from '../../../../../script.js';
import { delay, flashHighlight } from '../../../../utils.js';
import {
    EXTENSION_NAME,
    SIM_POSITION_LABELS,
} from '../constants.js';
import {
    normalizeSimPosition,
    escapeHtml,
    normalizePromptText,
    copyTextToClipboard,
    renderResponseText,
    userTurnLabel,
} from '../utils.js';
import { ensureSettings } from '../config.js';
import {
    getAvailablePresetNames,
    getCurrentPresetName,
    isCustomPresetTogglesEnabled,
    getTogglePresetNames,
} from '../preset.js';
import { S } from '../state.js';
import {
    getSimDisplayTitle,
    getSimulations,
    saveSimulations,
    saveSimulationsVerified,
    getCurrentChatKey,
    getChapters,
    getChapterIdOf,
    moveSimToChapter,
} from '../store.js';
import { askChoice } from '../dialogs.js';
import {
    handleContinueSimulation,
    showDirectedContinueDialog,
    handleRegenerateSimulation,
    handleTalkTurn,
    showTalkRetryDialog,
    showInsertToChatDialog,
    showNewChatDialog,
    showPartRevisionDialog,
    stopSimGeneration,
    refreshSimGeneratingButtons,
} from '../generation.js';
import { openLoreEntryDialogForSim } from '../lorebook.js';
import {
    goToList,
    closePopup,
    maybeResetContentScroll,
} from '../popup.js';
import { translatePart } from '../translate.js';
import {
    deleteResponse,
    deleteContinuation,
    appendPartRevision,
    getContinuationDirections,
    isTalkPart,
    buildTurns,
    getPartVariantInfo,
    selectPartVariant,
    resolveChatAnchor,
} from '../responseData.js';

export function renderDetailView() {
    const container = document.getElementById('sim-content');
    if (!container) return;

    const sims = getSimulations();
    const sim = (S.tempSim && S.tempSim.id === S.currentSimId) ? S.tempSim : sims.find(s => s.id === S.currentSimId);
    if (!sim) {
        goToList();
        return;
    }
    maybeResetContentScroll('detail', sim.id);

    const responseCount = sim.responses ? sim.responses.length : 0;
    const currentIdx = sim.currentIndex || 0;

    // 프롬프트 영역: 수정 모드 vs 보기 모드
    let promptBoxContent;
    if (S.isEditingPrompt) {
        promptBoxContent = `
            <div class="sim-detail-prompt-label">시뮬 요청 <span class="sim-muted-note">(수정 중)</span></div>
            <textarea class="text_pole sim-edit-prompt-textarea" id="sim-edit-prompt-input">${escapeHtml(normalizePromptText(sim.promptText))}</textarea>
            <div class="sim-edit-prompt-actions">
                <button class="menu_button sim-btn" id="sim-edit-cancel">취소</button>
                <button class="menu_button sim-btn sim-btn-primary" id="sim-edit-save">저장</button>
            </div>`;
    } else {
        promptBoxContent = `
            <details class="sim-prompt-toggle">
                <summary class="sim-detail-prompt-header">
                    <div class="sim-detail-prompt-label"><i class="fa-solid fa-chevron-right sim-prompt-arrow"></i> 시뮬 요청</div>
                    <button class="sim-btn-icon" id="sim-edit-prompt-btn" title="수정"><i class="fa-solid fa-pen"></i> 수정</button>
                </summary>
                <div class="sim-detail-prompt-text">${escapeHtml(normalizePromptText(sim.promptText))}</div>
            </details>`;
    }

    // ===== 제목 (사용자 지정 가능) =====
    let titleBlock;
    if (S.isEditingTitle) {
        titleBlock = `
            <div class="sim-detail-title-row">
                <input type="text" class="text_pole sim-title-edit-input" id="sim-title-edit-input"
                    value="${escapeHtml(sim.customTitle || getSimDisplayTitle(sim))}"
                    placeholder="비우면 기본 제목으로" />
                <button class="sim-btn-icon" id="sim-title-edit-save" title="저장"><i class="fa-solid fa-check"></i></button>
                <button class="sim-btn-icon" id="sim-title-edit-cancel" title="취소"><i class="fa-solid fa-xmark"></i></button>
            </div>`;
    } else {
        titleBlock = `
            <div class="sim-detail-title-row">
                <div class="sim-detail-title" title="${escapeHtml(getSimDisplayTitle(sim))}">${escapeHtml(getSimDisplayTitle(sim))}</div>
                <button class="sim-btn-icon" id="sim-edit-title-btn" title="제목 수정"><i class="fa-solid fa-pen"></i></button>
            </div>`;
    }

    // ===== 설정 요약 & 편집 패널 =====
    const simPresetLabel = sim.presetName || getCurrentPresetName() || '(없음)';
    const simTogglePresetRaw = sim.togglePresetName || 'default';
    const simTogglePresetLabel = simTogglePresetRaw === 'default' ? '기본' : simTogglePresetRaw;
    const togglesEnabledForDetail = isCustomPresetTogglesEnabled();
    const simPosition = normalizeSimPosition(sim.injectPosition);
    const positionSelectOptions = Object.entries(SIM_POSITION_LABELS).map(([v, l]) =>
        `<option value="${v}"${v === simPosition ? ' selected' : ''}>${escapeHtml(l)}</option>`
    ).join('');

    const summaryParts = [];
    summaryParts.push(`프리셋 <b>${escapeHtml(simPresetLabel)}</b>`);
    if (togglesEnabledForDetail) summaryParts.push(`토글 <b>${escapeHtml(simTogglePresetLabel)}</b>`);
    summaryParts.push(`위치 <b>${escapeHtml(SIM_POSITION_LABELS[simPosition])}</b>`);
    const swapBits = [];
    if (sim.swapCharUser) swapBits.push('{{char}}↔{{user}}');
    if (sim.swapPronouns) swapBits.push('대명사');
    if (swapBits.length) summaryParts.push(`<span class="sim-summary-on">✓ 스왑: <b>${swapBits.join(' + ')}</b></span>`);
    const aliasLabel = getAliasSummary(sim);
    if (aliasLabel) summaryParts.push(aliasLabel);

    const settingsBoxContent = `
        <div class="sim-detail-prompt-header sim-detail-settings-head" id="sim-edit-settings-btn">
            <div class="sim-detail-prompt-label">
                <i class="fa-solid fa-chevron-right sim-settings-arrow" id="sim-settings-arrow"></i>
                <span id="sim-detail-settings-summary">${summaryParts.join(' · ')}</span>
            </div>
        </div>
        <div class="sim-detail-settings-edit" id="sim-detail-settings-edit" style="display:none;">
            <div>
                <label>프리셋</label>
                <select class="text_pole sim-saved-prompts-select" id="sim-detail-preset-select"></select>
            </div>
            ${togglesEnabledForDetail ? `
            <div>
                <label>토글 프리셋</label>
                <select class="text_pole sim-saved-prompts-select" id="sim-detail-toggle-preset-select"></select>
            </div>
            ` : ''}
            <div>
                <label>주입 위치</label>
                <select class="text_pole sim-saved-prompts-select" id="sim-detail-position-select">
                    ${positionSelectOptions}
                </select>
            </div>
            <label class="sim-checkbox-label">
                <input type="checkbox" id="sim-detail-swap-charuser" ${sim.swapCharUser ? 'checked' : ''} />
                <span>{{char}} ↔ {{user}} 교체</span>
            </label>
            <label class="sim-checkbox-label">
                <input type="checkbox" id="sim-detail-swap-pronouns" ${sim.swapPronouns ? 'checked' : ''} />
                <span>대명사 교체 (he/she, him/her, ...)</span>
            </label>
            <div>
                <label>{{char}} 대신 쓸 단어</label>
                <input type="text" class="text_pole sim-prompt-search" id="sim-detail-char-alias" placeholder="비우면 원래 이름" />
            </div>
            <div>
                <label>{{user}} 대신 쓸 단어</label>
                <input type="text" class="text_pole sim-prompt-search" id="sim-detail-user-alias" placeholder="비우면 원래 이름" />
            </div>
        </div>`;

    const html = `
    <div class="sim-detail-view">
        <div class="sim-detail-topbar">
            <button class="menu_button sim-btn" id="sim-back-to-list">
                <i class="fa-solid fa-arrow-left"></i> 목록으로
            </button>
            ${titleBlock}
        </div>

        <div class="sim-detail-meta">
            <div class="sim-detail-prompt-box">
                ${promptBoxContent}
            </div>
            <div class="sim-detail-prompt-box">
                ${settingsBoxContent}
            </div>
        </div>

        <div class="sim-response-area">
            <div class="sim-response-header">
                <span class="sim-section-label">응답</span>
                ${responseCount > 0 ? `
                <div class="sim-response-tools">
                    <div class="sim-response-nav">
                        <button class="menu_button" id="sim-prev-response" aria-label="이전 답변" ${currentIdx <= 0 ? 'disabled' : ''}><i class="fa-solid fa-chevron-left"></i></button>
                        <span class="sim-response-counter">${currentIdx + 1} / ${responseCount}</span>
                        <button class="menu_button" id="sim-next-response" aria-label="다음 답변" ${currentIdx >= responseCount - 1 ? 'disabled' : ''}><i class="fa-solid fa-chevron-right"></i></button>
                    </div>
                    <div class="sim-more-wrap">
                        <button class="menu_button sim-more-btn sim-more-btn-sm" id="sim-response-more" aria-label="이 답변으로 할 일"><i class="fa-solid fa-ellipsis-vertical"></i></button>
                        <div class="sim-more-menu hidden" id="sim-response-more-menu">
                            <button class="sim-more-item" id="sim-new-chat-btn"><i class="fa-solid fa-comment-dots"></i> 새 챗으로 시작</button>
                            <button class="sim-more-item" id="sim-insert-chat-btn"><i class="fa-solid fa-file-import"></i> 기존 챗에 삽입</button>
                            <button class="sim-more-item" id="sim-lorebook-btn"><i class="fa-solid fa-book"></i> 로어북 엔트리로</button>
                            ${responseCount > 1 ? `<button class="sim-more-item sim-more-item-danger" id="sim-delete-response"><i class="fa-solid fa-xmark"></i> 이 답변 삭제</button>` : ''}
                        </div>
                    </div>
                </div>
                ` : ''}
            </div>
            ${renderAnchorRow(sim, currentIdx, chat)}
            <div class="sim-response-text mes_text ${responseCount === 0 ? 'loading' : ''}" id="sim-response-display">
                ${responseCount === 0 ? '아직 응답이 없습니다...' : renderResponseParts(sim, currentIdx, S.editingPartIdx, false)}
            </div>
        </div>
    </div>`;

    container.innerHTML = html;

    // Footer
    const footer = document.getElementById('sim-footer');
    if (footer) {
        footer.classList.remove('hidden');
        const talkOn = !!sim.talkMode && responseCount > 0;
        const retrySave = S.unsavedChatKey === getCurrentChatKey() ? '<button class="menu_button sim-btn" id="sim-retry-save">저장 재시도</button>' : '';
        const driftNote = talkOn ? talkDriftNote(sim, currentIdx) : '';
        footer.innerHTML = `
        ${driftNote ? `<div class="sim-talk-note"><i class="fa-solid fa-circle-info"></i> ${driftNote}</div>` : ''}
        <div class="sim-detail-actions${talkOn ? ' sim-talk-bar' : ''}">
            <div class="sim-more-wrap">
                <button class="menu_button sim-more-btn" id="sim-detail-more" aria-label="이 시뮬 관리"><i class="fa-solid fa-ellipsis-vertical"></i></button>
                <div class="sim-more-menu sim-more-menu-up hidden" id="sim-detail-more-menu">
                    ${talkOn ? `<button class="sim-more-item" id="sim-talk-off"><i class="fa-solid fa-comment-slash"></i> 대화 모드 끄기</button>` : ''}
                    ${getChapters().length > 1 && !(S.tempSim && S.tempSim.id === sim.id) ? `<button class="sim-more-item" id="sim-move-chapter"><i class="fa-solid fa-folder-open"></i> 다른 챕터로 옮기기</button>` : ''}
                    <button class="sim-more-item sim-more-item-danger" id="sim-delete-sim"><i class="fa-solid fa-trash"></i> 시뮬 삭제</button>
                </div>
            </div>
            ${retrySave}
            ${talkOn ? `
            <textarea class="text_pole sim-talk-input" id="sim-talk-input" rows="1" placeholder="말이나 행동을 입력하세요" aria-label="대화 입력"></textarea>
            <button class="menu_button sim-btn sim-btn-primary sim-talk-send" id="sim-talk-send" aria-label="보내기"><i class="fa-solid fa-paper-plane"></i></button>
            ` : `
            ${responseCount > 0 ? `<button class="menu_button sim-btn" id="sim-continue"><i class="fa-solid fa-forward"></i> 이어쓰기</button>` : ''}
            ${responseCount > 0 ? `<button class="menu_button sim-btn" id="sim-continue-dir"><i class="fa-solid fa-signs-post"></i> OOC</button>` : ''}
            ${responseCount > 0 ? `<button class="menu_button sim-btn" id="sim-talk-on"><i class="fa-solid fa-comments"></i> 대화</button>` : ''}
            <button class="menu_button sim-btn sim-btn-primary" id="sim-regenerate"><i class="fa-solid fa-rotate-right"></i> 재생성</button>
            `}
        </div>`;
    }

    // 이벤트 바인딩
    const guard = replaceDetailGuard();
    setupMoreMenu('sim-response-more', 'sim-response-more-menu', guard);
    setupMoreMenu('sim-detail-more', 'sim-detail-more-menu', guard);
    closePartToolsOnOutsideClick(guard);
    document.getElementById('sim-retry-save')?.addEventListener('click', async (event) => {
        event.currentTarget.disabled = true;
        try {
            await saveSimulationsVerified();
            toastr.success('시뮬 저장을 확인했습니다.');
        } catch (e) {
            toastr.error(e.message, '저장 실패');
        } finally {
            renderDetailView();
        }
    });
    // Block mutations while a generation/translation owns response indices.
    container.addEventListener('click', (event) => {
        if (S.simGenerating || S.isTranslating) {
            const action = event.target.closest('button, [data-action], #sim-edit-settings-btn');
            if (action) { event.preventDefault(); event.stopImmediatePropagation(); }
        }
    }, { capture: true, once: false, signal: guard });
    document.getElementById('sim-back-to-list')?.addEventListener('click', goToList);

    // 설정 박스: 모든 변경 즉시 반영

    // 수정 관련 이벤트
    document.getElementById('sim-edit-prompt-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        S.isEditingPrompt = true;
        renderDetailView();
    });

    document.getElementById('sim-edit-cancel')?.addEventListener('click', () => {
        S.isEditingPrompt = false;
        renderDetailView();
    });

    const editPromptInput = document.getElementById('sim-edit-prompt-input');
    if (editPromptInput) {
        // 내용 길이만큼 키움 (줄어들 땐 그대로 둬서 스크롤이 튀지 않게)
        const grow = () => {
            const border = editPromptInput.offsetHeight - editPromptInput.clientHeight;
            const need = editPromptInput.scrollHeight + border;
            if (need > editPromptInput.offsetHeight) editPromptInput.style.height = `${need}px`;
        };
        grow();
        editPromptInput.addEventListener('input', grow);
    }

    document.getElementById('sim-edit-save')?.addEventListener('click', () => {
        const textarea = document.getElementById('sim-edit-prompt-input');
        if (!textarea) return;
        const newText = normalizePromptText(textarea.value.trim());
        if (!newText) {
            alert('내용을 입력해주세요.');
            return;
        }
        sim.promptText = newText;
        S.isEditingPrompt = false;
        saveSimulations();
        renderDetailView();
        if (typeof toastr !== 'undefined') toastr.success('시뮬 내용이 수정되었습니다.', '시뮬 매니저');
    });

    // ===== 제목 수정 =====
    document.getElementById('sim-edit-title-btn')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        S.isEditingTitle = true;
        renderDetailView();
        const titleInput = document.getElementById('sim-title-edit-input');
        if (titleInput) {
            titleInput.focus();
            titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
        }
    });

    const saveTitle = () => {
        const input = document.getElementById('sim-title-edit-input');
        if (!input) return;
        const val = input.value.trim();
        if (val) sim.customTitle = val;
        else delete sim.customTitle; // 비우면 기존 프롬프트 제목으로 복귀
        S.isEditingTitle = false;
        if (!S.tempSim || S.tempSim.id !== sim.id) saveSimulations();
        renderDetailView();
        if (typeof toastr !== 'undefined') toastr.success('제목이 변경되었습니다.', '시뮬 매니저');
    };
    document.getElementById('sim-title-edit-save')?.addEventListener('click', saveTitle);
    document.getElementById('sim-title-edit-cancel')?.addEventListener('click', () => {
        S.isEditingTitle = false;
        renderDetailView();
    });
    document.getElementById('sim-title-edit-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); saveTitle(); }
        else if (e.key === 'Escape') { e.preventDefault(); S.isEditingTitle = false; renderDetailView(); }
    });

    // ===== 통합 설정 패널 =====
    const settingsEditBtn = document.getElementById('sim-edit-settings-btn');
    const settingsEditPanel = document.getElementById('sim-detail-settings-edit');
    const detailPresetSelect = document.getElementById('sim-detail-preset-select');
    const detailTogglePresetSelect = document.getElementById('sim-detail-toggle-preset-select');
    const detailPositionSelect = document.getElementById('sim-detail-position-select');
    const detailSwapCharUser = document.getElementById('sim-detail-swap-charuser');
    const detailSwapPronouns = document.getElementById('sim-detail-swap-pronouns');
    const detailCharAlias = document.getElementById('sim-detail-char-alias');
    const detailUserAlias = document.getElementById('sim-detail-user-alias');

    const saveSimIfNotTemp = () => { if (!S.tempSim || S.tempSim.id !== sim.id) saveSimulations(); };
    const refreshSummary = () => {
        const target = document.getElementById('sim-detail-settings-summary');
        if (!target) return;
        const parts = [];
        const presetLbl = sim.presetName || getCurrentPresetName() || '(없음)';
        parts.push(`프리셋 <b>${escapeHtml(presetLbl)}</b>`);
        if (togglesEnabledForDetail) {
            const tgl = sim.togglePresetName || 'default';
            parts.push(`토글 <b>${escapeHtml(tgl === 'default' ? '기본' : tgl)}</b>`);
        }
        const pos = normalizeSimPosition(sim.injectPosition);
        parts.push(`위치 <b>${escapeHtml(SIM_POSITION_LABELS[pos])}</b>`);
        const bits = [];
        if (sim.swapCharUser) bits.push('{{char}}↔{{user}}');
        if (sim.swapPronouns) bits.push('대명사');
        if (bits.length) parts.push(`<span class="sim-summary-on">✓ 스왑: <b>${bits.join(' + ')}</b></span>`);
        const aliasLbl = getAliasSummary(sim);
        if (aliasLbl) parts.push(aliasLbl);
        target.innerHTML = parts.join(' · ');
    };

    function fillDetailPresetOptions() {
        if (!detailPresetSelect) return;
        const presetNames = getAvailablePresetNames();
        const target = sim.presetName || getCurrentPresetName();
        detailPresetSelect.innerHTML = '';
        for (const n of presetNames) {
            const opt = document.createElement('option');
            opt.value = n;
            opt.textContent = n;
            if (n === target) opt.selected = true;
            detailPresetSelect.appendChild(opt);
        }
    }
    function fillDetailTogglePresetOptions() {
        if (!detailTogglePresetSelect) return;
        const chosen = detailPresetSelect?.value || getCurrentPresetName();
        const names = getTogglePresetNames(chosen);
        const target = (chosen === (sim.presetName || getCurrentPresetName()))
            ? (sim.togglePresetName || 'default')
            : 'default';
        detailTogglePresetSelect.innerHTML = '';
        for (const n of names) {
            const opt = document.createElement('option');
            opt.value = n;
            opt.textContent = n === 'default' ? '기본' : n;
            if (n === target) opt.selected = true;
            detailTogglePresetSelect.appendChild(opt);
        }
    }

    // 패널 토글 (화살표 포함)
    const settingsArrow = document.getElementById('sim-settings-arrow');
    settingsEditBtn?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!settingsEditPanel) return;
        const isOpen = settingsEditPanel.style.display !== 'none';
        if (isOpen) {
            settingsEditPanel.style.display = 'none';
            if (settingsArrow) settingsArrow.classList.remove('fa-chevron-down'), settingsArrow.classList.add('fa-chevron-right');
            return;
        }
        fillDetailPresetOptions();
        fillDetailTogglePresetOptions();
        settingsEditPanel.style.display = 'flex';
        if (settingsArrow) settingsArrow.classList.remove('fa-chevron-right'), settingsArrow.classList.add('fa-chevron-down');
    });

    // 프리셋 변경 → 즉시 저장 + 토글 옵션 재갱신
    detailPresetSelect?.addEventListener('change', () => {
        sim.presetName = detailPresetSelect.value || '';
        // 프리셋이 바뀌면 토글은 default 로 초기화 (선택한 프리셋의 옵션이 달라지므로)
        sim.togglePresetName = 'default';
        fillDetailTogglePresetOptions();
        saveSimIfNotTemp();
        refreshSummary();
    });
    detailTogglePresetSelect?.addEventListener('change', () => {
        sim.togglePresetName = detailTogglePresetSelect.value || 'default';
        saveSimIfNotTemp();
        refreshSummary();
    });
    detailPositionSelect?.addEventListener('change', () => {
        sim.injectPosition = normalizeSimPosition(detailPositionSelect.value);
        saveSimIfNotTemp();
        refreshSummary();
    });
    detailSwapCharUser?.addEventListener('change', () => {
        sim.swapCharUser = !!detailSwapCharUser.checked;
        saveSimIfNotTemp();
        refreshSummary();
    });
    detailSwapPronouns?.addEventListener('change', () => {
        sim.swapPronouns = !!detailSwapPronouns.checked;
        saveSimIfNotTemp();
        refreshSummary();
    });
    if (detailCharAlias) detailCharAlias.value = sim.charAlias || '';
    if (detailUserAlias) detailUserAlias.value = sim.userAlias || '';
    const bindAlias = (input, key) => input?.addEventListener('change', () => {
        const val = input.value.trim();
        if (val) sim[key] = val;
        else delete sim[key];
        saveSimIfNotTemp();
        refreshSummary();
    });
    bindAlias(detailCharAlias, 'charAlias');
    bindAlias(detailUserAlias, 'userAlias');

    document.getElementById('sim-anchor-jump')?.addEventListener('click', () => {
        const found = resolveChatAnchor(chat, sim.responseAnchors?.[String(sim.currentIndex || 0)]);
        if (!found) { toastr.warning('그 메시지를 찾을 수 없습니다.', '시뮬 매니저'); return; }
        closePopup();
        jumpToChatMessage(found.index);
    });

    // 새 챗으로 시작
    document.getElementById('sim-new-chat-btn')?.addEventListener('click', async () => {
        const turns = buildTurns(sim, sim.currentIndex || 0);
        if (!turns[0].text) return;
        showNewChatDialog(sim.promptText, turns);
    });

    // 기존 챗에 삽입
    document.getElementById('sim-insert-chat-btn')?.addEventListener('click', async () => {
        const turns = buildTurns(sim, sim.currentIndex || 0);
        if (!turns[0].text) return;
        showInsertToChatDialog(sim.promptText, turns);
    });

    // 로어북 엔트리로 저장
    document.getElementById('sim-lorebook-btn')?.addEventListener('click', () => {
        openLoreEntryDialogForSim(sim);
    });

    // 파트별 이벤트 위임 (수정/번역/삭제)
    const responseDisplay = document.getElementById('sim-response-display');
    if (responseDisplay) {
        responseDisplay.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.dataset.action;
            const partIdx = parseInt(btn.dataset.part, 10);
            const key = String(currentIdx);

            switch (action) {
                case 'part-menu':
                    togglePartTools(btn);
                    break;
                case 'part-edit':
                    S.editingPartIdx = partIdx;
                    renderDetailView();
                    break;
                case 'part-edit-cancel':
                    S.editingPartIdx = null;
                    renderDetailView();
                    break;
                case 'part-edit-save': {
                    const textarea = document.getElementById(`sim-part-${partIdx}-edit-input`);
                    if (!textarea) return;
                    const newText = textarea.value.trim();
                    if (!newText) { alert('내용을 입력해주세요.'); return; }
                    const oldText = partIdx === 0 ? sim.responses[currentIdx] : sim.continuations?.[key]?.[partIdx - 1];
                    if (newText === String(oldText ?? '').trim()) {
                        S.editingPartIdx = null;
                        renderDetailView();
                        break;
                    }
                    appendPartRevision(sim, currentIdx, partIdx, newText);
                    S.editingPartIdx = null;
                    saveSimulations();
                    renderDetailView();
                    toastr.success(partIdx === 0
                        ? '수정본을 새 답변으로 저장했습니다.'
                        : '수정본을 이 파트의 새 버전으로 저장했습니다.', '시뮬 매니저');
                    break;
                }
                case 'part-revision':
                    showPartRevisionDialog(sim, currentIdx, partIdx);
                    break;
                case 'part-regenerate': {
                    const direction = getContinuationDirections(sim, currentIdx)[partIdx - 1] || '';
                    S.editingPartIdx = null;
                    if (isTalkPart(sim, currentIdx, partIdx)) showTalkRetryDialog(sim, currentIdx, direction);
                    else if (direction) showDirectedContinueDialog(sim, currentIdx, { regenerate: true, initial: direction });
                    else handleContinueSimulation(sim, currentIdx, '', { regenerate: true });
                    break;
                }
                case 'part-variant-prev':
                case 'part-variant-next': {
                    const info = getPartVariantInfo(sim, currentIdx, partIdx);
                    selectPartVariant(sim, currentIdx, partIdx, info.current + (action === 'part-variant-next' ? 1 : -1));
                    S.editingPartIdx = null;
                    saveSimulations();
                    renderDetailView();
                    break;
                }
                case 'part-copy':
                    copyTextToClipboard(getPartText(sim, currentIdx, partIdx));
                    break;
                case 'part-translate':
                    translatePart(sim, currentIdx, partIdx, renderDetailView);
                    break;
                case 'part-retranslate':
                    if (sim.partTranslations?.[key]) delete sim.partTranslations[key][String(partIdx)];
                    S.showTranslated = false;
                    translatePart(sim, currentIdx, partIdx, renderDetailView);
                    break;
                case 'part-delete': {
                    if (partIdx === 0) return; // base는 삭제 불가
                    if (!confirm(isTalkPart(sim, currentIdx, partIdx)
                        ? '이 대화 턴(내 입력과 답)을 삭제하시겠습니까?'
                        : '이 이어쓰기 파트를 삭제하시겠습니까?')) return;
                    deleteContinuation(sim, currentIdx, partIdx);
                    saveSimulations();
                    renderDetailView();
                    toastr.success('파트가 삭제되었습니다.', '시뮬 매니저');
                    break;
                }
            }
        });
    }

    // 응답 네비게이션
    document.getElementById('sim-prev-response')?.addEventListener('click', () => {
        if (sim.currentIndex > 0) {
            sim.currentIndex--;
            S.editingPartIdx = null;
            S.showTranslated = false;
            saveSimulations();
            renderDetailView();
        }
    });

    document.getElementById('sim-next-response')?.addEventListener('click', () => {
        if (sim.currentIndex < sim.responses.length - 1) {
            sim.currentIndex++;
            S.editingPartIdx = null;
            S.showTranslated = false;
            saveSimulations();
            renderDetailView();
        }
    });

    document.getElementById('sim-continue')?.addEventListener('click', (e) => {
        if (e.currentTarget.dataset.simStop === '1') { stopSimGeneration(); return; }
        handleContinueSimulation(sim, sim.currentIndex || 0);
    });

    document.getElementById('sim-continue-dir')?.addEventListener('click', (e) => {
        if (e.currentTarget.dataset.simStop === '1') { stopSimGeneration(); return; }
        showDirectedContinueDialog(sim, sim.currentIndex || 0);
    });

    document.getElementById('sim-regenerate')?.addEventListener('click', (e) => {
        if (e.currentTarget.dataset.simStop === '1') { stopSimGeneration(); return; }
        handleRegenerateSimulation(sim);
    });

    document.getElementById('sim-move-chapter')?.addEventListener('click', async () => {
        if (S.simGenerating || S.isTranslating) return;
        const chatKey = getCurrentChatKey();
        const here = getChapterIdOf(sim);
        const target = await askChoice({
            title: '다른 챕터로 옮기기',
            choices: getChapters().filter(c => c.id !== here).map(c => ({ label: c.name, value: c.id })),
        });
        if (!target || getCurrentChatKey() !== chatKey) return;
        if (moveSimToChapter(sim, target)) {
            toastr.success(`'${getChapters().find(c => c.id === target)?.name}'(으)로 옮겼습니다.`, '시뮬 매니저');
        }
    });

    document.getElementById('sim-delete-sim')?.addEventListener('click', () => {
        if (S.simGenerating || S.isTranslating) return;
        if (confirm('이 시뮬레이션을 삭제하시겠습니까?')) {
            const idx = sims.findIndex(s => s.id === sim.id);
            if (idx !== -1) {
                sims.splice(idx, 1);
                saveSimulations();
                goToList();
            }
        }
    });

    document.getElementById('sim-delete-response')?.addEventListener('click', () => {
        if (confirm('현재 보고 있는 답변을 삭제하시겠습니까?')) {
            deleteResponse(sim, sim.currentIndex);
            saveSimulations();
            renderDetailView();
        }
    });

    // ===== 대화 모드 =====
    const setTalkMode = (on) => {
        if (S.simGenerating || S.isTranslating) return;
        if (on) sim.talkMode = true; else delete sim.talkMode;
        saveSimIfNotTemp();
        if (on) S.talkScroll = 'end';
        renderDetailView();
    };
    document.getElementById('sim-talk-on')?.addEventListener('click', () => setTalkMode(true));
    document.getElementById('sim-talk-off')?.addEventListener('click', () => setTalkMode(false));

    const talkInput = document.getElementById('sim-talk-input');
    if (talkInput) {
        const fit = () => {
            talkInput.style.height = 'auto';
            const border = talkInput.offsetHeight - talkInput.clientHeight;
            talkInput.style.height = `${Math.min(talkInput.scrollHeight + border, 140)}px`;
        };
        talkInput.value = S.talkDrafts[sim.id] || '';
        fit();
        talkInput.addEventListener('input', () => {
            if (talkInput.value) S.talkDrafts[sim.id] = talkInput.value; else delete S.talkDrafts[sim.id];
            fit();
        });
        const send = () => {
            const text = talkInput.value.trim();
            if (text) handleTalkTurn(sim, sim.currentIndex || 0, text);
        };
        document.getElementById('sim-talk-send')?.addEventListener('click', (e) => {
            if (e.currentTarget.dataset.simStop === '1') { stopSimGeneration(); return; }
            send();
        });
        // 폰에서는 Enter 가 줄바꿈이다. 보내기는 버튼이나 Ctrl+Enter.
        talkInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
        });
    }

    if (S.talkScroll) {
        const mode = S.talkScroll;
        if (!S.talkPending) S.talkScroll = null;
        if (mode === 'reply') {
            const partEls = container.querySelectorAll('.sim-response-part');
            partEls[partEls.length - 1]?.scrollIntoView({ block: 'start' });
        } else {
            container.scrollTop = container.scrollHeight;
        }
    }

    refreshSimGeneratingButtons();

}

/** 이 답변을 받은 뒤로 메인 채팅이 더 진행됐으면 한 줄로 알려 준다. */
function talkDriftNote(sim, responseIdx) {
    const found = resolveChatAnchor(chat, sim.responseAnchors?.[String(responseIdx)]);
    if (!found) return '';
    const ahead = chat.length - 1 - found.index;
    return ahead > 0 ? `이 답변 뒤로 메인 채팅이 ${ahead}개 더 진행됐습니다. 대화는 지금 채팅을 기준으로 이어집니다.` : '';
}

let detailGuard;
function replaceDetailGuard() {
    detailGuard?.abort();
    detailGuard = new AbortController();
    return detailGuard.signal;
}

/** 점세개 버튼으로 메뉴를 여닫는다. 항목을 누르거나 바깥을 누르면 닫힌다. */
function setupMoreMenu(btnId, menuId, signal) {
    const btn = document.getElementById(btnId);
    const menu = document.getElementById(menuId);
    if (!btn || !menu) return;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('#sim-manager-panel .sim-more-menu').forEach(m => { if (m !== menu) m.classList.add('hidden'); });
        menu.classList.toggle('hidden');
    });
    menu.addEventListener('click', () => menu.classList.add('hidden'));
    document.getElementById('sim-manager-panel')?.addEventListener('click', (e) => {
        if (!menu.contains(e.target) && !btn.contains(e.target)) menu.classList.add('hidden');
    }, { signal });
}

/** 파트 도구 메뉴는 항목이나 바깥을 누르면 닫힌다. */
function closePartToolsOnOutsideClick(signal) {
    document.getElementById('sim-manager-panel')?.addEventListener('click', (e) => {
        if (e.target.closest('.sim-part-toggle')) return;
        document.querySelectorAll('#sim-manager-panel .sim-part-open').forEach(p => p.classList.remove('sim-part-open'));
    }, { signal });
}

/**
 * 파트 도구 줄을 여닫는다. 한 번에 하나만 열린다.
 * @returns {boolean} 열렸는지
 */
export function togglePartTools(toggleBtn) {
    const part = toggleBtn.closest('.sim-response-part');
    if (!part) return false;
    const open = !part.classList.contains('sim-part-open');
    part.parentElement?.querySelectorAll('.sim-part-open').forEach(p => p.classList.remove('sim-part-open'));
    part.classList.toggle('sim-part-open', open);
    return open;
}

/**
 * 이 답변을 받았을 때 채팅이 어디까지였는지 한 줄로. liveChat 을 주면 지금 위치를 다시 찾아 이동 버튼을 붙인다.
 * @param {object} sim
 * @param {number} responseIdx
 * @param {object[]|null} liveChat 현재 열린 채팅. 다른 방 시뮬(모아보기)은 null
 */
export function renderAnchorRow(sim, responseIdx, liveChat = null) {
    const anchor = sim.responseAnchors?.[String(responseIdx)];
    if (!anchor) return '';
    const found = liveChat ? resolveChatAnchor(liveChat, anchor) : null;
    const gone = !!liveChat && !found;
    const number = found?.moved ? `#${found.index} (원래 #${anchor.index})` : `#${anchor.index}`;
    const who = anchor.name ? ` ${escapeHtml(anchor.name)}` : '';
    const quote = anchor.snippet && !gone ? ` · ${escapeHtml(anchor.snippet)}` : '';
    const goneTag = gone ? '<span class="sim-anchor-tag">메시지 삭제됨</span>' : '';
    return `<div class="sim-anchor-row${gone ? ' sim-anchor-gone' : ''}">
        <span class="sim-anchor-text"><i class="fa-solid fa-location-dot"></i> ${number}${who}${quote}</span>${goneTag}
        ${found ? '<button class="sim-btn-icon sim-btn-icon-sm" id="sim-anchor-jump"><i class="fa-solid fa-arrow-up"></i> 이동</button>' : ''}
    </div>`;
}

async function jumpToChatMessage(index) {
    const first = getFirstDisplayedMessageId();
    if (isFinite(first) && index < first) {
        await showMoreMessages(first - index);
        await delay(100);
    }
    const container = document.getElementById('chat');
    const el = document.querySelector(`#chat .mes[mesid="${index}"]`);
    if (!(el instanceof HTMLElement) || !(container instanceof HTMLElement)) {
        toastr.warning('그 메시지를 화면에서 찾을 수 없습니다.', '시뮬 매니저');
        return;
    }
    const top = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    container.scrollTo({ top, behavior: 'smooth' });
    flashHighlight($(el), 2000);
}

// ============================================
// 응답 파트 렌더러 (상세 뷰 + 모아보기 상세 뷰 공용)
// ============================================
/**
 * 원본 응답 + continuation 파트들을 각각 별도 div로 렌더링.
 * 각 파트마다 수정/번역/삭제 액션을 독립 제공.
 * @param {object} sim
 * @param {number} responseIdx
 * @param {number|null} currentEditPart - 현재 수정 중인 파트 인덱스
 * @param {boolean} isGlobal
 */
export function renderResponseParts(sim, responseIdx, currentEditPart = null, isGlobal = false) {
    const base = sim.responses[responseIdx] || '';
    const conts = sim.continuations?.[String(responseIdx)] || [];
    const parts = [base, ...conts];
    const prefix = isGlobal ? 'sim-gv' : 'sim';

    return parts.map((part, partIdx) => {
        const isCont = partIdx > 0;
        const partKey = `${prefix}-part-${partIdx}`;

        // 모아보기는 읽기 전용이라 수정 모드로 들어오지 않는다.
        if (!isGlobal && currentEditPart === partIdx) {
            // 수정 모드
            return `<div class="sim-response-part" data-part-idx="${partIdx}">
                <textarea class="text_pole sim-edit-response-textarea" id="${partKey}-edit-input">${escapeHtml(part)}</textarea>
                <div class="sim-edit-prompt-actions">
                    <button class="menu_button sim-btn" data-action="part-edit-cancel" data-part="${partIdx}">취소</button>
                    <button class="menu_button sim-btn sim-btn-primary" data-action="part-edit-save" data-part="${partIdx}">저장</button>
                </div>
            </div>`;
        }

        // 파트별 번역 텍스트 확인
        const partTranslations = sim.partTranslations?.[String(responseIdx)];
        const hasTranslation = partTranslations?.[String(partIdx)];
        const displayText = (S.showTranslated && hasTranslation) ? hasTranslation : part;

        const variantInfo = isCont ? getPartVariantInfo(sim, responseIdx, partIdx) : { count: 1, current: 0 };
        const variantNav = variantInfo.count > 1
            ? `<span class="sim-part-variant-nav">
                ${isGlobal ? '' : `<button class="sim-btn-icon sim-btn-icon-sm" data-action="part-variant-prev" data-part="${partIdx}" ${variantInfo.current <= 0 ? 'disabled' : ''}><i class="fa-solid fa-chevron-left"></i></button>`}
                <span class="sim-response-counter">${variantInfo.current + 1} / ${variantInfo.count}</span>
                ${isGlobal ? '' : `<button class="sim-btn-icon sim-btn-icon-sm" data-action="part-variant-next" data-part="${partIdx}" ${variantInfo.current >= variantInfo.count - 1 ? 'disabled' : ''}><i class="fa-solid fa-chevron-right"></i></button>`}
            </span>`
            : '';

        // 액션 버튼
        ensureSettings();
        const translationOn = extension_settings[EXTENSION_NAME].translationEnabled;
        const isThisPartTranslating = S.isTranslating && S.translatingPartIdx === partIdx;
        let translateBtn = '';
        if (translationOn) {
            if (isThisPartTranslating) {
                translateBtn = `<button class="sim-btn-icon sim-btn-icon-sm" disabled><i class="fa-solid fa-spinner fa-spin"></i> 번역 중</button>`;
            } else if (hasTranslation) {
                translateBtn = `
                    <button class="sim-btn-icon sim-btn-icon-sm" data-action="part-translate" data-part="${partIdx}" title="${S.showTranslated ? '원문 보기' : '번역 보기'}"><i class="fa-solid fa-language"></i> ${S.showTranslated ? '원문' : '번역'}</button>
                    <button class="sim-btn-icon sim-btn-icon-sm" data-action="part-retranslate" data-part="${partIdx}" title="재번역"><i class="fa-solid fa-rotate-right"></i> 재번역</button>`;
            } else {
                translateBtn = `<button class="sim-btn-icon sim-btn-icon-sm" data-action="part-translate" data-part="${partIdx}"><i class="fa-solid fa-language"></i> 번역</button>`;
            }
        }
        // 모아보기(isGlobal)는 읽기 전용 — 내용을 바꾸는 버튼은 내보내지 않는다.
        // 예전엔 isGlobal 이 id 접두사만 바꿔서, 디테일 뷰에 파트 기능을 추가할 때마다
        // 모아보기에도 그대로 딸려 들어갔다. 거기서 한 수정은 채팅 파일에 안 남는다.
        // 이미 저장돼 있는 번역문을 보는 건 수정이 아니라 읽기 전용에서도 허용한다.
        // (새로 번역하는 part-translate 만 뺀다 — 그 결과는 채팅 파일에 안 남으니까)
        const viewTranslationBtn = hasTranslation
            ? `<button class="sim-btn-icon sim-btn-icon-sm" data-action="part-view-translation" data-part="${partIdx}" title="${S.showTranslated ? '원문 보기' : '번역 보기'}"><i class="fa-solid fa-language"></i> ${S.showTranslated ? '원문' : '번역'}</button>`
            : '';
        // 도구는 평소엔 접혀 있고 ⋯ 를 눌러야 펼쳐진다. 버전 넘기기는 상태 표시라 항상 보인다.
        const tools = isGlobal
            ? `<div class="sim-part-actions">
            ${viewTranslationBtn}
            <button class="sim-btn-icon sim-btn-icon-sm" data-action="part-copy" data-part="${partIdx}"><i class="fa-solid fa-copy"></i> 복사</button>
        </div>`
            : `<div class="sim-part-actions">
            <button class="sim-btn-icon sim-btn-icon-sm" data-action="part-edit" data-part="${partIdx}"><i class="fa-solid fa-pen"></i> 수정</button>
            <button class="sim-btn-icon sim-btn-icon-sm" data-action="part-revision" data-part="${partIdx}"><i class="fa-solid fa-wand-magic-sparkles"></i> 통제광</button>
            <button class="sim-btn-icon sim-btn-icon-sm" data-action="part-copy" data-part="${partIdx}"><i class="fa-solid fa-copy"></i> 복사</button>
            ${translateBtn}
            ${isCont && partIdx === parts.length - 1 ? `<button class="sim-btn-icon sim-btn-icon-sm" data-action="part-regenerate" data-part="${partIdx}"><i class="fa-solid fa-rotate-right"></i> 재생성</button>` : ''}
            ${isCont ? `<button class="sim-btn-icon sim-btn-icon-sm sim-btn-icon-danger" data-action="part-delete" data-part="${partIdx}"><i class="fa-solid fa-xmark"></i> 삭제</button>` : ''}
        </div>`;
        // 도구는 ⋯ 밑에 뜨는 메뉴라 여닫아도 본문과 버튼 자리가 안 움직인다.
        const head = `<div class="sim-part-head">
            ${variantNav}
            <button class="sim-btn-icon sim-btn-icon-sm sim-part-toggle" data-action="part-menu" data-part="${partIdx}" aria-label="이 파트 도구"><i class="fa-solid fa-ellipsis"></i></button>
            ${tools}
        </div>`;

        // 대화 턴: 유저가 넣은 입력은 답 위에 항상 보인다
        const talk = isTalkPart(sim, responseIdx, partIdx);
        const userBubble = talk
            ? `<div class="sim-talk-user">${escapeHtml(getContinuationDirections(sim, responseIdx)[partIdx - 1] || '')}</div>`
            : '';

        return `<div class="sim-response-part${talk ? ' sim-talk-turn' : ''}" data-part-idx="${partIdx}">
            ${userBubble}
            ${head}
            <div class="sim-response-part-text">${renderResponseText(displayText)}</div>
        </div>`;
    }).join('') + renderTalkPending(sim, responseIdx, isGlobal);
}

/** 보내 놓고 답을 기다리는 입력. 답이 오면 파트로 바뀐다. */
function renderTalkPending(sim, responseIdx, isGlobal) {
    const pending = S.talkPending;
    if (isGlobal || !pending || pending.simId !== sim.id || pending.responseIdx !== responseIdx) return '';
    return `<div class="sim-talk-waiting">
        ${pending.regenerate ? '' : `<div class="sim-talk-user">${escapeHtml(pending.text)}</div>`}
        <div class="sim-talk-wait"><i class="fa-solid fa-ellipsis fa-fade"></i></div>
    </div>`;
}

/**
 * 특정 파트의 텍스트 반환. 번역 보기 상태면 번역문, 아니면 원문.
 */
export function getPartText(sim, responseIdx, partIdx) {
    const base = sim.responses[responseIdx] || '';
    const conts = sim.continuations?.[String(responseIdx)] || [];
    const parts = [base, ...conts];
    const original = parts[partIdx] || '';
    const translated = sim.partTranslations?.[String(responseIdx)]?.[String(partIdx)];
    const text = (S.showTranslated && translated) ? translated : original;
    // 대화 턴을 복사하면 유저가 넣은 입력도 같이 간다
    const input = isTalkPart(sim, responseIdx, partIdx) ? getContinuationDirections(sim, responseIdx)[partIdx - 1] : '';
    return input ? `${userTurnLabel(sim)} ${input}\n\n${text}` : text;
}

function getAliasSummary(sim) {
    const bits = [];
    if (sim.charAlias) bits.push(`{{char}}→${escapeHtml(sim.charAlias)}`);
    if (sim.userAlias) bits.push(`{{user}}→${escapeHtml(sim.userAlias)}`);
    return bits.length ? `<span class="sim-summary-on">✓ 이름: <b>${bits.join(', ')}</b></span>` : '';
}
