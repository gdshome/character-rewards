// The server part of Character Rewards. SillyTavern loads it when this folder is in its "plugins" folder and
// enableServerPlugins is true. It keeps the reward images and every account's points, and only hands an image to an
// account that has enough points. Everything lives in <data folder>/_character-rewards, never in this folder.
//
// SillyTavern has already checked who is signed in when a request gets here (request.user), and the CSRF token of
// everything that changes something.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POINTS } from '../config.js';

export const info = { id: 'character-rewards', name: 'Character Rewards', description: 'Keeps reward images locked until an account has earned them.' };

const API = 1;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
let base = '';

/* ---------- files ---------- */

/** A missing file is empty. A damaged one is an error, so that it is never replaced by an empty one. */
function readJson(file, empty) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return empty;
        throw error;
    }
    return JSON.parse(text);
}

function writeJson(file, data) {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data, null, 1));
    fs.renameSync(temporary, file);
}

const imageFolder = () => path.join(base, 'images');
const setsFile = () => path.join(base, 'rewards.json');
const readSets = () => readJson(setsFile(), { sets: [] }).sets;
const writeSets = sets => writeJson(setsFile(), { version: 1, sets });

function pointsFile(handle) {
    if (!/^[\w.-]+$/.test(handle) || handle.startsWith('.')) throw new Error('Unexpected account name');
    return path.join(base, 'points', `${handle}.json`);
}
const readPoints = handle => readJson(pointsFile(handle), { version: 1, characters: {} });

/* ---------- characters ---------- */

const cardNames = new Map(); // file -> { time, name }

function cardFile(directory, avatar) {
    if (typeof avatar !== 'string' || !avatar || avatar.startsWith('.') || /[/\\\0]/.test(avatar)) return null;
    const file = path.join(directory, avatar);
    return fs.existsSync(file) ? file : null;
}

/** The character's name from its card. Asked of the card, because a request could claim any name. */
function cardName(file) {
    const time = fs.statSync(file).mtimeMs;
    const known = cardNames.get(file);
    if (known?.time === time) return known.name;
    let name = '';
    try {
        const data = fs.readFileSync(file);
        for (let at = 8; at + 12 <= data.length;) {
            const size = data.readUInt32BE(at);
            if (data.toString('latin1', at + 4, at + 8) === 'tEXt') {
                const [key, value] = data.toString('latin1', at + 8, at + 8 + size).split('\0');
                if (/^(chara|ccv3)$/i.test(key)) {
                    const card = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
                    name = String(card.data?.name ?? card.name ?? '') || name;
                }
            }
            at += size + 12;
        }
    } catch { /* A card that can't be read has no name, so only its file name counts. */ }
    cardNames.set(file, { time, name });
    return name;
}

const sameName = (a, b) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** The rewards for a character of any account: by card file name, or else by the character's name. */
function setFor(sets, avatar, name) {
    return sets.find(s => s.avatar && s.avatar === avatar) ?? sets.find(s => sameName(s.name, name)) ?? null;
}

/* ---------- points ---------- */

/** What an account may know: open images with their address, locked ones only with their price. */
function view(entry, set) {
    const points = entry?.points ?? 0;
    const images = (set?.images ?? []).map(i => points >= i.cost ? { id: i.id, cost: i.cost, open: true } : { cost: i.cost, open: false });
    return { points, images };
}

const lookUp = (all, avatar) => Object.hasOwn(all.characters, avatar) ? all.characters[avatar] : null;

function me(request) {
    const avatar = request.query.avatar;
    const file = cardFile(request.user.directories.characters, avatar);
    if (!file) return view(null, null);
    const entry = lookUp(readPoints(request.user.profile.handle), avatar);
    return view(entry, setFor(readSets(), avatar, entry?.name || cardName(file)));
}

