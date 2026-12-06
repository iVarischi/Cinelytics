'use strict';

// ============================================================
// CINELYTICS - FRONT-END
// Um único arquivo, dividido em seções (procure pelos títulos):
//   CONFIGURAÇÕES        URL do back-end e constantes
//   ELEMENTOS DA PÁGINA  IDs do index.html
//   ESTADO               dados compartilhados
//   ARMAZENAMENTO LOCAL  localStorage
//   AVISO RÁPIDO         toast
//   POSTERS E TIPOS      imagem do pôster e rótulo filme/série
//   API                  requisições ao back-end
//   NAVEGAÇÃO            home <-> app
//   BUSCA                barra de busca (filmes e séries)
//   TIER LIST            adicionar, mover e remover títulos
//   PÔSTER NO HOVER      cartão com o pôster ao passar o mouse no nome
//   ARRASTAR             arrastar títulos entre tiers
//   APAGAR A LISTA       confirmação
//   ANÁLISE              estilo, resumo e recomendações
//   COMPARTILHAR         copiar a lista
//   INICIALIZAÇÃO        liga tudo
// O script é carregado com "defer": roda depois da página pronta.
// ============================================================


// ============================================================
// CONFIGURAÇÕES
// Único lugar para ajustar a URL do back-end e as constantes do app.
// Não há segredos aqui: o token do TMDB e a chave da Gemini ficam
// só no back-end.
// ============================================================

// URL do back-end. Troque pelo endereço público quando publicar o site.
const API_URL = 'http://localhost:8000';

// Tier List
const TIERS = ['S', 'A', 'B', 'C', 'D'];
const STORAGE_KEY = 'cinelytics:v1';

// Busca
const SEARCH_DEBOUNCE_MS = 400;
const SEARCH_MIN_CHARS = 2;
const SEARCH_MAX_RESULTS = 6;

// Posters: o navegador baixa a imagem direto do TMDB (não precisa de token)
const POSTER_URL = 'https://image.tmdb.org/t/p';

// Cartão do pôster no hover: espera um pouco antes de abrir, para não piscar
// (nem baixar imagens à toa) quando o mouse só está passando pela lista
const POSTER_HOVER_DELAY_MS = 150;

// Nome mostrado para cada tipo
const TYPE_LABEL = { movie: 'Filme', tv: 'Série' };

// Arrastar títulos (px): abaixo disso o gesto é só um toque, não um arrasto
const DRAG_THRESHOLD = 6;

// Textos
const REC_PLACEHOLDER = 'As recomendações personalizadas aparecem aqui depois da análise.';


// ============================================================
// ELEMENTOS DA PÁGINA
// Todos os IDs do index.html em um só lugar. Se um ID estiver
// errado ou faltando, o erro aparece aqui com o nome do elemento.
// ============================================================
function byId(id) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Elemento #${id} não encontrado no index.html`);
    return node;
}

const el = {
    // navegação
    homePage: byId('home-page'),
    appPage: byId('app-page'),
    navBack: byId('nav-back'),
    navLogo: byId('nav-logo'),
    startButtons: document.querySelectorAll('.btn-start'),

    // busca
    searchInput: byId('search-input'),
    searchResults: byId('search-results'),

    // lista
    btnShare: byId('btn-share'),
    btnClear: byId('btn-clear'),

    // análise e recomendações
    btnAnalyze: byId('btn-analyze'),
    analysisEmpty: byId('analysis-empty'),
    analysisResult: byId('analysis-result'),
    analysisStyle: byId('analysis-style'),
    analysisSummary: byId('analysis-summary'),
    analysisStale: byId('analysis-stale'),
    recList: byId('rec-list'),

    // confirmação de apagar a lista
    confirmDialog: byId('confirm-dialog'),
    confirmText: byId('confirm-text'),
    confirmCancel: byId('confirm-cancel'),
    confirmOk: byId('confirm-ok'),
};

// Contêiner de uma tier: tier-S, tier-A, ...
const tierContainer = (tier) => byId(`tier-${tier}`);


