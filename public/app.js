// ─── Genre options ────────────────────────────────────────────────────────────

const GENRES = [
  { id: 'pop',        label: 'Pop' },
  { id: 'hip-hop',    label: 'Hip-Hop' },
  { id: 'work-out',   label: 'Workout' },
  { id: 'electronic', label: 'Electronic' },
  { id: 'edm',        label: 'EDM' },
  { id: 'dance',      label: 'Dance' },
  { id: 'rock',       label: 'Rock' },
  { id: 'indie',      label: 'Indie' },
  { id: 'r-n-b',      label: 'R&B' },
  { id: 'latin',      label: 'Latin' },
  { id: 'metal',      label: 'Metal' },
  { id: 'country',    label: 'Country' },
];

const DEFAULT_GENRES = new Set(['pop', 'hip-hop', 'work-out']);
const MAX_GENRES = 5;
const AVG_SONG_MIN = 3.5;

// ─── State ────────────────────────────────────────────────────────────────────

let isAuthenticated  = false;
let selectedGenres   = new Set(DEFAULT_GENRES);
let selectedDuration = 45;          // minutes
let inputMode        = 'pace';       // 'pace' | 'spm'
let lastPlaylistParams = null;       // used by shuffle

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const connectBtn        = document.getElementById('connect-btn');
const disconnectBtn     = document.getElementById('disconnect-btn');
const statusDot         = document.getElementById('status-dot');
const statusLabel       = document.getElementById('status-label');
const modePaceBtn       = document.getElementById('mode-pace-btn');
const modeSpmBtn        = document.getElementById('mode-spm-btn');
const paceLabel         = document.getElementById('pace-label');
const paceInput         = document.getElementById('pace-input');
const paceUnit          = document.getElementById('pace-unit');
const paceHint          = document.getElementById('pace-hint');
const bpmNum            = document.getElementById('bpm-num');
const bpmBadge          = document.getElementById('bpm-badge');
const trackCountHint    = document.getElementById('track-count-hint');
const generateBtn       = document.getElementById('generate-btn');
const playlistNameInput = document.getElementById('playlist-name');
const genreGrid         = document.getElementById('genre-grid');
const loadingState      = document.getElementById('loading-state');
const loadingText       = loadingState.querySelector('p');
const errorCard         = document.getElementById('error-card');
const errorMsg          = document.getElementById('error-msg');
const resultsCard       = document.getElementById('results-card');
const resultsTitle      = document.getElementById('results-title');
const resultsMeta       = document.getElementById('results-meta');
const openSpotifyBtn    = document.getElementById('open-spotify-btn');
const shuffleBtn        = document.getElementById('shuffle-btn');
const trackList         = document.getElementById('track-list');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function trackCountForDuration(minutes) {
  return Math.ceil(minutes / AVG_SONG_MIN);
}

// Based on real runner cadence data:
//   6:00/mi → ~180 spm, 9:00/mi → ~165 spm, 12:00/mi → ~150 spm
function paceToBPM(paceStr) {
  const parts = paceStr.split(':');
  const minutes = parseInt(parts[0], 10);
  const seconds = parts[1] !== undefined ? parseInt(parts[1], 10) : 0;
  const totalMinutes = minutes + seconds / 60;
  return Math.max(120, Math.min(200, Math.round(180 - (totalMinutes - 6) * 5)));
}

function isValidInput(val) {
  if (inputMode === 'pace') {
    return /^\d{1,2}(:[0-5]\d?)?$/.test(val.trim());
  }
  const n = parseInt(val.trim(), 10);
  return /^\d{2,3}$/.test(val.trim()) && n >= 100 && n <= 220;
}

function getBPMFromInput(val) {
  if (inputMode === 'pace') return paceToBPM(val.trim());
  return parseInt(val.trim(), 10);
}

