// Google Flow(flow.google.com) 사용자 정의 스크립트.
// WebView2 "document created" 스크립트로 등록되므로 <html>/<head>가 아직 없는 시점에 실행된다.
// 아래 MutationObserver가 붙일 노드가 생기는 즉시 <style>을 넣고, Flow의 SPA 화면 전환으로
// <head>가 갈아 끼워져도 다시 넣어 준다. 같은 문서에서 여러 번 실행돼도 안전하다(NavigationCompleted 2차 주입).
//
// 숨기거나 바꾸고 싶은 요소가 생기면 CUSTOM_CSS에 selector를 추가한다.
// 클래스명은 Flow 개편마다 바뀌므로 추측하지 말고 F12(DevTools)로 실제 DOM을 확인할 것.
(function () {
    // 문서 생성 스크립트는 모든 탐색(로그인 페이지 accounts.google.com 포함)에서 실행되므로
    // Flow 페이지에서만 동작하게 막는다. 로그인 화면은 절대 건드리지 않는다.
    if (location.hostname !== 'flow.google.com') return;
    if (window.__flowCustomInstalled) return;
    window.__flowCustomInstalled = true;

    const STYLE_ID = 'flow-custom-style';

    const CUSTOM_CSS = `
        /* 예) 특정 배너 숨기기:
           [aria-label="..."] { display: none !important; } */
    `;

    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const target = document.head || document.documentElement;
        if (!target) return;

        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CUSTOM_CSS;
        target.appendChild(style);
    }

    let observedHead = null;
    const headObserver = new MutationObserver(() => {
        injectStyle();
    });

    function ensureStyleObserver() {
        const head = document.head;
        if (head && head !== observedHead) {
            headObserver.disconnect();
            observedHead = head;
            headObserver.observe(head, { childList: true });
        }
    }

    let docRootObserved = false;
    const docObserver = new MutationObserver(() => {
        injectStyle();
        ensureStyleObserver();
        if (!docRootObserved && document.documentElement) {
            docRootObserved = true;
            docObserver.disconnect();
            docObserver.observe(document.documentElement, { childList: true });
        }
    });

    let wasOnHome = false;
    let handledCurrentHomeVisit = false;
    let userPickedHomeTab = false;
    let tabTimer = null;
    let homeObserverActive = false;

    function isHomePath() {
        const p = location.pathname || '/';
        return p === '/' || p === '';
    }

    function findProjectsTab() {
        const byAttr = document.querySelector(
            'button[role="tab"][id$="-tab-projects"], button[role="tab"][aria-controls$="-panel-projects"]'
        );
        if (byAttr) return byAttr;
        const tabs = document.querySelectorAll('button[role="tab"]');
        for (const tab of tabs) {
            if (/프로젝트|Projects/i.test(tab.textContent || '')) return tab;
        }
        return null;
    }

    const homeObserver = new MutationObserver(() => {
        if (tabTimer !== null) return;
        tabTimer = setTimeout(() => {
            tabTimer = null;
            autoSwitchToProjectsTab();
        }, 120);
    });

    function setHomeObserver(enable) {
        if (enable && !homeObserverActive) {
            homeObserverActive = true;
            homeObserver.observe(document.documentElement || document, { childList: true, subtree: true });
        } else if (!enable && homeObserverActive) {
            homeObserverActive = false;
            homeObserver.disconnect();
            if (tabTimer !== null) {
                clearTimeout(tabTimer);
                tabTimer = null;
            }
        }
    }

    // 사용자가 직접 홈 탭(빠른 흐름/프로젝트)을 클릭하면 해당 홈 체류 동안은 자동 전환을 멈춘다.
    document.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        const tab = e.target && e.target.closest ? e.target.closest('button[role="tab"]') : null;
        if (tab && isHomePath()) {
            userPickedHomeTab = true;
            handledCurrentHomeVisit = true;
            setHomeObserver(false);
        }
    }, true);

    function autoSwitchToProjectsTab() {
        const onHome = isHomePath();
        if (!onHome) {
            wasOnHome = false;
            handledCurrentHomeVisit = false;
            userPickedHomeTab = false;
            setHomeObserver(false);
            return;
        }
        if (!wasOnHome) {
            wasOnHome = true;
            handledCurrentHomeVisit = false;
            userPickedHomeTab = false;
        }
        if (handledCurrentHomeVisit || userPickedHomeTab) {
            setHomeObserver(false);
            return;
        }

        const projTab = findProjectsTab();
        if (!projTab) {
            setHomeObserver(true);
            return;
        }

        handledCurrentHomeVisit = true;
        setHomeObserver(false);
        if (projTab.getAttribute('aria-selected') !== 'true') {
            projTab.click();
        }
    }

    function onRouteChange() {
        injectStyle();
        ensureStyleObserver();
        autoSwitchToProjectsTab();
    }

    const origPushState = history.pushState;
    if (typeof origPushState === 'function') {
        history.pushState = function () {
            const ret = origPushState.apply(this, arguments);
            setTimeout(onRouteChange, 0);
            return ret;
        };
    }
    const origReplaceState = history.replaceState;
    if (typeof origReplaceState === 'function') {
        history.replaceState = function () {
            const ret = origReplaceState.apply(this, arguments);
            setTimeout(onRouteChange, 0);
            return ret;
        };
    }
    window.addEventListener('popstate', onRouteChange);

    injectStyle();
    ensureStyleObserver();
    if (document.documentElement) {
        docRootObserved = true;
        docObserver.observe(document.documentElement, { childList: true });
    } else {
        docObserver.observe(document, { childList: true });
    }
    autoSwitchToProjectsTab();
})();