// ============================================================
// ESTADO COMPARTILHADO
// Um único objeto que o código inteiro lê e altera.
// ============================================================
const state = {
    movies: [],            // [{ id, type, title, year, genres, poster, tier }]  (type: 'movie' ou 'tv')
    analysis: null,        // resposta do back-end: { style, summary, recommendations }
    analysisStale: false,  // true quando a Tier List mudou depois da análise
    analyzing: false,      // true enquanto espera o back-end
    listVersion: 0,        // sobe a cada mudança na Tier List
};


// ============================================================
// ARMAZENAMENTO LOCAL (localStorage)
// Guarda a Tier List no navegador para sobreviver ao recarregar.
// ============================================================

function loadMovies() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (!Array.isArray(saved)) return [];
        return saved
            .filter(m => m && m.id && m.title && TIERS.includes(m.tier))
            .map(m => ({
                id: m.id,
                type: m.type === 'tv' ? 'tv' : 'movie', // listas salvas antes das séries são só filmes
                title: m.title,
                year: m.year || '',
                genres: Array.isArray(m.genres) ? m.genres : [],
                poster: m.poster || '',
                tier: m.tier
            }));
    } catch {
        return [];
    }
}

function saveMovies(movies) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(movies));
    } catch {
        /* armazenamento indisponível: o app segue funcionando sem salvar */
    }
}


// ============================================================
// AVISO RÁPIDO (toast)
// ============================================================
let toastTimer;

function showToast(message, duration = 2200) {
    let toast = document.getElementById('toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'toast';
        toast.className = 'toast';
        toast.setAttribute('role', 'status');
        document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}


// ============================================================
// POSTERS E TIPOS
// O mesmo id pode existir como filme e como série no TMDB,
// então a identidade de um título é "tipo-id" (ex.: movie-550).
// ============================================================
const itemKey = (item) => `${item.type}-${item.id}`;
const typeLabel = (type) => TYPE_LABEL[type] || TYPE_LABEL.movie;

// size: w92 (miniatura), w342 (cartão do hover)...
function posterUrl(path, size) {
    return `${POSTER_URL}/${size}${path}`;
}

// Quando não há pôster (ou a imagem falha), mostra um quadro com o texto
function createPosterFallback(className, label) {
    const div = document.createElement('div');
    div.className = `${className} poster-fallback`;
    div.textContent = label;
    return div;
}

// eager: carrega já (o cartão do hover precisa da imagem na hora; as listas podem deixar para depois)
function createPoster(path, size, className, label = '', eager = false) {
    if (!path) return createPosterFallback(className, label);

    const img = document.createElement('img');
    img.className = className;
    img.src = posterUrl(path, size);
    img.alt = '';
    img.setAttribute('loading', eager ? 'eager' : 'lazy');
    img.draggable = false;
    img.addEventListener('error', () => img.replaceWith(createPosterFallback(className, label)), { once: true });
    return img;
}


// ============================================================
// API (back-end Python)
// Único lugar que faz requisições. O site NÃO fala com o TMDB nem
// com a Gemini: pede tudo ao back-end, que guarda as chaves.
// ============================================================

// Lê a mensagem de erro que o back-end mandou (campo "detail")
async function readError(res) {
    try {
        const body = await res.json();
        if (typeof body.detail === 'string') return body.detail;
    } catch {
        /* resposta sem corpo JSON */
    }
    if (res.status === 422) return 'O back-end recusou os dados enviados (422). Veja o terminal do uvicorn.';
    return `Back-end respondeu ${res.status}`;
}


// ============================================================
// BUSCA  ->  GET /api/search
// Devolve filmes e séries: { id, type, title, release_date, poster_path, genre_ids }
// ============================================================
async function searchTitles(query) {
    const res = await fetch(`${API_URL}/api/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    return Array.isArray(data.results) ? data.results : [];
}


// ============================================================
// ANÁLISE DA TIER LIST  ->  POST /api/analyze
// ============================================================
async function analyzeList(movies) {
    const res = await fetch(`${API_URL}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            movies: movies.map(({ id, type, title, year, genres, tier }) => ({ id, type, title, year, genres, tier }))
        })
    });
    if (!res.ok) throw new Error(await readError(res));

    const data = await res.json();
    if (!data || typeof data !== 'object') throw new Error('Resposta inválida do back-end.');
    return data;
}