function getPaceLabel(val) {
  if (inputMode === 'pace') return `${val.trim()}/mi`;
  return `${val.trim()} SPM`;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

async function checkAuth() {
  try {
    const res = await fetch('/api/auth-status');
    const data = await res.json();
    setAuthState(data.authenticated);
  } catch {
    setAuthState(false);
  }
}

function setAuthState(authed) {
  isAuthenticated = authed;
  statusDot.className = `status-dot ${authed ? 'connected' : 'disconnected'}`;
  statusLabel.textContent = authed ? 'Connected to Spotify' : 'Not connected to Spotify';
  connectBtn.style.display    = authed ? 'none' : '';
  disconnectBtn.style.display = authed ? ''     : 'none';
  updateGenerateBtn();
}

connectBtn.addEventListener('click', () => { window.location.href = '/login'; });

disconnectBtn.addEventListener('click', async () => {
  await fetch('/api/logout');
  setAuthState(false);
  hideResults();
  hideError();
});

// ─── Mode toggle (Pace / Cadence SPM) ────────────────────────────────────────

function setInputMode(mode) {
  inputMode = mode;

  modePaceBtn.classList.toggle('active', mode === 'pace');
  modeSpmBtn.classList.toggle('active', mode === 'spm');

  if (mode === 'pace') {
    paceLabel.textContent = 'Your running pace';
    paceInput.placeholder = '8:30';
    paceInput.maxLength   = 5;
    paceUnit.textContent  = 'min / mile';
    paceHint.innerHTML    = 'Enter pace as MM:SS, e.g. <strong>9:00</strong> for a 9-minute mile';
  } else {
    paceLabel.textContent = 'Your cadence';
    paceInput.placeholder = '170';
    paceInput.maxLength   = 3;
    paceUnit.textContent  = 'SPM';
    paceHint.innerHTML    = 'Steps per minute — typical range is <strong>160–180 SPM</strong> for most runners';
  }

  paceInput.value = '';
  paceInput.classList.remove('invalid');
  bpmNum.textContent = '—';
  bpmBadge.classList.remove('active');
  hideError();
  updateGenerateBtn();
}

modePaceBtn.addEventListener('click', () => setInputMode('pace'));
modeSpmBtn.addEventListener('click',  () => setInputMode('spm'));

// ─── Duration selector ────────────────────────────────────────────────────────

function setDuration(minutes) {
  selectedDuration = minutes;
  document.querySelectorAll('.duration-btn').forEach((btn) => {
    btn.classList.toggle('active', parseInt(btn.dataset.mins) === minutes);
  });
  trackCountHint.textContent = `≈ ${trackCountForDuration(minutes)} songs`;
}

document.querySelectorAll('.duration-btn').forEach((btn) => {
  btn.addEventListener('click', () => setDuration(parseInt(btn.dataset.mins)));
});

// ─── Genre chips ──────────────────────────────────────────────────────────────

function buildGenreGrid() {
  GENRES.forEach(({ id, label }) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `genre-chip${selectedGenres.has(id) ? ' selected' : ''}`;
    chip.textContent = label;
    chip.dataset.id = id;
    chip.addEventListener('click', () => toggleGenre(id, chip));
    genreGrid.appendChild(chip);
  });
}

function toggleGenre(id, chip) {
  if (selectedGenres.has(id)) {
    if (selectedGenres.size === 1) return;
    selectedGenres.delete(id);
    chip.classList.remove('selected');
  } else {
    if (selectedGenres.size >= MAX_GENRES) {
      showError(`You can select up to ${MAX_GENRES} genres.`);
      return;
    }
    selectedGenres.add(id);
    chip.classList.add('selected');
  }
  hideError();
}

// ─── Pace / SPM input ─────────────────────────────────────────────────────────

paceInput.addEventListener('input', () => {
  const val = paceInput.value.trim();
  paceInput.classList.remove('invalid');
  hideError();

  if (!val) {
    bpmNum.textContent = '—';
    bpmBadge.classList.remove('active');
    updateGenerateBtn();
    return;
  }

  if (isValidInput(val)) {
    bpmNum.textContent = getBPMFromInput(val);
    bpmBadge.classList.add('active');
  } else {
    bpmNum.textContent = '—';
    bpmBadge.classList.remove('active');
  }

  updateGenerateBtn();
});

// Auto-insert colon after two digits in pace mode
paceInput.addEventListener('keydown', (e) => {
  if (inputMode !== 'pace') return;
  const val = paceInput.value;
  if (e.key === ':') return;
  if (/^\d$/.test(e.key) && val.length === 2 && !val.includes(':')) {
    paceInput.value = val + ':';
  }
});

function updateGenerateBtn() {
  generateBtn.disabled = !(isAuthenticated && isValidInput(paceInput.value.trim()));
}

// ─── API call (shared by Generate and Shuffle) ───────────────────────────────

