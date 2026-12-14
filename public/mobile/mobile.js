import { parseLoginLink, formatRemaining } from './protocol.mjs';

const $ = (id) => document.getElementById(id);
const state = { user: null, pendingToken: null, challenge: null, result: null, mode: 'login', busy: false, stream: null, cameraGeneration: 0, frame: 0, cameraFallback: false };
const canvas = $('decode-canvas');
const context = canvas.getContext('2d', { willReadFrequently: true });
const origin = location.origin;
$('footer-origin').textContent = origin;
$('server-name').textContent = location.host;

function feedback(message = '', error = false) {
  $('feedback').textContent = message;
  $('feedback').classList.toggle('error', error);
  $('feedback').hidden = !message;
}

function canUseLiveCamera() {
  return window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function' && !state.cameraFallback;
}

function render() {
  $('auth-card').hidden = !!state.user;
  $('account-card').hidden = !state.user;
  $('scanner-card').hidden = !state.user || !!state.challenge || !!state.result;
  $('confirmation-card').hidden = !state.user || !state.challenge;
  $('result-card').hidden = !state.user || !state.result;
  if (state.user) {
    const login = state.user.login || state.user.email;
    const loginLabel = login.includes('@') ? login : `@${login}`;
    $('account-name').textContent = state.user.name;
    $('account-login').textContent = loginLabel;
    $('confirmation-account').textContent = loginLabel;
    $('avatar').textContent = Array.from(state.user.name || 'U')[0].toUpperCase();
  }
  for (const element of document.querySelectorAll('button')) element.disabled = state.busy;
  if (state.challenge) {
    $('comparison-code').textContent = state.challenge.code;
    $('browser-name').textContent = state.challenge.browser || 'Przeglądarka na komputerze';
    updateExpiry();
  }
  const liveCamera = canUseLiveCamera();
  $('camera-hint').textContent = liveCamera
    ? 'Aparat uruchomi się dopiero po naciśnięciu przycisku. Zdjęcia nie są wysyłane na serwer.'
    : 'Zrób zdjęcie całego kodu QR aparatem telefonu. Odczytamy je tutaj — zdjęcie nie jest wysyłane na serwer.';
  $('start-camera').textContent = liveCamera ? 'Otwórz aparat ↗' : 'Zrób zdjęcie kodu QR ↗';
  $('start-camera').disabled = state.busy || !state.user;
}

function updateExpiry() {
  if (!state.challenge) return;
  const expired = Date.now() >= state.challenge.expiresAt;
  $('expires-label').textContent = expired ? 'Kod wygasł. Wygeneruj nowy na komputerze.' : `Ważny jeszcze ${formatRemaining(state.challenge.expiresAt)}`;
  $('approve').disabled = state.busy || expired;
  $('deny').disabled = state.busy || expired;
}
setInterval(updateExpiry, 1000);

async function api(path, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`/api/mobile/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(typeof data.error === 'string' ? data.error : `Serwer odrzucił żądanie (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Serwer nie odpowiedział. Sprawdź połączenie i spróbuj ponownie.');
    if (error instanceof TypeError) throw new Error('Nie można połączyć się z serwerem. Sprawdź połączenie z siecią.');
    throw error;
  } finally { clearTimeout(timeout); }
}

function handleError(error) {
  if (error.status === 401 && state.user) {
    stopCamera();
    state.user = null;
    state.challenge = null;
    state.pendingToken = null;
    state.result = null;
    feedback('Sesja telefonu wygasła. Zaloguj się ponownie i zeskanuj nowy kod.', true);
  } else { feedback(error.message || 'Nie udało się wykonać operacji.', true); }
}

async function run(action) {
  if (state.busy) return;
  state.busy = true;
  render();
  try { await action(); }
  catch (error) { handleError(error); }
  finally { state.busy = false; render(); }
}