// ============================================================
// NAVEGAÇÃO (home <-> app)
// ============================================================

function setView(view) {
    const isApp = view === 'app';
    el.homePage.classList.toggle('hidden', isApp);
    el.appPage.classList.toggle('hidden', !isApp);
    el.navBack.classList.toggle('hidden', !isApp);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function initNavigation() {
    el.startButtons.forEach(btn => btn.addEventListener('click', () => setView('app')));
    el.navLogo.addEventListener('click', () => setView('home'));
    el.navBack.addEventListener('click', () => setView('home'));
}


// ============================================================
// BUSCA DE FILMES E SÉRIES
// Barra de busca, menu de resultados e adição à lista.
// ============================================================

let debounceTimer;
let searchRequestId = 0; // identifica a busca mais recente: respostas antigas são descartadas


// ============================================================
// MENU DE RESULTADOS
// ============================================================
function showSearchMessage(text) {
    el.searchResults.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'search-item search-message';
    div.textContent = text;
    el.searchResults.appendChild(div);
    el.searchResults.classList.remove('hidden');
}

function renderSearchResults(items) {
    if (items.length === 0) return showSearchMessage('Nenhum filme ou série encontrado.');
    el.searchResults.innerHTML = '';

    items.slice(0, SEARCH_MAX_RESULTS).forEach(item => {
        const year = item.release_date ? item.release_date.slice(0, 4) : '';

        const row = document.createElement('div');
        row.className = 'search-item';

        const text = document.createElement('div');
        text.className = 'search-text';
        const title = document.createElement('div');
        title.className = 'search-title';
        title.textContent = item.title;
        const meta = document.createElement('div');
        meta.className = 'search-meta';
        meta.textContent = [typeLabel(item.type), year].filter(Boolean).join(' · ');
        text.append(title, meta);

        row.append(createPoster(item.poster_path, 'w92', 'search-thumb'), text);
        row.addEventListener('click', () => pickTitle(item));
        el.searchResults.appendChild(row);
    });
    el.searchResults.classList.remove('hidden');
}

function pickTitle(item) {
    el.searchInput.value = '';
    el.searchResults.classList.add('hidden');
    searchRequestId++; // cancela buscas pendentes
    if (!addMovie(item)) showToast('Esse título já está na sua lista.');
}


// ============================================================
// DIGITAÇÃO
// ============================================================
function onInput(e) {
    clearTimeout(debounceTimer);
    const query = e.target.value.trim();
    const requestId = ++searchRequestId; // invalida buscas anteriores

    if (query.length < SEARCH_MIN_CHARS) {
        el.searchResults.classList.add('hidden');
        return;
    }

    debounceTimer = setTimeout(async () => {
        showSearchMessage('Buscando...');
        try {
            const results = await searchTitles(query);
            if (requestId !== searchRequestId) return; // chegou atrasada, descarta
            renderSearchResults(results);
        } catch (err) {
            console.error(err);
            if (requestId !== searchRequestId) return;
            showSearchMessage('Não foi possível buscar agora. Tente de novo.');
        }
    }, SEARCH_DEBOUNCE_MS);
}

function initSearch() {
    el.searchInput.addEventListener('input', onInput);

    el.searchInput.addEventListener('focus', () => {
        if (el.searchResults.children.length > 0 && el.searchInput.value.trim().length >= SEARCH_MIN_CHARS) {
            el.searchResults.classList.remove('hidden');
        }
    });

    // Fechar o menu ao clicar fora da busca
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-box')) el.searchResults.classList.add('hidden');
    });
}


// ============================================================
// TIER LIST
// Desenha as tiers, adiciona, move e remove títulos.
// ============================================================


// ============================================================
// QUANDO A LISTA MUDA: salvar, redesenhar e atualizar o painel
// ============================================================
function onTierListChanged() {
    state.listVersion++;
    saveMovies(state.movies);
    renderTierList();
    updateListControls();

    if (state.movies.length === 0) {
        state.analysis = null;
        state.analysisStale = false;
        showRecMessage(REC_PLACEHOLDER);
    } else if (state.analysis) {
        state.analysisStale = true;
    }
    updateAnalysisUI();
}