function earn(request) {
    const { avatar, id } = request.body;
    const text = String(request.body.text ?? '').trim();
    const file = cardFile(request.user.directories.characters, avatar);
    if (!file) return { awarded: 0, unlocked: 0, ...view(null, null) };

    const handle = request.user.profile.handle;
    const all = readPoints(handle);
    const entry = lookUp(all, avatar) ?? { name: cardName(file), points: 0 };
    const set = setFor(readSets(), avatar, entry.name);
    // The app sends a message again when it didn't hear back. "ago" is how long it has been waiting.
    const time = Date.now() - Math.min(7 * DAY, Math.max(0, Number(request.body.ago) || 0));
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    const seen = entry.seen ?? [];
    const again = typeof id === 'string' && id && seen.includes(id);
    const tooSoon = entry.last && (entry.last.hash === hash || Math.abs(time - entry.last.time) < POINTS.cooldownSeconds * 1000);
    if (again || tooSoon || text.length < POINTS.minChars) return { awarded: 0, unlocked: 0, ...view(entry, set) };

    const awarded = POINTS.perMessage + Math.min(POINTS.maxBonus, Math.floor(text.length / POINTS.bonusEveryChars));
    const before = entry.points;
    entry.points += awarded;
    entry.last = { time, hash };
    if (typeof id === 'string' && id) entry.seen = [...seen, id.slice(0, 64)].slice(-50);
    // Defined, not assigned, so that a file called __proto__ is only a name.
    Object.defineProperty(all.characters, avatar, { value: entry, enumerable: true, configurable: true, writable: true });
    writeJson(pointsFile(handle), all);
    tell({ type: 'earn', handle, avatar, name: entry.name, awarded, before, points: entry.points, time });
    // A listener may have added a bonus.
    const after = lookUp(readPoints(handle), avatar) ?? entry;
    const unlocked = (set?.images ?? []).filter(i => i.cost > before && i.cost <= after.points).length;
    return { awarded: after.points - before, unlocked, ...view(after, set) };
}

/* ---------- for other plugins ---------- */

// Other plugins on this server can add points and hear about them. They find this through globalThis, because
// SillyTavern loads plugins in any order: a plugin puts its listener in characterRewardsListeners when it starts, and
// uses characterRewards when it needs it. A listener gets { type: 'earn' | 'rename', handle, avatar, ... }.
const listeners = globalThis.characterRewardsListeners ??= new Set();

function tell(event) {
    for (const listener of listeners) {
        try {
            listener(event);
        } catch (error) {
            console.error('[Character Rewards] Another plugin failed', error);
        }
    }
}

const accounts = () => fs.readdirSync(path.join(base, 'points')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));

/** Sets an account's points with a character. change gets the points of now and returns the new ones. */
function changePoints(handle, avatar, name, change) {
    const all = readPoints(handle);
    const entry = lookUp(all, avatar) ?? { name, points: 0 };
    entry.points = Math.min(1e9, Math.max(0, Math.floor(Number(change(entry.points)) || 0)));
    Object.defineProperty(all.characters, avatar, { value: entry, enumerable: true, configurable: true, writable: true });
    writeJson(pointsFile(handle), all);
    return entry.points;
}

const forOthers = {
    api: API,
    /** Every account with its characters: { handle: { avatar: { name, points } } } */
    all: () => Object.fromEntries(accounts().map(handle => [handle, forOthers.of(handle)])),
    of: handle => Object.fromEntries(Object.entries(readPoints(handle).characters).map(([avatar, e]) => [avatar, { name: e.name, points: e.points }])),
    add: (handle, avatar, name, points) => changePoints(handle, avatar, name, now => now + points),
    set: (handle, avatar, name, points) => changePoints(handle, avatar, name, () => points),
};

/** SillyTavern gives a renamed character a new file. Its points go along, unless that would open another character's rewards. */
function rename(request) {
    const { from, to } = request.body;
    const cards = request.user.directories.characters;
    const file = cardFile(cards, to);
    const handle = request.user.profile.handle;
    const all = readPoints(handle);
    const entry = typeof from === 'string' ? lookUp(all, from) : null;
    if (!file || !entry || cardFile(cards, from)) return { moved: false };
    const sets = readSets();
    const name = cardName(file);
    const target = setFor(sets, to, name);
    // "home" is the rewards that the points were earned for. It lets a character get its old name back.
    const home = setFor(sets, from, entry.name)?.key ?? entry.home;
    if (target && target.key !== home) return { moved: false };
    const there = lookUp(all, to);
    all.characters[to] = { ...entry, name, home, points: Math.max(entry.points, there?.points ?? 0) };
    delete all.characters[from];
    writeJson(pointsFile(handle), all);
    tell({ type: 'rename', handle, avatar: to, from, name });
    return { moved: true };
}