function changeMode(mode) {
  state.mode = mode;
  const register = mode === 'register';
  $('login-tab').classList.toggle('active', !register);
  $('register-tab').classList.toggle('active', register);
  $('login-tab').setAttribute('aria-pressed', String(!register));
  $('register-tab').setAttribute('aria-pressed', String(register));
  $('name-field').hidden = !register;
  $('name').required = register;
  $('email-field').hidden = !register;
  $('email').required = register;
  $('login').minLength = register ? 3 : 1;
  $('login').maxLength = register ? 32 : 254;
  $('login-hint').hidden = !register;
  if (register) $('login').setAttribute('pattern', '[A-Za-z0-9_.\\x2D]{3,32}');
  else $('login').removeAttribute('pattern');
  $('password').autocomplete = register ? 'new-password' : 'current-password';
  $('password').minLength = register ? 12 : 1;
  $('password-hint').hidden = !register;
  $('auth-submit').textContent = register ? 'Utwórz konto i kontynuuj ↗' : 'Zaloguj się ↗';
  feedback(state.pendingToken ? 'Kod został odczytany. Zaloguj się, aby sprawdzić prośbę o logowanie.' : '');
}
$('login-tab').addEventListener('click', () => changeMode('login'));
$('register-tab').addEventListener('click', () => changeMode('register'));

$('auth-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    feedback();
    const body = { login: $('login').value.trim().toLowerCase(), password: $('password').value };
    if (state.mode === 'register') {
      body.name = $('name').value.trim();
      body.email = $('email').value.trim();
    }
    const data = await api(state.mode, body);
    state.user = data.user;
    $('password').value = '';
    state.result = null;
    if (state.pendingToken) await inspectPending();
    else feedback('Zalogowano. Teraz zeskanuj kod z komputera.');
  });
});

$('logout').addEventListener('click', () => run(async () => {
  stopCamera();
  await api('logout', {});
  state.user = null;
  state.challenge = null;
  state.pendingToken = null;
  state.result = null;
  $('qr-link').value = '';
  feedback('Wylogowano z telefonu.');
}));

async function inspectPending() {
  if (!state.pendingToken || !state.user) return;
  const data = await api('inspect', { token: state.pendingToken });
  if (data.status !== 'pending' || !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) {
    state.pendingToken = null;
    throw new Error('Ten kod jest już wykorzystany lub wygasł. Wygeneruj nowy kod na komputerze.');
  }
  state.challenge = data;
  state.result = null;
  feedback();
}

async function receiveLink(link) {
  const token = parseLoginLink(link, origin);
  stopCamera();
  state.pendingToken = token;
  state.challenge = null;
  state.result = null;
  if (!state.user) {
    feedback('Kod został odczytany. Zaloguj się na telefonie, aby go zatwierdzić.');
    render();
    return;
  }
  await inspectPending();
}

function stopCamera() {
  state.cameraGeneration++;
  if (state.frame) cancelAnimationFrame(state.frame);
  state.frame = 0;
  if (state.stream) for (const track of state.stream.getTracks()) track.stop();
  state.stream = null;
  $('camera').srcObject = null;
  $('camera-wrap').hidden = true;
  $('scan-placeholder').hidden = false;
  document.body.classList.remove('camera-active');
}

function decodeSource(source, width, height, maximum = 1100) {
  if (typeof window.jsQR !== 'function') throw new Error('Nie udało się wczytać czytnika QR. Odśwież stronę.');
  const scale = Math.min(1, maximum / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  return window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' });
}

$('start-camera').addEventListener('click', () => {
  if (state.busy) return;
  if (!state.user) return feedback('Najpierw zaloguj się loginem i hasłem.', true);
  if (!canUseLiveCamera()) {
    feedback();
    stopCamera();
    // Keep this click in the original user gesture so mobile browsers can open the camera picker.
    $('qr-photo').click();
    return;
  }
  run(startLiveCamera);
});

async function startLiveCamera() {
  feedback();
  stopCamera();
  if (!state.user) throw new Error('Najpierw zaloguj się loginem i hasłem.');
  const generation = state.cameraGeneration;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false }); }
  catch (error) {
    state.cameraFallback = true;
    if (error.name === 'NotAllowedError') throw new Error('Brak zgody na podgląd aparatu. Kliknij „Zrób zdjęcie kodu QR” lub wybierz zdjęcie z galerii.');
    throw new Error('Podgląd aparatu jest niedostępny. Kliknij „Zrób zdjęcie kodu QR” lub wybierz zdjęcie z galerii.');
  }
  if (generation !== state.cameraGeneration || document.hidden || !state.user) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  state.stream = stream;
  const video = $('camera');
  video.srcObject = stream;
  $('camera-wrap').hidden = false;
  $('scan-placeholder').hidden = true;
  document.body.classList.add('camera-active');
  try { await video.play(); }
  catch { stopCamera(); state.cameraFallback = true; throw new Error('Nie udało się pokazać podglądu. Kliknij „Zrób zdjęcie kodu QR” lub wybierz zdjęcie z galerii.'); }
  let lastRead = 0;
  const readFrame = (time) => {
    if (!state.stream || generation !== state.cameraGeneration) return;
    if (!state.busy && time - lastRead > 140 && video.readyState >= 2 && video.videoWidth) {
      lastRead = time;
      try {
        const result = decodeSource(video, video.videoWidth, video.videoHeight);
        if (result) {
          stopCamera();
          run(() => receiveLink(result.data));
          return;
        }
      } catch (error) { stopCamera(); feedback(error.message, true); return; }
    }
    state.frame = requestAnimationFrame(readFrame);
  };
  state.frame = requestAnimationFrame(readFrame);
}
$('stop-camera').addEventListener('click', stopCamera);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });
window.addEventListener('pagehide', stopCamera);

