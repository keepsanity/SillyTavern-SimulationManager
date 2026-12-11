/**
 * 팝업/설정 패널/지팡이 버튼의 정적 HTML 빌더와 브랜딩 반영.
 */
import { escapeHtml } from './utils.js';
import {
    getDisplayName,
    getDisplayIcon,
} from './config.js';

export function buildPopupHTML() {
    return `
    <div id="sim-manager-popup">
        <div id="sim-manager-panel">
            <div class="sim-header">
                <h3><i class="fa-solid ${getDisplayIcon()}"></i> ${escapeHtml(getDisplayName())}</h3>
                <div class="sim-header-actions">
                    <button class="sim-close-btn" id="sim-close"><i class="fa-solid fa-xmark"></i></button>
                </div>
            </div>
            <div class="sim-content" id="sim-content">
            </div>
            <div class="sim-footer" id="sim-footer">
            </div>
        </div>
    </div>`;
}

// 항목마다 ST 접이식 서랍(inline-drawer) — 중첩해도 코어가 바로 아래 내용만 토글한다
function settingsSection(icon, title, body) {
    return `
                    <div class="inline-drawer sim-settings-section">
                        <div class="inline-drawer-toggle inline-drawer-header">
                            <b><i class="fa-solid ${icon}"></i> ${title}</b>
                            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                        </div>
                        <div class="inline-drawer-content">${body}
                        </div>
                    </div>`;
}