function mayOpen(request, image, set) {
    const { characters } = readPoints(request.user.profile.handle);
    const sets = readSets();
    return Object.entries(characters).some(([avatar, entry]) => entry.points >= image.cost && setFor(sets, avatar, entry.name)?.key === set.key);
}

function findImage(sets, id) {
    for (const set of sets) {
        const image = set.images.find(i => i.id === id);
        if (image) return { set, image };
    }
    return null;
}

function sendImage(request, response, allowed) {
    const found = findImage(readSets(), request.params.id);
    // The same answer for a locked image and a missing one.
    if (!found || !allowed(found)) return response.sendStatus(404);
    // Always asked for again, because two accounts can share a browser.
    response.set('Cache-Control', 'private, no-cache');
    return response.sendFile(found.image.id, { root: imageFolder(), cacheControl: false });
}

/* ---------- administration ---------- */

const cost = value => Math.min(1e9, Math.max(0, Math.floor(Number(value) || 0)));
const byCost = (a, b) => a.cost - b.cost;

function imageType(data) {
    const start = data.toString('latin1', 0, 12);
    if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
    if (start.startsWith('\xff\xd8\xff')) return 'jpg';
    if (start.startsWith('GIF8')) return 'gif';
    if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'webp';
    return '';
}

class Refused extends Error { }

function setToFill(sets, avatar, name) {
    avatar = String(avatar ?? '').trim();
    name = String(name ?? '').trim();
    if (!name) throw new Refused('The character needs a name.');
    let set = sets.find(s => avatar ? s.avatar === avatar : !s.avatar && sameName(s.name, name));
    if (!set) {
        set = { key: crypto.randomUUID(), avatar, name, images: [] };
        sets.push(set);
    }
    set.name = name;
    return set;
}

function addImage(sets, set, data, price, wantedId = '') {
    const type = imageType(data);
    if (!type) throw new Refused('Only PNG, JPG, WebP and GIF pictures can be rewards.');
    let id = `${wantedId}.${type}`;
    if (!/^[\w-]{1,80}\.\w+$/.test(id) || findImage(sets, id)) id = `${crypto.randomUUID()}.${type}`;
    fs.writeFileSync(path.join(imageFolder(), id), data);
    set.images.push({ id, cost: cost(price) });
    set.images.sort(byCost);
    return id;
}

function upload(request) {
    const { avatar, name, data, cost: price } = request.body;
    const sets = readSets();
    const set = setToFill(sets, avatar, name);
    addImage(sets, set, Buffer.from(String(data ?? ''), 'base64'), price);
    writeSets(sets);
    return set;
}

function setCosts(request) {
    const sets = readSets();
    const set = sets.find(s => s.key === request.body.key);
    if (!set) throw new Refused('These rewards no longer exist. Reload the page.');
    const costs = new Map(Object.entries(request.body.costs ?? {}));
    for (const image of set.images) if (costs.has(image.id)) image.cost = cost(costs.get(image.id));
    set.images.sort(byCost);
    writeSets(sets);
    return set;
}

function remove(request) {
    const sets = readSets();
    const set = sets.find(s => s.key === request.body.key);
    const image = set?.images.find(i => i.id === request.body.id);
    if (!image) throw new Refused('This picture is already gone. Reload the page.');
    set.images = set.images.filter(i => i !== image);
    writeSets(set.images.length ? sets : sets.filter(s => s !== set));
    fs.rmSync(path.join(imageFolder(), image.id), { force: true });
    return set;
}

/** Images that the administrator added with the testing tools of version 1, and which aren't here yet. */
function oldImages(request) {
    const { directories } = request.user;
    const old = readJson(path.join(directories.root, 'settings.json'), {}).extension_settings?.characterRewards?.characters ?? {};
    const sets = readSets();
    const found = [];
    for (const [avatar, data] of Object.entries(old)) {
        const card = cardFile(directories.characters, avatar);
        if (!card) continue;
        for (const image of data.images ?? []) {
            const place = path.resolve(directories.root, decodeOld(image.url));
            if (!place.startsWith(path.resolve(directories.userImages) + path.sep) || !fs.existsSync(place)) continue;
            if (sets.some(s => s.images.some(i => i.id.replace(/\.\w+$/, '') === image.id))) continue;
            found.push({ avatar, name: cardName(card) || avatar.replace(/\.[^.]+$/, ''), id: String(image.id), cost: image.cost, place });
        }
    }
    return found;
}
const decodeOld = url => String(url ?? '').replaceAll('%23', '#').replace(/^\/+/, '');