$('choose-photo').addEventListener('click', () => {
  if (state.busy) return;
  if (!state.user) return feedback('Najpierw zaloguj się loginem i hasłem.', true);
  stopCamera();
  $('qr-file').click();
});
function handleQrImageSelection(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  run(async () => {
    feedback();
    if (!state.user) throw new Error('Najpierw zaloguj się loginem i hasłem.');
    if ((file.type && !file.type.startsWith('image/')) || !file.size || file.size > 20 * 1024 * 1024) throw new Error('Wybierz zdjęcie kodu QR mniejsze niż 20 MB.');
    const imageUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('Nie można odczytać tego zdjęcia. Wybierz zdjęcie w formacie JPG lub PNG.')); image.src = imageUrl; });
      const result = decodeSource(image, image.naturalWidth, image.naturalHeight, 1800);
      if (!result) throw new Error('Nie znaleziono kodu QR na zdjęciu. Zrób wyraźne zdjęcie całego kodu.');
      await receiveLink(result.data);
    } finally { URL.revokeObjectURL(imageUrl); }
  });
}
$('qr-photo').addEventListener('change', handleQrImageSelection);
$('qr-file').addEventListener('change', handleQrImageSelection);

$('manual-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = $('qr-link').value;
  $('qr-link').value = '';
  run(() => receiveLink(value));
});

async function decide(approved) {
  if (!state.pendingToken || !state.challenge || Date.now() >= state.challenge.expiresAt) throw new Error('Kod wygasł. Wygeneruj nowy kod na komputerze.');
  await api(approved ? 'approve' : 'deny', { token: state.pendingToken });
  state.pendingToken = null;
  state.challenge = null;
  state.result = approved ? 'approved' : 'denied';
  $('result-icon').textContent = approved ? '✓' : '×';
  $('result-title').textContent = approved ? 'Logowanie zatwierdzone' : 'Logowanie odrzucone';
  $('result-message').textContent = approved
    ? 'Wróć do przeglądarki na komputerze. Tego kodu nie można zatwierdzić ponownie ani odebrać sesji na innym urządzeniu.'
    : 'Ta próba logowania została zamknięta. Kod nie pozwoli się zalogować.';
  feedback();
}
$('approve').addEventListener('click', () => run(() => decide(true)));
$('deny').addEventListener('click', () => run(() => decide(false)));
function resetScanner() { stopCamera(); state.challenge = null; state.pendingToken = null; state.result = null; feedback(); render(); }
$('cancel-confirmation').addEventListener('click', resetScanner);
$('scan-another').addEventListener('click', resetScanner);

async function init() {
  if (location.hash) {
    const originalUrl = location.href;
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    try { state.pendingToken = parseLoginLink(originalUrl, origin); }
    catch (error) { feedback(error.message, true); }
  }
  state.busy = true;
  try {
    const data = await api('me');
    state.user = data.user;
    if (state.pendingToken) await inspectPending();
  } catch (error) {
    if (error.status === 401) {
      if (state.pendingToken) feedback('Kod został odczytany. Zaloguj się, aby sprawdzić prośbę o logowanie.');
    } else handleError(error);
  } finally { state.busy = false; $('loading').hidden = true; render(); }
}
init();