async function doCreatePlaylist(params) {
  const res = await fetch('/api/create-playlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.details || data.error || 'Unknown error');
  return data;
}

// ─── Generate button ──────────────────────────────────────────────────────────

generateBtn.addEventListener('click', async () => {
  const inputVal = paceInput.value.trim();
  if (!isValidInput(inputVal)) {
    paceInput.classList.add('invalid');
    showError(inputMode === 'pace'
      ? 'Please enter a valid pace (e.g. 8:30).'
      : 'Please enter a cadence between 100 and 220 SPM.');
    return;
  }

  const params = {
    bpm:          getBPMFromInput(inputVal),
    paceLabel:    getPaceLabel(inputVal),
    playlistName: playlistNameInput.value.trim() || null,
    genres:       Array.from(selectedGenres),
    trackCount:   trackCountForDuration(selectedDuration),
  };

  lastPlaylistParams = params;

  hideResults();
  hideError();
  showLoading(true, 'Finding songs at your pace…');

  try {
    showResults(await doCreatePlaylist(params));
  } catch (err) {
    showError(err.message || 'Failed to create playlist. Please try again.');
  } finally {
    showLoading(false);
  }
});

// ─── Shuffle button ───────────────────────────────────────────────────────────

shuffleBtn.addEventListener('click', async () => {
  if (!lastPlaylistParams) return;

  hideResults();
  hideError();
  showLoading(true, 'Finding a fresh set of songs…');

  try {
    showResults(await doCreatePlaylist(lastPlaylistParams));
  } catch (err) {
    showError(err.message || 'Failed to create playlist. Please try again.');
  } finally {
    showLoading(false);
  }
});

// ─── UI helpers ───────────────────────────────────────────────────────────────

function showLoading(show, msg = 'Finding songs at your pace…') {
  loadingState.style.display = show ? 'flex' : 'none';
  if (show) loadingText.textContent = msg;
  generateBtn.disabled = show;
}

function showError(msg) {
  errorMsg.textContent = msg;
  errorCard.style.display = 'flex';
}

function hideError() {
  errorCard.style.display = 'none';
}

function hideResults() {
  resultsCard.style.display = 'none';
}

function showResults(data) {
  resultsTitle.textContent = data.playlistName;

  let meta = `${data.tracks.length} songs · ${data.bpm} BPM`;
  if (data.libraryCount > 0) {
    meta = `${data.libraryCount} from your library · ${data.recommendedCount} new · ${data.bpm} BPM`;
  }
  resultsMeta.textContent = meta;
  openSpotifyBtn.href = data.playlistUrl;

  trackList.innerHTML = '';

  const showDivider = data.libraryCount > 0 && data.recommendedCount > 0;

  data.tracks.forEach((track, i) => {
    if (showDivider && i === data.libraryCount) {
      const divider = document.createElement('li');
      divider.className = 'track-section-header';
      divider.textContent = 'New Discoveries';
      trackList.appendChild(divider);
    }

    const li = document.createElement('li');
    li.className = 'track-item';

    const artEl = track.image
      ? `<img class="track-art" src="${escapeHtml(track.image)}" alt="" loading="lazy">`
      : `<div class="track-art-placeholder">
           <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
             <circle cx="12" cy="12" r="10"/><polygon points="10,8 16,12 10,16"/>
           </svg>
         </div>`;

    const savedBadge = track.fromLibrary
      ? `<span class="track-saved" title="In your library">
           <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
           Saved
         </span>`
      : '';

    li.innerHTML = `
      <span class="track-num">${i + 1}</span>
      ${artEl}
      <div class="track-info">
        <div class="track-name">${escapeHtml(track.name)}</div>
        <div class="track-artist">${escapeHtml(track.artist)}</div>
      </div>
      ${savedBadge}
    `;
    trackList.appendChild(li);
  });

  resultsCard.style.display = 'block';
  resultsCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ─── Handle redirect params ───────────────────────────────────────────────────

function handleRedirectParams() {
  const params = new URLSearchParams(window.location.search);

  if (params.get('auth') === 'success') {
    window.history.replaceState({}, '', '/');
  }

  if (params.has('error')) {
    const errMap = {
      auth_failed:  'Spotify authorization failed or was cancelled.',
      token_failed: 'Could not exchange authorization code. Check your credentials.',
    };
    showError(errMap[params.get('error')] || 'An error occurred during authentication.');
    window.history.replaceState({}, '', '/');
  }
}

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  buildGenreGrid();
  setDuration(selectedDuration);   // render initial track count hint
  handleRedirectParams();
  await checkAuth();
}

init();
