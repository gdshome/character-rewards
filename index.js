import { saveBase64AsFile } from '../../../utils.js';
import { getRequestHeaders } from '../../../../script.js';

// manifest.json loads this file as index.js?v=<version>. A new address for each release stops proxies and
// browsers from serving an old copy, so the same version is passed on to config.js.
const VERSION = new URL(import.meta.url).searchParams.get('v') ?? 'unknown';
const { TESTING_FEATURES: TESTING_FILE, POINTS } = await import(`./config.js?v=${VERSION}`);
let TESTING_FEATURES = TESTING_FILE;
const newTag = await import(`./newtag.js?v=${VERSION}`);

// With the server plugin (server/index.js) the server keeps the points and the images, and this page only shows them.
// Without it everything lives in this account's settings, as in version 1.
const API = '/api/plugins/character-rewards';
let mode = 'local'; // 'local', 'server', or 'down' when the plugin was in use but doesn't answer
let isAdmin = false;
let remote = { avatar: null, points: 0, images: [] }; // the server's answer for the current character

const KEY = 'characterRewards';
const ctx = () => SillyTavern.getContext();
const BASE = new URL('.', import.meta.url).pathname; // this extension's folder
let bundle = []; // contents of rewards.json
const lastAward = new Map(); // avatar -> { time, text }

// Taproom, the Android app, never loads this page. It writes how many points it has earned in total to this file,
// and never touches the settings. Each character's `taproom` value is how much of that total is already in `points`,
// so nothing is counted twice, even when this runs again or in a second tab.
const TAPROOM_FILE = '/user/files/character-rewards-taproom.json';
let usesTaproom = false; // the file has been seen, so it is worth looking again
let catchingUp = null;

/* ---------- data ---------- */

function store() {
    const all = ctx().extensionSettings;
    all[KEY] ??= {};
    all[KEY].characters ??= {};
    all[KEY].revealAll ??= false;
    return all[KEY];
}

/** Current character, or null in group chats and on the welcome screen. */
function currentCharacter() {
    const c = ctx();
    if (c.groupId || c.characterId === undefined) return null;
    return c.characters[c.characterId] ?? null;
}

// Keyed by avatar file name, because two characters can share a display name.
function dataFor(character) {
    const characters = store().characters;
    if (!Object.hasOwn(characters, character.avatar)) {
        characters[character.avatar] = { points: 0, images: [] };
    }
    return characters[character.avatar];
}

// SillyTavern's upload returns a path with # written as %23 and nothing else encoded.
const realPath = path => path.replaceAll('%23', '#');
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

/** Images shipped with the extension. Other people's avatar file names can differ, so the name also matches. */
function bundledImages(character) {
    const entry = bundle.find(b => b.avatar === character.avatar) ?? bundle.find(b => b.name === character.name);
    return (entry?.images ?? []).map(i => ({ id: i.file, url: `${BASE}rewards/${encodeURIComponent(i.file)}`, cost: i.cost }));
}

/** Release: bundled images only. Testing: your own added images, or the bundled ones if you've added none. */
function imagesFor(character) {
    if (mode !== 'local') return remote.avatar === character.avatar ? remote.images : [];
    const own = dataFor(character).images.map(i => ({ ...i, url: encodePath(realPath(i.url)) }));
    const images = TESTING_FEATURES && own.length ? own : bundledImages(character);
    return [...images].sort((a, b) => a.cost - b.cost);
}