function importOld(request) {
    const old = oldImages(request);
    const sets = readSets();
    let added = 0;
    for (const image of old) {
        const data = fs.readFileSync(image.place);
        if (!imageType(data)) continue;
        addImage(sets, setToFill(sets, image.avatar, image.name), data, image.cost, image.id);
        added++;
    }
    if (added) writeSets(sets);
    return { added };
}

/* ---------- starting ---------- */

/**
 * Brings along the points that every account earned with version 1. Only once, when the plugin starts for the first
 * time: later on, anybody could write points into their own settings.
 */
function bringPoints(root) {
    const marker = path.join(base, 'started.json');
    if (fs.existsSync(marker)) return;
    for (const handle of fs.readdirSync(root)) {
        const settings = path.join(root, handle, 'settings.json');
        if (handle.startsWith('_') || !fs.existsSync(settings) || fs.existsSync(pointsFile(handle))) continue;
        try {
            const old = readJson(settings, {}).extension_settings?.characterRewards?.characters ?? {};
            const app = readJson(path.join(root, handle, 'user', 'files', 'character-rewards-taproom.json'), {}).characters ?? {};
            const characters = {};
            for (const avatar of new Set([...Object.keys(old), ...Object.keys(app)])) {
                const card = cardFile(path.join(root, handle, 'characters'), avatar);
                const waiting = Math.max(0, (Number(app[avatar]?.earned) || 0) - (old[avatar]?.taproom ?? 0));
                const points = Math.floor((Number(old[avatar]?.points) || 0) + waiting);
                if (card && points > 0) characters[avatar] = { name: cardName(card), points };
            }
            writeJson(pointsFile(handle), { version: 1, characters });
        } catch (error) {
            console.error(`[Character Rewards] The points of ${handle} could not be brought along.`, error);
        }
    }
    writeJson(marker, { started: new Date().toISOString() });
}

export async function init(router) {
    const root = path.resolve(globalThis.DATA_ROOT ?? './data');
    base = path.join(root, '_character-rewards');
    fs.mkdirSync(imageFolder(), { recursive: true });
    fs.mkdirSync(path.join(base, 'points'), { recursive: true });
    bringPoints(root);
    globalThis.characterRewards = forOthers;

    // These jobs never wait for anything halfway, so two requests can't mix up a file.
    const answer = job => (request, response) => {
        try {
            response.set('Cache-Control', 'no-store');
            response.json(job(request));
        } catch (error) {
            if (error instanceof Refused) return response.status(400).json({ error: error.message });
            console.error('[Character Rewards]', error);
            response.status(500).json({ error: 'The server could not do this. Its log says why.' });
        }
    };
    router.get('/status', answer(request => ({ api: API, admin: !!request.user.profile.admin })));
    router.get('/me', answer(me));
    router.post('/earn', answer(earn));
    router.post('/rename', answer(rename));
    router.get('/image/:id', (request, response) => sendImage(request, response, ({ image, set }) => mayOpen(request, image, set)));

    const admin = (request, response, next) => request.user.profile.admin ? next() : response.sendStatus(403);
    router.get('/manage', admin, (_, response) => response.set('Cache-Control', 'no-cache').sendFile('manage.html', { root: HERE, cacheControl: false }));
    router.get('/admin/sets', admin, answer(request => ({ sets: readSets(), old: oldImages(request).length })));
    router.get('/admin/image/:id', admin, (request, response) => sendImage(request, response, () => true));
    router.post('/admin/upload', admin, answer(upload));
    router.post('/admin/costs', admin, answer(setCosts));
    router.post('/admin/delete', admin, answer(remove));
    router.post('/admin/import', admin, answer(importOld));
}