function updateListControls() {
    el.btnClear.disabled = state.movies.length === 0;
}


// ============================================================
// AÇÕES NA LISTA
// ============================================================
// item: resultado da busca { id, type, title, release_date, poster_path, genre_ids }
// Devolve false se o título já estava na lista
function addMovie(item) {
    const key = itemKey(item);
    if (state.movies.some(m => itemKey(m) === key)) return false;

    state.movies.push({
        id: item.id,
        type: item.type === 'tv' ? 'tv' : 'movie',
        title: item.title,
        year: item.release_date ? item.release_date.slice(0, 4) : '',
        genres: item.genre_ids || [],
        poster: item.poster_path || '',
        tier: 'S'
    });
    onTierListChanged();
    return true;
}

function moveMovie(movie, tier) {
    movie.tier = tier;
    onTierListChanged();
}

function removeMovie(movie) {
    const key = itemKey(movie);
    state.movies = state.movies.filter(m => itemKey(m) !== key);
    onTierListChanged();
}

function clearList() {
    state.movies = [];
    onTierListChanged(); // zera lista, análise, recomendações e o que está salvo no navegador
}


// ============================================================
// DESENHAR AS TIERS
// ============================================================
function renderTierList() {
    hidePosterPreview(); // o nome sob o mouse some ao redesenhar: o cartão do pôster não pode ficar para trás
    TIERS.forEach(tier => {
        const container = tierContainer(tier);
        container.innerHTML = '';
        state.movies
            .filter(m => m.tier === tier)
            .forEach(movie => container.appendChild(createMovieTag(movie)));
    });
}

// Etiqueta de um título na tier: nome (com "Série" quando for série) e botão de remover.
// O pôster aparece em um cartão ao passar o mouse no nome (veja PÔSTER NO HOVER).
function createMovieTag(movie) {
    const tag = document.createElement('div');
    tag.className = 'movie-tag';
    tag.dataset.key = itemKey(movie);
    const yearText = movie.year ? ` (${movie.year})` : '';

    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'movie-tag-title';
    titleBtn.textContent = movie.title;
    if (movie.type === 'tv') {
        const kind = document.createElement('span');
        kind.className = 'movie-tag-kind';
        kind.textContent = 'Série';
        titleBtn.appendChild(kind);
    }
    titleBtn.setAttribute(
        'aria-label',
        `${movie.title}${yearText}, ${typeLabel(movie.type)}, Tier ${movie.tier}. Use as setas para cima e para baixo para mudar de tier.`
    );

    titleBtn.addEventListener('pointerdown', (e) => {
        hidePosterPreview(); // começou a arrastar (ou clicar): o cartão sai da frente
        startTracking(e, movie, tag, (tier) => moveMovie(movie, tier));
    });
    titleBtn.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'touch') showPosterPreview(movie, tag); // no toque, o cartão abre ao tocar (veja click)
    });
    titleBtn.addEventListener('pointerleave', hidePosterPreview);
    titleBtn.addEventListener('focus', () => {
        if (lastInput === 'keyboard') showPosterPreview(movie, tag, 0); // foco por teclado mostra; clique do mouse não
    });
    titleBtn.addEventListener('blur', hidePosterPreview);
    titleBtn.addEventListener('click', () => {
        if (lastInput === 'touch') showPosterPreview(movie, tag, 0);
    });
    titleBtn.addEventListener('keydown', (e) => onTitleKeydown(e, movie));

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'movie-tag-remove';
    removeBtn.textContent = '×';
    removeBtn.title = 'Remover da lista';
    removeBtn.setAttribute('aria-label', `Remover ${movie.title}`);
    removeBtn.addEventListener('click', () => removeMovie(movie));

    tag.append(titleBtn, removeBtn);
    return tag;
}