async function loadBundle() {
    try {
        const response = await fetch(`${BASE}rewards.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        bundle = (await response.json()).characters ?? [];
    } catch (error) {
        console.error('[Character Rewards] Could not read rewards.json', error);
    }
}

const save = () => ctx().saveSettingsDebounced();
const revealAll = () => TESTING_FEATURES && store().revealAll;
const pointsOf = character => mode === 'local' ? dataFor(character).points : remote.avatar === character.avatar ? remote.points : 0;
const isUnlocked = (points, image) => mode === 'local' ? points >= image.cost : image.open;

/* ---------- server ---------- */

async function callServer(path, body) {
    const response = await fetch(API + path, body === undefined
        ? { cache: 'no-store' }
        : { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    return response.json();
}

/** Finds out whether the server plugin is there. Once it has been, points are never counted in this page again. */
async function findServer() {
    try {
        isAdmin = (await callServer('/status')).admin;
        mode = 'server';
        TESTING_FEATURES = false;
        if (!store().server) {
            store().server = true;
            save();
        }
    } catch (error) {
        mode = store().server ? 'down' : 'local';
        if (mode === 'down') {
            TESTING_FEATURES = false;
            console.error('[Character Rewards] The server plugin does not answer', error);
        }
    }
}

function takeAnswer(character, answer) {
    remote = {
        avatar: character.avatar,
        points: answer.points,
        // A locked image comes without an address.
        images: answer.images.map(i => ({ ...i, url: i.open ? `${API}/image/${encodeURIComponent(i.id)}` : '' })).sort((a, b) => a.cost - b.cost),
    };
}

let looking = 0;
/** Asks for the current character's points, which another device may have raised. */
async function look() {
    if (mode === 'down') {
        await findServer();
        $('#cr_manage').toggle(mode === 'server' && isAdmin);
    }
    const character = currentCharacter();
    if (mode !== 'server' || !character) return refresh();
    const mine = ++looking;
    try {
        const answer = await callServer(`/me?avatar=${encodeURIComponent(character.avatar)}`);
        // A later question or another chat makes this answer old.
        if (mine === looking && currentCharacter()?.avatar === character.avatar) takeAnswer(character, answer);
    } catch (error) {
        console.error('[Character Rewards] Could not read the points', error);
    }
    refresh();
}

let earning = Promise.resolve(); // one after another, in the order they were sent
function earnOnServer(character, text) {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    earning = earning.then(async () => {
        const answer = await callServer('/earn', { avatar: character.avatar, text, id });
        looking++;
        if (currentCharacter()?.avatar === character.avatar) takeAnswer(character, answer);
        if (answer.unlocked) tellUnlocked(character, answer.unlocked);
        refresh();
    }).catch(error => console.error('[Character Rewards] Could not send the points', error));
}

function tellUnlocked(character, count) {
    toastr.success(`${count} new image${count > 1 ? 's' : ''} unlocked. Click to view.`, character.name, { onclick: openGallery, escapeHtml: true });
}

/* ---------- points ---------- */

function addPoints(character, amount) {
    const data = dataFor(character);
    const before = data.points;
    data.points = Math.max(0, before + amount);
    save();

    const unlocked = imagesFor(character).filter(i => i.cost > before && i.cost <= data.points);
    if (unlocked.length) tellUnlocked(character, unlocked.length);
    refresh();
}

function onMessageSent(messageId) {
    const character = currentCharacter();
    const message = ctx().chat[messageId];
    if (!character || !message?.is_user || message.is_system) return;

    const text = String(message.mes ?? '').trim();
    if (mode === 'server') earnOnServer(character, text);
    if (mode !== 'local') return;
    const last = lastAward.get(character.avatar);
    if (text.length < POINTS.minChars) return;
    if (last && (last.text === text || Date.now() - last.time < POINTS.cooldownSeconds * 1000)) return;

    lastAward.set(character.avatar, { time: Date.now(), text });
    const bonus = Math.min(POINTS.maxBonus, Math.floor(text.length / POINTS.bonusEveryChars));
    addPoints(character, POINTS.perMessage + bonus);
}

async function addTaproomPoints() {
    const response = await fetch(`${TAPROOM_FILE}?t=${Date.now()}`, { cache: 'no-store' });
    if (response.status === 404) return; // Taproom hasn't earned anything yet
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const earned = (await response.json()).characters ?? {};
    usesTaproom = true;

    const { characters } = ctx();
    let total = 0;
    for (const [avatar, entry] of Object.entries(earned)) {
        const known = Object.hasOwn(store().characters, avatar) ? store().characters[avatar] : null;
        const sum = Math.floor(Number(entry?.earned) || 0);
        const more = sum - (known?.taproom ?? 0);
        if (!(more > 0)) continue;
        const character = characters.find(c => c.avatar === avatar) ?? { avatar, name: avatar.replace(/\.[^.]+$/, '') };
        const data = dataFor(character);
        const before = data.points;
        data.points = before + more;
        data.taproom = sum;
        total += more;
        const unlocked = imagesFor(character).filter(i => i.cost > before && i.cost <= data.points).length;
        if (unlocked) {
            toastr.success(`${unlocked} new image${unlocked > 1 ? 's' : ''} unlocked with points from Taproom.`, character.name, { escapeHtml: true });
        }
    }
    if (!total) return;
    save();
    toastr.info(`${total} points added from Taproom.`, 'Character Rewards');
    refresh();
}

/** Collects the points earned in Taproom. One run at a time. */
function catchUp() {
    if (mode !== 'local') return look();
    catchingUp ??= addTaproomPoints()
        .catch(error => console.error('[Character Rewards] Could not read the points from Taproom', error))
        .finally(() => { catchingUp = null; });
    return catchingUp;
}

/* ---------- images ---------- */

function readBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

async function addImages(files) {
    const character = currentCharacter();
    if (!character || !files.length) return;

    const cost = Math.max(0, Math.floor(Number($('#cr_cost').val()) || 0));
    // Kept apart from the character's normal folder so that SillyTavern's own gallery doesn't show locked images.
    // SillyTavern can't serve files from a folder with % in its name, so such characters are swapped out.
    const folder = `rewards_${character.avatar.replace(/\.[^.]+$/, '').replace(/[%#?]/g, '_')}`;
    const data = dataFor(character);

    for (const file of files) {
        try {
            const extension = file.type.split('/')[1];
            const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const url = await saveBase64AsFile(await readBase64(file), folder, id, extension);
            data.images.push({ id, url, cost });
        } catch (error) {
            console.error('[Character Rewards] Upload failed', error);
            toastr.error(`Could not add ${file.name}`, 'Character Rewards', { escapeHtml: true });
        }
    }
    data.images.sort((a, b) => a.cost - b.cost);
    save();
    refresh();
}

/* Unlocked images are copied into the character's normal SillyTavern gallery.
   data.gallery remembers each copy, so an image you delete from the gallery isn't put back. */

const galleryKey = image => String(image.id).replace(/\.[^.]+$/, '');
let galleryQueue = Promise.resolve(); // one job at a time, so an image is never copied twice

/** @param {boolean} force Copy every unlocked image again, including ones already copied. */
function syncGallery(character, force = false) {
    const job = galleryQueue.then(async () => {
        const data = dataFor(character);
        data.gallery ??= {};
        // "Show all images" is deliberately ignored: only images earned with points are copied.
        const unlocked = imagesFor(character).filter(i => isUnlocked(data.points, i));
        const wanted = unlocked.filter(i => force || !Object.hasOwn(data.gallery, galleryKey(i)));
        const folder = ctx().extensionSettings.gallery?.folders?.[character.avatar] ?? character.name;
        const result = { unlocked: unlocked.length, copied: 0, folder, error: '' };
        for (const image of wanted) {
            try {
                const response = await fetch(image.url);
                if (!response.ok) throw new Error(`could not read ${decodeURIComponent(image.url)} (HTTP ${response.status})`);
                const extension = image.url.split('.').pop().toLowerCase();
                const key = galleryKey(image);
                data.gallery[key] = await saveBase64AsFile(await readBase64(await response.blob()), folder, `reward_${key}`, extension);
                result.copied++;
                save();
            } catch (error) {
                // Not recorded, so it is tried again the next time the chat is opened.
                console.error('[Character Rewards] Could not copy an image to the gallery', error);
                result.error = error.message;
            }
        }
        if (result.error) {
            toastr.error(`Could not copy to the gallery: ${result.error}`, 'Character Rewards', { escapeHtml: true, preventDuplicates: true, timeOut: 15000 });
        }
        return result;
    });
    galleryQueue = job.catch(error => console.error('[Character Rewards] Gallery copy failed', error));
    return job;
}

async function copyNow() {
    const character = currentCharacter();
    if (!character) return;
    try {
        const { unlocked, copied, folder } = await syncGallery(character, true);
        if (!unlocked) {
            toastr.info(`No images are unlocked yet (${pointsOf(character)} points).`, 'Character Rewards');
        } else if (copied) {
            toastr.success(`Copied ${copied} of ${unlocked} unlocked images to the gallery folder "${folder}".`, 'Character Rewards', { escapeHtml: true });
        }
    } catch (error) {
        toastr.error(error.message, 'Gallery copy failed', { escapeHtml: true });
    }
}

/** Testing only: takes the copies back out of the gallery when points are reset. */
function clearGallery(character) {
    galleryQueue = galleryQueue.then(async () => {
        const data = dataFor(character);
        for (const path of Object.values(data.gallery ?? {})) {
            await fetch('/api/images/delete', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ path: realPath(path) }),
            }).catch(error => console.error('[Character Rewards] Could not remove a gallery copy', error));
        }
        data.gallery = {};
        save();
    });
    return galleryQueue;
}

/** Downloads a zip holding rewards.json and every added image, ready to unpack into this extension's folder. */
async function exportRewards() {
    if (!window.JSZip) await import('../../../../lib/jszip.min.js');
    const zip = new window.JSZip();
    const characters = [];
    for (const character of ctx().characters) {
        const source = store().characters[character.avatar] ? imagesFor(character) : bundledImages(character);
        if (!source.length) continue;
        const images = [];
        for (const image of source) {
            const response = await fetch(image.url);
            if (!response.ok) throw new Error(`Missing image for ${character.name}`);
            const file = decodeURIComponent(image.url.split('/').pop());
            zip.file(`rewards/${file}`, await response.blob());
            images.push({ file, cost: image.cost });
        }
        characters.push({ name: character.name, avatar: character.avatar, images });
    }
    if (!characters.length) {
        toastr.info('Add some images first.', 'Character Rewards');
        return;
    }
    zip.file('rewards.json', JSON.stringify({ characters }, null, 4));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
    link.download = 'rewards-bundle.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/* ---------- interface ---------- */

function buildGallery(character) {
    const points = pointsOf(character);
    const images = imagesFor(character);
    const root = $('<div class="cr_gallery"></div>');
    root.append($('<h3></h3>').text(`${character.name}: ${points} points`));
    if (!images.length) return root.append('<p>No reward images have been added for this character yet.</p>');

    const grid = $('<div class="cr_grid"></div>').appendTo(root);
    for (const image of images) {
        if (isUnlocked(points, image) || revealAll()) {
            $('<a class="cr_tile" target="_blank" rel="noopener"></a>').attr('href', image.url)
                .append($('<img alt="Unlocked reward image">').attr('src', image.url))
                .appendTo(grid);
        } else {
            // The locked image's address is never put in the page.
            $('<div class="cr_tile cr_locked"><i class="fa-solid fa-lock"></i></div>')
                .append($('<span></span>').text(`${image.cost} points`))
                .append($('<small></small>').text(`${image.cost - points} to go`))
                .appendTo(grid);
        }
    }
    return root;
}

async function openGallery() {
    if (mode !== 'local') await look();
    const character = currentCharacter();
    if (!character) {
        toastr.info('Open a one-to-one chat with a character first.', 'Character Rewards');
        return;
    }
    const c = ctx();
    await c.callGenericPopup(buildGallery(character), c.POPUP_TYPE.TEXT, '', { wide: true, allowVerticalScrolling: true });
}

function refresh() {
    const character = currentCharacter();
    $('#cr_panel').toggle(!!character);
    $('#cr_none').toggle(!character);
    if (!character) return;
    if (mode === 'down') {
        $('#cr_status').text('The server part of Character Rewards isn\'t running, so no points are counted.');
        $('#cr_next').text('');
        return;
    }

    syncGallery(character).catch(() => {});
    const data = dataFor(character);
    const points = pointsOf(character);
    const images = imagesFor(character);
    const next = images.find(i => !isUnlocked(points, i));
    const count = images.filter(i => isUnlocked(points, i)).length;
    $('#cr_status').text(`${character.name}: ${points} points, ${count} of ${images.length} unlocked`);
    $('#cr_next').text(next ? `Next unlock at ${next.cost} points` : '');

    if (!TESTING_FEATURES) return;
    const list = $('#cr_list').empty();
    for (const image of data.images) {
        const row = $('<div class="cr_row"></div>').appendTo(list);
        $('<i></i>').addClass(`fa-solid ${isUnlocked(points, image) ? 'fa-lock-open' : 'fa-lock'}`).appendTo(row);
        $('<span></span>').text(`Image ${data.images.indexOf(image) + 1}`).appendTo(row);
        $('<input type="number" min="0" class="text_pole cr_edit_cost" title="Points needed" aria-label="Points needed">')
            .val(image.cost)
            .on('change', function () {
                image.cost = Math.max(0, Math.floor(Number(this.value) || 0));
                data.images.sort((a, b) => a.cost - b.cost);
                save();
                refresh();
            })
            .appendTo(row);
        $('<div class="menu_button fa-solid fa-trash" title="Remove from rewards" role="button" tabindex="0"></div>')
            .on('click', () => {
                data.images = data.images.filter(i => i !== image);
                save();
                refresh();
            })
            .appendTo(row);
    }
}

const TESTING_HTML = `
<hr>
<b>Reward images</b>
<div class="cr_row">
    <label for="cr_cost">Points needed</label>
    <input id="cr_cost" type="number" min="0" class="text_pole" value="100">
    <div id="cr_add" class="menu_button">Add images</div>
    <input id="cr_file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
</div>
<div id="cr_list"></div>
<div id="cr_testing">
    <b>Testing</b>
    <div class="cr_row">
        <input id="cr_test_amount" type="number" class="text_pole" value="50" aria-label="Points to add">
        <div id="cr_test_add" class="menu_button">Add points</div>
        <div id="cr_test_reset" class="menu_button">Reset points</div>
    </div>
    <label class="checkbox_label"><input id="cr_test_reveal" type="checkbox"><span>Show all images</span></label>
    <div id="cr_export" class="menu_button">Export for release</div>
</div>`;

const settingsHtml = () => `
<div class="inline-drawer" id="cr_settings">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>Character Rewards</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
        <a id="cr_manage" class="menu_button" href="${API}/manage" target="_blank" rel="noopener">Manage rewards</a>
        <label class="checkbox_label"><input id="cr_new" type="checkbox"><span>Tag new characters “New” for a week</span></label>
        <p id="cr_none">Open a one-to-one chat with a character to see their rewards.</p>
        <div id="cr_panel">
            <div id="cr_status"></div>
            <small id="cr_next"></small>
            <div class="cr_row">
                <div id="cr_open" class="menu_button">View rewards</div>
                <div id="cr_copy" class="menu_button">Copy unlocked to gallery</div>
            </div>
            <small>Version ${VERSION}</small>
            ${TESTING_FEATURES ? TESTING_HTML : ''}
        </div>
    </div>
</div>`;

jQuery(async () => {
    await Promise.all([loadBundle(), findServer()]);
    $('#extensions_settings2').append(settingsHtml());
    $('#cr_manage').toggle(mode === 'server' && isAdmin);
    $('<div id="cr_wand" class="list-group-item flex-container flexGap5 interactable" tabindex="0"><div class="fa-solid fa-gift extensionsMenuExtensionButton"></div><span>Character Rewards</span></div>')
        .on('click', openGallery)
        .appendTo('#extensionsMenu');

    newTag.start(store());

    $('#cr_open').on('click', openGallery);
    $('#cr_copy').on('click', copyNow);
    if (TESTING_FEATURES) {
        $('#cr_add').on('click', () => $('#cr_file').trigger('click'));
        $('#cr_file').on('change', async function () {
            await addImages([...this.files]);
            this.value = '';
        });
        $('#cr_export').on('click', () => exportRewards().catch(error => {
            console.error('[Character Rewards] Export failed', error);
            toastr.error(error.message, 'Export failed', { escapeHtml: true });
        }));
        $('#cr_test_reveal').prop('checked', store().revealAll).on('change', function () {
            store().revealAll = this.checked;
            save();
        });
        $('#cr_test_add').on('click', () => {
            const character = currentCharacter();
            if (character) addPoints(character, Math.floor(Number($('#cr_test_amount').val()) || 0));
        });
        $('#cr_test_reset').on('click', () => {
            const character = currentCharacter();
            if (!character) return;
            dataFor(character).points = 0;
            lastAward.delete(character.avatar);
            clearGallery(character);
            save();
            refresh();
        });
    }

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.MESSAGE_SENT, onMessageSent);
    eventSource.on(eventTypes.CHAT_CHANGED, () => { refresh(); catchUp(); });
    eventSource.on(eventTypes.CHARACTER_RENAMED, async (oldAvatar, newAvatar) => {
        if (mode === 'server' && oldAvatar !== newAvatar) {
            await callServer('/rename', { from: oldAvatar, to: newAvatar }).catch(error => console.error('[Character Rewards] Could not move the points', error));
        }
        await catchUp(); // points still waiting under the old name move along
        const characters = store().characters;
        if (oldAvatar === newAvatar || !Object.hasOwn(characters, oldAvatar)) return;
        const had = characters[newAvatar]?.taproom ?? 0; // left behind by an earlier rename
        characters[newAvatar] = characters[oldAvatar];
        delete characters[oldAvatar];
        // Taproom's file keeps the old name. This remembers that its points were counted.
        const counted = characters[newAvatar].taproom;
        if (had > (counted ?? 0)) characters[newAvatar].taproom = had;
        if (counted) characters[oldAvatar] = { points: 0, images: [], taproom: counted };
        save();
        refresh();
    });
    refresh();

    catchUp();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUp(); });
    // Keeps a page that stays open on a computer up to date while the phone earns points.
    setInterval(() => { if ((usesTaproom || mode !== 'local') && !document.hidden) catchUp(); }, 60000);
});