export function buildSettingsHTML() {
    const display = `
                            <div class="sim-setting-card">
                                <strong class="sim-card-title">이름</strong>
                                <small class="notes">지팡이 메뉴 버튼과 창 제목에 함께 쓰입니다.</small>
                                <input type="text" id="sim-display-name" class="text_pole" placeholder="시뮬레이션" maxlength="20" />
                            </div>
                            <div class="sim-setting-card">
                                <strong class="sim-card-title">아이콘</strong>
                                <div id="sim-icon-grid" class="sim-icon-grid"></div>
                            </div>
                            <div class="sim-setting-card sim-card-check">
                                <label class="checkbox_label" for="sim-accent-custom-toggle">
                                    <input type="checkbox" id="sim-accent-custom-toggle" />
                                    <strong>강조색 직접 지정</strong>
                                </label>
                                <small class="notes">시뮬 창의 주요 버튼·선택 표시·아이콘에 쓰는 색입니다. 끄면 테마 색을 따라갑니다.</small>
                                <div class="sim-accent-row" id="sim-accent-row">
                                    <input type="color" id="sim-accent-color" aria-label="강조색" />
                                </div>
                            </div>`;

    const behavior = `
                            <div class="sim-setting-card sim-card-check">
                                <label class="checkbox_label" for="sim-notifications-toggle">
                                    <input type="checkbox" id="sim-notifications-toggle" />
                                    <strong>완료 알림</strong>
                                </label>
                                <small class="notes">시뮬 생성이 끝나면 알림을 띄웁니다.</small>
                            </div>
                            <div class="sim-setting-card sim-card-check">
                                <label class="checkbox_label" for="sim-prompt-intercept-toggle">
                                    <input type="checkbox" id="sim-prompt-intercept-toggle" />
                                    <strong>전송 전 프롬프트 확인</strong>
                                </label>
                                <small class="notes">전송·재생성·이어쓰기·통제광 직전에 최종 프롬프트를 보여주고 보낼지 묻습니다. (여러 방에 보내기는 제외)</small>
                            </div>
                            <div class="sim-setting-card">
                                <strong class="sim-card-title">기본 주입 위치</strong>
                                <small class="notes">새 시뮬을 만들 때 처음 선택되는 값입니다.</small>
                                <select id="sim-default-position" class="text_pole"></select>
                            </div>`;

    const translation = `
                            <div class="sim-setting-card sim-card-check">
                                <label class="checkbox_label" for="sim-translation-toggle">
                                    <input type="checkbox" id="sim-translation-toggle" />
                                    <strong>응답 번역</strong>
                                </label>
                                <small class="notes">파트 ⋯ 메뉴에 번역 버튼이 생깁니다.</small>
                                <div id="sim-translation-settings" class="sim-card-sub" style="display:none;">
                                    <label class="sim-sub-label" for="sim-translation-profile">Connection Profile</label>
                                    <select id="sim-translation-profile" class="text_pole connection_profile"></select>
                                    <label class="sim-sub-label" for="sim-vertex-auth-mode">Vertex AI Auth Mode</label>
                                    <small class="notes">Vertex AI 프로필을 쓸 때만 해당됩니다.</small>
                                    <select id="sim-vertex-auth-mode" class="text_pole">
                                        <option value="express">Express (API Key)</option>
                                        <option value="full">Full (Service Account JSON)</option>
                                    </select>
                                    <label class="sim-sub-label" for="sim-translation-lang">번역 대상 언어</label>
                                    <input type="text" id="sim-translation-lang" class="text_pole" placeholder="한국어" />
                                    <div class="sim-sub-label-row">
                                        <label class="sim-sub-label" for="sim-translation-prompt">번역 지시</label>
                                        <div class="sim-mini-btns">
                                            <button class="menu_button sim-btn sim-settings-mini-btn" id="sim-translation-prompt-default-btn" title="기본 지시로 되돌리기">
                                                <i class="fa-solid fa-rotate-left"></i> 기본값
                                            </button>
                                            <button class="menu_button sim-btn sim-settings-mini-btn editor_maximize" data-for="sim-translation-prompt" title="크게 편집">
                                                <i class="fa-solid fa-maximize"></i>
                                            </button>
                                        </div>
                                    </div>
                                    <small class="notes"><code>{{language}}</code> 자리에 대상 언어가 들어갑니다. 고치거나 덧붙여도 되고, 다 지우면 지시 없이 본문만 보냅니다.</small>
                                    <textarea id="sim-translation-prompt" class="text_pole sim-settings-textarea" rows="5"></textarea>
                                </div>
                            </div>`;

    const lore = `
                            <small class="notes sim-section-note">시뮬 응답의 ⋮ → 로어북 엔트리로 만들 때의 기본값입니다. 만들 때마다 바꿀 수 있습니다.</small>
                            <div class="sim-setting-card">
                                <strong class="sim-card-title">기본 활성화 방식</strong>
                                <select id="sim-lore-default-activation" class="text_pole"></select>
                            </div>
                            <div class="sim-setting-card">
                                <div class="sim-card-row">
                                    <div class="sim-card-col">
                                        <strong class="sim-card-title">기본 위치</strong>
                                        <select id="sim-lore-default-position" class="text_pole"></select>
                                    </div>
                                    <div class="sim-card-col sim-card-narrow" id="sim-lore-default-depth-block">
                                        <strong class="sim-card-title">깊이</strong>
                                        <input type="number" id="sim-lore-default-depth" class="text_pole" min="0" max="999" />
                                    </div>
                                </div>
                            </div>
                            <div class="sim-setting-card">
                                <strong class="sim-card-title">요약용 Connection Profile</strong>
                                <small class="notes">비워두면 현재 API·프리셋으로 요약합니다.</small>
                                <select id="sim-lore-profile" class="text_pole connection_profile"></select>
                            </div>
                            <div class="sim-setting-card">
                                <div class="sim-sub-label-row">
                                    <strong class="sim-card-title">요약 프롬프트</strong>
                                    <div class="sim-mini-btns">
                                        <button class="menu_button sim-btn sim-settings-mini-btn" id="sim-lore-prompt-default-btn" title="기본 프롬프트 불러오기">
                                            <i class="fa-solid fa-rotate-left"></i> 기본값
                                        </button>
                                        <button class="menu_button sim-btn sim-settings-mini-btn editor_maximize" data-for="sim-lore-prompt" title="크게 편집">
                                            <i class="fa-solid fa-maximize"></i>
                                        </button>
                                    </div>
                                </div>
                                <small class="notes">비워두면 기본 프롬프트를 씁니다. 시뮬 응답이 들어갈 자리는 <code>{{response}}</code>, 빠뜨리면 끝에 자동으로 붙습니다.</small>
                                <textarea id="sim-lore-prompt" class="text_pole sim-settings-textarea" placeholder="비워두면 기본 프롬프트 사용"></textarea>
                            </div>`;

    return `
    <div id="sim-manager-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>시뮬레이션 매니저</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sim-settings-body">
                    <div class="sim-settings-quick">
                        <button class="menu_button sim-btn sim-btn-primary" id="sim-global-viewer-btn">
                            <i class="fa-solid fa-layer-group"></i> 모아보기
                        </button>
                        <button class="menu_button sim-btn" id="sim-open-prompt-manager-btn">
                            <i class="fa-solid fa-bookmark"></i> 저장된 프롬프트
                        </button>
                    </div>
${settingsSection('fa-palette', '화면', display)}
${settingsSection('fa-paper-plane', '전송', behavior)}
${settingsSection('fa-language', '번역', translation)}
${settingsSection('fa-book', '로어북 엔트리', lore)}
                </div>
            </div>
        </div>
    </div>`;
}

export function buildWandButtonHTML() {
    return `
    <div id="sim-manager-wand-btn" class="list-group-item flex-container flexGap5" title="${escapeHtml(getDisplayName())} 열기">
        <div class="fa-solid ${getDisplayIcon()} extensionsMenuExtensionButton"></div>
        <span>${escapeHtml(getDisplayName())}</span>
    </div>`;
}

// 설정 변경 시 이미 그려진 헤더/지팡이 버튼에 이름·아이콘 즉시 반영
export function applyBranding() {
    const name = getDisplayName();
    const icon = getDisplayIcon();

    const headerH3 = document.querySelector('#sim-manager-panel .sim-header h3');
    if (headerH3) {
        headerH3.innerHTML = `<i class="fa-solid ${icon}"></i> ${escapeHtml(name)}`;
    }

    const wandBtn = document.getElementById('sim-manager-wand-btn');
    if (wandBtn) {
        wandBtn.title = `${name} 열기`;
        const wandIcon = wandBtn.querySelector('.extensionsMenuExtensionButton');
        if (wandIcon) wandIcon.className = `fa-solid ${icon} extensionsMenuExtensionButton`;
        const wandSpan = wandBtn.querySelector('span');
        if (wandSpan) wandSpan.textContent = name;
    }
}