// Teclado: seta para cima/baixo move o título entre as tiers
function onTitleKeydown(e, movie) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const target = TIERS[TIERS.indexOf(movie.tier) + (e.key === 'ArrowUp' ? -1 : 1)];
    if (!target) return; // já está na primeira ou na última tier
    moveMovie(movie, target);
    // a lista é redesenhada: devolve o foco ao título para continuar movendo pelo teclado
    const moved = document.querySelector(`#app-page .movie-tag[data-key="${itemKey(movie)}"] .movie-tag-title`);
    if (moved) moved.focus();
}


// ============================================================
// PÔSTER NO HOVER
// Ao passar o mouse no nome (ou focar com o teclado, ou tocar no celular)
// abre um cartão com o pôster, o título e o tipo. O cartão é um só,
// reaproveitado, e não captura o mouse (pointer-events: none no CSS).
// ============================================================

// Última forma de interação: 'pointer' (mouse/caneta), 'touch' ou 'keyboard'.
// Serve para só abrir o cartão no foco quando o foco veio do teclado.
let lastInput = 'pointer';
let previewCard = null;
let previewTimer = null;

function getPreviewCard() {
    if (!previewCard) {
        previewCard = document.createElement('div');
        previewCard.className = 'poster-preview hidden';
        previewCard.setAttribute('role', 'tooltip');
        document.body.appendChild(previewCard);
    }
    return previewCard;
}

// anchor: a etiqueta do título; delay em ms (0 = na hora)
function showPosterPreview(movie, anchor, delay = POSTER_HOVER_DELAY_MS) {
    clearTimeout(previewTimer);
    if (drag) return; // arrastando: nada de cartão
    previewTimer = setTimeout(() => {
        if (drag || !anchor.isConnected) return;

        const info = document.createElement('div');
        info.className = 'preview-info';
        const title = document.createElement('div');
        title.className = 'preview-title';
        title.textContent = movie.title;
        const meta = document.createElement('div');
        meta.className = 'preview-meta';
        meta.textContent = [typeLabel(movie.type), movie.year].filter(Boolean).join(' · ');
        info.append(title, meta);

        const card = getPreviewCard();
        card.replaceChildren(createPoster(movie.poster, 'w342', 'preview-poster', 'Sem pôster', true), info);
        card.classList.remove('hidden'); // precisa estar visível para medir o tamanho
        positionPreview(card, anchor);
    }, delay);
}

function hidePosterPreview() {
    clearTimeout(previewTimer);
    if (previewCard) previewCard.classList.add('hidden');
}

// Por cima do nome, centralizado; se não couber em cima, vai para baixo.
// Sempre dentro da janela.
function positionPreview(card, anchor) {
    const GAP = 8;
    const MARGIN = 8;
    const rect = anchor.getBoundingClientRect();
    const w = card.offsetWidth;
    const h = card.offsetHeight;

    let top = rect.top - h - GAP;
    if (top < MARGIN) top = rect.bottom + GAP;
    top = Math.max(MARGIN, Math.min(top, window.innerHeight - h - MARGIN));

    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - w - MARGIN));

    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
}

function initPosterPreview() {
    document.addEventListener('keydown', (e) => {
        lastInput = 'keyboard';
        if (e.key === 'Escape') hidePosterPreview();
    }, true);

    document.addEventListener('pointerdown', (e) => {
        lastInput = e.pointerType === 'touch' ? 'touch' : 'pointer';
        if (!e.target.closest('.movie-tag')) hidePosterPreview(); // tocou fora: fecha
    }, true);

    window.addEventListener('scroll', hidePosterPreview, true); // o cartão é fixo na tela: some ao rolar
    window.addEventListener('resize', hidePosterPreview);
}


// ============================================================
// ARRASTAR TÍTULOS ENTRE TIERS
// Usa Pointer Events (mouse, toque e caneta). O drag-and-drop nativo
// do HTML falha em muitos celulares.
// Esta seção não conhece a lista: avisa quem chamou pelo onDrop.
// ============================================================

// Arrasto em andamento: { movie, tag, pointerId, startX, startY, active, ghost, onDrop }
let drag = null;


// ============================================================
// DESCOBRIR A TIER SOB O PONTEIRO
// ============================================================
function tierAtPoint(x, y) {
    const hit = document.elementFromPoint(x, y);
    const row = hit ? hit.closest('.tier-row[data-tier]') : null;
    return row ? row.dataset.tier : null;
}

function highlightTier(tier) {
    document.querySelectorAll('.tier-row.drop-target').forEach(row => row.classList.remove('drop-target'));
    if (!tier) return;
    const row = document.querySelector(`.tier-row[data-tier="${tier}"]`);
    if (row) row.classList.add('drop-target');
}


// ============================================================
// CICLO DO ARRASTO: começar -> mover -> soltar (ou cancelar)
// ============================================================
// onDrop(tier) é chamado só quando o título é solto em OUTRA tier
function startTracking(e, movie, tag, onDrop) {
    if (e.button) return; // só o botão principal (ignora meio e direito)
    drag = { movie, tag, onDrop, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, ghost: null };
    document.addEventListener('pointermove', onDragMove);
    document.addEventListener('pointerup', onDragEnd);
    document.addEventListener('pointercancel', stopTracking);
    document.addEventListener('keydown', onDragKey);
}

function onDragMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;

    if (!drag.active) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD) return;
        drag.active = true;
        drag.ghost = drag.tag.cloneNode(true); // cópia que acompanha o dedo ou o mouse
        drag.ghost.classList.add('drag-ghost');
        drag.tag.classList.add('dragging');
        document.body.classList.add('is-dragging');
        document.body.appendChild(drag.ghost);
    }

    drag.ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
    highlightTier(tierAtPoint(e.clientX, e.clientY));
}

function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const { movie, active, onDrop } = drag;
    const tier = active ? tierAtPoint(e.clientX, e.clientY) : null;
    stopTracking();
    if (tier && tier !== movie.tier) onDrop(tier);
}

function onDragKey(e) {
    if (e.key === 'Escape') stopTracking(); // Esc cancela o arrasto
}

function stopTracking() {
    if (!drag) return;
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', onDragEnd);
    document.removeEventListener('pointercancel', stopTracking);
    document.removeEventListener('keydown', onDragKey);
    if (drag.ghost) drag.ghost.remove();
    drag.tag.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
    highlightTier(null);
    drag = null;
}


// ============================================================
// APAGAR A LISTA (com confirmação)
// ============================================================

function applyClear() {
    clearList();
    showToast('Lista apagada.');
}

function openClearDialog() {
    if (state.movies.length === 0) return;
    const n = state.movies.length;
    const subject = n === 1 ? 'O título' : `Os ${n} títulos`;
    el.confirmText.textContent = `${subject} da sua Tier List e a análise atual serão removidos. Essa ação não pode ser desfeita.`;

    if (typeof el.confirmDialog.showModal === 'function') {
        el.confirmDialog.showModal();
    } else if (window.confirm('Apagar a lista inteira? Essa ação não pode ser desfeita.')) {
        applyClear(); // navegador sem suporte a <dialog>
    }
}

function initClearDialog() {
    el.btnClear.addEventListener('click', openClearDialog);
    el.confirmCancel.addEventListener('click', () => el.confirmDialog.close());
    el.confirmOk.addEventListener('click', () => {
        el.confirmDialog.close();
        applyClear();
    });
    el.confirmDialog.addEventListener('click', (e) => {
        if (e.target === el.confirmDialog) el.confirmDialog.close(); // clicar fora do cartão cancela
    });
}


// ============================================================
// ANÁLISE E RECOMENDAÇÕES
// Mostra o estilo, o resumo e as indicações devolvidos pelo back-end.
// ============================================================


// ============================================================
// PAINEL DA ANÁLISE
// ============================================================
function updateAnalysisUI() {
    el.analysisEmpty.classList.toggle('hidden', Boolean(state.analysis));
    el.analysisResult.classList.toggle('hidden', !state.analysis);
    el.analysisStale.classList.toggle('hidden', !(state.analysis && state.analysisStale));
    el.btnAnalyze.disabled = state.analyzing || state.movies.length === 0;
    el.btnAnalyze.textContent = state.analyzing ? 'Analisando...' : 'Analisar meu gosto';
}

function renderAnalysis() {
    // 'style' é o campo atual; 'archetype' é aceito caso o back-end ainda esteja na versão antiga
    el.analysisStyle.textContent = state.analysis.style || state.analysis.archetype || '';
    el.analysisSummary.textContent = state.analysis.summary || '';
    renderRecommendations(Array.isArray(state.analysis.recommendations) ? state.analysis.recommendations : []);
}


// ============================================================
// RECOMENDAÇÕES
// ============================================================
function showRecMessage(text) {
    el.recList.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'empty-msg';
    p.textContent = text;
    el.recList.appendChild(p);
}

function renderRecommendations(items) {
    if (items.length === 0) return showRecMessage('Nenhuma recomendação retornada.');
    el.recList.innerHTML = '';

    items.forEach(rec => {
        const item = document.createElement('div');
        item.className = 'rec-item';

        item.appendChild(createPoster(rec.poster_path, 'w92', 'rec-poster'));

        const info = document.createElement('div');
        info.className = 'rec-info';
        const title = document.createElement('div');
        title.className = 'rec-title';
        title.textContent = rec.title || '';
        const meta = document.createElement('div');
        meta.className = 'rec-meta';
        meta.textContent = rec.reason || '';
        info.append(title, meta);
        item.appendChild(info);

        const badgeText = [rec.type ? typeLabel(rec.type) : '', rec.year].filter(Boolean).join(' · ');
        if (badgeText) {
            const badge = document.createElement('div');
            badge.className = 'rec-badge';
            badge.textContent = badgeText;
            item.appendChild(badge);
        }

        el.recList.appendChild(item);
    });
}


// ============================================================
// PEDIR A ANÁLISE AO BACK-END
// ============================================================
async function analyze() {
    if (state.analyzing || state.movies.length === 0) return;
    state.analyzing = true;
    updateAnalysisUI();
    const versionAtStart = state.listVersion;

    try {
        const data = await analyzeList(state.movies);
        if (state.movies.length === 0) return; // a lista foi apagada enquanto analisava

        state.analysis = data;
        state.analysisStale = versionAtStart !== state.listVersion; // mudou durante a espera?
        state.analyzing = false;
        updateAnalysisUI();
        renderAnalysis();
    } catch (err) {
        console.error(err);
        const offline = err instanceof TypeError; // fetch falhou: servidor desligado
        showToast(offline ? 'Não foi possível falar com o back-end. Ele está rodando?' : (err.message || 'Não foi possível analisar agora.'), 4500);
    } finally {
        state.analyzing = false;
        updateAnalysisUI();
    }
}

function initAnalysis() {
    el.btnAnalyze.addEventListener('click', analyze);
}


// ============================================================
// COMPARTILHAR (copiar a Tier List como texto)
// ============================================================

function buildShareText() {
    const lines = ['Minha Tier List no CineLytics 🎬'];
    TIERS.forEach(tier => {
        const titles = state.movies
            .filter(m => m.tier === tier)
            .map(m => {
                const detail = [m.year, m.type === 'tv' ? 'série' : ''].filter(Boolean).join(', ');
                return detail ? `${m.title} (${detail})` : m.title;
            });
        if (titles.length) lines.push(`${tier}: ${titles.join(', ')}`);
    });
    return lines.join('\n');
}

function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => { // plano B (ex.: abrindo sem HTTPS)
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        ok ? resolve() : reject(new Error('copy falhou'));
    });
}

function initShare() {
    el.btnShare.addEventListener('click', async () => {
        if (state.movies.length === 0) return showToast('Adicione filmes ou séries antes de compartilhar.');
        try {
            await copyText(buildShareText());
            showToast('Tier List copiada!');
        } catch {
            showToast('Não foi possível copiar.');
        }
    });
}


// ============================================================
// INICIALIZAÇÃO
// ============================================================
state.movies = loadMovies();

initNavigation();
initSearch();
initPosterPreview();
initClearDialog();
initAnalysis();
initShare();

renderTierList();
updateListControls();
updateAnalysisUI();